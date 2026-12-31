// The daily health check's record: what each Mac's dry run came to, the retry
// marks, the day close, the shape of health.json, when a Mac is due and ready
// without getting in a send's way, and the words Notices and the CLI say. Pure: no files.
import { dayText } from "./calendar";
import { whyNot, type MacCheck } from "./pick-mac";
import { SEND_BUSY, timeIn } from "./send-words";
import type { SendRow } from "./sends";
import { addDays, utcToWall } from "./tz";

export const HEALTH_SCHEMA = 1;
export const KEEP_DAYS = 30;
/** Automatic runs per Mac per day, interrupted included. */
export const MAX_AUTO_RUNS = 4;
/** A run with no send id older than this never started. */
export const START_GRACE_MS = 2 * 60_000;
export const INTERRUPT_CODES = ["user_active", "user_input_during_send", "idle_unreadable"];
/** How long a send's result may still land: the same value as SEND_WAIT_MS in server.ts. */
export const RESULT_WAIT_MS = 6 * 60 * 1000;
/** Between two automatic runs on one Mac. */
export const RUN_GAP_MS = 15 * 60_000;
/** Inside the window, Macs are read this often for version changes. */
export const VERSION_READ_MS = 15 * 60_000;
/** Every Mac: untouched 4 minutes. */
export const IDLE_NEED_SECONDS = 240;

export type Outcome = "pass" | "failed" | "interrupted";
/** "repair": a repair's proving run (src/repair-server.ts). It and "asked" are not counted in the day's automatic runs. */
export type RunWhy = "daily" | "retry" | "version" | "asked" | "repair";
export type Versions = { whatsapp: string | null; macos: string | null; bb: string | null };
export type HealthRun = {
  at: string;
  hostId: string;
  mac: string;
  why: RunWhy;
  sendId: string | null;
  outcome: Outcome;
  code: string | null;
  step: string | null;
  detail: string | null;
  versions: Versions;
};
/** `dueSoon`: the mark this run took over; an interrupted run gives it back. */
export type Running = { startedAt: string; sendId: string | null; why: RunWhy; versions: Versions; dueSoon?: string };
export type MacHealth = {
  hostId: string;
  /** readMacs name ("MacBook Air"). */
  mac: string;
  /** The settings word, capitalised ("Air"). */
  label: string;
  /** The local date autoRuns and fails are for. */
  day: string | null;
  /** Today's counts; `fails` since the last pass. Interrupted runs add to autoRuns only. */
  autoRuns: number;
  fails: number;
  /** The last pass, any day. */
  passAt: string | null;
  /** Marked failed; stays until a later pass. */
  failed: HealthRun | null;
  running: Running | null;
  waiting: { why: string; since: string } | null;
  /** A real send failed here at this time: a check is due at once, even after a pass today. */
  dueSoon: string | null;
  notChecked: { days: number; lastDay: string; why: string } | null;
  closedDay: string | null;
  /** The versions at the last finished run. */
  seen: Versions | null;
  last: HealthRun | null;
};
export type HealthState = { schema: 1; versionReadAt: string | null; macs: Record<string, MacHealth>; runs: HealthRun[] };
export type RunEnd = { outcome: Outcome; code: string | null; step: string | null; detail: string | null };

export function freshHealth(): HealthState {
  return { schema: HEALTH_SCHEMA, versionReadAt: null, macs: {}, runs: [] };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** health.json's text as a state; a file that can't be used gives a fresh one. */
export function parseHealth(text: string | null): HealthState {
  let raw: unknown;
  try {
    raw = JSON.parse(text ?? "null");
  } catch {
    return freshHealth();
  }
  if (!isObject(raw) || raw.schema !== HEALTH_SCHEMA) return freshHealth();
  const macs = (isObject(raw.macs) ? Object.entries(raw.macs) : []).flatMap(([id, m]) => (isObject(m) && typeof m.hostId === "string" ? [[id, { ...m, dueSoon: typeof m.dueSoon === "string" ? m.dueSoon : null }]] : []));
  const runs = Array.isArray(raw.runs) ? raw.runs.filter((r) => isObject(r) && typeof r.at === "string") : [];
  return {
    schema: HEALTH_SCHEMA,
    versionReadAt: typeof raw.versionReadAt === "string" ? raw.versionReadAt : null,
    macs: Object.fromEntries(macs) as Record<string, MacHealth>,
    runs: runs as HealthRun[],
  };
}

const blankMac = (hostId: string, mac: string, label: string): MacHealth => ({
  hostId,
  mac,
  label,
  day: null,
  autoRuns: 0,
  fails: 0,
  passAt: null,
  failed: null,
  running: null,
  waiting: null,
  dueSoon: null,
  notChecked: null,
  closedDay: null,
  seen: null,
  last: null,
});

/** The listed Macs only, in the listed order, each keeping what is known about it. */
export function ensureMacs(s: HealthState, macs: { hostId: string; mac: string; label: string }[]): HealthState {
  const entries = macs.map(({ hostId, mac, label }) => [hostId, { ...(s.macs[hostId] ?? blankMac(hostId, mac, label)), mac, label }] as const);
  return { ...s, macs: Object.fromEntries(entries) };
}

export function trimRuns(runs: HealthRun[], now: Date): HealthRun[] {
  const oldest = now.getTime() - KEEP_DAYS * 24 * 60 * 60_000;
  return runs.filter((r) => Date.parse(r.at) >= oldest);
}

export function rollDay(m: MacHealth, today: string): MacHealth {
  return m.day === today ? m : { ...m, day: today, autoRuns: 0, fails: 0 };
}

/** The day to close now, or null. `time` and `until` are hh:mm. */
export function whenClose(m: MacHealth, today: string, time: string, until: string): string | null {
  // A day that ended while the server was off, or before the tick at `until`.
  if (m.day !== null && m.day < today && m.closedDay !== m.day) return m.day;
  return time >= until && m.closedDay !== today ? today : null;
}

export function closeDay(m: MacHealth, day: string, runs: HealthRun[], timeZone: string): MacHealth {
  const last = runs.filter((r) => r.hostId === m.hostId && r.outcome !== "interrupted" && utcToWall(r.at, timeZone).date === day).at(-1);
  if (last !== undefined) {
    return { ...m, closedDay: day, failed: last.outcome === "failed" ? last : m.failed, notChecked: null };
  }
  const days = m.notChecked?.lastDay === addDays(day, -1) ? m.notChecked.days + 1 : 1;
  return { ...m, closedDay: day, notChecked: { days, lastDay: day, why: m.waiting?.why ?? "not ready" } };
}

/** What a dry run's send row came to, or null while its result may still come. */
export function classifyRow(row: Pick<SendRow, "state" | "code" | "createdAt">, now: number): { outcome: Outcome; code: string | null } | null {
  const { state, code } = row;
  if (state === "handing" || state === "handed") return null;
  if (state === "unknown" && (code === "no_reply" || code === "stopped_mid_send") && now - Date.parse(row.createdAt) <= RESULT_WAIT_MS) return null;
  if (state === "dry" && code === "dry_stop") return { outcome: "pass", code };
  const interrupted = (state === "failed" && code !== null && INTERRUPT_CODES.includes(code)) || (state === "unknown" && code === "stopped_mid_send");
  return { outcome: interrupted ? "interrupted" : "failed", code };
}

/** What a send refused before it began came to. */
export function classifyRefusal(message: string, notReadyNow: string | null): RunEnd {
  if (notReadyNow !== null) return { outcome: "interrupted", code: "not_ready", step: null, detail: notReadyNow };
  if (message === SEND_BUSY) return { outcome: "interrupted", code: "busy", step: null, detail: null };
  return { outcome: "failed", code: "refused", step: null, detail: message.slice(0, 200) };
}

/** Marks a run started. The caller writes the file right after, so the run is counted before it starts. */
export function begin(m: MacHealth, why: RunWhy, versions: Versions, now: Date): MacHealth {
  return {
    ...m,
    running: { startedAt: now.toISOString(), sendId: null, why, versions, ...(m.dueSoon === null ? {} : { dueSoon: m.dueSoon }) },
    autoRuns: why === "asked" || why === "repair" ? m.autoRuns : m.autoRuns + 1,
    waiting: null,
    dueSoon: null,
  };
}

export function abandoned(m: MacHealth, now: number): boolean {
  return m.running !== null && m.running.sendId === null && now - Date.parse(m.running.startedAt) > START_GRACE_MS;
}

/** Records how a Mac's running check ended. Unchanged when nothing is running, or `sendId` is another run's. */
export function finish(s: HealthState, hostId: string, end: RunEnd, now: Date, sendId?: string): HealthState {
  const m = s.macs[hostId];
  const running = m?.running;
  if (!running || (sendId !== undefined && sendId !== running.sendId)) return s;
  const at = now.toISOString();
  const run: HealthRun = { at, hostId, mac: m.mac, why: running.why, sendId: running.sendId, ...end, versions: running.versions };
  // An interrupted run proved nothing, so a version change stays due for the next run.
  const next: MacHealth = { ...m, last: run, seen: end.outcome === "interrupted" ? m.seen : running.versions, running: null };
  if (end.outcome === "pass") {
    Object.assign(next, { passAt: at, fails: 0, failed: null, notChecked: null, waiting: null });
  } else if (end.outcome === "failed") {
    const fails = m.fails + 1;
    Object.assign(next, { fails, failed: fails >= 2 ? run : m.failed, notChecked: null, waiting: null });
  } else {
    next.waiting = { why: interruptWords(end.code, end.detail), since: at };
    next.dueSoon = m.dueSoon ?? running.dueSoon ?? null;
  }
  return { ...s, macs: { ...s.macs, [hostId]: next }, runs: [...trimRuns(s.runs, now), run] };
}

/** Sets or clears why a check is waiting; the same reason keeps its start. */
export function setWaiting(m: MacHealth, why: string | null, now: Date): MacHealth {
  if (why === null) return { ...m, waiting: null };
  return { ...m, waiting: { why, since: m.waiting?.why === why ? m.waiting.since : now.toISOString() } };
}

/** Why a run was interrupted, in plain words. */
export function interruptWords(code: string | null, detail: string | null): string {
  switch (code) {
    case "user_active":
    case "user_input_during_send":
      return "in use";
    case "idle_unreadable":
      return "can't tell if it's in use";
    case "not_ready":
      return detail ?? "not ready";
    case "busy":
      return "another test run";
    case "stopped_mid_send":
    case "not_started":
      return "bb restarted";
    default:
      return "stopped";
  }
}

export type Window = { from: string; until: string };
export type DueContext = { today: string; time: string; now: number; window: Window; timeZone: string };

/** `from` is in the window, `until` is not. All hh:mm. */
export function inWindow(time: string, w: Window): boolean {
  return w.from <= time && time < w.until;
}

/** A version both know and disagree on. Nothing seen yet is not a change. */
export function versionsChanged(seen: Versions | null, now: Versions): boolean {
  if (seen === null) return false;
  return (["whatsapp", "macos", "bb"] as const).some((k) => seen[k] !== null && now[k] !== null && seen[k] !== now[k]);
}

/** Why an automatic run is due on this Mac now, or null. `m`'s counts are for `ctx.today` (rollDay). */
export function dueWhy(m: MacHealth, ctx: DueContext, versions: Versions | null): RunWhy | null {
  if (!inWindow(ctx.time, ctx.window) || m.running !== null || m.autoRuns >= MAX_AUTO_RUNS) return null;
  if (m.last !== null && ctx.now - Date.parse(m.last.at) < RUN_GAP_MS) return null;
  if (versions !== null && versionsChanged(m.seen, versions)) return "version";
  if (m.dueSoon !== null) return "retry";
  if (m.fails >= 2) return null;
  // Before the pass: a run that failed after today's pass still gets its retry.
  if (m.fails === 1) return "retry";
  return m.passAt !== null && utcToWall(m.passAt, ctx.timeZone).date === ctx.today ? null : "daily";
}

/**
 * Whether the Macs are worth reading now: a listed Mac's run is due, or the versions are old.
 * A Mac health.json keeps but settings.md no longer lists is never due.
 */
export function needsRead(s: HealthState, ctx: DueContext, listed: string[]): boolean {
  if (!inWindow(ctx.time, ctx.window)) return false;
  if (Object.values(s.macs).some((m) => listed.includes(m.hostId) && dueWhy(m, ctx, null) !== null)) return true;
  return s.versionReadAt === null || ctx.now - Date.parse(s.versionReadAt) >= VERSION_READ_MS;
}

/** An app keeps the Mac's screen on: someone may be watching, however long nothing was touched. */
export const SCREEN_HELD = "in use: an app keeps its screen on, like a video or a call";

/**
 * Why this Mac can't run the check now, in a few plain words; null when it can. With `idleNeed` 0
 * it only says why a send was refused, and a Mac in use refuses none: naming it would hide the reason.
 */
export function notReady(c: MacCheck, idleNeed: number): string | null {
  // A dry run proves the version itself, and a chat the allowlist refuses is the run's result to report.
  const state = c.state && { ...c.state, versionProven: true, allowJids: null };
  const why = whyNot({ ...c, state }, null);
  if (why !== null) return why;
  if (idleNeed > 0 && state?.screenHeld === true) return SCREEN_HELD;
  return (state?.idleSeconds ?? 0) < idleNeed ? "in use" : null;
}

const underWay = (row: { state: string }) => row.state === "handing" || row.state === "handed";

/** What the Macs are busy with that the check must not get in the way of, or null. */
export function busyWords(sends: { state: string }[], creates: { state: string }[]): string | null {
  if (sends.some(underWay)) return "a send is running";
  return creates.some(underWay) ? "a group is being made" : null;
}

/**
 * The Macs a send can pick from while a check runs: those not running one. `held` names a Mac
 * left out that could send this chat once its check ends.
 */
export function aside(
  checks: MacCheck[],
  rows: { hostId: string; mac: string; state: string; health?: boolean }[],
  chatJid: string | null,
): { pool: MacCheck[]; held: string | null } {
  const running = rows.filter((r) => r.health === true && underWay(r));
  const pool = checks.filter((c) => !running.some((r) => r.hostId === c.hostId));
  const held = running.find((r) =>
    checks.some((c) => c.hostId === r.hostId && whyNot({ ...c, state: c.state && { ...c.state, senderBusy: false } }, chatJid) === null),
  );
  return { pool, held: held?.mac ?? null };
}

export const checkRunningWords = (mac: string) => `The daily check is running on the ${mac}. Try again in a minute.`;

export type HealthLine = { text: string; warn: boolean };
export type HealthView = { count: number; lines: HealthLine[] };

export const labelOf = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

const CODE_WORDS: Record<string, string> = {
  chat_not_found: "chat did not open",
  no_process: "WhatsApp not open",
  no_accessibility: "sender not allowed to control the screen",
  not_allowed: "chat not allowed in the sender",
  version_unreadable: "WhatsApp version unreadable",
  stale: "waited too long",
  no_result: "no result from the Mac",
  no_reply: "the Mac did not take the job",
};

const STEP_WORDS: Record<string, string> = {
  open_chat: "chat did not open",
  header_check: "chat did not open",
  fill: "text box not found",
  input_check: "text box not found",
  clear: "test text not cleared",
  search_cleared: "search not cleared",
  send: "Send button not found",
  pre_press: "Send button not found",
  app_running: "WhatsApp did not come up",
  relaunch: "WhatsApp did not come up",
  wake: "WhatsApp did not come up",
};

/** Why a run failed, in a few plain words. */
export function failWords(step: string | null, code: string | null, detail: string | null): string {
  if (code === "refused") return detail ?? "refused";
  return CODE_WORDS[code ?? ""] ?? STEP_WORDS[step ?? ""] ?? `${step ?? "run"} ${code ?? "failed"}`;
}

/** hh:mm, with the day in front when it isn't today. */
export function whenWords(iso: string, now: Date, timeZone: string): string {
  const { date } = utcToWall(iso, timeZone);
  const time = timeIn(iso, timeZone);
  return date === utcToWall(now.toISOString(), timeZone).date ? time : `${dayText(date)} ${time}`;
}

/** What a Mac is at, without its label. `m`'s counts are for today (rollDay). */
function macPart(m: MacHealth, runs: HealthRun[], now: Date, timeZone: string): string {
  const today = utcToWall(now.toISOString(), timeZone).date;
  const when = (iso: string) => whenWords(iso, now, timeZone);
  if (m.fails === 0 && m.passAt !== null && utcToWall(m.passAt, timeZone).date === today) return `passed ${when(m.passAt)}`;
  if (m.running !== null) return "running now";
  if (m.fails === 1) {
    // An interrupted run may have come after the failure, so `last` isn't always it.
    const failed = runs.filter((r) => r.hostId === m.hostId && r.outcome === "failed").at(-1) ?? m.last;
    // With the day's automatic runs used up, no retry comes.
    if (failed !== null) return m.autoRuns < MAX_AUTO_RUNS ? `failed at ${when(failed.at)}, trying again` : `failed at ${when(failed.at)}`;
  }
  if (m.waiting !== null) return `waiting (${m.waiting.why} since ${when(m.waiting.since)})`;
  return "not checked yet today";
}

const rolled = (s: HealthState, now: Date, timeZone: string) => {
  const today = utcToWall(now.toISOString(), timeZone).date;
  return Object.values(s.macs).map((m) => rollDay(m, today));
};

/** The check is on with no number in settings.md: it runs, but to whoever the booking's client is by now. */
const NO_TEST_NUMBER = "No test number is set, so the check goes to the booking's client, whoever that is.";

/** The Notices section, or null when the check is off and has nothing to say. */
export function healthView(s: HealthState, cfg: { on: boolean; number: string | null }, problems: string[], now: Date, timeZone: string): HealthView | null {
  const macs = rolled(s, now, timeZone);
  if (!cfg.on && problems.length === 0 && !macs.some((m) => m.running !== null || m.failed !== null)) return null;
  const today = utcToWall(now.toISOString(), timeZone).date;
  const failed: HealthLine[] = [];
  const unchecked: HealthLine[] = [];
  const recent: HealthLine[] = [];
  const parts: string[] = [];
  for (const m of macs) {
    const { label, notChecked } = m;
    if (m.failed !== null) {
      const { at, step, code, detail } = m.failed;
      const text = `Daily check: the ${label} failed at ${whenWords(at, now, timeZone)} (${failWords(step, code, detail)}). Sending from the ${label} may not work.`;
      failed.push({ text, warn: true });
    } else if (notChecked !== null && notChecked.days >= 2) {
      unchecked.push({ text: `Daily check: the ${label} has not been checked for ${notChecked.days} days (${notChecked.why}).`, warn: true });
    } else if (notChecked?.lastDay === today) {
      recent.push({ text: `Daily check: the ${label} could not be checked today (${notChecked.why}).`, warn: false });
    } else if (notChecked?.lastDay === addDays(today, -1)) {
      recent.push({ text: `Daily check: the ${label} was not checked yesterday (${notChecked.why}).`, warn: false });
    } else {
      parts.push(`${label} ${macPart(m, s.runs, now, timeZone)}`);
    }
  }
  const summary: HealthLine[] = parts.length === 0 ? [] : [{ text: `Daily check: ${parts.join(", ")}.`, warn: false }];
  const noNumber: HealthLine[] = cfg.on && cfg.number === null ? [{ text: NO_TEST_NUMBER, warn: false }] : [];
  const off = problems.map((p) => ({ text: `Daily check is off: settings.md ${p}`, warn: false }));
  return { count: failed.length + unchecked.length, lines: [...failed, ...unchecked, ...recent, ...summary, ...noNumber, ...off] };
}

/** `bb lessons health`: how the check is set, then a line per Mac. `present` is whether settings.md has the block. */
export function statusLines(
  s: HealthState,
  cfg: { on: boolean; number: string | null; booking: string | null; from: string; until: string },
  present: boolean,
  problems: string[],
  now: Date,
  timeZone: string,
): string[] {
  const first = !present
    ? "Daily check: off (no health_check block in settings.md)."
    : !cfg.on
      ? "Daily check: off (on: false in settings.md)."
      : `Daily check: on, ${cfg.from} to ${cfg.until} ${timeZone}, test booking ${cfg.booking}.`;
  const macs = rolled(s, now, timeZone).map((m) => {
    let state = macPart(m, s.runs, now, timeZone);
    if (m.failed !== null) {
      const { at, step, code, detail } = m.failed;
      state = `failed at ${whenWords(at, now, timeZone)} (${failWords(step, code, detail)})`;
    } else if (m.notChecked !== null && m.notChecked.days >= 2) {
      state = `not checked for ${m.notChecked.days} days (${m.notChecked.why})`;
    }
    const { last } = m;
    // A pass's code is always dry_stop: nothing to tell.
    const lastWords =
      last === null
        ? "none"
        : `${last.outcome} ${whenWords(last.at, now, timeZone)}${last.step ? ` at ${last.step}` : ""}${last.code && last.outcome !== "pass" ? ` (${last.code})` : ""}`;
    const v = (last ?? m.running)?.versions;
    return `${m.label}: ${state}. ${m.autoRuns} automatic run${m.autoRuns === 1 ? "" : "s"} today. Last run: ${lastWords}. WhatsApp ${v?.whatsapp ?? "?"}, macOS ${v?.macos ?? "?"}, bb ${v?.bb ?? "?"}.`;
  });
  const noNumber = present && cfg.on && cfg.number === null ? [NO_TEST_NUMBER] : [];
  return [first, ...noNumber, ...problems.map((p) => `settings.md: ${p}`), ...macs];
}
