// A repair's state, its steps from start to live or take-back, and its limits. Node-only: no imports
// but types, so the watchdog runs this same file in plain node (F17). Pure: no files.
import type { Outcome, RunEnd, Versions } from "./health.ts";

export const REPAIR_SCHEMA = 1;
export const WORK_LIMIT_MS = 90 * 60_000; // thread work time; waits for a Mac do not count
export const MAX_TRIALS = 6;
export const MAX_STRIKES = 2; // checks 1 to 5 failing twice, at a trial or at ready, ends it
export const MAX_TESTS = 10; // bb lessons repair test, no strike
export const PER_DAY_MAX = 3;
export const PER_FAILURE = 2,
  PER_FAILURE_DAYS = 3;
export const AFTER_TAKE_BACK_MS = 24 * 3_600_000;
export const TRIAL_FRESH_MS = 60 * 60_000; // check 5
export const TRIAL_WAIT_MS = 10 * 60_000; // a trial waits this long for its Mac
export const RESTORE_TELL_MS = 30 * 60_000; // a restore failing this long: the person push (F10)
export const MERGE_RETRY_MS = 15 * 60_000,
  MERGE_TELL_MS = 6 * 3_600_000,
  MERGE_GIVE_UP_MS = 3 * 86_400_000;
export const IDLE_FINISH_MS = 10 * 60_000; // a thread idle this long after one reminder ends the repair
export const NOT_FREE_MS = 24 * 3_600_000; // the trials' Mac never free this long after the start ends the repair
export const OTHER_PROVE_MS = 24 * 3_600_000; // the other Mac's proving, after live
export const RELOAD_STALE_MS = 10 * 60_000; // the watchdog takes over a reload only after this (F6)
export const WATCHDOG_LEFT_MS = 2 * 3_600_000; // a watchdog repair not over by then was left there
export const LIVE_LINE_DAYS = 3,
  KEEP_BRANCH_DAYS = 7,
  KEEP_STATE_DAYS = 30;
export const REPAIR_ID = /^r[a-z2-7]{12}$/;

/** The second review's Claude arguments, the same as CLAUDE_ARGS in src/draft.ts (a test keeps them equal), so the
 * watchdog spawns `claude` the same way runClaude does: no tools, no MCP, no settings, no session kept (F17). */
export const REVIEW_ARGS = (model: string): string[] => ["-p", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--safe-mode", "--no-session-persistence", "--model", model];

/** No @ ever reaches the claude command: "@/path" would put a file from this Mac into the prompt. */
export const noAt = (s: string) => s.replace(/[@\uff20\ufe6b]/g, "(at)");
/** Its environment: attachments off, and a call from inside a Claude Code session does not look like a nested one. */
export function claudeEnv(from: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(from)) if (v !== undefined && k !== "CLAUDECODE") env[k] = v;
  return { ...env, CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" };
}

const DAY_MS = 86_400_000;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

function randomTail(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => BASE32[b & 31]).join("");
}

export function newRepairId(): string {
  return `r${randomTail()}`;
}

/** A trial id ("t...") or a test run id ("x..."). */
export function newRunId(kind: "t" | "x"): string {
  return `${kind}${randomTail()}`;
}

/** The day (yyyy-mm-dd) an instant falls on in a zone. */
export function localDate(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/** One failure, one key: the Mac, the code and the step. */
export const failureKey = (hostId: string, code: string | null, step: string | null) => `${hostId}|${code ?? "-"}|${step ?? "-"}`;

export type Step = "starting" | "working" | "checking" | "merging" | "building" | "installing" | "reloading" | "proving" | "taking-back" | "live" | "not-fixed" | "stuck";
export type Failure = { hostId: string; mac: string; label: string; code: string | null; step: string | null; detail: string | null; at: string; versions: Versions };
/** `note`: more for the repair's record, which the thread is not told. `leaks`: check 3 found something private. */
export type CheckFail = { check: 1 | 2 | 3 | 4 | 5; reason: string; note?: string; leaks?: true };
export type Trial = {
  id: string;
  hostId: string;
  label: string;
  commit: string;
  flags: string[];
  state: "checking" | "waiting" | "installing" | "running" | "restoring" | "done";
  check: CheckFail | null;
  waitWhy: string | null;
  /** When it began to wait for its Mac (TRIAL_WAIT_MS counts from here). */
  waitSince?: string | null;
  installed: boolean;
  /** It goes back to waiting once the old sender is back: a health run was in its way. */
  again?: boolean;
  restoreSince: string | null;
  sendId: string | null;
  end: RunEnd | null;
  startedAt: string;
  endedAt: string | null;
  /** The old sender is still owed, but `clear` let go of the Mac: it is held only while it is worked on (`now`). */
  cleared?: true;
  now?: boolean;
};
/** `files`: only these test files, when given. */
export type TestRun = { id: string; commit: string; files?: string[]; state: "running" | "done"; failures: string[]; problem: string | null; startedAt: string; endedAt: string | null };
/** What going live is doing to a Mac's sender, on disk before it starts; the Mac is held for it. "install": about to
 * start, or not proved done. "restore": the old sender is owed to it (`why`: the failed install's reason, null in a
 * take-back). `commit`: it comes from git, not from the old tree kept there. `cleared`: its repair was cleared by hand
 * with this still owed, so the Mac is held only while it is worked on (`now`). */
export type Changing = { what: "install" | "restore"; why: string | null; at: string; commit?: true; cleared?: true; now?: boolean };
/** The plugin's own reload. `hosts`: every Mac that can send, held until `over`, when its terminal is known to have ended. */
export type Reload = { terminalId: string; at: string; hosts?: string[]; over?: true };
/** Proving runs that were refused before they reached the Mac: the first and the newest of a row of them (R9). */
export type Refusals = { since: string; at: string };
export type MacLive = { hostId: string; label: string; failing: boolean; passedBefore: boolean; installed: boolean; proved: Outcome | null; provingSendId: string | null; changing?: Changing | null; refused?: Refusals | null };
/** `run`: the failed proving run behind `why`, for words with failWords (repair.ts). `reloaded`: the plugin runs again
 * after `reload`. `waitSince`: since when main has been in use by other work. `cleared`: by hand, before main's own part
 * was done: the repair ends once it is. */
export type TakeBack = { why: string; run?: { label: string; end: RunEnd }; reverted: string | null; built: boolean; restored: string[]; reload: Reload | null; reloaded?: boolean; confirmed: boolean; waitSince?: string; cleared?: true };
export type Ending = { kind: "live" | "not-fixed" | "taken-back" | "stuck"; why: string; at: string; note?: string; notFree?: true };
/** `notFree` in an ending: the Mac never came free for a trial, so it was no try at the failure. */
export type RepairState = {
  schema: 1;
  id: string;
  kind: "plugin" | "watchdog";
  rehearsal: boolean;
  failure: Failure;
  also: Failure[];
  step: Step;
  stepAt: string;
  startedAt: string;
  threadId: string | null;
  worktree: string;
  branch: string;
  base: string;
  rebased: boolean;
  seq: number; // every terminal id uses it (terminalId(id, step, seq)); bumped and written before each use (F5 g)
  workMs: number;
  idleSince: string | null;
  reminded: boolean;
  strikes: number;
  tests: TestRun[];
  trials: Trial[];
  reviewed: Record<string, string>; // commit sha -> when checks 1 to 4 passed
  ready: { text: string; commit: string; at: string } | null;
  changes: { sender: boolean; plugin: boolean; page: boolean; tests: string[] } | null;
  merged: { from: string; to: string; commits: string[] } | null;
  /** The first failed check after the last pass before this repair: how long sending was broken counts from here. */
  brokenSince?: string;
  /** From here a fix that is not live within MERGE_GIVE_UP_MS is taken back. */
  mergedAt?: string;
  macs: MacLive[];
  reload: Reload | null;
  /** Times bb did not start the reload's terminal, for the reload it is at. */
  reloadFails?: number;
  mergeWaitSince: string | null;
  takeBack: TakeBack | null;
  ending: Ending | null;
  /** The note of a failed check, kept for the ending. */
  note?: string;
  /** Still to be said to the thread before it is stopped and archived. */
  lastWord?: string | null;
  /** Trials and test runs that are done, still to be told to the working thread. */
  toTell?: string[];
  /** When the thread of an ended repair, or of a fix going live, was stopped and archived. */
  closed?: string;
  /** Macs whose kept old tree is from before main's sender moved: dropped before the next install there. */
  stale?: string[];
  /** The branch holds something private (check 3), so it is not kept after a repair that did not fix it. */
  leaks?: boolean;
  /** The clean-up: when the copy and its branch were removed, and what the installs left on the Macs. */
  copyRemoved?: string;
  treesRemoved?: string;
};
export type RepairEvent =
  | { kind: "spawned"; threadId: string }
  /** `threadId`: a thread was started all the same, and has to be ended. */
  | { kind: "start-failed"; why: string; threadId?: string }
  | { kind: "last-word"; text: string | null }
  | { kind: "thread-closed" }
  | { kind: "work"; ms: number }
  | { kind: "idle"; since: string | null }
  | { kind: "reminded" }
  | { kind: "seq" }
  | { kind: "also"; failure: Failure }
  | { kind: "trial"; trial: Trial }
  | { kind: "trial-moved"; id: string; patch: Partial<Trial> }
  | { kind: "tested"; run: TestRun }
  | { kind: "test-moved"; id: string; patch: Partial<TestRun> }
  /** `changes`: said again after main moved. */
  | { kind: "reviewed"; commit: string; changes?: NonNullable<RepairState["changes"]> }
  | { kind: "strike"; fail: CheckFail }
  | { kind: "ready"; text: string; commit: string }
  | { kind: "passed"; commit: string; changes: NonNullable<RepairState["changes"]> }
  | { kind: "gave-up"; why: string }
  | { kind: "over"; why: string; notFree?: true }
  /** The thread was told that this trial or test run is done. */
  | { kind: "run-told"; id: string }
  | { kind: "main-busy" }
  | { kind: "main-free" }
  | { kind: "main-moved"; base: string; head: string; senderMoved: boolean }
  | { kind: "merged"; from: string; to: string; commits: string[] }
  | { kind: "built" }
  | { kind: "installed"; hostId: string }
  /** `hostId`: the old sender is owed to it. */
  | { kind: "install-failed"; why: string; hostId?: string }
  | { kind: "mac-changing"; hostId: string; changing: Changing | null }
  | { kind: "tree-dropped"; hostId: string }
  | { kind: "reload-started"; terminalId: string; hosts?: string[] }
  /** The reload was not started after all: something had begun just before, or (`failed`) bb did not start it. */
  | { kind: "reload-undone"; failed?: true }
  | { kind: "reload-over"; terminalId: string }
  | { kind: "reloaded" }
  | { kind: "proving-started"; hostId: string; sendId: string }
  /** A proving run that never reached its Mac; `since`: the first of this row of them. */
  | { kind: "proving-refused"; hostId: string; since: string }
  /** `sendId`: null for a run refused before it had one. */
  | { kind: "proved"; hostId: string; sendId: string | null; end: RunEnd; person: boolean }
  | { kind: "take-back"; why: string }
  /** `again`: what was put back on a Mac before this is not what main has now. */
  | { kind: "tb-reverted"; sha: string; again?: boolean }
  | { kind: "tb-built" }
  | { kind: "tb-restored"; hostId: string }
  | { kind: "tb-reload-started"; terminalId: string; hosts?: string[] }
  | { kind: "tb-confirmed" }
  | { kind: "taken-back" }
  | { kind: "stuck"; why: string }
  | { kind: "copy-removed" }
  | { kind: "trees-removed" }
  /** `at`: the Macs an old sender is being put back on this very moment. */
  | { kind: "cleared" };

/** Endings with nothing broken left to tell: by a person's own hand, or the plugin runs again. */
export const CLEARED = "cleared by hand";
export const RUNS_AGAIN = "the plugin runs again";

const STEPS: readonly Step[] = ["starting", "working", "checking", "merging", "building", "installing", "reloading", "proving", "taking-back", "live", "not-fixed", "stuck"];

export function newRepair(a: {
  id: string;
  kind: "plugin" | "watchdog";
  rehearsal: boolean;
  failure: Failure;
  worktree: string;
  branch: string;
  base: string;
  macs: { hostId: string; label: string; passedBefore: boolean }[];
  brokenSince?: string;
  now: Date;
}): RepairState {
  const now = a.now.toISOString();
  const listed = a.macs.some((m) => m.hostId === a.failure.hostId) ? a.macs : [...a.macs, { hostId: a.failure.hostId, label: a.failure.label, passedBefore: false }];
  return {
    schema: 1,
    id: a.id,
    kind: a.kind,
    rehearsal: a.rehearsal,
    failure: a.failure,
    also: [],
    step: "starting",
    stepAt: now,
    startedAt: now,
    threadId: null,
    worktree: a.worktree,
    branch: a.branch,
    base: a.base,
    rebased: false,
    seq: 0,
    workMs: 0,
    idleSince: null,
    reminded: false,
    strikes: 0,
    tests: [],
    trials: [],
    reviewed: {},
    ready: null,
    changes: null,
    merged: null,
    macs: listed.map((m) => ({ hostId: m.hostId, label: m.label, failing: m.hostId === a.failure.hostId, passedBefore: m.passedBefore, installed: false, proved: null, provingSendId: null })),
    reload: null,
    mergeWaitSince: null,
    takeBack: null,
    ending: null,
    ...(a.brokenSince !== undefined && { brokenSince: a.brokenSince }),
  };
}

/** After the build: install when the sender changed, else reload when the plugin or page did, else prove. */
export function afterBuild(s: RepairState): Step {
  return s.changes?.sender ? "installing" : afterInstall(s);
}

export function afterInstall(s: RepairState): Step {
  return s.changes?.plugin || s.changes?.page ? "reloading" : "proving";
}

/** The Macs still to install, the failing ones first (a rehearsal: the failing Mac only). Nothing when the sender did not change. */
export function toInstall(s: RepairState): MacLive[] {
  if (!s.changes?.sender) return [];
  const left = s.macs.filter((m) => !m.installed && (m.failing || !s.rehearsal));
  return [...left.filter((m) => m.failing), ...left.filter((m) => !m.failing)];
}

/** A fix that fails on a failing Mac, or on a Mac that passed before it, does not stay. */
const takesBack = (m: MacLive) => m.proved === "failed" && (m.failing || m.passedBefore);

export function provingVerdict(s: RepairState): "wait" | "live" | "take-back" {
  if (s.macs.some(takesBack)) return "take-back";
  return s.macs.filter((m) => m.failing).every((m) => m.proved === "pass") ? "live" : "wait";
}

/** Trials that count: one whose Mac was never free tried nothing, and one a person came back to says nothing. */
export const trialsUsed = (s: RepairState): number => s.trials.filter((t) => !["not_ready", "user_active", "user_input_during_send"].includes(t.end?.code ?? "")).length;

/** A day after the start the last trial still has not got its Mac: why the repair ends, or null. */
export function macNotFree(s: RepairState, now: number): string | null {
  const last = s.trials.at(-1);
  if (last === undefined || now - Date.parse(s.startedAt) < NOT_FREE_MS) return null;
  return last.state === "waiting" || last.end?.code === "not_ready" ? `the ${last.label} was not free` : null;
}

/** Why the repair must stop now, or null. `head` is the branch's head commit. */
export function overLimits(s: RepairState, head: string): string | null {
  if (s.workMs >= WORK_LIMIT_MS) return "90 minutes of work used";
  const headPassed = s.trials.some((t) => t.commit === head && t.end?.outcome === "pass");
  if (trialsUsed(s) >= MAX_TRIALS && s.trials.every((t) => t.state === "done") && !headPassed) return "6 trials used";
  return null;
}

/** Check 5: a trial of `commit` passed on a failing Mac in the last hour. */
export function trialFresh(s: RepairState, commit: string, now: number): boolean {
  const failing = new Set(s.macs.filter((m) => m.failing).map((m) => m.hostId));
  return s.trials.some((t) => t.commit === commit && t.end?.outcome === "pass" && t.endedAt !== null && now - Date.parse(t.endedAt) <= TRIAL_FRESH_MS && failing.has(t.hostId));
}

/**
 * The Macs a proving run is still owed to: installed, failing or still to install; every Mac for a
 * plugin-only change (the plugin runs for both); a rehearsal, the failing Mac only.
 */
export function toProve(s: RepairState): MacLive[] {
  if (s.rehearsal) return s.macs.filter((m) => m.failing);
  if (!s.changes?.sender) return s.macs;
  const pending = new Set(toInstall(s).map((m) => m.hostId));
  return s.macs.filter((m) => m.installed || m.failing || pending.has(m.hostId));
}

/** Not fixed and stuck are ended; live only once nothing can take it back (F5 i). */
export function ended(s: RepairState, now: number): boolean {
  if (s.step === "not-fixed" || s.step === "stuck") return true;
  if (s.step !== "live") return false;
  if (now - Date.parse(s.stepAt) >= OTHER_PROVE_MS) return true;
  return toProve(s).every((m) => m.proved !== null);
}

const keyOf = (s: RepairState) => failureKey(s.failure.hostId, s.failure.code, s.failure.step);

/** Why no repair may start now for the failure `key`, or null. */
export function startWhy(all: RepairState[], key: string, now: Date, perDay: number, timeZone: string): string | null {
  const t = now.getTime();
  const running = all.find((s) => !ended(s, t));
  if (running) return `A repair is already running (repair ${running.id}).`;
  const stuck = all.find((s) => s.step === "stuck");
  if (stuck) return `Repair ${stuck.id} stopped halfway. A build thread must look at it and run bb lessons repair clear ${stuck.id}.`;
  const today = localDate(now.toISOString(), timeZone);
  if (all.filter((s) => localDate(s.startedAt, timeZone) === today).length >= perDay) return `No more repairs today (${perDay} a day).`;
  const same = all.filter((s) => keyOf(s) === key);
  if (same.filter((s) => s.ending?.notFree !== true && t - Date.parse(s.startedAt) < PER_FAILURE_DAYS * DAY_MS).length >= PER_FAILURE) return "This failure was repaired twice in 3 days. It waits for a person.";
  if (same.some((s) => s.ending?.kind === "taken-back" && t - Date.parse(s.ending.at) < AFTER_TAKE_BACK_MS)) return "A fix for this failure was taken back less than a day ago.";
  return null;
}

export function parseRepair(text: string | null): RepairState | null {
  if (text === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const s = v as Partial<RepairState>;
  const objectOrNull = (x: unknown) => x === null || (typeof x === "object" && !Array.isArray(x));
  const ok =
    s.schema === REPAIR_SCHEMA &&
    typeof s.id === "string" &&
    REPAIR_ID.test(s.id) &&
    typeof s.step === "string" &&
    STEPS.includes(s.step) &&
    typeof s.stepAt === "string" &&
    typeof s.startedAt === "string" &&
    typeof s.failure === "object" &&
    s.failure !== null &&
    Array.isArray(s.macs) &&
    Array.isArray(s.trials) &&
    Array.isArray(s.tests) &&
    Array.isArray(s.also) &&
    typeof s.reviewed === "object" &&
    s.reviewed !== null &&
    !Array.isArray(s.reviewed) &&
    Object.values(s.reviewed).every((x) => typeof x === "string") &&
    [s.takeBack, s.ready, s.changes, s.merged, s.reload, s.ending].every(objectOrNull);
  return ok ? (s as RepairState) : null;
}

// The words the watchdog says too (F17).

export type Push = { key: string; title: string; body: string };
export type PushKind = "person" | "not-fixed" | "taken-back" | "waiting" | "cap" | "twice" | "stuck" | "worth" | "restore" | "plugin-down" | "plugin-fixed";
/** `check`: only the daily check waits for the person, not sending. */
type PushArgs = { id?: string; hostId?: string; key?: string; day?: string; label: string; F?: string; action?: string; check?: boolean; what?: string; because?: "page" | "day" | "test" };

/** bb cuts a push's title and body at these. */
const TITLE_MAX = 80,
  BODY_MAX = 180,
  FIX_MAX = 80;

/** The first sentence of the AI's ready text: one line, at most 80 characters, no full stop. */
export function fixWords(readyText: string): string {
  const line = readyText.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  const first = line.split(/[.!?](?= |$)/)[0];
  return first.slice(0, FIX_MAX).replace(/[. ]+$/, "");
}

const because = (a: PushArgs) =>
  a.because === "page" ? "It changes what you see on the page or in a command." : a.because === "day" ? `Sending from the ${a.label} was broken for more than a day.` : "A test was changed to follow WhatsApp.";

const PUSHES: Record<PushKind, (a: PushArgs) => Push> = {
  person: (a) => ({ key: `person:${a.hostId}:${a.action}`, title: `Lessons: the ${a.label} needs you`, body: `${(a.action ?? "").replace(/^./, (c) => c.toUpperCase())}. ${a.check ? `The ${a.label} can't be checked` : `Sending from the ${a.label} waits`} until then.` }),
  "not-fixed": (a) => ({ key: `not-fixed:${a.id}`, title: `Lessons: the ${a.label}'s sender is broken`, body: `The repair could not fix it (${a.F}). Sending from the ${a.label} may not work. Ask a build thread to look at repair ${a.id}.` }),
  "taken-back": (a) => ({ key: `taken-back:${a.id}`, title: "Lessons: a fix was taken back", body: `The fix for the ${a.label} did not work after it went live, so it was undone. Sending from the ${a.label} may not work. Ask a build thread to look at repair ${a.id}.` }),
  waiting: (a) => ({ key: `waiting:${a.id}`, title: "Lessons: a fix is waiting", body: `A fix for the ${a.label} has waited 6 hours to go live because other work on the plugin is not finished. Repair ${a.id}.` }),
  cap: (a) => ({ key: `cap:${a.day}`, title: "Lessons: no more repairs today", body: `The ${a.label} still fails (${a.F}) and today's repair limit is reached. Ask a build thread to look.` }),
  twice: (a) => ({ key: `twice:${a.key}`, title: "Lessons: the same failure keeps coming back", body: `The ${a.label} failed the same way after 2 repairs in 3 days (${a.F}). Ask a build thread to look.` }),
  stuck: (a) => ({ key: `stuck:${a.id}`, title: "Lessons: a repair stopped halfway", body: `Ask a build thread to look at repair ${a.id}. No new repair starts until then.` }),
  "plugin-down": (a) => ({ key: `plugin-down:${a.id}`, title: "Lessons is not running", body: a.id === undefined ? "bb could not start the Lessons plugin. Ask a build thread to look." : `bb could not start the Lessons plugin and the repair could not fix it. Ask a build thread to look at repair ${a.id}.` }),
  "plugin-fixed": (a) => ({ key: `worth:${a.id}`, title: "Lessons: fixed by itself", body: `The Lessons plugin stopped loading after a bb update and was fixed. Repair ${a.id}.` }),
  restore: (a) => ({
    key: `restore:${a.id}:${a.hostId}`,
    title: `Lessons: the ${a.label} has a test sender on it`,
    body: `The repair could not put the old sender back on the ${a.label} for 30 minutes. Sending from the ${a.label} waits until then. Check it is on, unlocked and online.`,
  }),
  worth: (a) => ({ key: `worth:${a.id}`, title: "Lessons: fixed by itself", body: `${fixWords(a.what ?? "")}. ${because(a)}` }),
};

/** A push's words, and the key that keeps it to once per problem. */
export function pushFor(kind: PushKind, a: PushArgs): Push {
  const p = PUSHES[kind](a);
  return { key: p.key, title: p.title.slice(0, TITLE_MAX), body: p.body.slice(0, BODY_MAX) };
}

/** Owed for as long as a repair that was cleared by hand takes: the Mac is held only while something of ours may run
 * there (`now`). */
export const loose = (m: MacLive) => m.changing?.cleared === true;

const overdue = (at: string | null, now: number) => at !== null && now - Date.parse(at) >= RESTORE_TELL_MS;
/** A trial's old sender that could not be put back for a while, and `clear` did not let go of yet. */
export const lateTrial = (t: Trial, now: number) => t.state === "restoring" && t.cleared !== true && overdue(t.restoreSince, now);
/** The same from going live. */
export const lateMac = (m: MacLive, now: number) => m.changing?.what === "restore" && !loose(m) && overdue(m.changing.at, now);
/** The Macs whose old sender is overdue, by label: `clear` takes such a repair (A5). */
export const lateRestores = (s: RepairState, now: number): string[] => [...new Set([...s.trials.filter((t) => lateTrial(t, now)), ...s.macs.filter((m) => lateMac(m, now))].map((x) => x.label))];

/** What going live has to say on the phone now; told.json keeps each to once. */
export function livePushes(s: RepairState, now: number): Push[] {
  const { id, failure, ending } = s;
  const { label } = failure;
  const out: Push[] = [];
  if ((s.step === "merging" || s.step === "building" || s.step === "reloading") && s.mergeWaitSince !== null && now - Date.parse(s.mergeWaitSince) >= MERGE_TELL_MS) out.push(pushFor("waiting", { id, label }));
  if (s.step === "stuck") out.push(pushFor("stuck", { id, label }));
  if (ending?.kind === "taken-back" && now - Date.parse(ending.at) < DAY_MS) out.push(pushFor("taken-back", { id, label }));
  for (const m of s.macs) if (lateMac(m, now)) out.push(pushFor("restore", { id, hostId: m.hostId, label: m.label }));
  if (s.step === "live" && now - Date.parse(s.stepAt) < DAY_MS) {
    const because = s.changes?.page ? "page" : Date.parse(s.stepAt) - Date.parse(s.brokenSince ?? failure.at) > DAY_MS ? "day" : (s.changes?.tests.length ?? 0) > 0 ? "test" : null;
    if (because !== null) out.push(pushFor("worth", { id, label, what: s.ready?.text, because }));
  }
  return out;
}

/** The plugin ran again before the watchdog loaded its fix, so nobody knows that the fix did it. */
export const neverLoaded = (s: RepairState) => s.kind === "watchdog" && s.reload === null;

/** The refusals of startWhy that are told, and once: the rest is a repair running, or one stopped halfway. */
export const refusedBy = (why: string): "cap" | "twice" | "taken-back" | null =>
  why.startsWith("No more repairs today") ? "cap" : why.startsWith("This failure was repaired twice") ? "twice" : why.startsWith("A fix for this failure was taken back") ? "taken-back" : null;

// The steps.

const to = (s: RepairState, step: Step, now: string, patch: Partial<RepairState> = {}): RepairState => ({
  ...s,
  // What is not told by then has nobody to be told to.
  ...(step === "working" || s.toTell === undefined ? {} : { toTell: [] }),
  ...patch,
  step,
  stepAt: step === s.step ? s.stepAt : now,
});
/** A run is done while the AI works: it is told, and its reminder starts again, in the write that ends the run (A2). */
const news = (s: RepairState, id: string, was: string | undefined, now: string | undefined): Partial<RepairState> =>
  s.step === "working" && was !== undefined && was !== "done" && now === "done" ? { toTell: [...(s.toTell ?? []), id], reminded: false, idleSince: null } : {};
const end = (s: RepairState, kind: Ending["kind"], why: string, now: string, patch: Partial<RepairState> = {}): RepairState =>
  to(s, kind === "stuck" ? "stuck" : "not-fixed", now, { ...patch, ending: { kind, why, at: now, ...(kind === "not-fixed" && s.note !== undefined ? { note: s.note } : {}) } });
/** The old sender is owed to a Mac with the fix on it, or half on it, from now. */
const owed = (m: MacLive, why: string | null, at: string): Changing | null => (m.changing?.what === "restore" ? m.changing : m.installed || m.changing != null ? { what: "restore", why, at } : null);
/** The Macs' send ids are cleared: the next one is the run that confirms the take-back. */
const takeBack = (s: RepairState, why: string, now: string, run?: TakeBack["run"]): RepairState =>
  to(s, "taking-back", now, {
    mergeWaitSince: null,
    reloadFails: 0,
    macs: s.macs.map((m) => {
      const changing = owed(m, null, now);
      return { ...m, provingSendId: null, ...(m.refused != null && { refused: null }), ...(changing === null ? {} : { changing }) };
    }),
    takeBack: { why, ...(run && { run }), reverted: null, built: false, restored: [], reload: null, confirmed: false },
  });
const provingStarted = (s: RepairState, hostId: string, sendId: string): RepairState => ({ ...s, macs: s.macs.map((m) => (m.hostId !== hostId ? m : { ...m, provingSendId: sendId, ...(m.refused != null && { refused: null }) })) });
const macPatch = (s: RepairState, hostId: string, patch: Partial<MacLive>): MacLive[] => s.macs.map((m) => (m.hostId === hostId ? { ...m, ...patch } : m));

function strike(s0: RepairState, fail: CheckFail, now: string): RepairState {
  // The checks run in the order 1, 3, 4, 2, 5: one that fails after check 3 means nothing private is there now.
  const leaks = fail.check === 1 ? s0.leaks : fail.leaks === true;
  const s = { ...s0, ...(leaks === undefined ? {} : { leaks }), ...(fail.note === undefined ? {} : { note: fail.note }) };
  const strikes = s.strikes + 1;
  if (strikes >= MAX_STRIKES) return end(s, "not-fixed", `checks failed twice: check ${fail.check}: ${fail.reason}`, now, { strikes });
  return to(s, "working", now, { strikes });
}

/** The take-back words for a failed proving run. failWords is not node-only, so the code and step stand in for it. */
function provedWhy(label: string, e: RunEnd): string {
  const what = e.code === "refused" ? (e.detail ?? "refused") : `${e.step ?? "run"} ${e.code ?? "failed"}`;
  return `the test run on the ${label} failed (${what})`;
}

function proved(s: RepairState, e: Extract<RepairEvent, { kind: "proved" }>, now: Date): RepairState {
  const m = s.macs.find((x) => x.hostId === e.hostId);
  // A person's failure or an interrupted run proves nothing: it is proved again later (F13).
  if (!m || e.person || e.end.outcome === "interrupted") return s;
  const next = { ...s, macs: macPatch(s, e.hostId, { proved: e.end.outcome, provingSendId: e.sendId }) };
  const at = now.toISOString();
  if (s.step === "live") {
    const late = now.getTime() - Date.parse(s.stepAt) >= OTHER_PROVE_MS;
    if (e.end.outcome === "failed" && !m.failing && m.passedBefore && !late) return takeBack(next, provedWhy(m.label, e.end), at, { label: m.label, end: e.end });
    return next;
  }
  // Before this run nothing took it back, so a take-back now is this Mac's run.
  const verdict = provingVerdict(next);
  if (verdict === "take-back") return takeBack(next, provedWhy(m.label, e.end), at, { label: m.label, end: e.end });
  return verdict === "live" ? to(next, "live", at) : next;
}

const installed = (s: RepairState, hostId: string): RepairState => ({ ...s, macs: macPatch(s, hostId, { installed: true, changing: null }) });
const reviewed = (s: RepairState, commit: string, at: string): RepairState => ({ ...s, reviewed: { ...s.reviewed, [commit]: at }, ...(s.leaks === undefined ? {} : { leaks: false }) });
const mainBusy = (s: RepairState, at: string): RepairState => (s.mergeWaitSince === null ? { ...s, mergeWaitSince: at } : s);
/** The plugin's reload: its terminal is on record, or was not started after all. */
const started = (e: { terminalId: string; hosts?: string[] }, at: string): Reload => ({ terminalId: e.terminalId, at, ...(e.hosts && { hosts: e.hosts }) });
const undone = (s: RepairState, failed?: true): RepairState => (failed ? { ...s, reloadFails: (s.reloadFails ?? 0) + 1 } : s);
const isOver = (r: Reload | null, id: string): Reload | null => (r?.terminalId === id ? { ...r, over: true } : r);
const mainFree = (s: RepairState): RepairState => (s.mergeWaitSince === null ? s : { ...s, mergeWaitSince: null });
/** `clear`: the old senders stay owed, and what was halfway ends. The Macs stay held (`now`) until the server has proved
 * that nothing of ours runs there: a command of an earlier try still may, or a try has just begun (N1). `all`: from
 * stuck, which has no other way out; else only what is overdue. */
function cleared(s: RepairState, all: boolean, now: Date): RepairState {
  const [t, at] = [now.getTime(), now.toISOString()];
  if (!all && lateRestores(s, t).length === 0) return s;
  const mark = { cleared: true, now: true } as const;
  const patch = {
    macs: s.macs.map((m): MacLive => (m.changing != null && (all || lateMac(m, t)) ? { ...m, changing: { ...m.changing, ...mark } } : m)),
    ...(s.trials.some((x) => x.state === "restoring") && { trials: s.trials.map((x): Trial => (x.state === "restoring" && (all || lateTrial(x, t)) ? { ...x, ...mark } : x)) }),
  };
  const next = { ...s, ...patch };
  if (s.step === "not-fixed" || s.step === "live") return next;
  const tb = s.takeBack;
  // Main still has the fix, or a part of it: that is taken off first.
  if (s.step === "taking-back" && tb !== null && !mainPartDone(s)) return { ...next, takeBack: { ...tb, cleared: true } };
  return end(next, "not-fixed", CLEARED, at);
}
/** Main's own part of a take-back: the revert, its build and the plugin's reload. */
export const mainPartDone = (s: RepairState): boolean => s.takeBack?.reverted != null && s.takeBack.built && (!(s.changes?.plugin || s.changes?.page) || s.takeBack.reloaded === true);
const noWait = ({ waitSince: _, ...tb }: TakeBack): TakeBack => tb;

/** One event applied to a repair. An event its step does not take returns `s` itself. */
export function advance(s: RepairState, e: RepairEvent, now: Date): RepairState {
  const at = now.toISOString();
  if (e.kind === "seq") return { ...s, seq: s.seq + 1 };
  if (e.kind === "last-word") return { ...s, lastWord: e.text };
  if (e.kind === "thread-closed") return { ...s, closed: at };
  // A Mac's sender is put right whatever its repair came to, and the clean-up comes after the end.
  if (e.kind === "mac-changing") return { ...s, macs: macPatch(s, e.hostId, { changing: e.changing }) };
  if (e.kind === "proving-refused") return { ...s, macs: macPatch(s, e.hostId, { refused: { since: e.since, at } }) };
  if (e.kind === "tree-dropped") return { ...s, stale: (s.stale ?? []).filter((h) => h !== e.hostId) };
  if (e.kind === "reload-over") return { ...s, reload: isOver(s.reload, e.terminalId), ...(s.takeBack === null ? {} : { takeBack: { ...s.takeBack, reload: isOver(s.takeBack.reload, e.terminalId) } }) };
  if (e.kind === "tb-restored") {
    const tb = s.takeBack;
    return { ...s, macs: macPatch(s, e.hostId, { changing: null }), ...(tb === null || tb.restored.includes(e.hostId) ? {} : { takeBack: { ...tb, restored: [...tb.restored, e.hostId] } }) };
  }
  if (e.kind === "install-failed" && e.hostId !== undefined) s = { ...s, macs: macPatch(s, e.hostId, { changing: { what: "restore", why: e.why, at } }) };
  if (e.kind === "copy-removed") return { ...s, copyRemoved: at };
  if (e.kind === "trees-removed") return { ...s, treesRemoved: at };
  // A repair that ended as not fixed, or went live, has nothing halfway done.
  if (e.kind === "stuck") return s.step === "not-fixed" || s.step === "live" ? s : end(s, "stuck", e.why, at);
  // One the watchdog left unfinished has no Mac to put right, whatever its step.
  if (e.kind === "cleared" && s.kind === "watchdog" && !ended(s, now.getTime())) return end(s, "not-fixed", CLEARED, at);
  if (e.kind === "cleared") return cleared(s, s.step === "stuck", now);
  // A trial or a test run can finish after its step (a restore retried for a while, F10): its record is always kept.
  if (e.kind === "run-told") return { ...s, toTell: (s.toTell ?? []).filter((id) => id !== e.id) };
  if (e.kind === "trial-moved") return { ...s, ...news(s, e.id, s.trials.find((t) => t.id === e.id)?.state, e.patch.state), trials: s.trials.map((t) => (t.id === e.id ? { ...t, ...e.patch } : t)) };
  if (e.kind === "test-moved") return { ...s, ...news(s, e.id, s.tests.find((t) => t.id === e.id)?.state, e.patch.state), tests: s.tests.map((t) => (t.id === e.id ? { ...t, ...e.patch } : t)) };
  switch (s.step) {
    case "starting":
      if (e.kind === "spawned") return to(s, "working", at, { threadId: e.threadId });
      if (e.kind === "start-failed") return end(s, "not-fixed", e.why, at, { threadId: e.threadId ?? null });
      if (e.kind === "over") return end(s, "not-fixed", e.why, at);
      return s;
    case "working":
      switch (e.kind) {
        case "work":
          return { ...s, workMs: s.workMs + e.ms };
        case "idle":
          return { ...s, idleSince: e.since };
        case "reminded":
          return { ...s, reminded: true };
        case "also":
          return { ...s, also: [...s.also, e.failure], macs: macPatch(s, e.failure.hostId, { failing: true }) };
        case "trial":
          return { ...s, trials: [...s.trials, e.trial] };
        case "tested":
          return { ...s, tests: [...s.tests, e.run] };
        case "reviewed":
          return reviewed(s, e.commit, at);
        case "strike":
          return strike(s, e.fail, at);
        case "ready":
          return to(s, "checking", at, { idleSince: null, ready: { text: e.text, commit: e.commit, at } });
        case "gave-up":
          return end(s, "not-fixed", e.why, at);
        case "over": {
          const over = end(s, "not-fixed", e.why, at);
          return e.notFree ? { ...over, ending: { ...over.ending!, notFree: true } } : over;
        }
        default:
          return s;
      }
    case "checking":
      if (e.kind === "passed") return to(reviewed(s, e.commit, at), "merging", at, { changes: e.changes });
      if (e.kind === "strike") return strike(s, e.fail, at);
      if (e.kind === "over") return end(s, "not-fixed", e.why, at);
      return s;
    case "merging":
      if (e.kind === "main-busy") return mainBusy(s, at);
      if (e.kind === "main-free") return mainFree(s);
      if (e.kind === "main-moved") {
        if (s.rebased) return end(s, "not-fixed", "main moved twice", at);
        // Main's new sender may be on the Macs by now: what a trial kept there as the old one no longer is.
        if (e.senderMoved) return to(s, "working", at, { rebased: true, base: e.base, reminded: false, idleSince: null, mergeWaitSince: null, stale: [...new Set(s.trials.map((t) => t.hostId))] });
        return { ...s, rebased: true, base: e.base, ready: s.ready && { ...s.ready, commit: e.head } };
      }
      // Checks 1 to 4 run again on the new head after main moved.
      if (e.kind === "reviewed") return { ...reviewed(s, e.commit, at), ...(e.changes === undefined ? {} : { changes: e.changes }) };
      if (e.kind === "strike") return strike(s, e.fail, at);
      if (e.kind === "merged") return to(s, "building", at, { merged: { from: e.from, to: e.to, commits: e.commits }, mergedAt: at, mergeWaitSince: null });
      if (e.kind === "over") return end(s, "not-fixed", e.why, at);
      return s;
    case "building":
      if (e.kind === "built") return to(s, afterBuild(s), at, { mergeWaitSince: null });
      // Main holds the fix by now: waiting on main for the build is timed as in merging, and giving up takes the fix back.
      if (e.kind === "main-busy") return mainBusy(s, at);
      if (e.kind === "main-free") return mainFree(s);
      if (e.kind === "take-back" || e.kind === "over") return takeBack(s, e.why, at);
      return s;
    case "installing":
      if (e.kind === "installed") {
        const next = installed(s, e.hostId);
        return next.macs.every((m) => !m.failing || m.installed) ? to(next, afterInstall(next), at) : next;
      }
      if (e.kind === "install-failed" || e.kind === "take-back") return takeBack(s, e.why, at);
      return s;
    case "reloading":
      if (e.kind === "installed") return installed(s, e.hostId);
      // Main is looked at again before the reload, with the same timers (F12).
      if (e.kind === "main-busy") return mainBusy(s, at);
      if (e.kind === "main-free") return mainFree(s);
      if (e.kind === "reload-started") return { ...s, reload: started(e, at) };
      if (e.kind === "reload-undone") return { ...undone(s, e.failed), reload: null };
      if (e.kind === "reloaded") return to(s, "proving", at, { mergeWaitSince: null });
      if (e.kind === "take-back" || e.kind === "install-failed" || e.kind === "over") return takeBack(s, e.why, at);
      return s;
    case "proving":
    case "live":
      // The other Mac is installed during the later steps, when it is free.
      if (e.kind === "installed") return installed(s, e.hostId);
      if (e.kind === "proving-started") return provingStarted(s, e.hostId, e.sendId);
      if (e.kind === "proved") return proved(s, e, now);
      // A live fix can be taken back until it ended (every Mac proved, or a day).
      if ((e.kind === "take-back" || e.kind === "install-failed") && !(s.step === "live" && ended(s, now.getTime()))) return takeBack(s, e.why, at);
      return s;
    case "taking-back": {
      const tb = s.takeBack;
      if (tb === null) return s;
      switch (e.kind) {
        // An install that finished after all: the restore must cover that Mac too.
        case "installed":
          return { ...s, macs: macPatch(s, e.hostId, { installed: true, changing: { what: "restore", why: null, at } }) };
        case "proving-started":
          return provingStarted(s, e.hostId, e.sendId);
        case "tb-reverted":
          return {
            ...s,
            takeBack: { ...noWait(tb), reverted: e.sha, ...(e.again && { restored: [] }) },
            ...(e.again && { macs: s.macs.map((m): MacLive => (tb.restored.includes(m.hostId) ? { ...m, changing: { what: "restore", why: null, at, ...(tb.cleared && { cleared: true }) } } : m)) }),
          };
        case "tb-built":
          return { ...s, takeBack: { ...noWait(tb), built: true } };
        case "tb-reload-started":
          return { ...s, takeBack: { ...noWait(tb), reload: started(e, at) } };
        case "reload-undone":
          return { ...undone(s, e.failed), takeBack: { ...tb, reload: null } };
        case "reloaded":
          return { ...s, takeBack: { ...tb, reloaded: true } };
        case "main-busy":
          return tb.waitSince === undefined ? { ...s, takeBack: { ...tb, waitSince: at } } : s;
        case "main-free":
          return tb.waitSince === undefined ? s : { ...s, takeBack: noWait(tb) };
        case "tb-confirmed":
          return { ...s, takeBack: { ...tb, confirmed: true } };
        case "taken-back":
          return tb.cleared ? end(s, "not-fixed", CLEARED, at) : end(s, "taken-back", tb.why, at);
        default:
          return s;
      }
    }
    case "stuck":
    case "not-fixed":
      return s;
  }
}
