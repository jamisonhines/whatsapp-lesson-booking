// The repair AI's pure rules. A failed check is one of three things: interrupted (try again
// later), a job only a person can do, or something a repair may fix. Then the words: Notices,
// `bb lessons repair`, the Send line and the repair thread's brief. Pure: no files.
import type { Booking } from "./booking";
import { dayText } from "./calendar";
import { failWords, INTERRUPT_CODES, whenWords, type HealthLine, type RunEnd } from "./health";
import { whyNot, type MacCheck } from "./pick-mac";
import type { Refused } from "./repair-file";
import { REFUSED_ANYWHERE } from "./repair-folder.ts";
import { CORE_FUNCTIONS, DENY_TOKENS, PROTECTED_FILES, SAFETY_LIST } from "./repair-gate.ts";
import {
  CLEARED,
  ended,
  fixWords,
  KEEP_BRANCH_DAYS,
  LIVE_LINE_DAYS,
  lateMac,
  lateTrial,
  localDate,
  MAX_STRIKES,
  MAX_TRIALS,
  MERGE_TELL_MS,
  neverLoaded,
  OTHER_PROVE_MS,
  RUNS_AGAIN,
  toInstall,
  toProve,
  trialsUsed,
  WORK_LIMIT_MS,
  type Failure,
  type MacLive,
  type RepairState,
  type Step,
} from "./repair-rules.ts";
import { SEND_LOCKED, SEND_NO_NUMBER, SEND_NO_SUCH_CHAT, SEND_REPLY_TEXT_ONLY, SEND_SAMPLE, SETTINGS_UNREADABLE, TEST_BOOKING_FILE, TEST_BOOKING_MISSING, TEST_NUMBER_MISSING, TEST_NUMBER_OTHER, TEST_RUN_CLIENT_ONLY, WHATSAPP_OFF_SEND } from "./send-words";
import { blockedLine, NO_FOLDER } from "./setup-words";
import { LEGACY_WRITE } from "./store";

// The state, steps and limits are node-only, so the watchdog runs the same rules (F17).
export * from "./repair-rules.ts";

export type Sort = "interrupted" | "person" | "repairable";

const ALLOW = "allow the test chat in its sender (a build thread can do it)";
const ACCESSIBILITY = "turn Lessons Sender back on in System Settings, Privacy and Security, Accessibility";
const LIMIT = "nothing to do: the sender's limit for today or this hour is reached, and it starts again by itself";
const ONLINE = "open bb on it and check it is online";

/** Why a Mac can't be checked (pick-mac's words), and what a person does about it. */
const MAC_ACTIONS = new Map([
  ["locked", "unlock it (after a restart it needs its password)"],
  ["screen off", "wake its screen"],
  ["not connected", ONLINE],
  ["didn't answer", ONLINE],
  ["sender not allowed to control the screen", ACCESSIBILITY],
]);

/** The sender's codes that only a person can clear. */
const CODE_ACTIONS = new Map([
  ["no_accessibility", ACCESSIBILITY],
  ["rate_day", LIMIT],
  ["rate_hour", LIMIT],
  ["not_allowed", ALLOW],
  // A draft, or a test text a run could not take back out: the sender never overwrites it.
  ["box_not_empty", "empty the message box of the test chat in WhatsApp"],
]);

/** The reasons in a refused send that only a person can clear. A Mac that did not answer is the repair's to look at. */
const REFUSAL_ACTIONS = new Map([...MAC_ACTIONS, ["not allowed to send to this chat yet", ALLOW]]);
REFUSAL_ACTIONS.delete("didn't answer");

/** The action for one Mac's part of a refusal: the bare reason, or "<Mac> <reason>". */
function refusalPart(part: string): string | null {
  // Not knowing is not "locked".
  if (part.endsWith("can't tell if it's locked")) return null;
  for (const [why, action] of REFUSAL_ACTIONS) if (part === why || part.endsWith(` ${why}`)) return action;
  return null;
}

/** A refusal is one reason, or pick-mac's sentence over several Macs: a person's job only when every part is. */
function refusalAction(detail: string): string | null {
  const actions = detail.replace(/\.$/, "").split(", ").map(refusalPart);
  return actions.includes(null) ? null : actions[0];
}

const FIX_FILE = "ask Claude to fix the test booking's file";
const NAME_BOOKING = "name your test booking under health_check in settings.md";
const TAG_OFF = "take the reply tag off the test booking's chat";
const SET_FOLDER = "set Lessons folder in the plugin settings";
const FIX_SETTINGS = "fix settings.md: the Lessons page says what is wrong";
const noStops = (words: string) => words.replace(/\.+$/, "");
/** Refusals about the test booking or the settings (startSend, startHealth), whole: no change to the code clears one of
 * them. Not SEND_NEW_CHAT_REPLY: a tag shows the chat had messages, so the reading may be at fault. */
const BOOKING_ACTIONS = new Map(
  (
    [
      [TEST_RUN_CLIENT_ONLY, FIX_FILE],
      [SEND_NO_SUCH_CHAT, FIX_FILE],
      [LEGACY_WRITE, FIX_FILE],
      [SEND_NO_NUMBER, "give the test booking its WhatsApp number, with the country code"],
      [SEND_REPLY_TEXT_ONLY, TAG_OFF],
      [SEND_LOCKED, "check the test chat in WhatsApp, then tap I checked in Lessons"],
      [TEST_NUMBER_OTHER, "make the test booking's client your test number again (health_check number in settings.md)"],
      [TEST_NUMBER_MISSING, "add your test number under health_check in settings.md"],
      [TEST_BOOKING_MISSING, NAME_BOOKING],
      [SETTINGS_UNREADABLE, FIX_SETTINGS],
      [SEND_SAMPLE, NAME_BOOKING],
      [WHATSAPP_OFF_SEND, "add your Macs in the plugin settings"],
      [NO_FOLDER, SET_FOLDER],
    ] as const
  ).map(([words, action]) => [noStops(words), action]),
);
/** The same for refusals that go on with a name or a reason: how each starts. */
const BOOKING_STARTS = [
  [TEST_BOOKING_FILE, FIX_FILE],
  ["No booking called ", NAME_BOOKING],
  ["No bookings folder at ", SET_FOLDER],
  [blockedLine(""), FIX_SETTINGS],
] as const;

/** What a person does about a refusal caused by the test booking itself, or null when it is another one. */
export function bookingAction(detail: string): string | null {
  return BOOKING_ACTIONS.get(noStops(detail)) ?? BOOKING_STARTS.find(([start]) => detail.startsWith(start))?.[1] ?? null;
}

/** The one thing a person has to do, or null when a repair may try. `why` is a refusal's detail. */
export function personAction(code: string | null, why: string | null): string | null {
  if (code === "refused") return why === null ? null : (bookingAction(why) ?? refusalAction(why));
  return CODE_ACTIONS.get(code ?? "") ?? null;
}

/** An unknown code is repairable. */
export function sortFailure(f: Pick<RunEnd, "outcome" | "code" | "step" | "detail">): Sort {
  if (f.outcome === "interrupted") return "interrupted";
  return personAction(f.code, f.detail) === null ? "repairable" : "person";
}

/** What to do about a Mac not checked for a whole day, or null. */
export function waitingAction(why: string, days: number): string | null {
  return days < 1 ? null : (MAC_ACTIONS.get(why) ?? null);
}

/**
 * A real send that failed, or may have, and a repair may fix: the repair only does a dry run,
 * it never sends the message again. An interrupted one has nothing to repair.
 */
export function sendDue(row: { dry: boolean; state: string; code: string | null }): boolean {
  if (row.dry || (row.state !== "failed" && row.state !== "unknown")) return false;
  if (INTERRUPT_CODES.includes(row.code ?? "") || (row.state === "unknown" && row.code === "stopped_mid_send")) return false;
  return sortFailure({ outcome: "failed", code: row.code, step: null, detail: null }) === "repairable";
}

// The words.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WARN_DAYS = 7;

export const STEP_NAMES: Record<Step, string> = {
  starting: "starting",
  working: "the AI is working on it",
  checking: "checking the fix",
  merging: "waiting to go live",
  building: "building",
  installing: "updating the sender",
  reloading: "restarting the plugin",
  proving: "test runs after going live",
  "taking-back": "taking the fix back",
  live: "live",
  "not-fixed": "not fixed",
  stuck: "stopped halfway",
};

/** settings.md's line for a repair that is on with no test number: its runs would have no chat they surely may open. */
export const REPAIR_NEEDS_NUMBER = 'repair needs your test number: add number: "+..." under health_check (see the README).';
/** The repair block as it counts: its test runs go to the test number only, so with none it is off, like with any other problem. */
export const withTestNumber = <T extends { repair: { on: boolean }; problems: string[] }>(block: T, number: string | null): T =>
  block.repair.on && number === null ? { ...block, repair: { ...block.repair, on: false }, problems: [...block.problems, REPAIR_NEEDS_NUMBER] } : block;

export const trialRunningWords = (mac: string) => `The repair is testing the ${mac}. Try again in a minute.`;
export const updatingWords = (mac: string) => `Updating the sender on the ${mac}. Try again in a minute.`;

const failureWords = (f: Failure) => failWords(f.step, f.code, f.detail);
const and = (macs: { label: string }[]) => macs.map((m) => m.label).join(" and ");

/** Why the fix was taken back: a failed proving run in failWords, else the stored words. */
function endedWhy(s: RepairState): string {
  const run = s.takeBack?.run;
  if (s.ending?.kind === "taken-back" && run) return `the test run on the ${run.label} failed (${failWords(run.end.step, run.end.code, run.end.detail)})`;
  return s.ending?.why ?? "";
}

/** The Macs a live fix's sender never got to, because they were not free for a day (R15). */
export const oldSenders = (s: RepairState, now: number): MacLive[] => (s.step === "live" && now - Date.parse(s.stepAt) >= OTHER_PROVE_MS ? toInstall(s).filter((m) => m.changing == null) : []);
export const oldSenderWords = (label: string) => `Repair: the ${label} still has the old sender, because it was not free for a day.`;

/** The one quiet line of a repair that is running or lately went live, or null. */
function quietLine(s: RepairState, now: Date, timeZone: string): string | null {
  const { label } = s.failure;
  const when = (iso: string) => whenWords(iso, now, timeZone);
  const repairing = (what: string) => `Repairing the ${label}'s sender: ${what}. Started ${when(s.startedAt)}.`;
  const putting = (what: string) => `Putting the ${label}'s fix live: ${what}.`;
  switch (s.step) {
    case "starting":
      return repairing(failureWords(s.failure));
    case "working": {
      const trial = s.trials.find((t) => t.state !== "done");
      return repairing(trial ? `testing a fix on the ${trial.label}` : failureWords(s.failure));
    }
    case "checking":
      return repairing("checking the fix");
    case "merging":
      return putting(s.mergeWaitSince === null ? "building" : "waiting for other work on the plugin to finish");
    case "building":
      return putting("building");
    case "installing":
      return putting(`updating the sender on the ${and(toInstall(s))}`);
    case "reloading":
      return putting(s.mergeWaitSince === null ? "restarting the plugin" : "waiting for other work on the plugin to finish");
    case "proving":
      return putting(`test runs on the ${and(toProve(s))}`);
    case "taking-back":
      return `Taking back the ${label}'s fix.`;
    case "live": {
      if (s.ready === null || neverLoaded(s) || now.getTime() - Date.parse(s.stepAt) >= LIVE_LINE_DAYS * DAY_MS) return null;
      const macs = toProve(s);
      const passed = macs.filter((m) => m.proved === "pass");
      // A Mac that was broken before the fix and still is: neither proven nor "not checked".
      const pending = macs.filter((m) => m.proved === null);
      const proven = `${and(passed)} proven${pending.length === 0 ? "" : `, ${and(pending)} not checked yet`}`;
      return `Fixed by itself ${when(s.stepAt)}: ${fixWords(s.ready.text)}. ${proven}.`;
    }
    default:
      return null;
  }
}

/** The repair's Notices lines, warn lines first. */
export function repairLines(
  all: RepairState[],
  person: { hostId: string; label: string; action: string }[],
  refused: Refused[],
  passAt: Record<string, string | null>,
  cfg: { on: boolean; perDay: number },
  now: Date,
  timeZone: string,
): HealthLine[] {
  const t = now.getTime();
  /** A line about something that happened goes after that Mac's next pass, or a week (F21). */
  const fresh = (hostId: string, at: string) => !(Date.parse(passAt[hostId] ?? "") > Date.parse(at)) && t - Date.parse(at) < WARN_DAYS * DAY_MS;
  const warn: string[] = person.map((p) => `The ${p.label} needs you: ${p.action}.`);
  const quiet: string[] = [];
  for (const s of all) {
    const { id, failure, ending } = s;
    const { label } = failure;
    for (const trial of s.trials) {
      if (lateTrial(trial, t))
        warn.push(`Repair: the ${trial.label} still has a test version of the sender on it. Sending from the ${trial.label} waits until it is put back.`);
    }
    // The same from going live: a failed install, or a take-back.
    for (const m of s.macs) {
      if (lateMac(m, t))
        warn.push(`Repair: the ${m.label} still has a test version of the sender on it. Sending from the ${m.label} waits until it is put back.`);
    }
    // Stuck stays until a build thread clears it: no repair starts until then.
    if (s.step === "stuck") warn.push(`Repair ${id} stopped halfway. Ask a build thread to look at it.`);
    // The plugin runs: nothing about one of the watchdog's that was left there is broken.
    if (s.kind === "watchdog" && (ending?.why === RUNS_AGAIN || ending?.why === CLEARED)) continue;
    if (ending && ending.kind !== "live" && ending.kind !== "stuck" && fresh(failure.hostId, ending.at)) {
      warn.push(
        ending.kind === "taken-back"
          ? `Repair: the ${label}'s fix was taken back (${endedWhy(s)}). Sending from the ${label} may not work. Repair ${id}.`
          : `Repair: the ${label}'s sender could not be fixed by itself (${failureWords(failure)}). Sending from the ${label} may not work. Repair ${id}.`,
      );
    }
    const waited = (s.step === "merging" || s.step === "building" || s.step === "reloading") && s.mergeWaitSince !== null ? t - Date.parse(s.mergeWaitSince) : 0;
    if (waited >= MERGE_TELL_MS) {
      warn.push(`Repair: the ${label}'s fix has waited ${Math.floor(waited / HOUR_MS)} hours to go live (other work on the plugin).`);
      continue;
    }
    const line = quietLine(s, now, timeZone);
    if (line !== null) quiet.push(line);
    if (t - Date.parse(s.stepAt) < OTHER_PROVE_MS + DAY_MS) {
      const since = (hostId: string) => all.some((o) => Date.parse(o.startedAt) > Date.parse(s.startedAt) && o.macs.some((m) => m.hostId === hostId && m.installed));
      for (const m of oldSenders(s, t)) if (!since(m.hostId)) quiet.push(oldSenderWords(m.label));
    }
  }
  for (const r of refused) {
    if (!fresh(r.hostId, r.at)) continue;
    if (r.reason === "cap") warn.push(`Repair: no more repairs today (${cfg.perDay} a day). The ${r.label} still fails (${failureWords(r.failure)}).`);
    else if (r.reason === "twice") warn.push(`Repair: the ${r.label} failed the same way after 2 repairs in 3 days. It waits for a person.`);
    else warn.push(`Repair: a fix for the ${r.label} was taken back less than a day ago, so no new repair starts yet.`);
  }
  return [...warn.map((text) => ({ text, warn: true })), ...quiet.map((text) => ({ text, warn: false }))];
}

/** `bb lessons repair`: the setting (none when settings.md can't be read: `cfg` null), the newest repair, today's count. */
export function statusLines(
  all: RepairState[],
  cfg: { present: boolean; on: boolean; perDay: number; tell: "push" | "notices" } | null,
  problems: string[],
  now: Date,
  timeZone: string,
): string[] {
  const first = cfg === null ? [] : [!cfg.present ? "Repair: off (no repair block in settings.md)." : !cfg.on ? "Repair: off (on: false in settings.md)." : `Repair: on, up to ${cfg.perDay} a day, telling by ${cfg.tell}.`];
  const out = [...first, ...problems.map((p) => (cfg === null ? `${p}.` : `settings.md: ${p}`))];
  const s = [...all].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).at(0);
  if (s === undefined) out.push("No repair yet.");
  else {
    const when = (iso: string) => whenWords(iso, now, timeZone);
    out.push(`Repair ${s.id}: the ${s.failure.label}, ${failureWords(s.failure)}. Now: ${STEP_NAMES[s.step]}. Started ${when(s.startedAt)}.`);
    out.push(`Trials ${trialsUsed(s)} of ${MAX_TRIALS}. Work ${Math.floor(s.workMs / 60_000)} of ${WORK_LIMIT_MS / 60_000} minutes. Thread ${s.threadId ?? "none"}.`);
    // A repair that did not fix it keeps its copy for a while; a live or taken-back one is cleaned up.
    const keptUntil = s.ending?.kind === "not-fixed" ? Date.parse(s.ending.at) + KEEP_BRANCH_DAYS * DAY_MS : null;
    const there = s.copyRemoved === undefined;
    const kept = there && keptUntil !== null && now.getTime() < keptUntil;
    if (kept || (there && (s.step === "stuck" || !ended(s, now.getTime())))) out.push(`Copy: ${s.worktree} (branch ${s.branch}).`);
    if (kept) out.push(`Kept for a build thread until ${dayText(localDate(new Date(keptUntil).toISOString(), timeZone))}.`);
    if (s.ending !== null) out.push(`Ended ${when(s.ending.at)}: ${endedWhy(s).replace(/\.+$/, "")}.${s.ending.note === undefined ? "" : ` ${s.ending.note}.`}`);
  }
  const today = localDate(now.toISOString(), timeZone);
  out.push(`Today: ${all.filter((r) => localDate(r.startedAt, timeZone) === today).length}${cfg === null ? "" : ` of ${cfg.perDay}`} repairs.`);
  return out;
}

/** A send for a repair, or a trial, is a test run or it is refused. */
export const repairRunProblem = (o: { dry?: boolean; repair?: string; trial?: boolean }): string | null => ((o.repair !== undefined || o.trial === true) && o.dry !== true ? "A repair's run is a test run." : null);

/** The Macs a real send may use, and why a held one that could otherwise take it does not. */
export function repairAside(checks: MacCheck[], holds: Map<string, "trial" | "updating">, chatJid: string | null): { pool: MacCheck[]; held: string | null } {
  const pool = checks.filter((c) => !holds.has(c.hostId));
  for (const c of checks) {
    const hold = holds.get(c.hostId);
    // Busy with the repair's own run is not a reason of its own.
    if (hold === undefined || whyNot({ ...c, state: c.state && { ...c.state, senderBusy: false } }, chatJid) !== null) continue;
    return { pool, held: (hold === "trial" ? trialRunningWords : updatingWords)(c.mac) };
  }
  return { pool, held: null };
}

/** Words people put in a chat's or a guest's name that name nobody. The plugin's own code is full of them, so as
 * private words they would refuse every fix. */
const NOBODY = new Set(["and", "chat", "class", "client", "family", "for", "friends", "from", "group", "guest", "lesson", "lessons", "private", "ski", "skiing", "snowboard", "snowboarding", "team", "the", "trip", "with"]);

/**
 * Check 3's private words (F16): the parts of 3 or more letters of every client's, guest's and linked group's name,
 * and the last 7 digits of every WhatsApp number.
 */
export function privateWords(bookings: Booking[]): { words: string[]; digits: string[] } {
  const words = new Set<string>();
  const digits = new Set<string>();
  for (const b of bookings) {
    const people = [...b.guests, ...b.past_guests];
    for (const name of [b.client, ...people.map((g) => g.name), ...b.groups.map((g) => g.name)]) {
      for (const part of name.split(/[^\p{L}\p{M}]+/u)) {
        if ((part.match(/\p{L}/gu) ?? []).length >= 3 && !NOBODY.has(part.toLowerCase())) words.add(part);
      }
    }
    for (const number of [b.whatsapp, ...people.map((g) => g.whatsapp)]) {
      const all = (number ?? "").replace(/\D/g, "");
      if (all.length >= 7) digits.add(all.slice(-7));
    }
  }
  return { words: [...words], digits: [...digits] };
}

/** What the gate's checks refuse (src/repair-gate.ts, repair-workspace/core_check.py), so an honest fix does not lose
 * a try on it. */
const REFUSALS: readonly string[] = [
  "What the checks refuse, whatever the reason (a refusal counts as a failed check):",
  "- a new file named like a protected one, whatever its folder or ending; in sender-app/sender/ anything but a .py file at the top of that folder;",
  `- on any added line of the sender's Python (its tests aside): the words ${DENY_TOKENS.join(", ")} (re.compile is fine), any name with double underscores (only __name__ and the line from __future__ import annotations are fine), and the name of a protected function, or RealOps, even in a comment;`,
  "- an import of a module the sender does not import today, and an import of a protected module or of sender into another sender file, also through a third file;",
  "- setting or deleting an attribute (x.name = ...) whose name a protected sender module uses at its top, and changing something in place through one (x.name[...] = ..., x.name.append(...), .pop(), .update() and the like): use local variables with new names;",
  "- anything but plain ASCII in the sender's Python and in file names;",
  "- on any added line of the sender's Python: post_keys, post_char, CGEvent, AXUIElementPerformAction, _perform_named, AXConfirm, a new or changed KEY_ name; any change to post_keys or post_char themselves; and any change to a call that presses or acts on an element (AXUIElementPerformAction, _perform_named). A fix that needs a new key or a new press is a person's: give up and say so;",
  "- on a test run the sender may do only what it does on one today: no new operation of its Ops and no new accessibility action. A trial that asks for one ends the repair at once, as a press of Send does;",
  "- main's own copies of the sender's safety tests run against your change, whatever your copies say;",
  ...REFUSED_ANYWHERE,
];

function testCommands(tests: "self" | "wrapped" | "gate", testSh: string | null): string[] {
  if (tests === "self") return ["- npx vitest run [files]", "- npx tsc -p .", "- cd sender-app && /usr/bin/python3 -B -m unittest discover -s tests"];
  if (tests === "wrapped") return [`- ${testSh} vitest|tsc|unittest [args] (tests run only through this)`];
  return ["You run no tests yourself and no command that runs the plugin's code. Commit, then ask for a test run with bb lessons repair test; it runs in a sandbox."];
}

/** The repair thread's first prompt. A fixed template: no client data. `localNotes`: the copy has a CLAUDE.local.md. */
export function repairBrief(a: { s: RepairState; lastPass: string | null; since: string[]; tests: "self" | "wrapped" | "gate"; testSh: string | null; localNotes: boolean }): string {
  const { id, branch, failure: f } = a.s;
  const v = f.versions;
  return [
    `You are the Lessons repair for repair ${id}. You work only in this folder, a copy of the plugin on branch ${branch}. Nothing you do goes live by your hand: when you say ready, the plugin checks your change and puts it live itself.`,
    "",
    "The failure:",
    `- Mac: ${f.mac} (${f.label})`,
    `- Code: ${f.code ?? "none"}`,
    `- Step: ${f.step ?? "none"}`,
    `- Detail: ${f.detail ?? "none"}`,
    `- Versions now: WhatsApp ${v.whatsapp ?? "?"}, macOS ${v.macos ?? "?"}, bb ${v.bb ?? "?"}`,
    `- Last pass: ${a.lastPass ?? "none recorded"}`,
    `- Changed since then: ${a.since.length === 0 ? "nothing recorded" : a.since.join("; ")}`,
    "",
    `Start by reading sender-app/README.md, ${a.localNotes ? "CLAUDE.local.md, " : ""}and the sender's code for the failing step.`,
    "",
    "Rules:",
    "- Fix the cause in code, with a test that fails before and passes after (fixture trees, the shape from the label-free measure, never real names or messages).",
    "- Never loosen a safety check. These are the safety checks:",
    ...SAFETY_LIST.map((line) => `  - ${line}`),
    "  If the only fix needs one of these changed, give up and say why.",
    "- These protected files are not yours to change (src/repair means every file whose path starts with it):",
    ...PROTECTED_FILES.map((path) => `  - ${path}`),
    `- In ${CORE_FUNCTIONS.file} the functions ${CORE_FUNCTIONS.names.slice(0, -1).join(", ")} and ${CORE_FUNCTIONS.names.at(-1)} are protected too: never edit, rename, move, copy or bypass them.`,
    "- You may not touch .claude/, dispatch-workspace/, package.json or package-lock.json either (no new dependencies).",
    "- Never change an existing test's expectation. A fixture may follow WhatsApp's new screen; that change is named to the review.",
    "- No client names, numbers or message text anywhere, and no em dashes.",
    `- Keep the change small, one cause. Commit on this branch only, with messages starting \`fix(repair ${id}): \`.`,
    `- If the evidence shows WhatsApp is logged out (it asks for its QR code), give up with 'WhatsApp on the ${f.label} is logged out'. That is a person's job.`,
    "",
    ...REFUSALS,
    "",
    "Commands:",
    ...testCommands(a.tests, a.testSh),
    "- git status|diff|log|show|add <paths>|commit -m '...'",
    "- bb lessons health",
    "- bb lessons repair look <mac>",
    "- bb lessons repair try <mac> [--no-search] [--no-scroll] [--close-window] [--hard-recovery], then bb lessons repair result <trial id>",
    "  (<mac> is its name in small letters, such as air)",
    "- bb lessons repair test [files], then bb lessons repair result <run id>",
    "- After try or test you may end your turn: you are told in this thread when the run is done. A trial whose Mac was never free, or that a person came back to, does not count.",
    "",
    "Finish with exactly one of: bb lessons repair ready '<what you fixed and why, one or two sentences>' or bb lessons repair give-up '<why>'.",
    "Write the ready summary without abbreviations: only its first sentence is shown, and it ends at the first full stop.",
    `Limits: ${WORK_LIMIT_MS / 60_000} minutes of work, ${MAX_TRIALS} trials, checks failing ${MAX_STRIKES === 2 ? "twice" : `${MAX_STRIKES} times`} end the repair.`,
  ].join("\n");
}
