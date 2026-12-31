// The watchdog: what repairs the plugin when it no longer loads (after a bb update, say), so its own server can't. A bb
// automation runs it every 30 minutes (repair-workspace/watchdog.mjs). It goes the same way as the server: one hidden,
// muted, locked-down thread in a copy, the same checks (src/repair-gate.ts), the same steps on main (src/repair-main.ts),
// then the reload, and a take-back when the plugin still does not run. Node-only.
//
// It and the server never act at once. All it does is under the "drive" lock, which the server's own going live and
// starting need too; each change of a file in repairs/ is under the "state" lock; and it looks at bb again before each
// step on main, each reload and each change to a repair of the server's: once the plugin runs, those are the server's
// again, which goes on from the saved step. Each step is on disk before it starts, so a run that is cut off at any point
// is gone on from by the next.
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { appendLog, readPrivateWords, readRepair, readTold, readWatchdog, readWatchdogConfig, repairsNow, writeRepair, writeTold, writeWatchdog, type WatchdogConfig, type WatchdogState } from "./repair-file.ts";
import { guardPath, makeRepairFolder, plainLine, repairLockdownProblem, watchdogBrief } from "./repair-folder.ts";
import { addWorktree, LONG_NUMBER, removeWorktree, runChecks, textProblem, type CheckResult, type GateDeps, type Runner } from "./repair-gate.ts";
import { terminalId } from "./repair-install.ts";
import { fileLock, lockPath } from "./repair-lock.ts";
import { checksCache, failOf, mainSteps, NO_ANSWER, NO_MAIN, NO_SERVER_HOST, NO_WORDS, NOT_MUTED, NOT_STARTED, NOT_THE_FOLDER, repairStore, repoGit, RESTARTED, TURNED_OFF } from "./repair-main.ts";
import { claudeEnv, CLEARED, ended, failureKey, livePushes, localDate, neverLoaded, newRepair, newRepairId, noAt, overLimits, pushFor, refusedBy, RELOAD_STALE_MS, REVIEW_ARGS, RUNS_AGAIN, startWhy, WORK_LIMIT_MS, type Push, type Reload, type RepairEvent, type RepairState } from "./repair-rules.ts";
import { repairTemp } from "./repair-run.ts";
import { readRepairOn } from "./repair-settings.ts";

/** Under the automation's 14 minutes: a run ends itself in good order before it is cut off. */
export const WATCH_LIMIT_MS = 13 * 60_000;
const DAY_MS = 86_400_000;
const BB_MS = 60_000;
const SPAWN_MS = 120_000;
const RELOAD_MS = 5 * 60_000;
const REVIEW_MS = 180_000;
const LOG_LINES = 60;
const DETAIL_MAX = 200;
const FINISH_MAX = 400;
const LINE_MAX = 300;
const THREADS_MAX = 200;
/** Steps taken in one go for one repair: a stop for a mistake here, never reached. */
const STEPS_MAX = 40;
/** The failure in push words, and for the review: the plugin's own words only, never what bb or the log said. */
const DOWN_WORDS = "the plugin does not load";
const REVIEW_WORDS = "The Lessons plugin does not load (code plugin_down).";
const STOPPED_LOADING = "the plugin stopped loading";
const LIMIT_WORDS = "90 minutes of work used";
const NEVER_LOADED = "The plugin ran again before the watchdog loaded the fix: the watchdog never loaded it.";
const LEFT_OUT = "(a line with a private name in it was left out)";
/** What bb says of a plugin that it tried to load and could not. "starting", "disabled" (safe mode too) and
 * "needs-configuration" are not that: bb is at it, or a person is. */
const DOWN: readonly unknown[] = ["error", "incompatible", "degraded", "missing"];

export type WatchDeps = {
  /** The plugin's own data folder, and the folder bb loads the plugin from. */
  ownData: string;
  repo: string;
  home: string;
  now: () => Date;
  /** The local command runner, and what kills everything it runs. */
  run: Runner;
  kill: () => void;
  limitMs?: number;
};
/** `incompatible`: down, because its package.json does not fit this bb: not a repair's to change. */
type Plugin = { state: "running" | "down" | "starting" | "off"; incompatible: boolean; detail: string; rootDir: string };

class Stopped extends Error {}
/** bb gives no clear answer, or is at something itself: nothing more this run. */
class NotNow extends Error {}
/** The start failed after its thread was there. */
class ThreadLeft extends Error {
  threadId: string;
  constructor(message: string, threadId: string) {
    super(message);
    this.threadId = threadId;
  }
}

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
const field = (v: unknown, name: string): unknown => (typeof v === "object" && v !== null ? (v as Record<string, unknown>)[name] : undefined);

/** One run. `go` gives the one line that says what it did, or nothing. `stop`: it is to end now. */
export function watchdog(d: WatchDeps): { go: () => Promise<string>; stop: () => void } {
  let stopped = false;
  const alive = () => {
    if (stopped) throw new Stopped("the watchdog is stopping");
  };
  const nowMs = () => d.now().getTime();
  const iso = () => d.now().toISOString();
  const since = (at: string) => nowMs() - Date.parse(at);
  const said: string[] = [];
  const say = (line: string) => void said.push(line);

  let cfg: WatchdogConfig;
  let notes: WatchdogState;
  const tmp = join(repairTemp(dirname(dirname(dirname(d.ownData)))), "watchdog");
  const store = repairStore({ ownData: d.ownData, now: d.now, alive, changed: () => undefined });
  const { change, inOrder, nextSeq } = store;
  const driving = fileLock(lockPath(d.ownData, "drive"));
  const gate: GateDeps = {
    run: d.run,
    tmp: join(tmp, "gate"),
    home: d.home,
    review: async (prompt) => {
      const r = await d.run(cfg.claudePath, REVIEW_ARGS(cfg.reviewModel), { cwd: tmp, env: claudeEnv(process.env), timeoutMs: REVIEW_MS, input: noAt(prompt) });
      return r.code === 0 ? r.stdout : "";
    },
  };
  const { git, shaOf, senderChanged } = repoGit(gate);
  const repoFolder = async () => cfg.repo ?? d.repo;
  const main = mainSteps({ ownData: d.ownData, gate, now: d.now, log: say, alive, change, git, shaOf, senderChanged, repoFolder, bbVersion, check, refused, threads: () => undefined });

  // ---- bb ----
  const bb = (args: string[], timeoutMs = BB_MS, cwd = d.home) => d.run(process.env.BB_CLI || "bb", args, { cwd, timeoutMs });

  /** As src/bb-version.ts reads it for the server, which keeps main's failures under the same name. */
  async function bbVersion(): Promise<string | null> {
    const r = await bb(["--version"]);
    return r.code === 0 ? (/\d+\.\d+\.\d+/.exec(r.stdout)?.[0] ?? null) : null;
  }

  /** The plugin as bb has it, or null when bb does not say. */
  async function look(): Promise<Plugin | null> {
    const r = await bb(["plugin", "list", "--json"]);
    alive();
    const list = r.code === 0 ? field(parsed(r.stdout), "plugins") : null;
    if (!Array.isArray(list)) return null;
    const p: unknown = list.find((x) => field(x, "id") === "lessons");
    const [status, detail, rootDir] = ["status", "statusDetail", "rootDir"].map((name) => field(p, name));
    const state = field(p, "enabled") !== true ? "off" : status === "running" || status === "starting" ? status : DOWN.includes(status) ? "down" : "off";
    return { state, incompatible: status === "incompatible", detail: typeof detail === "string" ? detail : "", rootDir: typeof rootDir === "string" ? rootDir : "" };
  }
  /** Asked again before each thing that is only right while the plugin is down (or while it runs). */
  async function pluginNow(): Promise<"running" | "down"> {
    const p = await look();
    if (p === null || p.state === "starting" || p.state === "off") throw new NotNow();
    return p.state;
  }

  const everyRepair = () => repairsNow(d.ownData).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const isOwn = (s: RepairState) => s.kind === "watchdog";
  const own = () => everyRepair().find((s) => isOwn(s) && !ended(s, nowMs()));

  // ---- Threads ----
  async function endThread(threadId: string): Promise<boolean> {
    // Archiving lets a running turn go on for a while, so the thread is stopped first.
    await bb(["thread", "stop", threadId, "--json"]);
    const r = await bb(["thread", "archive", threadId, "--json"]);
    return r.code === 0 || field(field(parsed(r.stdout), "error"), "code") === "thread_not_found";
  }
  const unclosed = (s: RepairState) => s.threadId !== null && s.closed === undefined;
  /** One that does not end now is tried again by the next run. */
  async function closeThread(s: RepairState): Promise<void> {
    if (s.threadId !== null && s.closed === undefined && (await endThread(s.threadId))) await change(s.id, [{ kind: "thread-closed" }]);
  }
  /** The threads that work in a copy, when it is not known which one was started there. */
  async function threadsIn(worktree: string): Promise<string[]> {
    const list = parsed((await bb(["thread", "list", "--project", cfg.project, "--include-hidden", "--limit", String(THREADS_MAX), "--json"])).stdout);
    if (!Array.isArray(list)) return [];
    return list.filter((t) => field(t, "environmentPath") === worktree && field(t, "archivedAt") === null).map((t) => String(field(t, "id")));
  }

  // ---- What the plugin wrote, made fit to be read by an AI ----
  /** The date of a log line's time stays; any other long number goes (the gate's pattern). */
  const LONG = new RegExp(`(?<!\\d)20\\d\\d-[01]\\d-[0-3]\\d(?=[T ]\\d\\d:\\d\\d)|${LONG_NUMBER.source}`, "g");
  const plain = (text: string) => plainLine(text, Infinity).replaceAll("\u2014", "-").replace(LONG, (n) => (/^20\d\d-\d\d-\d\d$/.test(n) ? n : "#"));
  /** One line, with long numbers out; null when it names someone, or when it can't be told. All of it is looked at, and
   * cut after that: half a name would pass. */
  async function safe(text: string, max = LINE_MAX): Promise<string | null> {
    const words = await readPrivateWords(d.ownData);
    const line = plain(text);
    return words !== null && textProblem({ added: [], messages: [line], readyText: null, ...words, placeholders: new Set() }) === null ? line.slice(0, max) : null;
  }

  // ---- Starting ----
  /** A fix of the server's that the plugin has run with, or that did not touch the plugin: it is not why the plugin is
   * down, and it waits for the server as it is. The config is written each minute the server runs. */
  const ranWith = (s: RepairState) => (s.step === "proving" || s.step === "live") && ((s.changes !== null && !s.changes.plugin && !s.changes.page) || Date.parse(cfg.writtenAt) > Date.parse(s.stepAt));

  let refusal: Push | null = null;
  /** One push for as long as the plugin stays down, whatever a repair said of it in that time. */
  async function tellDown(since: string): Promise<void> {
    const told = Object.entries(await readTold(d.ownData)).some(([key, at]) => key.startsWith("plugin-down:") && Date.parse(at) >= Date.parse(since));
    if (!told) refusal = { ...pushFor("plugin-down", { label: "plugin" }), key: `plugin-down:${since}` };
  }
  async function start(downSince: string): Promise<void> {
    const p = await look();
    if (p?.state !== "down") return;
    if (p.incompatible) return tellDown(downSince);
    const key = failureKey(cfg.serverHost, "plugin_down", null);
    // One that waits for the server does not count as running; for the day it counts.
    const all = everyRepair().map((s): RepairState => (!isOwn(s) && ranWith(s) ? { ...s, step: "not-fixed" } : s));
    const why = startWhy(all, key, d.now(), cfg.perDay, cfg.timeZone);
    if (why !== null) {
      const reason = refusedBy(why);
      if (reason === "cap" || reason === "twice") refusal = pushFor(reason, { key, day: localDate(iso(), cfg.timeZone), label: "plugin", F: DOWN_WORDS });
      return;
    }
    const repo = await repoFolder();
    const base = await shaOf(repo, "main");
    const ground = cfg.repo !== d.repo || p.rootDir !== cfg.repo ? NOT_THE_FOLDER : cfg.serverHost === "" ? NO_SERVER_HOST : base === null ? NO_MAIN : null;
    const id = newRepairId();
    const detail = p.detail === "" ? null : await safe(p.detail, DETAIL_MAX);
    const s = newRepair({
      id,
      kind: "watchdog",
      rehearsal: false,
      failure: { hostId: cfg.serverHost, mac: "bb server", label: "plugin", code: "plugin_down", step: null, detail, at: iso(), versions: { whatsapp: null, macos: null, bb: null } },
      worktree: join(d.home, "Copies", basename(repo), `repair-${id}`),
      branch: `repair/${id}`,
      base: base ?? "",
      macs: [],
      now: d.now(),
    });
    await inOrder(async () => {
      alive();
      await writeRepair(d.ownData, s);
    });
    try {
      if (ground !== null) throw new Error(ground);
      const threadId = await startThread(s, repo);
      await change(id, [{ kind: "spawned", threadId }]);
      say(`Repair ${id} started for the plugin. Thread ${threadId}.`);
    } catch (cause) {
      if (cause instanceof Stopped) throw cause;
      const why = errorText(cause);
      // Its thread, if there is one, is ended with the others below.
      await change(id, [{ kind: "start-failed", why, ...(cause instanceof ThreadLeft ? { threadId: cause.threadId } : {}) }]);
      say(`Repair ${id} did not start: ${why}`);
    }
  }

  async function logTail(): Promise<string[]> {
    const r = await bb(["plugin", "logs", "lessons", "-n", String(LOG_LINES)]);
    // Without the private words nobody can say that the log names no client.
    if (r.code !== 0 || (await readPrivateWords(d.ownData)) === null) return [];
    const out: string[] = [];
    for (const line of r.stdout.split("\n").filter((l) => l.trim() !== "").slice(-LOG_LINES)) out.push((await safe(line)) ?? LEFT_OUT);
    return out;
  }

  async function startThread(s: RepairState, repo: string): Promise<string> {
    const problem = await addWorktree(gate, repo, s.worktree, s.branch);
    alive();
    if (problem !== null) throw new Error(problem);
    await makeRepairFolder({ repo, worktree: s.worktree, ownData: d.ownData, id: s.id, kind: "watchdog" });
    const lockdown = repairLockdownProblem({ worktree: s.worktree, guard: guardPath(d.ownData, s.id), sandbox: false });
    if (lockdown !== null) throw new Error(lockdown);
    const prompt = watchdogBrief({ id: s.id, branch: s.branch, statusDetail: s.failure.detail ?? "", logTail: await logTail(), localNotes: existsSync(join(s.worktree, "CLAUDE.local.md")) });
    await appendLog(d.ownData, s.id, `# Repair ${s.id}\n\n${prompt}\n`);
    const file = join(tmp, "brief.md");
    await mkdir(tmp, { recursive: true, mode: 0o700 });
    await writeFile(file, prompt, { mode: 0o600 });
    alive();
    const r = await bb(
      [
        "thread", "spawn", "--project", cfg.project, "--environment", s.worktree, "--machine", cfg.serverHost, "--provider", "claude-code", "--model", cfg.model,
        "--title", `Lessons repair plugin ${localDate(iso(), cfg.timeZone)}`, "--visibility", "hidden", "--permission-mode", "auto", "--prompt-file", file, "--json",
      ],
      SPAWN_MS,
    );
    alive();
    const said = r.code === 0 ? field(parsed(r.stdout), "id") : undefined;
    // With no clear answer it may be there all the same.
    const threadId = typeof said === "string" ? said : (await threadsIn(s.worktree))[0];
    if (threadId === undefined) throw new Error("bb did not return a thread id");
    // First thing after the start: nothing this thread does may ring a phone.
    const muted = await bb(["push-notifications", "thread", threadId, "--level", "muted"]);
    alive();
    if (typeof said !== "string") throw new ThreadLeft("bb did not return a thread id", threadId);
    if (muted.code !== 0) throw new ThreadLeft(NOT_MUTED, threadId);
    return threadId;
  }

  /** A start that was cut off. Its thread, if there is one, may not be muted: it is ended. */
  async function cutStart(s: RepairState, why: string): Promise<false> {
    const [threadId, ...more] = await threadsIn(s.worktree);
    await closeThread(await change(s.id, [{ kind: "start-failed", why, ...(threadId === undefined ? {} : { threadId }) }]));
    for (const id of more) await endThread(id);
    say(`Repair ${s.id} did not start: ${why}.`);
    return false;
  }

  // ---- The thread's answer, and the checks ----
  /** A finish file's text, or null when there is none yet. */
  async function finishFile(s: RepairState, name: string): Promise<string | null> {
    const path = join(s.worktree, name);
    try {
      if (!(await lstat(path)).isFile()) return null;
      const text = (await readFile(path, "utf8")).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
      if (text === "") return null;
      // Cut between two words: half a name would pass the check on names.
      return text.length <= FINISH_MAX ? text : text.slice(0, FINISH_MAX + 1).replace(/\s?\S*$/, "").slice(0, FINISH_MAX);
    } catch {
      return null;
    }
  }
  async function finish(s: RepairState, e: Extract<RepairEvent, { kind: "over" | "gave-up" }>): Promise<false> {
    await change(s.id, [e]);
    say(`Repair ${s.id} ended, not fixed: ${e.why.replace(/\.+$/, "")}.`);
    return false;
  }

  async function answer(s: RepairState): Promise<boolean> {
    const gaveUp = await finishFile(s, "REPAIR_GIVE_UP.md");
    if (gaveUp !== null) return finish(s, { kind: "gave-up", why: (await safe(gaveUp)) ?? "it gave up" });
    // Before the time: a fix that is there after 90 minutes was written in them, or a little later.
    const text = await finishFile(s, "REPAIR_READY.md");
    if (text === null) {
      const next = await change(s.id, [{ kind: "work", ms: Math.max(0, since(s.startedAt) - s.workMs) }]);
      const why = overLimits(next, "");
      return why === null ? false : finish(s, { kind: "over", why });
    }
    // It is done, and commits nothing more.
    await closeThread(s);
    const commit = await shaOf(s.worktree, "HEAD");
    if (commit === null) return finish(s, { kind: "over", why: NO_ANSWER });
    await change(s.id, [{ kind: "ready", text, commit }]);
    return true;
  }

  async function check(s: RepairState, head: string, readyText: string | null): Promise<CheckResult> {
    const words = await readPrivateWords(d.ownData);
    if (words === null && cfg.scan === null) return { ok: false, check: 3, reason: NO_WORDS };
    await mkdir(tmp, { recursive: true, mode: 0o700 });
    // The nonce is new for each run, and only the review sees it.
    const nonce = crypto.randomUUID();
    const input = { repo: await repoFolder(), worktree: s.worktree, base: s.base, head, kind: "watchdog" as const, failure: REVIEW_WORDS, readyText, scan: cfg.scan, words: words?.words ?? [], digits: words?.digits ?? [] };
    // settings.md stands in the lessons folder: no sandboxed test may read there.
    const lessons = cfg.settings === null ? null : dirname(cfg.settings);
    const r = await runChecks({ ...gate, lessons }, { ...input, cacheDir: checksCache(d.ownData), nonce, bb: await bbVersion() });
    // Stopped in the middle, it says nothing about the fix.
    alive();
    return r;
  }
  /** One go: the thread is done, and with a run every 30 minutes there is no time for a second. */
  async function refused(s: RepairState, r: Extract<CheckResult, { ok: false }>): Promise<void> {
    const why = `check ${r.check}: ${r.reason.replace(/\.+$/, "")}`;
    await change(s.id, [{ kind: "strike", fail: failOf(r) }, { kind: "over", why }]);
    say(`Repair ${s.id} ended, not fixed: ${why}.`);
  }
  async function checkReady(s: RepairState): Promise<boolean> {
    // Runs cut off again and again never end it otherwise.
    if (s.ready === null || since(s.stepAt) >= WORK_LIMIT_MS) return finish(s, { kind: "over", why: LIMIT_WORDS });
    const r = await check(s, s.ready.commit, s.ready.text);
    if (!r.ok) {
      await refused(s, r);
      return false;
    }
    await change(s.id, [{ kind: "passed", commit: r.head, changes: { sender: r.sender, plugin: r.plugin, page: r.page, tests: r.tests } }]);
    return true;
  }

  // ---- The reload ----
  /** This run asked for it: the next one says whether the plugin still runs. */
  let reloadedNow = false;
  /** On disk first. bb answers once the plugin has started, or could not. Its id is no terminal of bb's, so a server that
   * finds it knows that nothing is still going on. */
  async function reload(s: RepairState, kind: "reload-started" | "tb-reload-started"): Promise<{ ok: boolean; id: string }> {
    const id = terminalId(s.id, "watchdog-reload", await nextSeq(s.id));
    await change(s.id, [{ kind, terminalId: id }]);
    const r = await bb(["plugin", "reload", "lessons"], RELOAD_MS, await repoFolder());
    alive();
    reloadedNow = true;
    return { ok: r.code === 0, id };
  }

  /** The reloads on record that are not known to be over, and the events that say they are. */
  const openReloads = (s: RepairState): Reload[] => [s.reload, s.takeBack?.reload ?? null].filter((r): r is Reload => r !== null && r.over !== true);
  const allOver = (s: RepairState) => openReloads(s).map((r): RepairEvent => ({ kind: "reload-over", terminalId: r.terminalId }));
  const comesOff = (s: RepairState, why: string): RepairEvent[] => [...allOver(s), { kind: "take-back", why }];

  // ---- Its own repair, one step ----
  /** True: it is at another step, which goes on at once. */
  async function step(s: RepairState): Promise<boolean> {
    const late = main.tooLate(s);
    if (late !== null) {
      await change(s.id, comesOff(s, late));
      return true;
    }
    switch (s.step) {
      case "starting":
        return cutStart(s, cfg.on ? RESTARTED : TURNED_OFF);
      case "working":
      case "checking":
        if (!cfg.on) return finish(s, { kind: "over", why: TURNED_OFF });
        if ((await pluginNow()) === "running") return finish(s, { kind: "over", why: RUNS_AGAIN });
        return s.step === "working" ? answer(s) : checkReady(s);
      case "merging":
        if ((await pluginNow()) === "running") {
          // Main may hold it already: a run was cut off before it could say so.
          const there = s.ready === null ? false : await main.holds(await repoFolder(), s.ready.commit);
          if (there !== true) return there === null ? false : finish(s, { kind: "over", why: RUNS_AGAIN });
        }
        return main.merge(s);
      case "building":
        return main.build(s);
      case "reloading":
        return load(s);
      case "proving":
        return prove(s);
      case "taking-back":
        return takeOff(s);
      default:
        return false;
    }
  }

  async function load(s: RepairState): Promise<boolean> {
    const runs = async () => {
      await change(s.id, [...allOver(s), { kind: "reloaded" }]);
      return true;
    };
    // A run that was cut off asked for it, or someone else did. A running plugin is never reloaded: it may be sending.
    if ((await pluginNow()) === "running") return runs();
    // On record with no outcome: a run was cut off before it, or in it. Once bb can't be at it any more, it is asked for
    // again: with the plugin down there is nothing to cut off.
    if (s.reload !== null && since(s.reload.at) < RELOAD_STALE_MS) return false;
    const first = await main.mainFirst(s, await repoFolder());
    if (first !== null) return first;
    if ((await pluginNow()) === "running") return runs();
    const { ok, id } = await reload(s, "reload-started");
    const works = ok && (await pluginNow()) === "running";
    await change(s.id, [{ kind: "reload-over", terminalId: id }, works ? { kind: "reloaded" } : { kind: "take-back", why: NOT_STARTED }]);
    if (works) say(`Repair ${s.id}: the fix is live and the plugin runs.`);
    return true;
  }

  async function prove(s: RepairState): Promise<boolean> {
    if (reloadedNow) return false;
    if ((await pluginNow()) === "down") {
      await change(s.id, comesOff(s, NOT_STARTED));
      return true;
    }
    if (neverLoaded(s)) await appendLog(d.ownData, s.id, `\n${NEVER_LOADED}\n`);
    await change(s.id, [{ kind: "proved", hostId: s.failure.hostId, sendId: null, end: { outcome: "pass", code: null, step: null, detail: null }, person: false }]);
    say(neverLoaded(s) ? `Repair ${s.id}: the plugin runs again, and the watchdog never loaded the fix.` : `Repair ${s.id}: the plugin still runs, so the repair is done.`);
    return false;
  }

  /** Its own fix off main again. The plugin was down before it, so one that stays down is no reason to stop halfway. */
  async function takeOff(s: RepairState): Promise<boolean> {
    if (await main.mainBack(s, await repoFolder(), true)) return true;
    const next = await readRepair(d.ownData, s.id);
    if (next?.ending?.kind === "taken-back") say(`Repair ${s.id}: the fix was taken back.`);
    if (next?.step !== "taking-back" || next.takeBack?.built !== true) return false;
    if (next.takeBack.reload === null && (await pluginNow()) === "down") await reload(next, "tb-reload-started");
    await change(s.id, [{ kind: "taken-back" }]);
    say(`Repair ${s.id}: the fix was taken back.`);
    return false;
  }

  // ---- A repair of the server's, while the plugin is down ----
  /** Fixes this run took off, for a server that runs again. */
  const handedOver = new Set<string>();
  /** `sure`: the plugin was down on the run before, too. */
  async function takeOver(s0: RepairState, sure: boolean): Promise<void> {
    let s = s0;
    const open = openReloads(s);
    // A reload younger than this may still be going on (F6).
    if (open.length > 0 ? open.some((r) => since(r.at) < RELOAD_STALE_MS) : !sure) return;
    if (ranWith(s) || (await pluginNow()) === "running") return;
    const repo = await repoFolder();
    if (s.step === "merging" && s.ready !== null) {
      const there = await main.holds(repo, s.ready.commit);
      if (there === null) return;
      if (there) {
        if (!(await main.merged(s, repo, s.ready.commit))) return;
        s = (await readRepair(d.ownData, s.id)) ?? s;
      }
    }
    if (s.step === "starting") {
      await cutStart(s, STOPPED_LOADING);
      return;
    }
    if (["working", "checking", "merging"].includes(s.step)) {
      await closeThread(await change(s.id, [{ kind: "over", why: STOPPED_LOADING }]));
      say(`Repair ${s.id} ended: ${STOPPED_LOADING}.`);
      return;
    }
    // bb's terminal may still be at the build: it is told to stop, so two never build at once.
    for (const r of open) await bb(["terminal", "close", r.terminalId, "--json"]);
    await change(s.id, s.step === "taking-back" ? allOver(s) : comesOff(s, NOT_STARTED));
    await comeOff(s.id, repo);
  }

  /** The take-back from its saved step, up to the reload. From where the plugin runs, the server goes on with it: the old
   * senders, the run that confirms it, its end. */
  async function comeOff(id: string, repo: string): Promise<void> {
    for (let i = 0; i < STEPS_MAX; i++) {
      const s = await readRepair(d.ownData, id);
      const tb = s?.takeBack ?? null;
      if (s === null || tb === null || s.step !== "taking-back") return;
      if ((await pluginNow()) === "running") return;
      if (tb.reloaded === true) {
        // The plugin ran again after it; what is still owed to a Mac is put right after the end too.
        await change(id, [{ kind: "taken-back" }]);
        return;
      }
      if (await main.mainBack(s, repo, true)) continue;
      const next = await readRepair(d.ownData, id);
      if (next?.step !== "taking-back" || next.takeBack?.built !== true) return;
      // One on record was cut off, or was the server's and did not help.
      const asked = await reload(next, "tb-reload-started");
      if ((await pluginNow()) === "running") {
        handedOver.add(id);
        say(`Repair ${id}: its fix was taken off and the plugin runs again.`);
        return;
      }
      const over: RepairEvent = { kind: "reload-over", terminalId: asked.id };
      // A fix that was never loaded is off without a trace; one that was, and is not the cause, needs a person.
      if (s.reload === null) await change(id, [over, { kind: "taken-back" }]);
      else await main.stuck(s, NOT_STARTED, [over]);
      return;
    }
  }

  // ---- After the steps ----
  const recent = (at: string) => since(at) < DAY_MS;
  function due(s: RepairState, down: boolean): Push[] {
    const { id, ending, failure } = s;
    if (!isOwn(s)) {
      if (handedOver.has(id) || (down && ending?.kind === "taken-back" && recent(ending.at))) return [pushFor("taken-back", { id, label: failure.label })];
      return down && s.step === "stuck" ? [pushFor("stuck", { id, label: failure.label })] : [];
    }
    if (s.step === "live") return recent(s.stepAt) && !neverLoaded(s) ? [pushFor("plugin-fixed", { id, label: "plugin" })] : [];
    if (ending?.kind === "not-fixed") return down && recent(ending.at) && ![TURNED_OFF, RUNS_AGAIN, CLEARED].includes(ending.why) ? [pushFor("plugin-down", { id, label: "plugin" })] : [];
    return livePushes(s, nowMs());
  }
  async function pushesDue(down: boolean): Promise<Push[]> {
    if (cfg.tell !== "push") return [];
    const told = await readTold(d.ownData);
    return [...everyRepair().flatMap((s) => due(s, down)), ...(refusal === null ? [] : [refusal])].filter((p) => told[p.key] === undefined);
  }
  async function tell(down: boolean): Promise<void> {
    for (const p of await pushesDue(down)) {
      // Told only when it reached something; else the next run tries again.
      if ((await bb(["push-notifications", "send", "--title", p.title, "--body", p.body])).code !== 0) continue;
      await inOrder(async () => writeTold(d.ownData, { ...(await readTold(d.ownData)), [p.key]: iso() }));
      say(`Told: ${p.title}.`);
    }
  }
  const threadDone = (s: RepairState) => isOwn(s) && unclosed(s) && (s.merged !== null || s.step === "not-fixed" || s.step === "stuck");
  const copyDue = (s: RepairState) => isOwn(s) && s.copyRemoved === undefined && !unclosed(s) && main.cleanDue(s);
  async function cleanUp(s: RepairState): Promise<void> {
    const repo = await repoFolder();
    // A start that failed early made no copy, and no branch.
    if ((await shaOf(repo, s.branch)) !== null) await main.keepChange(s, repo);
    if ((await removeWorktree(gate, repo, s.worktree, s.branch)) === null) await change(s.id, [{ kind: "copy-removed" }]);
  }

  async function note(patch: Partial<WatchdogState>): Promise<void> {
    const next = { ...notes, ...patch };
    if (JSON.stringify(next) === JSON.stringify(notes)) return;
    await inOrder(async () => {
      alive();
      await writeWatchdog(d.ownData, next);
    });
    notes = next;
  }

  /** Turned off, this is all it still does for the server: a fix that was being loaded or taken off is not left there. */
  const midway = (s: RepairState) => !isOwn(s) && (s.step === "reloading" || s.step === "taking-back");
  /** Something of an ended repair is still to be done, or to be told. */
  const leftOver = async () => everyRepair().some((s) => threadDone(s) || copyDue(s)) || (await pushesDue(false)).length > 0;

  // ---- One run ----
  async function repairs(state: "running" | "down"): Promise<void> {
    if (state === "down") {
      const sure = notes.downSince !== null && since(notes.downSince) >= RELOAD_STALE_MS;
      if (notes.downSince === null) await note({ downSince: iso() });
      for (const s of everyRepair()) if (!isOwn(s) && !ended(s, nowMs()) && (cfg.on || midway(s))) await takeOver(s, sure);
      if (own() === undefined && sure && cfg.on && notes.downSince !== null) return start(notes.downSince);
    } else await note({ downSince: null });
    const id = own()?.id;
    for (let i = 0; id !== undefined && i < STEPS_MAX; i++) {
      const s = await readRepair(d.ownData, id);
      if (s === null || ended(s, nowMs()) || !(await step(s))) return;
    }
  }

  async function underLock(state: "running" | "down"): Promise<void> {
    // Copies and temp folders of a run that was cut off: nobody else has this lock, so nobody is in them.
    if (existsSync(tmp)) {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      await git(await repoFolder(), ["worktree", "prune"]);
    }
    try {
      await repairs(state);
    } catch (cause) {
      if (!(cause instanceof NotNow)) throw cause;
    }
    alive();
    for (const s of everyRepair().filter(threadDone)) await closeThread(s);
    await tell(state === "down");
    for (const s of everyRepair().filter(copyDue)) await cleanUp(s);
    await note({ active: own()?.id ?? null });
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }

  async function once(): Promise<void> {
    const read = await readWatchdogConfig(d.ownData);
    if (read === null) return;
    // The plugin wrote it when it last ran. settings.md itself can only turn it off since then.
    cfg = { ...read, on: read.on && (await readRepairOn(read.settings)) !== false };
    notes = await readWatchdog(d.ownData);
    if (!cfg.on && own() === undefined && !everyRepair().some(midway) && !(await leftOver())) return;
    const p = await look();
    if (p === null) return;
    const left = notes.downSince !== null || own() !== undefined || (await leftOver());
    if (p.state !== "down" && !left) return;
    // Another run, or the server, is at work.
    if (!driving.enter()) return;
    try {
      if (p.state === "off" || p.state === "starting") await note({ downSince: null });
      else await underLock(p.state);
    } finally {
      driving.leave();
    }
  }

  const stop = () => {
    stopped = true;
    store.close();
    d.kill();
  };
  return {
    stop,
    go: async () => {
      const timer = setTimeout(stop, d.limitMs ?? WATCH_LIMIT_MS);
      try {
        await once();
      } catch (cause) {
        if (!stopped) throw cause;
        say("The time for this run is up; the next one goes on from here.");
      } finally {
        clearTimeout(timer);
      }
      return said.join(" ").replace(/\s+/g, " ");
    },
  };
}
