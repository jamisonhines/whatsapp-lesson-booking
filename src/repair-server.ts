// The repair, driven from the plugin's server: what starts one, its locked-down thread, the thread's own commands
// (look, try, result, test, ready, give-up), the checks, the trials on a Mac with the old sender always put back,
// which Macs are held meanwhile, and what Notices and the phone are told. Everything it knows is in
// repairs/<id>.json, written before each step, so a restart picks up where it was. It never presses Send: every send
// it starts is a dry trial. Going live is src/repair-live.ts.
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { bbVersion } from "./bb-version";
import type { Booking } from "./booking";
import { macByName } from "./chat";
import { turnState } from "./dispatch";
import { classifyRefusal, classifyRow, failWords, IDLE_NEED_SECONDS, interruptWords, notReady, whenWords, type HealthLine, type HealthRun, type HealthState, type MacHealth, type RunEnd, type RunWhy, type Versions } from "./health";
import type { MacCheck } from "./pick-mac";
import {
  CLEARED,
  ended,
  failureKey,
  IDLE_FINISH_MS,
  livePushes,
  localDate,
  MAX_STRIKES,
  MAX_TESTS,
  lateRestores,
  lateMac,
  lateTrial,
  macNotFree,
  MAX_TRIALS,
  newRepair,
  newRepairId,
  newRunId,
  overLimits,
  bookingAction,
  personAction,
  REPAIR_NEEDS_NUMBER,
  privateWords,
  pushFor,
  refusedBy,
  repairBrief,
  repairLines,
  RUNS_AGAIN,
  sendDue,
  sortFailure,
  startWhy,
  statusLines,
  STEP_NAMES,
  TRIAL_WAIT_MS,
  trialFresh,
  trialsUsed,
  trialRunningWords,
  updatingWords,
  WATCHDOG_LEFT_MS,
  waitingAction,
  type CheckFail,
  type Failure,
  type Push,
  type RepairEvent,
  type RepairState,
  type TestRun,
  type Trial,
} from "./repair";
import { appendLog, listRepairs, readLocalInstall, readPrivateWords, readRecord, readRepair, readSeen, readTerminals, readTold, readWatchdogConfig, repairsNow, writeLocalInstall, writePrivateWords, writeRepair, writeSeen, writeTerminals, writeTold, writeWatchdogConfig, type OpenTerminal, type Refused, type Seen } from "./repair-file";
import { guardPath, makeRepairFolder, REPAIR_TESTS, repairLockdownProblem } from "./repair-folder.ts";
import { addWorktree, LOG_FORMAT, readLog, runChecks, takenBack, testCommit, textProblem, type CheckResult } from "./repair-gate.ts";
import { cleanThere, GRANTS_DROPPED, homeThere, installHere, installThere, NO_OLD_TREE, packSender, restoreHere, restoreThere, type InstallDeps } from "./repair-install.ts";
import { goingLive, heldLive, toRestore, type SenderWork } from "./repair-live";
import { fileLock, lockPath } from "./repair-lock.ts";
import { checksCache, failOf, NO_ANSWER, NO_MAIN, NO_SCAN, NO_SERVER_HOST, NOT_MUTED, NOT_THE_FOLDER, repairStore, repoGit, RESTARTED, TURNED_OFF } from "./repair-main.ts";
import type { RepairRunners } from "./repair-runners";
import type { RepairEvidence, SendResult, TestSwitches } from "./send-contract";
import { TEST_BOOKING_MISSING } from "./send-words";
import type { SendRow } from "./sends";
import type { RepairSettings } from "./settings";
import type { ThreadApi, ThreadEnds } from "./threads";

export const REPAIR_TICK_MS = 60_000;
export type Hold = "trial" | "updating";
export type RepairMac = { hostId: string; mac: string; label: string };
export type RepairConfig = { repair: RepairSettings; problems: string[]; present: boolean; healthOn: boolean; booking: string | null; timeZone: string; room: string; macs: RepairMac[] };
export type RepairServerDeps = {
  ownData: string;
  home: string;
  now: () => Date;
  log: (m: string) => void;
  changed: () => void;
  /** Throws while settings.md can't be read: nothing new starts that minute. */
  config: () => Promise<RepairConfig>;
  plugin: { settings: () => Promise<{ repairProject: string; repairModel: string; dispatchProject: string; dispatchModel: string; claudePath: string }> };
  sdk: {
    primaryHostId: () => Promise<string | null>;
    /** The folder bb loads this plugin from, or null when it is not a folder. */
    source: () => Promise<string | null>;
    /** A call to bb's push-notifications plugin. */
    rpc: (method: string, input: Record<string, string>) => Promise<unknown>;
    threads: Pick<ThreadApi, "spawn" | "tell" | "events" | "info" | "archive"> & ThreadEnds;
  };
  health: {
    read: () => Promise<HealthState>;
    /** A proving run (src/repair-live.ts). */
    start: (target: RepairMac, why: RunWhy, versions: Versions) => Promise<{ row: SendRow | null; error: string | null }>;
    markDue: (hostId: string) => Promise<void>;
    versions: (checks: MacCheck[]) => Promise<Record<string, Versions>>;
  };
  macs: {
    checks: () => Promise<MacCheck[]>;
    /** What a send or a group make is at, on that Mac or on any, one still being started included; null when nothing is. */
    busy: (hostId?: string) => Promise<string | null>;
    healthBusy: (hostId?: string) => boolean;
  };
  send: {
    startTrial: (bookingId: string, hostId: string, repairId: string, test: TestSwitches | undefined) => Promise<SendRow>;
    /** The send rows of one repair's trials. */
    trialRows: (repairId: string) => Promise<SendRow[]>;
    readRow: (id: string) => Promise<SendRow | null>;
    /** A result with its measure block. */
    result: (hostId: string, sendId: string) => Promise<SendResult>;
  };
  host: { look: (hostId: string, sendIds: string[]) => Promise<RepairEvidence> };
  bookings: () => Promise<Booking[]>;
  runners: RepairRunners;
};
export type CliOut = { exitCode: number; stdout?: string; stderr?: string };

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const FOLLOW_POLL_MS = 1_000;
/** A trial's send is given up on after this long, as a check's is. */
const FOLLOW_MS = 10 * 60_000;
/** bb may not know a terminal yet that was asked for just before a restart. */
const MISSING_AFTER_MS = 60_000;
/** Longer than any command the installer runs: one still going then is stopped. */
const TERMINAL_MAX_MS = 15 * 60_000;
const LOOK_RUNS = 4;
const TEST_FILE = /^(test|src)\/[A-Za-z0-9_./-]+$/;

const TRIAL_FLAGS: Record<string, keyof TestSwitches> = { "--no-search": "no_search", "--no-scroll": "no_scroll", "--close-window": "close_window", "--hard-recovery": "hard_recovery" };
const PRESSED = "the fix tried to press Send in a test run";
const NOT_ALLOWED = "the fix used an action that a test run may not use";
const ONLY_THREAD = "Only the repair's own thread can do that.";
const OFF = "Repair is off in settings.md.";
const FINISH = "Finish with bb lessons repair ready '...' or bb lessons repair give-up '...'.";
const NOT_COMMITTED = "Commit your change first: git status shows changes not committed.";
const STILL_RUNNING = "a command is still running there";
const NO_SERVER_MAC = "bb's server Mac is not known";
const ANOTHER_RUN = "another test run";
const WATCHDOG_AT_WORK = "The watchdog is repairing the plugin. Try again in a few minutes.";
const NOT_READ = "settings.md could not be read";
/** How long the last settings.md that could be read stands. */
const SETTINGS_STAND_MS = 30 * 60_000;
/** Endings that no push tells: all three come from a person's own hand or from settings.md. */
const UNTOLD = [CLEARED, TURNED_OFF, NOT_READ];
/** The AI is at work, or about to be: from `merging` on the plugin itself goes on. */
const atWork = (s: RepairState) => ["starting", "working", "checking"].includes(s.step);

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const codeOf = (cause: unknown) => (typeof cause === "object" && cause !== null ? (cause as { code?: unknown }).code : undefined);
const noPushPlugin = (cause: unknown) => codeOf(cause) === "plugin_not_found" || codeOf(cause) === "plugin_not_running";
const sha7 = (sha: string) => sha.slice(0, 7);
/** A reason inside a sentence. */
const noStop = (reason: string) => reason.replace(/\.+$/, "");
const failed = (text: string): CliOut => ({ exitCode: 1, stderr: text });
const said = (text: string): CliOut => ({ exitCode: 0, stdout: text });
/** On the Mac, from the install until the old sender is back. */
const onMac = (t: Trial) => t.state === "installing" || t.state === "running" || t.state === "restoring";
/** The sender's dry fence refused a Send press in this trial, or something else a test run may not do (BI3). */
const pressed = (e: RunEnd | null) => e !== null && (e.step === "dry_fence" || e.code === "press_refused" || e.code === "act_refused");
const pressedWhy = (e: RunEnd | null) => (e?.code === "act_refused" ? NOT_ALLOWED : PRESSED);

/** A command as a full path, when this server finds it on its PATH: the watchdog's own PATH is shorter. */
function fullPath(command: string): string {
  if (command === "" || command.includes("/")) return command;
  const found = (process.env.PATH ?? "").split(":").filter((dir) => dir.startsWith("/")).map((dir) => join(dir, command)).find((path) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  return found ?? command;
}

class Stopped extends Error {}
/** The start failed after its thread was there. */
class ThreadLeft extends Error {
  threadId: string;
  constructor(message: string, threadId: string) {
    super(message);
    this.threadId = threadId;
  }
}

export function repairServer(d: RepairServerDeps) {
  let stopped = false;
  const alive = () => {
    if (stopped) throw new Stopped("the plugin is stopping");
  };
  const nowMs = () => d.now().getTime();
  const iso = () => d.now().toISOString();

  // ---- settings.md: one that can't be read is not "off", so the last one read stands for a while ----
  let lastCfg: RepairConfig | null = null;
  let readAt = d.now().getTime();
  const tooOld = () => nowMs() - readAt >= SETTINGS_STAND_MS;
  async function freshConfig(): Promise<RepairConfig> {
    const cfg = await d.config();
    [lastCfg, readAt] = [cfg, nowMs()];
    return cfg;
  }
  /** For what is under way already; nothing new starts from an old reading. */
  async function config(): Promise<RepairConfig> {
    try {
      return await freshConfig();
    } catch (cause) {
      if (lastCfg === null || tooOld()) throw cause;
      return lastCfg;
    }
  }

  // ---- State: every change to a file in repairs/ is made one at a time, from the file as it is then ----
  const { inOrder, change, nextSeq, close } = repairStore({ ownData: d.ownData, now: d.now, alive, changed: d.changed });
  /** Main, its build, the plugin's reload and a new repair are one program's at a time: this server's, or the watchdog's,
   * which may still be at work when the plugin runs again. False when it is: nothing was done, and the next minute comes. */
  const drive = fileLock(lockPath(d.ownData, "drive"));
  async function driving(work: () => Promise<void>): Promise<boolean> {
    if (stopped || !drive.enter()) return false;
    try {
      await work();
    } finally {
      drive.leave();
    }
    return true;
  }
  const moveTrial = (id: string, trial: string, patch: Partial<Trial>) => change(id, [{ kind: "trial-moved", id: trial, patch }]);
  const seenUpdate = (fn: (s: Seen) => Seen) => inOrder(async () => writeSeen(d.ownData, fn(await readSeen(d.ownData))));
  const markSeen = (m: MacHealth) => (m.failed === null ? Promise.resolve() : seenUpdate((s) => ({ ...s, seen: { ...s.seen, [m.hostId]: m.failed!.at } })));

  const ours = async () => (await listRepairs(d.ownData, d.now())).filter((s) => s.kind === "plugin");
  const active = async () => (await ours()).filter((s) => !ended(s, nowMs()));

  // ---- Git (src/repair-main.ts) ----
  const { git, shaOf, senderChanged } = repoGit(d.runners.gate);
  /** The copy's head when everything in it is committed (F8: the server's own .claude/ aside), else null. */
  async function cleanHead(worktree: string): Promise<string | null> {
    const status = await git(worktree, ["status", "--porcelain", "--", ".", ":(exclude).claude"]);
    return status.code === 0 && status.stdout.trim() === "" ? shaOf(worktree, "HEAD") : null;
  }
  /** A planted rehearsal fault is on main with no repair's fix after it (F24). */
  async function planted(repo: string): Promise<boolean> {
    let r = await git(repo, ["log", "origin/main..main", LOG_FORMAT]);
    // No origin/main: main's newest commits.
    if (r.code !== 0) r = await git(repo, ["log", "-n", "200", LOG_FORMAT, "main"]);
    // A commit that was taken back later is not on main any more: neither a fix (R14) nor the fault.
    const newest = readLog(r.stdout).find((l) => l.by === null && (l.subject.startsWith("rehearsal: plant") || l.subject.startsWith("fix(repair ")));
    return newest?.subject.startsWith("rehearsal: plant") === true;
  }
  let plantedAt = -Infinity;
  let plantedNow = false;
  /** The same for Notices, which the page asks for again and again: read once a minute. */
  async function plantedLately(repo: string): Promise<boolean> {
    if (nowMs() - plantedAt >= REPAIR_TICK_MS) [plantedNow, plantedAt] = [await planted(repo), nowMs()];
    return plantedNow;
  }
  async function repoFolder(): Promise<string> {
    const repo = (await config().catch(() => null))?.repair.repo ?? (await d.sdk.source());
    if (repo === null) throw new Error("the plugin's folder is not known");
    return repo;
  }

  // ---- Private words (F16) ----
  let wordsAt = 0;
  /** From the bookings as they are now, saved for the watchdog; the saved ones when no booking can be read. */
  async function wordsNow(): Promise<{ words: string[]; digits: string[] } | null> {
    try {
      const w = privateWords(await d.bookings());
      await inOrder(() => writePrivateWords(d.ownData, w));
      wordsAt = nowMs();
      return w;
    } catch (cause) {
      d.log(`Repair: the private words could not be made: ${errorText(cause)}`);
      return readPrivateWords(d.ownData);
    }
  }
  /** Free text from a result or a refusal, dropped when it could name a client. */
  async function safeText(text: string | null): Promise<string | null> {
    return text !== null && (await namesNobody())(text) ? text : null;
  }
  /** Whether a text names no client, by the words as they are now. */
  async function namesNobody(): Promise<(text: string) => boolean> {
    const w = await wordsNow();
    return (text) => w !== null && textProblem({ added: [], messages: [text], readyText: null, ...w, placeholders: new Set() }) === null;
  }

  /** A Mac's result as the thread may read it: its free text only when it names nobody (I5), and its measure the same,
   * leaf by leaf (BM1). */
  async function safeResult<T extends { fail?: { detail: string | null }; measure?: Record<string, unknown> }>(r: T): Promise<T> {
    if (r.fail === undefined && r.measure === undefined) return r;
    const ok = await namesNobody();
    const leaves = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(leaves);
      if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (ok(k) ? [[k, leaves(x)]] : [])));
      return (typeof v === "string" || typeof v === "number") && !ok(String(v)) ? null : v;
    };
    return {
      ...r,
      ...(r.fail && { fail: { ...r.fail, detail: r.fail.detail !== null && ok(r.fail.detail) ? r.fail.detail : null } }),
      ...(r.measure && { measure: leaves(r.measure) as Record<string, unknown> }),
    };
  }

  // ---- Commands on other Macs: each is on disk before it starts, until it is proved ended ----
  const dropTerminal = (id: string) => inOrder(async () => writeTerminals(d.ownData, (await readTerminals(d.ownData)).filter((x) => x.id !== id)));
  async function terminalEnded(t: OpenTerminal): Promise<boolean> {
    const { state } = await d.runners.terminals.show(t.id);
    const age = nowMs() - Date.parse(t.at);
    if (state === "ended" || (state === "missing" && age >= MISSING_AFTER_MS)) {
      await dropTerminal(t.id);
      return true;
    }
    if (state === "running" && age >= TERMINAL_MAX_MS) await d.runners.terminals.stop(t.id);
    return false;
  }
  async function terminalsEnded(hostId: string): Promise<boolean> {
    let all = true;
    for (const t of (await readTerminals(d.ownData)).filter((x) => x.hostId === hostId)) if (!(await terminalEnded(t))) all = false;
    return all;
  }

  /** This server's own install.py is at work on this Mac: it is not one to end. */
  let installingHere = false;
  async function onThisMac(work: () => Promise<string | null>): Promise<string | null> {
    installingHere = true;
    try {
      return await work();
    } finally {
      installingHere = false;
      await hereEnded();
    }
  }
  /** An install.py on this Mac, from a server that was stopped hard: ended now, or proved over (I1). */
  async function hereEnded(): Promise<boolean> {
    if (installingHere) return false;
    const group = await readLocalInstall(d.ownData);
    if (group === null) return true;
    if (!(await d.runners.local.ended(group))) return false;
    await inOrder(() => writeLocalInstall(d.ownData, null));
    return true;
  }
  /** Whether a command of ours may still be running on any Mac now. A record on another Mac that is older than any of
   * them runs is not waited for here: that Mac is away (R5), and it stays on record for the next work there. */
  async function commandsRun(): Promise<boolean> {
    if (!(await hereEnded())) return true;
    for (const t of await readTerminals(d.ownData)) if (nowMs() - Date.parse(t.at) < TERMINAL_MAX_MS && !(await terminalEnded(t))) return true;
    return false;
  }
  /** Nothing an earlier install or restore started may still be running there: it could undo the next one. */
  async function macEnded(hostId: string): Promise<boolean> {
    return hostId === (await d.sdk.primaryHostId()) ? hereEnded() : terminalsEnded(hostId);
  }

  /** The installer's runners for now, or null while bb does not say which Mac is the server's. */
  async function installDeps(): Promise<InstallDeps | null> {
    const serverHost = await d.sdk.primaryHostId();
    if (serverHost === null) return null;
    const { install } = d.runners;
    return {
      ...install,
      serverHost,
      started: async (pid) => {
        alive();
        const group = await d.runners.local.of(pid);
        await inOrder(() => writeLocalInstall(d.ownData, { ...group, at: iso() }));
      },
      terminal: async (hostId, command, o) => {
        alive();
        await inOrder(async () => writeTerminals(d.ownData, [...(await readTerminals(d.ownData)), { hostId, id: o.id, at: iso() }]));
        const answer = await install.terminal(hostId, command, o).catch(() => null);
        alive();
        // bb answered and knows no such terminal: it never started, and never will. Kept, the record would hold up a
        // reload each minute that a Mac is away and tried again (S1). With no answer it may still start.
        if (answer !== null && (answer.exitCode !== null || (await d.runners.terminals.show(o.id)).state === "missing")) await dropTerminal(o.id);
        else await terminalsEnded(hostId);
        return answer ?? { exitCode: null, output: "" };
      },
    };
  }

  // ---- Telling ----
  const pushLogged = new Set<string>();
  async function push(p: Push, tell: "push" | "notices"): Promise<void> {
    if (tell !== "push" || (await readTold(d.ownData))[p.key] !== undefined) return;
    const problem = (why: string) => {
      if (pushLogged.has(p.key)) return;
      pushLogged.add(p.key);
      d.log(`Repair: a notification was not sent (${p.key}): ${why}`);
    };
    let channels: unknown;
    try {
      channels = ((await d.sdk.rpc("notifications.send", { title: p.title, body: p.body })) as { channels?: unknown } | null)?.channels;
    } catch (cause) {
      return problem(errorText(cause));
    }
    // Told only when it reached something; else it is tried again next minute.
    if (!Array.isArray(channels) || channels.length === 0) return problem("no channel is on");
    await inOrder(async () => writeTold(d.ownData, { ...(await readTold(d.ownData)), [p.key]: iso() }));
  }
  /** False when it did not get through. */
  async function tellThread(s: RepairState, text: string): Promise<boolean> {
    if (s.threadId === null) return false;
    try {
      await d.sdk.threads.tell(s.threadId, text);
      return true;
    } catch (cause) {
      d.log(`Repair ${s.id}: its thread could not be told: ${errorText(cause)}`);
      return false;
    }
  }

  /** What only a person can do now, from the daily check's record. */
  function personNow(health: HealthState): { hostId: string; label: string; action: string; since: string; check?: boolean }[] {
    return Object.values(health.macs).flatMap((m) => {
      const { hostId, label } = m;
      const action = m.failed === null ? null : personAction(m.failed.code, m.failed.detail);
      if (action !== null) return [{ hostId, label, action, since: m.failed!.at, check: m.failed!.code === "refused" && bookingAction(m.failed!.detail ?? "") !== null }];
      const waiting = m.notChecked === null ? null : waitingAction(m.notChecked.why, m.notChecked.days);
      return waiting === null ? [] : [{ hostId, label, action: waiting, since: m.notChecked!.lastDay }];
    });
  }
  const personKey = (hostId: string) => `person:${hostId}:`;

  /** A pass on a Mac settles what was told or refused about it before. */
  async function forget(health: HealthState): Promise<void> {
    const passed = (hostId: string, at: string) => Date.parse(health.macs[hostId]?.passAt ?? "") > Date.parse(at);
    await inOrder(async () => {
      const told = await readTold(d.ownData);
      const kept = Object.entries(told).filter(([key, at]) => !Object.keys(health.macs).some((h) => key.startsWith(personKey(h)) && passed(h, at)));
      if (kept.length < Object.keys(told).length) await writeTold(d.ownData, Object.fromEntries(kept));
      const seen = await readSeen(d.ownData);
      const refused = seen.refused.filter((r) => !passed(r.hostId, r.at));
      if (refused.length < seen.refused.length) await writeSeen(d.ownData, { ...seen, refused });
    });
  }

  /** Every push that is due now; told.json keeps each to once. */
  async function pushes(cfg: RepairConfig): Promise<void> {
    const { tell } = cfg.repair;
    const recent = (at: string) => nowMs() - Date.parse(at) < DAY_MS;
    const all = await listRepairs(d.ownData, d.now());
    if (cfg.repair.on && cfg.healthOn) {
      const health = await d.health.read();
      await forget(health);
      for (const p of personNow(health)) await push(pushFor("person", p), tell);
      for (const r of (await readSeen(d.ownData)).refused.filter((x) => recent(x.at))) {
        const F = failWords(r.failure.step, r.failure.code, r.failure.detail);
        if (r.reason === "taken-back") {
          const back = all.filter((s) => s.ending?.kind === "taken-back" && failureKey(s.failure.hostId, s.failure.code, s.failure.step) === r.key).at(-1);
          if (back !== undefined) await push(pushFor("taken-back", { id: back.id, label: r.label }), tell);
        } else await push(pushFor(r.reason, { key: r.key, day: localDate(r.at, cfg.timeZone), label: r.label, F }), tell);
      }
    }
    for (const s of all.filter((x) => x.kind === "plugin")) {
      const { id, failure: f, ending } = s;
      if (ending?.kind === "not-fixed" && !UNTOLD.includes(ending.why) && recent(ending.at)) await push(pushFor("not-fixed", { id, label: f.label, F: failWords(f.step, f.code, f.detail) }), tell);
      for (const p of livePushes(s, nowMs())) await push(p, tell);
      for (const t of s.trials) {
        if (lateTrial(t, nowMs())) await push(pushFor("restore", { id, hostId: t.hostId, label: t.label }), tell);
      }
    }
  }

  // ---- Starting ----
  let starts: Promise<unknown> = Promise.resolve();
  /** One start at a time, so two never both find that nothing runs. */
  function startInTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = starts.then(work, work);
    starts = next.catch(() => undefined);
    return next;
  }
  /** Repairs this server is starting now; one still `starting` and not here was cut off by a restart. */
  const startingIds = new Set<string>();

  async function failureOf(run: HealthRun, m: { hostId: string; mac: string; label: string }): Promise<Failure> {
    return { hostId: m.hostId, mac: m.mac, label: m.label, code: run.code, step: run.step, detail: await safeText(run.detail), at: run.at, versions: run.versions };
  }

  /** What has to be right before anything is made, or why no repair can start. */
  async function ground(cfg: RepairConfig): Promise<{ why: string } | { why: null; repo: string; base: string }> {
    const { repo } = cfg.repair;
    if (repo === null || repo !== (await d.sdk.source())) return { why: NOT_THE_FOLDER };
    if ((await d.sdk.primaryHostId()) === null) return { why: NO_SERVER_HOST };
    const base = await shaOf(repo, "main");
    return base === null ? { why: NO_MAIN } : { why: null, repo, base };
  }

  const versionWords = (from: Versions, to: Versions) =>
    ([["WhatsApp", "whatsapp"], ["macOS", "macos"], ["bb", "bb"]] as const).flatMap(([name, k]) => (from[k] !== null && to[k] !== null && from[k] !== to[k] ? [`${name} ${from[k]} to ${to[k]}`] : []));

  async function startThread(cfg: RepairConfig, s: RepairState, repo: string, health: HealthState): Promise<string> {
    if ((await wordsNow()) === null) throw new Error("The private words could not be made, so no thread was started.");
    const problem = await addWorktree(d.runners.gate, repo, s.worktree, s.branch);
    if (problem !== null) throw new Error(problem);
    await makeRepairFolder({ repo, worktree: s.worktree, ownData: d.ownData, id: s.id, kind: "plugin" });
    const lockdown = repairLockdownProblem({ worktree: s.worktree, guard: guardPath(d.ownData, s.id), sandbox: false });
    if (lockdown !== null) throw new Error(lockdown);
    const pass = health.runs.filter((r) => r.hostId === s.failure.hostId && r.outcome === "pass").at(-1);
    const prompt = repairBrief({
      s,
      lastPass: pass === undefined ? null : `${whenWords(pass.at, d.now(), cfg.timeZone)}, WhatsApp ${pass.versions.whatsapp ?? "?"}`,
      since: pass === undefined ? [] : versionWords(pass.versions, s.failure.versions),
      tests: REPAIR_TESTS,
      testSh: null,
      localNotes: existsSync(join(s.worktree, "CLAUDE.local.md")),
    });
    await appendLog(d.ownData, s.id, `# Repair ${s.id}\n\n${prompt}\n`);
    const p = await d.plugin.settings();
    const title = `Lessons repair ${s.failure.label} ${localDate(iso(), cfg.timeZone)}`;
    alive();
    const threadId = await d.sdk.threads.spawn({ title, model: p.repairModel.trim() || p.dispatchModel, workspace: s.worktree, prompt });
    try {
      // First thing after the start: nothing this thread does may ring a phone.
      await d.sdk.rpc("threadNotifications.set", { threadId, level: "muted" }).catch((cause) => {
        // With no push plugin nothing can ring.
        if (!noPushPlugin(cause)) throw new Error(NOT_MUTED);
      });
      const next = await change(s.id, [{ kind: "spawned", threadId }]);
      // Turned off while it was starting.
      if (next.threadId !== threadId) throw new Error(next.ending?.why ?? RESTARTED);
    } catch (cause) {
      throw cause instanceof Stopped ? cause : new ThreadLeft(errorText(cause), threadId);
    }
    return threadId;
  }

  /** Makes the repair: its state first, then the failure marked seen, then the copy, the lock-down and the thread. */
  async function startRepair(cfg: RepairConfig, failure: Failure, a: { rehearsal: boolean; byHand: boolean }): Promise<{ id: string; threadId: string } | { error: string }> {
    const found = await ground(cfg);
    if (found.why !== null && a.byHand) return { error: found.why };
    const health = await d.health.read();
    const id = newRepairId();
    const lastRun = (hostId: string) => health.runs.filter((r) => r.hostId === hostId && r.outcome !== "interrupted").at(-1);
    const own = health.runs.filter((r) => r.hostId === failure.hostId);
    const lastPass = own.map((r) => r.outcome).lastIndexOf("pass");
    const s = newRepair({
      id,
      brokenSince: own.slice(lastPass + 1).find((r) => r.outcome === "failed")?.at,
      kind: "plugin",
      rehearsal: a.rehearsal,
      failure,
      worktree: join(d.home, "Copies", basename(cfg.repair.repo ?? "plugin"), `repair-${id}`),
      branch: `repair/${id}`,
      base: found.why === null ? found.base : "",
      macs: cfg.macs.map((m) => ({ hostId: m.hostId, label: m.label, passedBefore: lastRun(m.hostId)?.outcome === "pass" })),
      now: d.now(),
    });
    startingIds.add(id);
    try {
      await inOrder(() => writeRepair(d.ownData, s));
      const m = health.macs[failure.hostId];
      if (m !== undefined) await markSeen(m);
      try {
        if (found.why !== null) throw new Error(found.why);
        return { id, threadId: await startThread(cfg, s, found.repo, health) };
      } catch (cause) {
        if (cause instanceof Stopped) throw cause;
        const why = errorText(cause);
        d.log(`Repair ${id} did not start: ${why}`);
        const left = cause instanceof ThreadLeft ? cause.threadId : undefined;
        const next = await change(id, [{ kind: "start-failed", why, ...(left === undefined ? {} : { threadId: left }) }]);
        if (left !== undefined && next.threadId !== left) await endThread(left).catch((e) => d.log(`Repair ${id}: its thread could not be ended: ${errorText(e)}`));
        threadLane();
        return { error: why };
      }
    } finally {
      startingIds.delete(id);
      d.changed();
    }
  }

  /** Looks at each Mac the daily check marked failed since it was last handled. */
  async function look(cfg: RepairConfig): Promise<void> {
    if (!cfg.repair.on || !cfg.healthOn) return;
    for (const m of Object.values((await d.health.read()).macs)) {
      const run = m.failed;
      if (run === null || !cfg.macs.some((x) => x.hostId === m.hostId)) continue;
      const at = (await readSeen(d.ownData)).seen[m.hostId];
      if (at !== undefined && Date.parse(run.at) <= Date.parse(at)) continue;
      // A person's job is told by pushes, from the record itself.
      if (sortFailure(run) !== "repairable") {
        await markSeen(m);
        continue;
      }
      await startInTurn(() => driving(() => handle(cfg, m, run)));
    }
  }

  async function handle(cfg: RepairConfig, m: MacHealth, run: HealthRun): Promise<void> {
    const key = failureKey(m.hostId, run.code, run.step);
    const all = await listRepairs(d.ownData, d.now());
    const now = all.find((s) => s.kind === "plugin" && !ended(s, nowMs()));
    if (now !== undefined && ["starting", "working", "checking"].includes(now.step)) {
      // The failure it is working on, seen again by a later check.
      if ([now.failure, ...now.also].some((f) => failureKey(f.hostId, f.code, f.step) === key)) return markSeen(m);
      if (now.failure.code === run.code && now.failure.step === run.step) {
        const failure = await failureOf(run, m);
        const next = await change(now.id, [{ kind: "also", failure }]);
        // Taken only while the AI works; else it is looked at again next minute.
        if (next.also.some((f) => f.hostId === m.hostId)) await markSeen(m);
        return;
      }
    }
    const why = startWhy(all, key, d.now(), cfg.repair.perDay, cfg.timeZone);
    if (why !== null) {
      const reason = refusedBy(why);
      // One is running, or one stopped halfway: this failure waits, and is looked at again.
      if (reason === null) return;
      const refused: Refused = { hostId: m.hostId, label: m.label, key, reason, failure: await failureOf(run, m), at: iso() };
      return seenUpdate((s) => ({ seen: { ...s.seen, [m.hostId]: run.at }, refused: [...s.refused.filter((r) => r.hostId !== m.hostId || r.key !== key), refused] }));
    }
    if (cfg.repair.repo !== null && (await planted(cfg.repair.repo))) return;
    await startRepair(cfg, await failureOf(run, m), { rehearsal: false, byHand: false });
  }

  // ---- The checks (the gate lane) ----
  /** The failure in the plugin's own words, from its code and step only. */
  function failureForReview(f: Failure): string {
    const plain = (v: string | null) => (v === null ? null : /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : "other");
    const [code, step] = [plain(f.code), plain(f.step)];
    return `The test run on the ${f.label} failed: ${failWords(step, code, null)} (code ${code ?? "none"}, step ${step ?? "none"}).`;
  }

  /** The gate, with the folder no sandboxed test may read. */
  const gateFor = (cfg: RepairConfig) => ({ ...d.runners.gate, lessons: cfg.room || null });

  async function check(s: RepairState, head: string, readyText: string | null): Promise<CheckResult> {
    const cfg = await config();
    const words = await wordsNow();
    if (words === null) return { ok: false, check: 3, reason: NO_SCAN };
    const repo = await repoFolder();
    // The nonce is new for each run, and only the review sees it.
    return runChecks(gateFor(cfg), { repo, worktree: s.worktree, base: s.base, head, kind: "plugin", failure: failureForReview(s.failure), readyText, scan: cfg.repair.scan, ...words, cacheDir: checksCache(d.ownData), nonce: randomUUID(), bb: await bbVersion() });
  }

  const oneMoreGo = (s: RepairState, fail: CheckFail) => `The checks failed for ${sha7(s.ready?.commit ?? "")}: check ${fail.check}: ${noStop(fail.reason)}. You have one more go: fix it and say ready again.`;
  /** The strike, and in the same write what the thread is told last when it is the one that ends the repair. */
  const struck = (s: RepairState, fail: CheckFail): RepairEvent[] => [
    { kind: "strike", fail },
    ...(s.strikes + 1 >= MAX_STRIKES ? [{ kind: "last-word", text: `The checks failed again: ${noStop(fail.reason)}. The repair ends here as not fixed.` } as const] : []),
  ];

  async function checkTrial(s: RepairState, t: Trial): Promise<void> {
    const r = await check(s, t.commit, null);
    let fail: CheckFail | null = null;
    const next = await change(s.id, (x) => {
      // Ended meanwhile (given up, or over its time): nothing goes on.
      if (x.step !== "working" || x.trials.find((y) => y.id === t.id)?.state !== "checking") return [];
      // From here on the commit is the one the checks passed on.
      if (r.ok) return [{ kind: "reviewed", commit: r.head }, { kind: "trial-moved", id: t.id, patch: { commit: r.head, state: "waiting", waitSince: iso() } }];
      fail = failOf(r);
      return [{ kind: "trial-moved", id: t.id, patch: { state: "done", check: { check: r.check, reason: r.reason }, endedAt: iso() } }, ...struck(x, fail)];
    });
    if (next.step !== "working" || fail !== null) threadLane();
  }

  async function checkReady(s: RepairState): Promise<void> {
    const ready = s.ready;
    if (ready === null) return;
    const r = await check(s, ready.commit, ready.text);
    let fail: CheckFail | null = null;
    const next = await change(s.id, (x) => {
      if (x.step !== "checking" || x.ready?.commit !== ready.commit) return [];
      if (!r.ok) fail = failOf(r);
      // A plugin-only change has no trial: its proving run after going live is one, with the take-back.
      else if (r.sender && !trialFresh(x, r.head, nowMs())) fail = { check: 5, reason: `no trial of ${sha7(r.head)} passed on the ${x.macs.filter((m) => m.failing).map((m) => m.label).join(" or the ")} in the last hour` };
      if (fail !== null) return struck(x, fail);
      if (!r.ok) return [];
      return [{ kind: "passed", commit: r.head, changes: { sender: r.sender, plugin: r.plugin, page: r.page, tests: r.tests } }, { kind: "last-word", text: `The checks passed for ${sha7(ready.commit)}. The fix goes live now by the plugin; you are done.` }];
    });
    if (fail !== null && next.step === "working") await tellThread(next, oneMoreGo(next, fail));
    else threadLane();
  }

  /** The checks on a fix that was put on top of a main that moved, refused: a strike like any other. */
  async function refused(s: RepairState, r: Extract<CheckResult, { ok: false }>): Promise<void> {
    const fail = failOf(r);
    const next = await change(s.id, (x) => (x.step === "merging" && x.ready?.commit === s.ready?.commit ? struck(x, fail) : []));
    if (next.step === "working") await tellThread(next, oneMoreGo(next, fail));
    else threadLane();
  }

  /** Check 1 on the commit it was asked for, then the tests in a copy of that commit: never in the live one (C1). */
  async function runTests(s: RepairState, run: TestRun): Promise<void> {
    const out = await testCommit(gateFor(await config()), { repo: await repoFolder(), worktree: s.worktree, base: s.base, head: run.commit, kind: "plugin", files: run.files });
    await change(s.id, (x) => (x.tests.find((y) => y.id === run.id)?.state === "running" ? [{ kind: "test-moved", id: run.id, patch: { state: "done", failures: out.failures, problem: out.problem, endedAt: iso() } }] : []));
    threadLane();
  }

  /** Test runs, trial checks and the ready check, in the order they were asked for. */
  async function gateWork(): Promise<void> {
    for (const { id } of await active()) {
      for (;;) {
        alive();
        const s = await readRepair(d.ownData, id);
        if (s === null) break;
        if (s.step === "checking" && s.ready !== null) {
          await checkReady(s);
          continue;
        }
        if (s.step !== "working") break;
        const test = s.tests.find((x) => x.state === "running");
        const trial = s.trials.find((x) => x.state === "checking");
        if (test !== undefined && (trial === undefined || test.startedAt <= trial.startedAt)) await runTests(s, test);
        else if (trial !== undefined) await checkTrial(s, trial);
        else break;
      }
    }
  }

  // ---- Trials on a Mac (the Mac lane) ----
  const homes = new Map<string, string>();
  async function homeOf(install: InstallDeps, hostId: string, id: string): Promise<string> {
    const home = homes.get(hostId) ?? (await homeThere(install, hostId, id));
    homes.set(hostId, home);
    return home;
  }

  /** A commit's sender on a Mac this repair holds. `begun` false: nothing was started there. */
  async function installOn(a: SenderWork & { sha: string }, repo: string): Promise<{ why: string | null; begun: boolean }> {
    const { id, hostId, sha } = a;
    try {
      const install = await installDeps();
      if (install === null) return { why: NO_SERVER_MAC, begun: false };
      let why: string | null;
      if (!(await macEnded(hostId))) return { why: STILL_RUNNING, begun: false };
      // Always from the commit in git, the one the checks passed on: never from the copy's files.
      if (hostId === install.serverHost) why = await onThisMac(() => installHere(install, { from: repo, sha, id }));
      else {
        const home = await homeOf(install, hostId, id);
        const pack = await packSender(install, repo, sha);
        if ((await readRepair(d.ownData, id))?.stale?.includes(hostId)) {
          // Kept before main's sender moved: the one there now is the old one. Nothing of this repair is on that Mac.
          const left = await cleanThere(install, { hostId, id, home, n: await nextSeq(id) });
          if (left !== null) return { why: left, begun: true };
          await change(id, [{ kind: "tree-dropped", hostId }]);
        }
        why = await installThere(install, { hostId, id, home, pack, n: await nextSeq(id) });
      }
      if (why === GRANTS_DROPPED) await grantsPush(a);
      return { why, begun: true };
    } catch (cause) {
      return { why: errorText(cause), begun: true };
    }
  }
  /** The sender app was rebuilt on that Mac: only a person can turn its Accessibility on again. */
  async function grantsPush(t: { hostId: string; label: string }): Promise<void> {
    const { tell } = (await config()).repair;
    await push(pushFor("person", { hostId: t.hostId, label: t.label, action: personAction("no_accessibility", null) ?? "" }), tell);
  }

  /** The old sender back on the Mac: null when it is there, else what is in the way. `sha`: its commit, for this Mac. */
  async function restoreOn(a: SenderWork & { installed: boolean; sha: () => Promise<string | null> }): Promise<string | null> {
    const { id, hostId } = a;
    try {
      const install = await installDeps();
      if (install === null) return NO_SERVER_MAC;
      // Never while a command there may still be running: it could undo the restore.
      if (!(await macEnded(hostId))) return STILL_RUNNING;
      // The tree kept there is out of date, and it goes before anything is installed: so nothing was.
      if (hostId !== install.serverHost && (await readRepair(d.ownData, id))?.stale?.includes(hostId)) return null;
      let why: string | null;
      if (hostId === install.serverHost) {
        const [repo, sha] = [await repoFolder(), await a.sha()];
        why = sha === null ? "main could not be read" : await onThisMac(() => restoreHere(install, { repo, sha, id }));
      } else {
        const home = await homeOf(install, hostId, id);
        why = await restoreThere(install, { hostId, id, home, n: await nextSeq(id) });
        // The old tree is kept before anything there changes: with none, and no install that finished, nothing changed.
        if (why === NO_OLD_TREE && !a.installed) why = null;
      }
      if (why === GRANTS_DROPPED) await grantsPush(a);
      return why;
    } catch (cause) {
      return errorText(cause);
    }
  }

  /** A trial's Mac that `clear` let go of is held no longer once nothing of ours can still run there (N1). Only from the
   * Mac lane, between two tries. */
  async function letGo(id: string, trialId: string, hostId: string): Promise<void> {
    if (!(await macEnded(hostId))) return;
    await change(id, (x) => (x.trials.some((t) => t.id === trialId && t.cleared && t.now === true) ? [{ kind: "trial-moved", id: trialId, patch: { now: false } }] : []));
  }
  /** One try at the restore. Until it works the trial stays `restoring`, the Mac stays held (one let go of by `clear`
   * only for the try), and the next tick tries again. */
  async function putBack(s: RepairState, trialId: string): Promise<void> {
    const t = (await moveTrial(s.id, trialId, { state: "restoring" })).trials.find((x) => x.id === trialId)!;
    if (t.cleared) {
      const inUse = async () => (await busyNow(t.hostId)) !== null;
      await letGo(s.id, trialId, t.hostId);
      if (await inUse()) return;
      await moveTrial(s.id, trialId, { now: true });
      // One that was being started before the hold is seen now.
      if (await inUse()) return letGo(s.id, trialId, t.hostId);
    }
    const why = await restoreOn({ id: s.id, hostId: t.hostId, label: t.label, installed: t.installed, sha: async () => shaOf(await repoFolder(), "main") });
    alive();
    if (why === null) return finishTrial(s.id, trialId, t.end);
    d.log(`Repair ${s.id}: the old sender is not back on the ${t.label} yet: ${why}`);
    await moveTrial(s.id, trialId, { restoreSince: t.restoreSince ?? iso() });
    // It may have been cleared meanwhile.
    await letGo(s.id, trialId, t.hostId);
  }

  /** The trial done; one that tried to press Send ends the repair in the same write. */
  async function finishTrial(id: string, trialId: string, end: RunEnd | null): Promise<void> {
    await change(id, (s) => {
      // A health run was in its way: it waits again, from now.
      if (s.trials.find((t) => t.id === trialId)?.again === true) return [{ kind: "trial-moved", id: trialId, patch: { state: "waiting", again: false, installed: false, restoreSince: null, waitSince: iso() } }];
      return [
        { kind: "trial-moved", id: trialId, patch: { state: "done", installed: false, restoreSince: null, end, endedAt: iso() } },
        ...(pressed(end) && (s.step === "working" || s.step === "checking") ? [{ kind: "over", why: pressedWhy(end) } as const] : []),
      ];
    });
    threadLane();
  }

  /** What a trial's send came to, or null while its result may still come. A refused Send press is always a failure. */
  async function trialEnd(row: SendRow): Promise<RunEnd | null> {
    const came = classifyRow(row, nowMs());
    if (came === null) return null;
    const fail = await d.send.result(row.hostId, row.send_id).then((r) => r.fail ?? null, () => null);
    const end: RunEnd = { ...came, step: fail?.step ?? null, detail: await safeText(fail?.detail ?? null) };
    return pressed(end) ? { ...end, outcome: "failed" } : end;
  }

  /** The trial's dry run; null when a health run is in its way, so it never began. */
  async function runSend(s: RepairState, t: Trial): Promise<RunEnd | null> {
    if (await healthRuns()) return null;
    const { booking } = await config();
    if (booking === null) return { outcome: "failed", code: "refused", step: null, detail: TEST_BOOKING_MISSING };
    const switches: TestSwitches = Object.fromEntries(t.flags.map((f) => [TRIAL_FLAGS[f], true]));
    let row: SendRow;
    try {
      row = await d.send.startTrial(booking, t.hostId, s.id, t.flags.length === 0 ? undefined : switches);
    } catch (cause) {
      if (await healthRuns()) return null;
      const now = await d.macs.checks().then((all) => all.find((c) => c.hostId === t.hostId), () => undefined);
      const end = classifyRefusal(errorText(cause), now === undefined ? "didn't answer" : notReady(now, 0));
      return { ...end, detail: await safeText(end.detail) };
    }
    await moveTrial(s.id, t.id, { sendId: row.send_id });
    const began = nowMs();
    for (;;) {
      alive();
      const now = await d.send.readRow(row.send_id);
      const end = now === null ? null : await trialEnd(now);
      if (end !== null) return end;
      if (nowMs() - began > FOLLOW_MS) return { outcome: "failed", code: "no_result", step: null, detail: null };
      await new Promise((r) => setTimeout(r, FOLLOW_POLL_MS));
    }
  }

  /** The Mac is held already: install (only a changed sender), one dry run, and the old sender back whatever came of it. */
  async function runTrial(s: RepairState, t: Trial): Promise<void> {
    const repo = await repoFolder();
    const swap = await senderChanged(repo, s.base, t.commit);
    if (swap) {
      const { why } = await installOn({ id: s.id, hostId: t.hostId, label: t.label, sha: t.commit }, repo);
      alive();
      if (why !== null) {
        await moveTrial(s.id, t.id, { state: "restoring", end: { outcome: "failed", code: "install_failed", step: "install", detail: why } });
        return putBack(s, t.id);
      }
    }
    await moveTrial(s.id, t.id, { state: "running", installed: swap });
    const end = await runSend(s, t);
    alive();
    if (end === null) await moveTrial(s.id, t.id, { again: true, waitWhy: ANOTHER_RUN });
    if (!swap) return finishTrial(s.id, t.id, end);
    await moveTrial(s.id, t.id, { state: "restoring", end });
    await putBack(s, t.id);
  }

  /** A daily check's run is under way, or being started, on that Mac, or on any. */
  const healthRuns = async (hostId?: string) => d.macs.healthBusy(hostId) || Object.values((await d.health.read()).macs).some((m) => m.running !== null && (hostId === undefined || m.hostId === hostId));
  /** What is running, on that Mac or on any, that a trial would get in the way of. */
  async function busyNow(hostId?: string): Promise<string | null> {
    const busy = await d.macs.busy(hostId);
    if (busy !== null) return busy;
    return (await healthRuns(hostId)) ? ANOTHER_RUN : null;
  }
  /** Why a Mac can't be worked on now, whoever holds it. */
  async function notNow(hostId: string): Promise<string | null> {
    const busy = await busyNow();
    if (busy !== null) return busy;
    if (!(await macEnded(hostId))) return ANOTHER_RUN;
    const check = (await d.macs.checks()).find((c) => c.hostId === hostId);
    return check === undefined ? "not connected" : notReady(check, IDLE_NEED_SECONDS);
  }

  /** Another repair's old sender may still be owed to that Mac, also one that was cleared by hand. */
  const whyWait = async (hostId: string) => (holds().has(hostId) || (await ours()).some((s) => s.macs.some((m) => m.hostId === hostId && m.changing != null) || s.trials.some((t) => t.hostId === hostId && t.state === "restoring")) ? ANOTHER_RUN : notNow(hostId));

  async function waitTrial(s: RepairState, t: Trial): Promise<void> {
    const waiting = (patch: Partial<Trial>) =>
      change(s.id, (x) => (x.step === "working" && x.trials.find((y) => y.id === t.id)?.state === "waiting" ? [{ kind: "trial-moved", id: t.id, patch }] : []));
    const why = await whyWait(t.hostId);
    if (why !== null) {
      const over = nowMs() - Date.parse(t.waitSince ?? t.startedAt) >= TRIAL_WAIT_MS;
      await waiting(over ? { state: "done", waitWhy: why, end: { outcome: "interrupted", code: "not_ready", step: null, detail: null }, endedAt: iso() } : { waitWhy: why });
      if (over) threadLane();
      return;
    }
    // Hold the Mac, then look once more: a send that was being started before the hold is seen now, and one that
    // starts after it sees the hold.
    const next = await waiting({ state: "installing", waitWhy: null });
    if (next.trials.find((x) => x.id === t.id)?.state !== "installing") return;
    const busy = await busyNow();
    if (busy !== null) {
      await moveTrial(s.id, t.id, { state: "waiting", waitWhy: busy });
      return;
    }
    await runTrial(next, t);
  }

  /** A trial a restart cut off: its run is let end first, then the old sender goes back. */
  async function cutOff(s: RepairState, t: Trial): Promise<void> {
    let end: RunEnd = { outcome: "interrupted", code: "stopped_mid_send", step: null, detail: null };
    if (t.state === "running") {
      for (const row of (await d.send.trialRows(s.id)).filter((r) => r.hostId === t.hostId && Date.parse(r.createdAt) >= Date.parse(t.startedAt))) {
        const came = await trialEnd(row);
        if (came === null) return;
        if (pressed(came)) end = came;
      }
      if (!t.installed) return finishTrial(s.id, t.id, end);
    }
    await moveTrial(s.id, t.id, { state: "restoring", end });
    await putBack(s, t.id);
  }

  /** One thing at a time on the Macs. Old senders still owed come first, whatever their repair is at. */
  async function macWork(): Promise<void> {
    // First after a restart: an install.py that server left behind.
    await hereEnded();
    for (const s of await ours()) {
      for (const t of s.trials) {
        // This lane runs every trial itself, so one found on a Mac here is owed a restore or was cut off.
        if (t.state === "restoring") await putBack(s, t.id);
        else if (onMac(t)) await cutOff(s, t);
      }
    }
    for (const s of await active()) {
      const t = s.step === "working" ? s.trials.find((x) => x.state === "waiting") : undefined;
      if (t !== undefined) await waitTrial(s, t);
    }
  }

  // ---- Limits ----
  /** A repair that is not working any more: trials not on a Mac yet and test runs end with it. */
  async function settle(s: RepairState): Promise<void> {
    if (atWork(s) || !(s.trials.some((t) => t.state === "checking" || t.state === "waiting") || s.tests.some((t) => t.state === "running"))) return;
    await change(s.id, (x) =>
      atWork(x)
        ? []
        : [
            ...x.trials.filter((t) => t.state === "checking" || t.state === "waiting").map((t): RepairEvent => ({ kind: "trial-moved", id: t.id, patch: { state: "done", end: { outcome: "interrupted", code: "ended", step: null, detail: null }, endedAt: iso() } })),
            ...x.tests.filter((t) => t.state === "running").map((t): RepairEvent => ({ kind: "test-moved", id: t.id, patch: { state: "done", problem: "the repair ended", endedAt: iso() } })),
          ],
    );
  }

  /** Ends the repair only while it is still at that step: the AI may have said ready meanwhile. */
  const over = (id: string, why: string, steps: readonly string[] = ["working"]) => change(id, (x) => (steps.includes(x.step) ? [{ kind: "over", why }] : []));

  /** Turned off in settings.md, or not readable for too long: what the AI is at ends. A fix going live goes on. */
  async function switchedOff(cfg: RepairConfig | null): Promise<void> {
    const why = cfg === null ? (tooOld() ? NOT_READ : null) : cfg.repair.on && cfg.healthOn ? null : TURNED_OFF;
    if (why === null) return;
    for (const s of await ours()) if (atWork(s)) await over(s.id, why, ["starting", "working", "checking"]);
  }

  async function limits(s0: RepairState): Promise<void> {
    let s = s0;
    const bad = s.trials.find((t) => t.state === "done" && pressed(t.end));
    if ((s.step === "working" || s.step === "checking") && bad !== undefined) {
      await over(s.id, pressedWhy(bad.end), ["working", "checking"]);
      return;
    }
    if (s.step !== "working") return;
    if (macNotFree(s, nowMs()) !== null) {
      // Decided on the repair as it is at the write: the trial may have got its Mac.
      const next = await change(s.id, (x) => {
        const why = x.step === "working" ? macNotFree(x, nowMs()) : null;
        return why === null ? [] : [{ kind: "over", why, notFree: true }];
      });
      if (next.step !== "working") return;
    }
    // Waiting for a Mac is not the AI's time.
    if (!s.trials.some((t) => t.state === "waiting")) s = await change(s.id, [{ kind: "work", ms: REPAIR_TICK_MS }]);
    const head = await shaOf(s.worktree, "HEAD");
    // Without the head it is not known whether its last trial passed: only the time counts this minute.
    const why = head === null ? overLimits({ ...s, trials: [] }, "") : overLimits(s, head);
    if (why !== null) {
      await over(s.id, why);
      return;
    }
    await idle(s);
  }

  async function idle(s: RepairState): Promise<void> {
    if (s.threadId === null) return;
    const { threads } = d.sdk;
    const info = await threads.info(s.threadId);
    if (info === null || info.archived) {
      await over(s.id, NO_ANSWER);
      return;
    }
    // A thread that waits for a trial or a test run, or was not told of its end yet, is not idle.
    const waits = (s.toTell ?? []).length > 0 || s.trials.some((t) => t.state !== "done") || s.tests.some((t) => t.state === "running");
    const running = waits || turnState(await threads.events(s.threadId), info.status, nowMs()).running;
    if (running) {
      if (s.idleSince !== null) await change(s.id, [{ kind: "idle", since: null }]);
      return;
    }
    if (!s.reminded) {
      // Written first, so a restart does not remind it twice.
      const next = await change(s.id, [{ kind: "idle", since: iso() }, { kind: "reminded" }]);
      await tellThread(next, FINISH);
    } else if (s.idleSince === null) await change(s.id, [{ kind: "idle", since: iso() }]);
    else if (nowMs() - Date.parse(s.idleSince) >= IDLE_FINISH_MS) await over(s.id, NO_ANSWER);
  }

  // ---- The thread's end (I6) ----
  /** Archiving lets a running turn go on for a while, so the thread is stopped first. */
  async function endThread(threadId: string): Promise<void> {
    await d.sdk.threads.stop(threadId);
    await d.sdk.threads.archive(threadId);
  }
  const endLogged = new Set<string>();
  /** What a thread is still to be told is said, whatever the step: main can move under a checked fix, and then the thread
   * goes on with it. Once its fix is merged, or its repair ended, it is stopped and archived. What fails is tried again
   * at the next tick. */
  async function endThreads(): Promise<void> {
    await endThreadsOf(await ours());
    // The watchdog's own, once their repair ended: it may not run again. Never while it does.
    const left = async () => (await listRepairs(d.ownData, d.now())).filter((s) => s.kind === "watchdog" && s.threadId !== null && s.closed === undefined && (s.step === "not-fixed" || s.step === "stuck"));
    if ((await left()).length > 0) await driving(async () => endThreadsOf(await left()));
  }
  async function endThreadsOf(repairs: RepairState[]): Promise<void> {
    for (const s of repairs) {
      if (s.threadId === null || s.closed !== undefined) continue;
      const done = s.merged !== null || s.step === "not-fixed" || s.step === "stuck";
      const news = s.step === "working" ? (s.toTell ?? []) : [];
      if (!done && !s.lastWord && news.length === 0) continue;
      try {
        const info = await d.sdk.threads.info(s.threadId);
        if (info !== null && !info.archived) {
          if (s.lastWord) {
            // Written first, so it is never said twice.
            await change(s.id, [{ kind: "last-word", text: null }]);
            await tellThread(s, s.lastWord);
          }
          // Struck off only once it got through: a restart in between says it twice at worst, never not at all.
          for (const run of news) {
            if (!(await tellThread(s, `${run.startsWith("x") ? "Test run" : "Trial"} ${run} is done. Read it with: bb lessons repair result ${run}`))) break;
            await change(s.id, [{ kind: "run-told", id: run }]);
          }
          if (done) await endThread(s.threadId);
        }
        if (!done) continue;
        await change(s.id, [{ kind: "thread-closed" }]);
      } catch (cause) {
        if (cause instanceof Stopped) throw cause;
        if (!endLogged.has(s.id)) d.log(`Repair ${s.id}: its thread could not be ended yet: ${errorText(cause)}`);
        endLogged.add(s.id);
      }
    }
  }

  // ---- Going live (src/repair-live.ts) ----
  const live = goingLive({
    d, alive, isStop: (cause) => cause instanceof Stopped, ours, change, nextSeq, git, shaOf, senderChanged, repoFolder, bbVersion,
    install: installOn, restore: restoreOn, installDeps, homeOf, macEnded, commandsRun, busyNow, held: (hostId) => holds().has(hostId), safeText, notNow, check, refused, threads: () => threadLane(),
  });

  // ---- The tick ----
  const lane = (name: string, work: () => Promise<void>) => {
    let busy = false;
    return () => {
      if (busy || stopped) return;
      busy = true;
      void work()
        .catch((cause) => {
          if (!stopped) d.log(`Repair: ${name}: ${errorText(cause)}`);
        })
        .finally(() => {
          busy = false;
        });
    };
  };
  /** A check takes minutes and a trial too: each runs beside the tick, never twice at once. */
  const gateLane = lane("the checks", gateWork);
  const macLane = lane("a trial", macWork);
  const threadLane = lane("a finished thread", endThreads);
  const liveLane = lane("going live", async () => void (await driving(live.work)));

  /** A repair a restart cut off while it was starting. Its thread, if there is one, was never given its commands: it
   * is found by the copy it works in, and ended. `again`: bb did not list its threads, and is asked once more next minute. */
  async function cutStarts(again: boolean): Promise<void> {
    for (const s of await ours()) if (s.step === "starting" && !startingIds.has(s.id)) await cutStart(s, RESTARTED, again);
  }
  async function cutStart(s: RepairState, why: string, again: boolean): Promise<void> {
    let left: string[] = [];
    try {
      left = await d.sdk.threads.inFolder(s.worktree);
    } catch (cause) {
      if (again) return;
      d.log(`Repair ${s.id}: bb did not list its threads, so one may be left in ${s.branch}: ${errorText(cause)}`);
    }
    const [threadId, ...more] = left;
    await change(s.id, [{ kind: "start-failed", why, ...(threadId === undefined ? {} : { threadId }) }]);
    for (const id of more) await endThread(id).catch((e) => d.log(`Repair ${s.id}: a thread could not be ended: ${errorText(e)}`));
  }

  const leftByWatchdog = (s: RepairState) => s.kind === "watchdog" && !ended(s, nowMs()) && nowMs() - Date.parse(s.startedAt) >= WATCHDOG_LEFT_MS;
  /** The plugin runs, and the watchdog did not end its repair: it would keep every other one from starting. Before the
   * merge nothing of it is anywhere but in its copy; from there on a person decides (cliClear). */
  async function endLeft(): Promise<void> {
    const left = async () => (await listRepairs(d.ownData, d.now())).filter((s) => leftByWatchdog(s) && atWork(s));
    if ((await left()).length === 0) return;
    await driving(async () => {
      for (const s of await left()) {
        if (s.step === "starting") await cutStart(s, RUNS_AGAIN, false);
        else await over(s.id, RUNS_AGAIN, ["working", "checking"]);
        await appendLog(d.ownData, s.id, "\nThe watchdog did not finish this repair in 2 hours and the plugin runs, so the server ended it.\n");
      }
    });
  }

  /** For the watchdog, each minute, also when repair is off. */
  async function tellWatchdog(cfg: RepairConfig): Promise<void> {
    const { on, repo, perDay, tell, scan } = cfg.repair;
    const p = await d.plugin.settings();
    const model = p.repairModel.trim() || p.dispatchModel;
    const serverHost = (await d.sdk.primaryHostId()) ?? (await readWatchdogConfig(d.ownData))?.serverHost ?? "";
    await inOrder(() =>
      writeWatchdogConfig(d.ownData, {
        on: on && cfg.healthOn, repo, ownData: d.ownData, project: p.repairProject.trim() || p.dispatchProject.trim(), model, claudePath: fullPath(p.claudePath), reviewModel: model, serverHost,
        scan, perDay, tell, timeZone: cfg.timeZone, tests: REPAIR_TESTS, settings: cfg.room === "" ? null : join(cfg.room, "settings.md"), writtenAt: iso(),
      }),
    );
  }

  let ticking = false;
  async function tick(): Promise<void> {
    if (ticking || stopped) return;
    ticking = true;
    /** One part failing never stops the others: an old sender still has to go back. */
    const part = async (name: string, work: () => Promise<void>) => {
      if (stopped) return;
      try {
        await work();
      } catch (cause) {
        if (!stopped) d.log(`Repair: ${name}: ${errorText(cause)}`);
      }
    };
    try {
      const cfg = await freshConfig().catch((cause) => {
        if (!stopped) d.log(`Repair: this minute's look: ${errorText(cause)}`);
        return null;
      });
      if (cfg !== null) await part("the watchdog's settings", () => tellWatchdog(cfg));
      await part("a start cut off", () => cutStarts(false));
      await part("the watchdog's repair", endLeft);
      await part("turned off", () => switchedOff(cfg));
      await part("the limits", async () => {
        for (const s of await active()) await limits(s);
        for (const s of await ours()) await settle(s);
      });
      gateLane();
      macLane();
      liveLane();
      threadLane();
      if (cfg === null) return;
      await part("the failures", () => look(cfg));
      await part("the notifications", () => pushes(cfg));
      if (cfg.repair.on && nowMs() - wordsAt >= HOUR_MS) await part("the private words", async () => void (await wordsNow()));
    } finally {
      ticking = false;
    }
  }

  /**
   * Once at start, before the first tick. A start or a trial a restart cut off is taken up here (the old sender goes
   * back beside the server's own start, and each tick tries again until it is there), and the plugin's own reload is
   * over: this is the server it made. Everything else goes on from its state at the next tick.
   */
  async function resume(): Promise<void> {
    try {
      // Copies and temp folders of checks that a restart stopped. Nothing of this server runs there yet.
      await rm(d.runners.gate.tmp, { recursive: true, force: true }).catch(() => undefined);
      // And git's own note of them.
      if (repairsNow(d.ownData).length > 0) await repoFolder().then((repo) => git(repo, ["worktree", "prune"])).catch(() => undefined);
      await cutStarts(true);
      await driving(live.takeUp);
    } catch (cause) {
      d.log(`Repair: taking up after a restart: ${errorText(cause)}`);
    }
    macLane();
  }

  // ---- Holds ----
  function holds(): Map<string, Hold> {
    const out = new Map<string, Hold>();
    for (const s of repairsNow(d.ownData)) {
      if (s.kind !== "plugin") continue;
      for (const hostId of heldLive(s)) if (!out.has(hostId)) out.set(hostId, "updating");
      for (const t of s.trials) if (onMac(t) && (t.cleared !== true || t.now === true)) out.set(t.hostId, "trial");
    }
    return out;
  }
  function heldWords(hostId: string, mac: string): string | null {
    const hold = holds().get(hostId);
    return hold === undefined ? null : hold === "trial" ? trialRunningWords(mac) : updatingWords(mac);
  }

  /** A real send that failed for something a repair may fix: its Mac is checked at once. Only for a final row. */
  async function markDue(row: SendRow): Promise<void> {
    if (!sendDue(row)) return;
    const cfg = await config();
    if (cfg.repair.on && cfg.healthOn) await d.health.markDue(row.hostId);
  }

  async function lines(now: Date): Promise<HealthLine[]> {
    const cfg = await d.config().catch((cause) => ({ unread: errorText(cause) }));
    // What is under way is said all the same.
    if ("unread" in cfg) return [...repairLines(await listRepairs(d.ownData, now), [], [], {}, { on: false, perDay: 0 }, now, zone()), { text: `Repair: ${cfg.unread}, so no repair starts.`, warn: false }];
    const health = await d.health.read();
    const person = new Map<string, { hostId: string; label: string; action: string }>();
    let refused: Refused[] = [];
    if (cfg.repair.on && cfg.healthOn) {
      // Told by a push, or known from the record itself (with `tell: notices` nothing is pushed).
      const told = Object.keys(await readTold(d.ownData)).flatMap((key) =>
        Object.values(health.macs).flatMap((m) => (key.startsWith(personKey(m.hostId)) ? [{ hostId: m.hostId, label: m.label, action: key.slice(personKey(m.hostId).length) }] : [])),
      );
      for (const p of [...told, ...personNow(health)]) person.set(`${p.hostId}:${p.action}`, { hostId: p.hostId, label: p.label, action: p.action });
      refused = (await readSeen(d.ownData)).refused;
    }
    const passAt = Object.fromEntries(Object.values(health.macs).map((m) => [m.hostId, m.passAt]));
    const out = repairLines(await listRepairs(d.ownData, now), [...person.values()], refused, passAt, { on: cfg.repair.on, perDay: cfg.repair.perDay }, now, cfg.timeZone);
    if (cfg.repair.on && cfg.healthOn && cfg.repair.repo !== null && (await plantedLately(cfg.repair.repo))) out.push({ text: "Repair: a planted test fault is on main, so no repair starts by itself.", warn: false });
    if (cfg.problems.includes(REPAIR_NEEDS_NUMBER)) out.push({ text: `Repair is off: settings.md: ${REPAIR_NEEDS_NUMBER}`, warn: false });
    return out;
  }
  /** The zone while settings.md can't be read: the last one it named, else this Mac's. */
  const zone = () => lastCfg?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  // ---- The commands ----
  const macWord = (cfg: RepairConfig, word: string): RepairMac => {
    const { hostId } = macByName(cfg.macs, word);
    return cfg.macs.find((m) => m.hostId === hostId)!;
  };
  const isOwnThread = async (threadId: string | undefined) => threadId !== undefined && repairsNow(d.ownData).some((s) => s.threadId === threadId);

  async function cliStart(args: string[], threadId: string | undefined): Promise<CliOut> {
    if (await isOwnThread(threadId)) return failed("bb lessons repair start can't be run by the repair itself.");
    const cfg = await d.config();
    if (!cfg.repair.on || !cfg.healthOn) return failed(OFF);
    const rehearsal = args.includes("--rehearsal");
    const [word, ...more] = args.filter((a) => a !== "--rehearsal");
    if (word === undefined || more.length > 0) return failed('Say which Mac, for example "bb lessons repair start air"');
    const mac = macWord(cfg, word);
    let out = failed(WATCHDOG_AT_WORK);
    const begin = async (): Promise<CliOut> => {
      const lastRun = (await d.health.read()).macs[mac.hostId]?.last ?? null;
      let failure: Failure;
      if (lastRun?.outcome === "failed") failure = await failureOf(lastRun, mac);
      else if (rehearsal) failure = { ...mac, code: "rehearsal", step: "rehearsal", detail: null, at: iso(), versions: lastRun?.versions ?? { whatsapp: null, macos: null, bb: null } };
      else return failed(`Nothing to repair: the ${mac.label}'s last check did not fail.`);
      const why = startWhy(await listRepairs(d.ownData, d.now()), failureKey(mac.hostId, failure.code, failure.step), d.now(), cfg.repair.perDay, cfg.timeZone);
      if (why !== null) return failed(why);
      const made = await startRepair(cfg, failure, { rehearsal, byHand: true });
      return "error" in made ? failed(made.error) : said(`Repair ${made.id} started for the ${mac.label}. Thread ${made.threadId}.`);
    };
    await startInTurn(() => driving(async () => void (out = await begin())));
    return out;
  }

  /** What main has of a repair's fix, for the person who clears it halfway. */
  async function onMain(s: RepairState): Promise<string> {
    const fix = s.merged?.to ?? s.ready?.commit;
    if (fix === undefined) return "Main does not have its fix.";
    const unknown = "Whether main has its fix could not be read.";
    const repo = await repoFolder();
    const there = await git(repo, ["merge-base", "--is-ancestor", fix, "main"]);
    if (there.code === 1) return "Main does not have its fix.";
    const list = await git(repo, ["rev-list", `${s.base}..${fix}`]);
    if (there.code !== 0 || list.code !== 0) return unknown;
    const commits = s.merged?.commits ?? list.stdout.split("\n").filter((c) => c !== "").reverse();
    const back = await takenBack(d.runners.gate, repo, commits);
    if (back === null) return unknown;
    return back.length === 0 ? `Main has its fix (${sha7(fix)}).` : back.length < commits.length ? "Main has only a part of its fix." : "Main had its fix, and it was taken off again.";
  }
  /** One of the watchdog's that it left at any step (I1). */
  async function clearLeft(id: string): Promise<CliOut> {
    let out = failed(WATCHDOG_AT_WORK);
    await driving(async () => {
      const s = await readRepair(d.ownData, id);
      if (s === null || ended(s, nowMs())) out = failed(`Repair ${id} is not stopped halfway.`);
      else if (!leftByWatchdog(s)) out = failed(`Repair ${id} is the watchdog's and began less than 2 hours ago. Try again later.`);
      else {
        const holds = await onMain(s);
        await change(id, [{ kind: "cleared" }]);
        out = said(`Repair ${id} cleared. ${holds}`);
      }
    });
    threadLane();
    return out;
  }

  /** The holds `clear` leaves end in the lanes: at once, not at the next minute (N1). */
  function afterClear(): void {
    macLane();
    liveLane();
    threadLane();
  }

  /** An old sender, of a trial or a take-back, that did not go back for a while: the Mac is let go of as soon as
   * nothing of ours runs there (A5, N1). */
  async function clearLate(id: string): Promise<CliOut> {
    let [trials, macs]: [string[], string[]] = [[], []];
    const s = await change(id, (x) => {
      trials = x.trials.filter((t) => lateTrial(t, nowMs())).map((t) => t.label);
      macs = x.macs.filter((m) => lateMac(m, nowMs())).map((m) => m.label);
      return [{ kind: "cleared" }];
    });
    const all = [...new Set([...trials, ...macs])];
    if (all.length === 0) return failed(`Repair ${id} is not stopped halfway.`);
    const the = (labels: string[]) => `the ${labels.join(" and the ")}`;
    const words = [
      ...(trials.length === 0 ? [] : [`The test sender may still be on ${the(trials)}.`]),
      ...(macs.length === 0 ? [] : [`The fix's sender may still be on ${the(macs)}.`]),
      "The old one is still put back as soon as that works.",
    ].join(" ");
    afterClear();
    if (ended(s, nowMs())) return said(`Repair ${id} cleared. ${words}`);
    return said(`The ${all.join(" and the ")} can send again as soon as nothing of repair ${id} runs there. ${words} The fix is still being taken off main; the repair ends after that.`);
  }

  async function cliClear(id: string, threadId: string | undefined): Promise<CliOut> {
    if (await isOwnThread(threadId)) return failed("bb lessons repair clear can't be run by the repair itself.");
    const notStuck = failed(`Repair ${id} is not stopped halfway.`);
    const now = await readRepair(d.ownData, id);
    if (now?.kind === "watchdog" && !ended(now, nowMs())) return clearLeft(id);
    if (now === null || (now.step !== "stuck" && lateRestores(now, nowMs()).length === 0)) return notStuck;
    if (now.step !== "stuck") return clearLate(id);
    const s = await change(id, [{ kind: "cleared" }]);
    if (s.step === "stuck") return notStuck;
    afterClear();
    const left = [...new Set([...toRestore(s), ...s.trials.filter((t) => t.state === "restoring")].map((m) => m.label))];
    return said(`Repair ${id} cleared.${left.length === 0 ? "" : ` The old sender still has to go back on the ${left.join(" and the ")}.`}`);
  }

  async function cliLook(s: RepairState, word: string | undefined): Promise<CliOut> {
    if (word === undefined) return failed('Say which Mac, for example "bb lessons repair look air"');
    const mac = macWord(await d.config(), word);
    const { runs } = await d.health.read();
    const own = runs.filter((r) => r.hostId === mac.hostId);
    const bad = own.filter((r) => r.outcome === "failed").slice(-LOOK_RUNS);
    const about = async (r: HealthRun) => ({ at: r.at, sendId: r.sendId, step: r.step, code: r.code, detail: await safeText(r.detail), versions: r.versions });
    const pass = own.filter((r) => r.outcome === "pass").at(-1);
    const checks = await d.macs.checks();
    let evidence: unknown = null;
    let problem: string | null = null;
    try {
      const seen = await d.host.look(mac.hostId, bad.flatMap((r) => (r.sendId === null ? [] : [r.sendId])));
      const results: RepairEvidence["results"] = [];
      for (const r of seen.results) results.push({ ...r, result: await safeResult(r.result) });
      const ok = await namesNobody();
      evidence = { ...seen, results, log: seen.log.filter(ok) };
    } catch (cause) {
      problem = errorText(cause);
    }
    const failing: Awaited<ReturnType<typeof about>>[] = [];
    for (const r of bad) failing.push(await about(r));
    return said(JSON.stringify({ failure: s.failure, failing, lastPass: pass === undefined ? null : { at: pass.at, versions: pass.versions }, versionsNow: (await d.health.versions(checks))[mac.hostId] ?? null, evidence, ...(problem === null ? {} : { evidenceProblem: problem }) }, null, 2));
  }

  const trialRunning = (s: RepairState) => {
    const t = s.trials.find((x) => x.state !== "done");
    return t === undefined ? null : `A trial is already running (${t.id}).`;
  };
  /** The event a command makes, decided on the repair as it is at the write; a text is why not. */
  async function ask(id: string, pick: (s: RepairState) => RepairEvent | string): Promise<string | null> {
    let no: string | null = null;
    await change(id, (s) => {
      const e = s.step === "working" ? pick(s) : `Repair ${id} is at another step now (${STEP_NAMES[s.step]}). Wait for its answer in this thread.`;
      if (typeof e !== "string") return [e];
      no = e;
      return [];
    });
    return no;
  }

  async function cliTry(s: RepairState, args: string[]): Promise<CliOut> {
    const [word, ...flags] = args;
    const running = trialRunning(s);
    if (running !== null) return failed(running);
    if (trialsUsed(s) >= MAX_TRIALS) return failed(`No trials left (${MAX_TRIALS} of ${MAX_TRIALS} used).`);
    if (word === undefined || word.startsWith("--")) return failed('Say which Mac, for example "bb lessons repair try air"');
    if (flags.some((f) => !Object.hasOwn(TRIAL_FLAGS, f))) return failed("That flag is not one of --no-search, --no-scroll, --close-window, --hard-recovery.");
    const { hostId, label } = macWord(await d.config(), word);
    // A rehearsal's fault is on main, and main's sender goes back after a trial: no other Mac may get it.
    if (s.rehearsal && hostId !== s.failure.hostId) return failed(`This repair is a rehearsal: it is tried on the ${s.failure.label} only.`);
    const commit = await cleanHead(s.worktree);
    if (commit === null) return failed(NOT_COMMITTED);
    const id = newRunId("t");
    const no = await ask(s.id, (x) => {
      const now = trialRunning(x);
      if (now !== null) return now;
      if (trialsUsed(x) >= MAX_TRIALS) return `No trials left (${MAX_TRIALS} of ${MAX_TRIALS} used).`;
      const checked = commit === x.base || x.reviewed[commit] !== undefined;
      const at = iso();
      return {
        kind: "trial",
        trial: { id, hostId, label, commit, flags: [...new Set(flags)], state: checked ? "waiting" : "checking", check: null, waitWhy: null, waitSince: checked ? at : null, installed: false, restoreSince: null, sendId: null, end: null, startedAt: at, endedAt: null },
      };
    });
    return no !== null ? failed(no) : said(`Trial ${id} on the ${label} started. Read it with: bb lessons repair result ${id}`);
  }

  async function cliTest(s: RepairState, files: string[]): Promise<CliOut> {
    if (files.some((f) => !TEST_FILE.test(f) || f.includes(".."))) return failed("A test file is a path that starts test/ or src/.");
    const commit = await cleanHead(s.worktree);
    if (commit === null) return failed(NOT_COMMITTED);
    const id = newRunId("x");
    const no = await ask(s.id, (x) => {
      const running = x.tests.find((t) => t.state === "running");
      if (running !== undefined) return `A test run is already running (${running.id}).`;
      if (x.tests.length >= MAX_TESTS) return `No test runs left (${MAX_TESTS} of ${MAX_TESTS} used).`;
      return { kind: "tested", run: { id, commit, ...(files.length === 0 ? {} : { files }), state: "running", failures: [], problem: null, startedAt: iso(), endedAt: null } };
    });
    return no !== null ? failed(no) : said(`Test run ${id} started on ${sha7(commit)}. Read it with: bb lessons repair result ${id}`);
  }

  async function cliReady(s: RepairState, args: string[]): Promise<CliOut> {
    const text = args.join(" ").trim();
    if (text.length < 10 || text.length > 400) return failed("Say what you fixed and why, in quotes.");
    const commit = await cleanHead(s.worktree);
    if (commit === null) return failed(NOT_COMMITTED);
    const no = await ask(s.id, (x) => trialRunning(x) ?? { kind: "ready", text, commit });
    return no !== null ? failed(no) : said(`Ready noted for ${sha7(commit)}. The checks run now; the answer comes to this thread.`);
  }

  async function cliGiveUp(s: RepairState, args: string[]): Promise<CliOut> {
    const text = args.join(" ").replace(/\s+/g, " ").trim().slice(0, 400);
    if (text === "") return failed("Say why, in quotes.");
    const why = (await safeText(text)) ?? "it gave up";
    const no = await ask(s.id, () => ({ kind: "gave-up", why }));
    return no !== null ? failed(no) : said(`Given up. Repair ${s.id} ends as not fixed; your branch is kept for a build thread.`);
  }

  function trialWords(t: Trial): string {
    switch (t.state) {
      case "checking":
        return "checking the change";
      case "waiting":
        return `waiting for the ${t.label} (${t.waitWhy ?? "starting"})`;
      case "installing":
        return "updating the sender";
      case "running":
        return "running";
      case "restoring":
        return "putting the old sender back";
      case "done": {
        if (t.check !== null) return `refused at check ${t.check.check}: ${noStop(t.check.reason)}`;
        const { outcome, code, step, detail } = t.end ?? { outcome: "interrupted", code: null, step: null, detail: null };
        if (outcome === "pass") return "pass";
        if (outcome === "interrupted") return `interrupted (${interruptWords(code, detail)})`;
        return `failed at ${step ?? "the start"} (${code ?? "failed"})${detail === null ? "" : `, ${noStop(detail)}`}`;
      }
    }
  }
  function testWords(t: TestRun): string {
    if (t.state === "running") return "running";
    const on = `Tests on ${sha7(t.commit)}`;
    if (t.problem !== null) return `${on}: ${noStop(t.problem)}.`;
    if (t.failures.length === 0) return `${on}: all passed (and tsc, the sender's tests and the build).`;
    return [`${on}: ${t.failures.length} failing.`, ...t.failures.slice(0, 40)].join("\n");
  }
  async function cliResult(s: RepairState, id: string | undefined, json: boolean): Promise<CliOut> {
    const test = s.tests.find((t) => t.id === id);
    if (test !== undefined) return said(json ? JSON.stringify(test) : testWords(test));
    const trial = s.trials.find((t) => t.id === id);
    if (trial === undefined) return failed("No such trial or test run in this repair.");
    if (!json) return said(`Trial ${trial.id} on the ${trial.label}: ${trialWords(trial)}.`);
    const result = trial.sendId === null ? null : await d.send.result(trial.hostId, trial.sendId).then(safeResult, () => null);
    return said(JSON.stringify({ trial, result }));
  }

  /** `bb lessons repair`. Read only, so not through listRepairs, which deletes old ones. */
  async function cliStatus(json: boolean): Promise<CliOut> {
    const all = repairsNow(d.ownData).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    // What the checks flagged as private is not printed.
    const shown = () => all.map((s) => (s.leaks !== true || s.ready === null ? s : { ...s, ready: { commit: s.ready.commit, at: s.ready.at } }));
    const cfg = await d.config().catch((cause) => ({ unread: errorText(cause) }));
    if ("unread" in cfg) return said(json ? JSON.stringify({ config: null, problems: [cfg.unread], repairs: shown() }) : statusLines(all, null, [cfg.unread], d.now(), zone()).join("\n"));
    const { repair, problems, present, timeZone } = cfg;
    if (json) return said(JSON.stringify({ config: { present, ...repair }, problems, repairs: shown() }));
    return said(statusLines(all, { present, ...repair }, problems, d.now(), timeZone).join("\n"));
  }

  async function cliLog(id: string): Promise<CliOut> {
    const text = await readRecord(d.ownData, id);
    return text === null ? failed(`No repair ${id}.`) : said(text);
  }

  /** `bb lessons repair <words>`. `args` is what follows `repair`, without --json. */
  async function cli(args: string[], ctx: { threadId?: string; json: boolean }): Promise<CliOut> {
    try {
      const [word, ...rest] = args;
      if (word === undefined) return await cliStatus(ctx.json);
      if (word === "log" && rest.length === 1) return await cliLog(rest[0]);
      if (word === "start") return await cliStart(rest, ctx.threadId);
      if (word === "clear" && rest.length === 1) return await cliClear(rest[0], ctx.threadId);
      if (["look", "try", "result", "test", "ready", "give-up"].includes(word)) {
        // A result may still be read once the repair has ended; everything else needs it running.
        const s = ctx.threadId === undefined ? undefined : (await (word === "result" ? ours() : active())).find((x) => x.threadId === ctx.threadId);
        if (s === undefined) return failed(ONLY_THREAD);
        if (word === "look") return await cliLook(s, rest[0]);
        if (word === "try") return await cliTry(s, rest);
        if (word === "result") return await cliResult(s, rest[0], ctx.json);
        if (word === "test") return await cliTest(s, rest);
        if (word === "ready") return await cliReady(s, rest);
        return await cliGiveUp(s, rest);
      }
      return failed("No such repair command.");
    } catch (cause) {
      return failed(errorText(cause));
    }
  }

  return {
    tick,
    resume,
    cli,
    holds,
    heldWords,
    markDue,
    lines,
    /** The plugin is stopping: nothing more is written or started here. Called before the runners are killed. */
    stop: () => {
      stopped = true;
      close();
      drive.drop();
    },
  };
}
