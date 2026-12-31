// What the plugin's server and the watchdog both do: a repair's file changed under one lock, git in the plugin's folder,
// and main's own steps: a fix merged, built, and taken back by git revert. src/repair-live.ts (the Macs, the proving
// runs) and src/repair-watchdog.ts are built on it. Main only ever moves forward. Node-only, so the watchdog runs this
// same file.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { appendLog, readRepair, repairsDir, writeRepair } from "./repair-file.ts";
import { buildPlugin, DIFF_ARGS, fastForward, mainBuilt, mainState, rebaseOnMain, revertOnMain, safeGitEnv, takenBack, type CheckResult, type GateDeps, type RunOut } from "./repair-gate.ts";
import { fileLock, lockPath } from "./repair-lock.ts";
import { advance, ended, KEEP_BRANCH_DAYS, MERGE_GIVE_UP_MS, MERGE_RETRY_MS, MERGE_TELL_MS, type CheckFail, type Reload, type RepairEvent, type RepairState } from "./repair-rules.ts";

const DAY_MS = 86_400_000;
const GIT_MS = 60_000;
const SHA = /^[0-9a-f]{40}$/;
export const NOT_STARTED = "the plugin did not start after the update";
const BUILD_FAILED = "the build failed";
const BUSY_3_DAYS = "main stayed busy for 3 days";
const NOT_PROVED = "it could not be proved in 3 days";
const BUSY_6_HOURS = "main stayed busy for 6 hours";
const DOES_NOT_APPLY = "main moved and the fix does not apply on it";
const MOVED = "Main moved under your fix. Run a trial again, then say ready.";
/** A thread or a trial cut off by a restart. */
export const RESTARTED = "bb restarted";
/** Endings that come from a person's own hand, from settings.md, or with nothing left to repair: no push tells them. */
export const TURNED_OFF = "repair was turned off in settings.md";
export const NO_ANSWER = "the repair stopped without an answer";
export const NOT_THE_FOLDER = "repair repo is not the folder bb loads the plugin from.";
export const NO_SERVER_HOST = "bb's server Mac is not known (primaryHostId), so no thread was started.";
export const NO_MAIN = "The plugin's folder has no main branch, so no thread was started.";
export const NOT_MUTED = "The repair thread could not be muted.";
/** The words of a check 3 that looked at nothing, so nothing private was found. */
export const NO_SCAN = "The scan could not run.";
export const NO_WORDS = "No private word list, so the text check could not run.";
const NAME_NOTE = "Check 3 refused a name that may be an ordinary word";
/** The heading a repair's change is kept under in its record. */
const CHANGE_HEADING = "## The change";

/** Where the checks keep what fails on main, by commit. */
export const checksCache = (ownData: string) => join(repairsDir(ownData), "cache");

type Refusal = Extract<CheckResult, { ok: false }>;
export const failOf = (r: Refusal): CheckFail => ({ check: r.check, reason: r.reason, ...(r.ordinary ? { note: NAME_NOTE } : {}), ...(r.check === 3 && r.reason !== NO_SCAN && r.reason !== NO_WORDS ? { leaks: true } : {}) });

export type Change = (id: string, pick: RepairEvent[] | ((s: RepairState) => RepairEvent[])) => Promise<RepairState>;

/** The files in repairs/: every change is made one at a time, from the file as it is then, and never while another
 * program (the watchdog, an old or a new server) makes one. */
export function repairStore(a: { ownData: string; now: () => Date; alive: () => void; changed: () => void }) {
  const lock = fileLock(lockPath(a.ownData, "state"));
  let last: Promise<unknown> = Promise.resolve();
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const turn = () => lock.during(work);
    const next = last.then(turn, turn);
    last = next.catch(() => undefined);
    return next;
  }
  /** Applies the events `pick` gives for the repair as it is now, in one write. A stopped program writes nothing: the
   * next one has taken over. */
  const change: Change = (id, pick) =>
    inOrder(async () => {
      a.alive();
      const s = await readRepair(a.ownData, id);
      if (s === null) throw new Error(`repair ${id} can't be read`);
      const events = typeof pick === "function" ? pick(s) : pick;
      const next = events.reduce((x, e) => advance(x, e, a.now()), s);
      if (next === s) return s;
      await writeRepair(a.ownData, next);
      if (events.some((e) => e.kind !== "work" && e.kind !== "seq")) a.changed();
      return next;
    });
  const nextSeq = async (id: string) => (await change(id, [{ kind: "seq" }])).seq;
  /** `close`: the program is stopping, so the next one need not wait for a write that hangs. */
  return { inOrder, change, nextSeq, close: lock.drop };
}

/** Git, always the main checkout's or the copy's, never through a shell. */
export function repoGit(gate: GateDeps) {
  const git = (dir: string, args: string[]): Promise<RunOut> => gate.run("git", ["-C", dir, ...args], { cwd: dir, timeoutMs: GIT_MS, env: safeGitEnv() });
  async function shaOf(dir: string, ref: string): Promise<string | null> {
    const r = await git(dir, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    return r.code === 0 && SHA.test(r.stdout.trim()) ? r.stdout.trim() : null;
  }
  /** Whether the installed part of the sender differs between two commits. Not known: yes, so it is installed. */
  async function senderChanged(repo: string, from: string, to: string): Promise<boolean> {
    if (from === to) return false;
    const r = await git(repo, ["diff", "--quiet", "--no-ext-diff", "--no-textconv", from, to, "--", "sender-app", ":(exclude)sender-app/tests", ":(exclude)sender-app/README.md"]);
    return r.code !== 0;
  }
  return { git, shaOf, senderChanged };
}

/** The reload whose terminal is not known to be over: it may still stop this server, or the next one. */
export const openReload = (s: RepairState): Reload | null => [s.reload, s.takeBack?.reload ?? null].find((r) => r !== null && r.over !== true) ?? null;

export type MainKit = ReturnType<typeof repoGit> & {
  ownData: string;
  gate: GateDeps;
  now: () => Date;
  log: (m: string) => void;
  /** Throws when this program is stopping: the next one has taken over. */
  alive: () => void;
  change: Change;
  repoFolder: () => Promise<string>;
  /** bb's version now, or null when bb does not say. */
  bbVersion: () => Promise<string | null>;
  check: (s: RepairState, head: string, readyText: string | null) => Promise<CheckResult>;
  /** What a refused fix comes to, its thread told included. */
  refused: (s: RepairState, r: Refusal) => Promise<void>;
  /** The threads that are to be told something, or are done. */
  threads: () => void;
};

export function mainSteps(k: MainKit) {
  const { change, gate } = k;
  const nowMs = () => k.now().getTime();
  const since = (at: string) => nowMs() - Date.parse(at);
  /** When main was last found in use: it is tried again after a while. */
  const busyAt = new Map<string, number>();
  const rests = (id: string) => nowMs() - (busyAt.get(id) ?? -Infinity) < MERGE_RETRY_MS;

  /** Whether `ref` holds the commit; null when git does not say. */
  async function holds(repo: string, sha: string, ref = "main"): Promise<boolean | null> {
    const r = await k.git(repo, ["merge-base", "--is-ancestor", sha, ref]);
    return r.code === 0 ? true : r.code === 1 ? false : null;
  }
  /** On main, nothing half done in it, and holding `sha`: the only main that is ever built or loaded (F12). */
  async function mainReady(repo: string, sha: string): Promise<boolean> {
    const st = await mainState(gate, repo);
    return st.onMain && st.clean && st.head !== "" && (await holds(repo, sha, st.head)) === true;
  }
  /** The repair's commits that main has taken back already, newest first (F6). */
  const reverts = (repo: string, merged: NonNullable<RepairState["merged"]>) => takenBack(gate, repo, merged.commits);

  /** Main is in use by other work: the wait is on record. Before the merge it ends after 3 days; after it, `tooLate` does. */
  async function waitOnMain(s: RepairState): Promise<false> {
    busyAt.set(s.id, nowMs());
    const over = s.step === "merging" && s.mergeWaitSince !== null && since(s.mergeWaitSince) >= MERGE_GIVE_UP_MS;
    await change(s.id, [over ? { kind: "over", why: BUSY_3_DAYS } : { kind: "main-busy" }]);
    return false;
  }
  /** A merged fix that is not live after 3 days comes off again, whatever it waits for (R2). */
  function tooLate(s: RepairState): string | null {
    if (!["building", "installing", "reloading", "proving"].includes(s.step) || s.mergedAt === undefined || since(s.mergedAt) < MERGE_GIVE_UP_MS) return null;
    return s.step === "reloading" && s.reload !== null ? NOT_STARTED : s.mergeWaitSince !== null ? BUSY_3_DAYS : NOT_PROVED;
  }

  // ---- merging ----
  async function merge(s: RepairState): Promise<boolean> {
    const { ready } = s;
    if (ready === null || s.changes === null) return false;
    const repo = await k.repoFolder();
    // Merged already, and cut off before it could be written down.
    if ((await holds(repo, ready.commit)) === true) return merged(s, repo, ready.commit);
    if (rests(s.id)) return false;
    if (s.reviewed[ready.commit] === undefined) return checkAgain(s, ready);
    const r = await fastForward(gate, repo, s.branch, ready.commit);
    k.alive();
    if (r.ok) return merged(s, repo, ready.commit);
    return r.why === "moved" ? moved(s, repo, ready.commit) : waitOnMain(s);
  }
  /** The commits always come from the branch, never from what this server remembers (F6). */
  async function merged(s: RepairState, repo: string, to: string): Promise<boolean> {
    const list = await k.git(repo, ["rev-list", "--reverse", `${s.base}..${to}`]);
    const commits = list.stdout.split("\n").filter((c) => c !== "");
    if (list.code !== 0 || commits.length === 0) return false;
    const next = await change(s.id, [{ kind: "merged", from: s.base, to, commits }]);
    k.threads();
    return next.step !== s.step;
  }
  /** Main went on (or the branch did): once, the fix is put on top of it and looked at again. Main itself is not touched. */
  async function moved(s: RepairState, repo: string, tried: string): Promise<boolean> {
    if (!s.rebased && (await rebaseOnMain(gate, s.worktree)) !== null) {
      await change(s.id, [{ kind: "over", why: DOES_NOT_APPLY }]);
      return false;
    }
    const head = await k.shaOf(repo, s.branch);
    if (head === null) return false;
    const base = (await k.git(repo, ["merge-base", "main", head])).stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(base)) return false;
    const senderMoved = await k.senderChanged(repo, tried, head);
    const next = await change(s.id, (x) => [{ kind: "main-moved", base, head, senderMoved }, ...(senderMoved && !x.rebased ? [{ kind: "last-word", text: MOVED } as const] : [])]);
    k.threads();
    return next.step === "merging";
  }
  async function checkAgain(s: RepairState, ready: NonNullable<RepairState["ready"]>): Promise<boolean> {
    const r = await k.check(s, ready.commit, ready.text);
    if (!r.ok) {
      await k.refused(s, r);
      return false;
    }
    await change(s.id, [{ kind: "reviewed", commit: r.head, changes: { sender: r.sender, plugin: r.plugin, page: r.page, tests: r.tests } }]);
    return true;
  }

  /** Main before a build or a reload: null to go on, else what this minute comes to. */
  async function mainFirst(s: RepairState, repo: string): Promise<boolean | null> {
    if (rests(s.id)) return false;
    const back = await reverts(repo, s.merged!);
    if (back !== null && back.length > 0) return takenOff(s);
    if (back === null || !(await mainReady(repo, s.merged!.to))) return waitOnMain(s);
    if (s.mergeWaitSince !== null) await change(s.id, [{ kind: "main-free" }]);
    return null;
  }
  /** Someone took the fix off main: what is left of it goes too. */
  async function takenOff(s: RepairState): Promise<boolean> {
    await change(s.id, [{ kind: "take-back", why: NOT_STARTED }]);
    return true;
  }

  // ---- building ----
  async function build(s: RepairState): Promise<boolean> {
    const repo = await k.repoFolder();
    const first = await mainFirst(s, repo);
    if (first !== null) return first;
    const why = await buildPlugin(gate, repo);
    await change(s.id, [why === null ? { kind: "built" } : { kind: "take-back", why: BUILD_FAILED }]);
    return true;
  }

  // ---- taking back ----
  const stuck = async (s: RepairState, why: string, also: RepairEvent[] = []): Promise<false> => {
    k.log(`Repair ${s.id} stopped halfway: ${why}`);
    await change(s.id, [...also, { kind: "stuck", why }]);
    return false;
  };
  /** Main is in use, or git refuses, while a fix has to come off: tried each minute, and after 6 hours a person is told
   * by stopping. One wait, whichever of the two it is. */
  async function waitToTakeBack(s: RepairState): Promise<false> {
    const from = s.takeBack?.waitSince;
    if (from !== undefined && since(from) >= MERGE_TELL_MS) return stuck(s, BUSY_6_HOURS);
    await change(s.id, [{ kind: "main-busy" }]);
    return false;
  }
  /** The repair's commits off main, all or none (R12). Main in use, gone on meanwhile, or refused by git (a lock
   * another git left there is never removed): again next minute, for 6 hours (S2). */
  async function revert(s: RepairState, repo: string): Promise<boolean> {
    const r = await revertOnMain(gate, repo, s.merged!.commits);
    k.alive();
    if (!r.ok) return r.why === "busy" || r.why === "moved" ? waitToTakeBack(s) : stuck(s, r.why);
    // A Mac that was put right before this may have another sender than main has now.
    const again = s.takeBack!.restored.length > 0 && (await k.senderChanged(repo, s.merged!.from, r.sha));
    await change(s.id, [{ kind: "tb-reverted", sha: r.sha, ...(again && { again }) }]);
    return true;
  }
  /** Main's own part: the revert, then its build. True when it went a step further. `down`: the plugin does not run, so
   * an old main that did not build before the fix either ends the repair as taken back: there is nothing to load, and
   * nothing is left halfway. */
  async function mainBack(s: RepairState, repo: string, down = false): Promise<boolean> {
    const { reverted, built } = s.takeBack!;
    if (reverted === null) return revert(s, repo);
    // The fix's own reload may still be building.
    if (built || openReload(s) !== null) return false;
    if (!(await mainReady(repo, reverted))) return waitToTakeBack(s);
    if ((await buildPlugin(gate, repo)) !== null) {
      k.alive();
      if (!down || (await mainBuilt(checksCache(k.ownData), s.merged!.from, await k.bbVersion())) !== false) return stuck(s, BUILD_FAILED);
      await change(s.id, [{ kind: "taken-back" }]);
      return false;
    }
    await change(s.id, [{ kind: "tb-built" }]);
    return true;
  }

  // ---- After the end ----
  function cleanDue(s: RepairState): boolean {
    if (s.step === "live") return ended(s, nowMs());
    if (s.step !== "not-fixed" || s.ending === null) return false;
    // A branch with something private in it is not kept (F25).
    return s.ending.kind === "taken-back" || s.leaks === true || since(s.ending.at) >= KEEP_BRANCH_DAYS * DAY_MS;
  }
  async function keepChange(s: RepairState, repo: string): Promise<void> {
    const path = join(repairsDir(k.ownData), `${s.id}.md`);
    if (existsSync(path) && (await readFile(path, "utf8")).split("\n").includes(CHANGE_HEADING)) return;
    // A command prints this record: what the checks flagged is not kept in it.
    if (s.leaks === true) return appendLog(k.ownData, s.id, `\n${CHANGE_HEADING}\n\nThe change is not kept here: the checks found something private in it.\n`);
    const r = await k.git(repo, ["diff", ...DIFF_ARGS, `${s.base}..${s.merged?.to ?? s.branch}`]);
    if (r.code !== 0) k.log(`Repair ${s.id}: its change could not be read for its record.`);
    await appendLog(k.ownData, s.id, `\n${CHANGE_HEADING}\n\n${r.code === 0 ? r.stdout : "It could not be read."}\n`);
  }

  return { holds, mainReady, reverts, tooLate, merge, merged, mainFirst, takenOff, build, stuck, waitToTakeBack, mainBack, cleanDue, keepChange };
}
