import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Booking } from "../src/booking";
import type { MacCheck } from "../src/pick-mac";
import {
  bookingAction,
  failureKey,
  fixWords,
  newRepair,
  personAction,
  privateWords,
  pushFor,
  repairAside,
  repairBrief,
  repairLines,
  sendDue,
  sortFailure,
  statusLines,
  STEP_NAMES,
  trialRunningWords,
  updatingWords,
  waitingAction,
  type Failure,
  type Push,
  type RepairState,
  type Sort,
  type Trial,
  repairRunProblem,
} from "../src/repair";
import type { Refused } from "../src/repair-file";
import { SEND_BUSY, SEND_LOCKED, SEND_NEW_CHAT_REPLY, SEND_NO_NUMBER, SEND_NO_SUCH_CHAT, SEND_REPLY_TEXT_ONLY, SEND_SAMPLE, SETTINGS_UNREADABLE, TEST_BOOKING_FILE, TEST_BOOKING_MISSING, TEST_NUMBER_MISSING, TEST_NUMBER_OTHER, TEST_RUN_CLIENT_ONLY, WHATSAPP_OFF_SEND } from "../src/send-words";
import { blockedLine, NO_FOLDER } from "../src/setup-words";
import { LEGACY_WRITE } from "../src/store";
import { classifyRefusal } from "../src/health";
import { CORE_FUNCTIONS, DENY_TOKENS, PROTECTED_FILES, SAFETY_LIST } from "../src/repair-gate";

import { pb } from "./helpers/rules";

const ACCESSIBILITY = "turn Lessons Sender back on in System Settings, Privacy and Security, Accessibility";
const LIMIT = "nothing to do: the sender's limit for today or this hour is reached, and it starts again by itself";
const ALLOW = "allow the test chat in its sender (a build thread can do it)";
const UNLOCK = "unlock it (after a restart it needs its password)";
const SCREEN = "wake its screen";
const ONLINE = "open bb on it and check it is online";

const failed = (code: string | null, detail: string | null = null, step: string | null = null) => ({ outcome: "failed" as const, code, step, detail });

describe("a repair's run", () => {
  test("a run for a repair, or a trial, that is not a test run is refused; every other send is not its business (I7)", () => {
    const words = "A repair's run is a test run.";
    expect(repairRunProblem({ repair: "raaaaaaaaaaaa" })).toBe(words);
    expect(repairRunProblem({ repair: "raaaaaaaaaaaa", dry: false })).toBe(words);
    expect(repairRunProblem({ trial: true })).toBe(words);
    expect([repairRunProblem({ repair: "raaaaaaaaaaaa", trial: true, dry: true }), repairRunProblem({}), repairRunProblem({ dry: true })]).toEqual([null, null, null]);
    // startSend asks before anything else.
    const server = readFileSync(join(__dirname, "..", "server.ts"), "utf8");
    expect(server.slice(server.indexOf("async function startSend(")).split("\n")[1].trim()).toBe("const notDry = repairRunProblem(opts);");
  });
});

describe("private words", () => {
  const booking = (client: string, over: Partial<Booking> = {}) => ({ ...pb("x-2026-12", `---\nformat: 2\nclient: "${client}"\nguests: []\nslots: []\n---\n`), ...over });

  test("privateWords takes name parts, group names and the last 7 digits", () => {
    const guest = (name: string, whatsapp: string | null = null) => ({ id: "g1", name, whatsapp, level: null });
    expect(privateWords([booking("Ann Park", { guests: [guest("Bo Li")], whatsapp: "+995555123456" })])).toEqual({ words: ["Ann", "Park"], digits: ["5123456"] });
    const more = booking("Jean-Luc O'Brien", {
      guests: [guest("Jean", "+44 20 7946 0958")],
      past_guests: [guest("\u0417\u043e\u044f")],
      groups: [{ id: "c1", jid: "x@g.us", name: "Mia, ski lessons with the family" }],
    });
    expect(privateWords([more])).toEqual({ words: ["Jean", "Luc", "Brien", "\u0417\u043e\u044f", "Mia"], digits: ["9460958"] });
    expect(privateWords([])).toEqual({ words: [], digits: [] });
  });
});

describe("sorting", () => {
  test.each<[string | null, string | null, Sort, string | null]>([
    ["no_accessibility", null, "person", ACCESSIBILITY],
    ["rate_day", null, "person", LIMIT],
    ["rate_hour", null, "person", LIMIT],
    ["not_allowed", null, "person", ALLOW],
    ["box_not_empty", null, "person", "empty the message box of the test chat in WhatsApp"],
    ["box_unreadable", null, "repairable", null],
    ["refused", "locked", "person", UNLOCK],
    ["refused", "screen off", "person", SCREEN],
    ["refused", "not connected", "person", ONLINE],
    ["refused", "sender not allowed to control the screen", "person", ACCESSIBILITY],
    ["refused", "didn't answer", "repairable", null],
    ["refused", "something else", "repairable", null],
    ["refused", null, "repairable", null],
    ["chat_not_found", null, "repairable", null],
    ["no_process", null, "repairable", null],
    ["version_unreadable", null, "repairable", null],
    ["no_result", null, "repairable", null],
    ["no_reply", null, "repairable", null],
    ["stale", null, "repairable", null],
    ["open_chat", null, "repairable", null],
    ["search_not_found", null, "repairable", null],
    ["stray", null, "repairable", null],
    ["header_check", null, "repairable", null],
    ["input_check", null, "repairable", null],
    [null, null, "repairable", null],
  ])("each code sorts as the table says: %s %s", (code, detail, sort, action) => {
    expect(sortFailure(failed(code, detail))).toBe(sort);
    expect(personAction(code, detail)).toBe(action);
  });

  test.each<[string, string | null]>([
    ["MacBook Air locked.", UNLOCK],
    ["MacBook Air screen off.", SCREEN],
    ["MacBook Air not connected.", ONLINE],
    ["MacBook Air sender not allowed to control the screen.", ACCESSIBILITY],
    ["MacBook Air not allowed to send to this chat yet.", ALLOW],
    ["not allowed to send to this chat yet", ALLOW],
    ["MacBook Air locked, MacBook Pro screen off.", UNLOCK],
    ["MacBook Air can't tell if it's locked.", null],
    ["MacBook Air didn't answer.", null],
    ["MacBook Air WhatsApp closed.", null],
    ["MacBook Air WhatsApp updated, needs a test run.", null],
    ["MacBook Air locked, MacBook Pro WhatsApp closed.", null],
    ["No Macs are set to send from.", null],
  ])("a refusal sentence sorts by each Mac's reason: %s", (detail, action) => {
    expect(personAction("refused", detail)).toBe(action);
    expect(sortFailure(failed("refused", detail))).toBe(action === null ? "repairable" : "person");
  });

  const FILE = "ask Claude to fix the test booking's file";
  const NAME = "name your test booking under health_check in settings.md";
  const TAG = "take the reply tag off the test booking's chat";
  test.each<[string, string]>([
    [TEST_RUN_CLIENT_ONLY, FILE],
    [SEND_NO_SUCH_CHAT, FILE],
    [`${TEST_BOOKING_FILE} The first person in the list must be the client, with the same name and number. Ask Claude to fix the file.`, FILE],
    [`${TEST_BOOKING_FILE} ${"x, locked, ".repeat(40)}`, FILE],
    [LEGACY_WRITE, FILE],
    [SEND_NO_NUMBER, "give the test booking its WhatsApp number, with the country code"],
    [SEND_REPLY_TEXT_ONLY, TAG],
    [SEND_LOCKED, "check the test chat in WhatsApp, then tap I checked in Lessons"],
    [TEST_NUMBER_OTHER, "make the test booking's client your test number again (health_check number in settings.md)"],
    [TEST_NUMBER_MISSING, "add your test number under health_check in settings.md"],
    [TEST_BOOKING_MISSING, NAME],
    [SETTINGS_UNREADABLE, "fix settings.md: the Lessons page says what is wrong"],
    [SEND_SAMPLE, NAME],
    ["No booking called van-2026-12", NAME],
    [WHATSAPP_OFF_SEND, "add your Macs in the plugin settings"],
    [NO_FOLDER, "set Lessons folder in the plugin settings"],
    ['No bookings folder at /x/bookings. Set "Lessons folder" in this plugin\'s settings.', "set Lessons folder in the plugin settings"],
    [blockedLine("prices is missing."), "fix settings.md: the Lessons page says what is wrong"],
  ])("a refusal only a person can clear is theirs, with or without its last full stop: %s", (words, action) => {
    const end = classifyRefusal(words, null);
    for (const f of [end, { ...end, detail: end.detail!.replace(/\.+$/, "") }]) {
      expect(sortFailure(f)).toBe("person");
      expect(personAction(f.code, f.detail)).toBe(action);
    }
    // The push says that one thing, whole, and nothing about sending.
    const { body } = pushFor("person", { hostId: "host_air1", label: "Air", action, check: bookingAction(words) !== null });
    expect(body).toBe(`${action[0].toUpperCase()}${action.slice(1)}. The Air can't be checked until then.`);
  });

  test("a refusal that is not the test booking's stays as it was", () => {
    expect(sortFailure(classifyRefusal(SEND_BUSY, null))).toBe("interrupted");
    // A tagged message shows the chat had messages: read as empty, the reading may be at fault.
    for (const words of [SEND_NEW_CHAT_REPLY, "Couldn't find this chat on either Mac. Nothing was sent.", "The two Macs disagree about which chat is newest. Nothing was sent.", `Odd: ${SEND_NO_NUMBER}`, "No booking"]) {
      expect(sortFailure(classifyRefusal(words, null))).toBe("repairable");
      expect(bookingAction(words)).toBeNull();
    }
    expect(bookingAction("MacBook Air locked.")).toBeNull();
  });

  test("an unknown new code is repairable", () => {
    for (const code of ["wa_new_thing", "constructor"]) {
      expect(sortFailure(failed(code))).toBe("repairable");
      expect(personAction(code, null)).toBeNull();
    }
  });

  test("interrupted stays interrupted whatever the code", () => {
    for (const code of ["user_active", "no_accessibility", "chat_not_found", null]) {
      expect(sortFailure({ outcome: "interrupted", code, step: null, detail: null })).toBe("interrupted");
    }
    expect(personAction("user_active", null)).toBeNull();
  });

  test("waitingAction needs a whole day", () => {
    expect(waitingAction("locked", 0)).toBeNull();
    expect(waitingAction("locked", 1)).toBe(UNLOCK);
    expect(waitingAction("screen off", 1)).toBe(SCREEN);
    expect(waitingAction("not connected", 2)).toBe(ONLINE);
    expect(waitingAction("didn't answer", 1)).toBe(ONLINE);
    expect(waitingAction("sender not allowed to control the screen", 1)).toBe(ACCESSIBILITY);
  });

  test("waitingAction ignores in use", () => {
    expect(waitingAction("in use", 3)).toBeNull();
    expect(waitingAction("a send is running", 3)).toBeNull();
    expect(waitingAction("constructor", 3)).toBeNull();
  });

  test("sendDue is a real failed or unknown send the AI can repair", () => {
    const row = { dry: false, state: "failed", code: "chat_not_found" };
    expect(sendDue(row)).toBe(true);
    expect(sendDue({ ...row, code: "no_accessibility" })).toBe(false);
    expect(sendDue({ ...row, state: "unknown", code: "no_result" })).toBe(true);
    expect(sendDue({ ...row, state: "unknown", code: "no_accessibility" })).toBe(false);
    expect(sendDue({ ...row, state: "unknown", code: "stopped_mid_send" })).toBe(false);
    expect(sendDue({ ...row, dry: true })).toBe(false);
    for (const state of ["sent", "dry", "checked"]) expect(sendDue({ ...row, state })).toBe(false);
  });

  test.each(["user_active", "user_input_during_send", "idle_unreadable"])("sendDue leaves an interrupted send alone: %s", (code) => {
    for (const state of ["failed", "unknown"]) expect(sendDue({ dry: false, state, code })).toBe(false);
  });

  test("failureKey names the Mac, the code and the step", () => {
    expect(failureKey("host_a", "chat_not_found", "open_chat")).toBe("host_a|chat_not_found|open_chat");
    expect(failureKey("host_a", null, null)).toBe("host_a|-|-");
  });
});

describe("words", () => {
  const TZ = "Asia/Dubai";
  const NOW = new Date("2026-12-30T04:00:00Z"); // 08:00 in Dubai
  const ID = "raaaaaaaaaaaa";
  const at = (hhmm: string) => `2026-12-30T${hhmm}:00.000Z`;
  const CFG = { on: true, perDay: 3 };
  const air: Failure = { hostId: "host_air1", mac: "MacBook Air", label: "Air", code: "chat_not_found", step: "open_chat", detail: null, at: at("02:00"), versions: { whatsapp: "27.1.19", macos: "14.5", bb: "0.52.0" } };
  function repair(over: Partial<RepairState> = {}): RepairState {
    const s = newRepair({
      id: ID,
      kind: "plugin",
      rehearsal: false,
      failure: air,
      worktree: "/home/x/Copies/lessons/repair-raaaaaaaaaaaa",
      branch: "repair/raaaaaaaaaaaa",
      base: "b0",
      macs: [
        { hostId: "host_air1", label: "Air", passedBefore: true },
        { hostId: "host_pro1", label: "Pro", passedBefore: true },
      ],
      now: new Date(at("02:14")),
    });
    return { ...s, ...over };
  }
  const trial = (over: Partial<Trial> = {}): Trial => ({ id: "taaaaaaaaaaaa", hostId: "host_pro1", label: "Pro", commit: "c1", flags: [], state: "running", check: null, waitWhy: null, installed: true, restoreSince: null, sendId: null, end: null, startedAt: at("02:30"), endedAt: null, ...over });
  const changes = { sender: true, plugin: false, page: false, tests: [] };
  const lines = (s: RepairState[], o: { person?: { hostId: string; label: string; action: string }[]; refused?: Refused[]; passAt?: Record<string, string | null>; now?: Date } = {}) => {
    const out = repairLines(s, o.person ?? [], o.refused ?? [], o.passAt ?? {}, CFG, o.now ?? NOW, TZ);
    return out;
  };
  const quiet = (text: string) => [{ text, warn: false }];
  const warn = (text: string) => [{ text, warn: true }];

  const macs = (air: object, pro: object) => {
    const [a, p] = repair().macs;
    return [{ ...a, ...air }, { ...p, ...pro }];
  };

  test.each<[string, Partial<RepairState>, string]>([
    ["starting", { step: "starting" }, "Repairing the Air's sender: chat did not open. Started 06:14."],
    ["working", { step: "working" }, "Repairing the Air's sender: chat did not open. Started 06:14."],
    ["working, a trial", { step: "working", trials: [trial()] }, "Repairing the Air's sender: testing a fix on the Pro. Started 06:14."],
    ["working, a done trial", { step: "working", trials: [trial({ state: "done" })] }, "Repairing the Air's sender: chat did not open. Started 06:14."],
    ["checking", { step: "checking" }, "Repairing the Air's sender: checking the fix. Started 06:14."],
    ["merging, waiting", { step: "merging", mergeWaitSince: at("03:00") }, "Putting the Air's fix live: waiting for other work on the plugin to finish."],
    ["merging", { step: "merging" }, "Putting the Air's fix live: building."],
    ["building", { step: "building" }, "Putting the Air's fix live: building."],
    ["installing", { step: "installing", changes }, "Putting the Air's fix live: updating the sender on the Air and Pro."],
    ["reloading", { step: "reloading" }, "Putting the Air's fix live: restarting the plugin."],
    ["proving", { step: "proving", changes: { ...changes, sender: false, plugin: true } }, "Putting the Air's fix live: test runs on the Air and Pro."],
    ["taking-back", { step: "taking-back" }, "Taking back the Air's fix."],
  ])("a running repair is one quiet line, by step: %s", (_, over, text) => {
    expect(lines([repair(over)])).toEqual(quiet(text));
  });

  const liveFix = (proPassed: boolean) =>
    repair({
      step: "live",
      stepAt: at("02:40"),
      changes,
      ready: { text: "WhatsApp moved its search box. The new box is found by its subrole.", commit: "c1", at: at("02:30") },
      macs: macs({ installed: true, proved: "pass" }, { installed: true, proved: proPassed ? "pass" : null }),
    });

  test("the design's live line", () => {
    expect(lines([liveFix(true)])).toEqual(quiet("Fixed by itself 06:40: WhatsApp moved its search box. Air and Pro proven."));
    expect(lines([liveFix(false)])).toEqual(quiet("Fixed by itself 06:40: WhatsApp moved its search box. Air proven, Pro not checked yet."));
  });

  test("the live line is gone after 3 days", () => {
    expect(lines([liveFix(true)], { now: new Date("2027-01-02T02:41:00Z") })).toEqual([]);
  });

  const notFixed = (over: Partial<RepairState> = {}) => repair({ step: "not-fixed", ending: { kind: "not-fixed", why: "6 trials used", at: at("03:00") }, ...over });
  const takenBack = (why: string, run?: { label: string; end: { outcome: "failed"; code: string; step: string; detail: null } }) =>
    repair({ step: "not-fixed", takeBack: { why, ...(run ? { run } : {}), reverted: "r1", built: true, restored: [], reload: null, confirmed: true }, ending: { kind: "taken-back", why, at: at("03:00") } });

  test("not fixed, taken back, stuck, person and a test sender left are warn lines", () => {
    expect(lines([notFixed()])).toEqual(warn(`Repair: the Air's sender could not be fixed by itself (chat did not open). Sending from the Air may not work. Repair ${ID}.`));
    const run = { label: "Pro", end: { outcome: "failed" as const, code: "x", step: "fill", detail: null } };
    expect(lines([takenBack("the test run on the Pro failed (fill x)", run)])).toEqual(warn(`Repair: the Air's fix was taken back (the test run on the Pro failed (text box not found)). Sending from the Air may not work. Repair ${ID}.`));
    for (const why of ["the plugin did not start after the update", "the build failed"]) {
      expect(lines([takenBack(why)])).toEqual(warn(`Repair: the Air's fix was taken back (${why}). Sending from the Air may not work. Repair ${ID}.`));
    }
    const stuck = repair({ step: "stuck", ending: { kind: "stuck", why: "x", at: at("03:00") } });
    expect(lines([stuck])).toEqual(warn(`Repair ${ID} stopped halfway. Ask a build thread to look at it.`));
    expect(lines([], { person: [{ hostId: "host_air1", label: "Air", action: "wake its screen" }] })).toEqual(warn("The Air needs you: wake its screen."));
    const left = notFixed({ trials: [trial({ state: "restoring", restoreSince: at("03:20") })] });
    expect(lines([left])).toContainEqual({ text: "Repair: the Pro still has a test version of the sender on it. Sending from the Pro waits until it is put back.", warn: true });
    expect(lines([left], { now: new Date(at("03:49")) })).toHaveLength(1);
  });

  test("a fix that has waited over 6 hours is a warn line", () => {
    const s = repair({ step: "merging", mergeWaitSince: at("02:00") });
    expect(lines([s], { now: new Date(at("09:05")) })).toEqual(warn("Repair: the Air's fix has waited 7 hours to go live (other work on the plugin)."));
  });

  test("a fix waiting on main before its reload is told like one waiting to be merged", () => {
    const s = repair({ step: "reloading", mergeWaitSince: at("02:00") });
    expect(lines([s])).toEqual(quiet("Putting the Air's fix live: waiting for other work on the plugin to finish."));
    expect(lines([s], { now: new Date(at("09:05")) })).toEqual(warn("Repair: the Air's fix has waited 7 hours to go live (other work on the plugin)."));
  });

  test("a sender that going live could not put back for 30 minutes is a warn line, whatever the step", () => {
    const owed = (what: "install" | "restore") => ({ changing: { what, why: null, at: at("03:20") } });
    for (const step of ["installing", "taking-back", "stuck"] as const) {
      const text = "Repair: the Pro still has a test version of the sender on it. Sending from the Pro waits until it is put back.";
      expect(lines([repair({ step, macs: macs({}, owed("restore")) })])).toContainEqual({ text, warn: true });
      expect(lines([repair({ step, macs: macs({}, owed("restore")) })], { now: new Date(at("03:49")) }).some((l) => l.text === text)).toBe(false);
      expect(lines([repair({ step, macs: macs({}, owed("install")) })]).some((l) => l.text === text)).toBe(false);
    }
  });

  test("one cleared by hand is not held any more, so its line goes (R10)", () => {
    const s = notFixed({ macs: macs({}, { changing: { what: "restore", why: null, at: at("03:20"), cleared: true } }) });
    expect(lines([s])).toHaveLength(1);
  });

  test("the other Mac not free for a day after live: one quiet line, until its sender is next installed or a day has passed (R15)", () => {
    const text = "Repair: the Pro still has the old sender, because it was not free for a day.";
    const s = repair({ ...liveFix(false), macs: macs({ installed: true, proved: "pass" }, {}) });
    const on = (now: string, more: RepairState[] = []) => lines([s, ...more], { now: new Date(now) }).filter((l) => l.text === text);
    expect(on("2026-12-31T02:39:00Z")).toEqual([]);
    expect(on("2026-12-31T02:40:00Z")).toEqual(quiet(text));
    expect(on("2027-01-01T02:39:00Z")).toEqual(quiet(text));
    expect(on("2027-01-01T02:40:00Z")).toEqual([]);
    const later = (installed: boolean) => repair({ id: "rbbbbbbbbbbbb", startedAt: "2026-12-31T03:00:00Z", macs: macs({}, { installed }) });
    expect(on("2026-12-31T04:00:00Z", [later(false)])).toEqual(quiet(text));
    expect(on("2026-12-31T04:00:00Z", [later(true)])).toEqual([]);
    // Nothing to install there: a rehearsal, or a change the sender is not in.
    for (const over of [{ rehearsal: true }, { changes: { ...changes, sender: false, plugin: true } }]) expect(lines([{ ...s, ...over }], { now: new Date("2026-12-31T03:00:00Z") }).filter((l) => l.text === text)).toEqual([]);
  });

  const refusal = (reason: Refused["reason"]): Refused => ({ hostId: "host_air1", label: "Air", key: "k", reason, failure: air, at: at("03:00") });

  test.each<[Refused["reason"], string]>([
    ["cap", "Repair: no more repairs today (3 a day). The Air still fails (chat did not open)."],
    ["twice", "Repair: the Air failed the same way after 2 repairs in 3 days. It waits for a person."],
    ["taken-back", "Repair: a fix for the Air was taken back less than a day ago, so no new repair starts yet."],
  ])("refusals come from seen.json: %s", (reason, text) => {
    expect(lines([], { refused: [refusal(reason)] })).toEqual(warn(text));
  });

  test("a warn line goes after that Mac's next pass", () => {
    const s = [notFixed()];
    expect(lines(s, { passAt: { host_air1: at("03:30") } })).toEqual([]);
    expect(lines(s, { passAt: { host_air1: at("02:30"), host_pro1: at("03:30") } })).toHaveLength(1);
    expect(lines(s, { now: new Date("2027-01-06T03:00:00Z") })).toEqual([]);
    expect(lines([], { refused: [refusal("twice")], passAt: { host_air1: at("03:30") } })).toEqual([]);
  });

  test("fixWords", () => {
    expect(fixWords("WhatsApp moved its search box. The new box is found by its subrole.")).toBe("WhatsApp moved its search box");
    expect(fixWords(`${"a".repeat(199)}.`)).toBe("a".repeat(80));
    expect(fixWords("WhatsApp 27.1 moved\nits box.\u0007")).toBe("WhatsApp 27.1 moved its box");
  });

  const worth = "WhatsApp moved its search box. More.";
  test.each<[string, Parameters<typeof pushFor>, Push]>([
    ["person", ["person", { hostId: "host_air1", label: "Air", action: "wake its screen" }], { key: "person:host_air1:wake its screen", title: "Lessons: the Air needs you", body: "Wake its screen. Sending from the Air waits until then." }],
    ["not-fixed", ["not-fixed", { id: ID, label: "Air", F: "chat did not open" }], { key: `not-fixed:${ID}`, title: "Lessons: the Air's sender is broken", body: `The repair could not fix it (chat did not open). Sending from the Air may not work. Ask a build thread to look at repair ${ID}.` }],
    ["taken-back", ["taken-back", { id: ID, label: "Air" }], { key: `taken-back:${ID}`, title: "Lessons: a fix was taken back", body: `The fix for the Air did not work after it went live, so it was undone. Sending from the Air may not work. Ask a build thread to look at repair ${ID}.` }],
    ["waiting", ["waiting", { id: ID, label: "Air" }], { key: `waiting:${ID}`, title: "Lessons: a fix is waiting", body: `A fix for the Air has waited 6 hours to go live because other work on the plugin is not finished. Repair ${ID}.` }],
    ["cap", ["cap", { day: "2026-12-30", label: "Air", F: "chat did not open" }], { key: "cap:2026-12-30", title: "Lessons: no more repairs today", body: "The Air still fails (chat did not open) and today's repair limit is reached. Ask a build thread to look." }],
    ["twice", ["twice", { key: "k1", label: "Air", F: "chat did not open" }], { key: "twice:k1", title: "Lessons: the same failure keeps coming back", body: "The Air failed the same way after 2 repairs in 3 days (chat did not open). Ask a build thread to look." }],
    ["stuck", ["stuck", { id: ID, label: "Air" }], { key: `stuck:${ID}`, title: "Lessons: a repair stopped halfway", body: `Ask a build thread to look at repair ${ID}. No new repair starts until then.` }],
    ["plugin-down", ["plugin-down", { id: ID, label: "plugin" }], { key: `plugin-down:${ID}`, title: "Lessons is not running", body: `bb could not start the Lessons plugin and the repair could not fix it. Ask a build thread to look at repair ${ID}.` }],
    ["plugin-fixed", ["plugin-fixed", { id: ID, label: "plugin" }], { key: `worth:${ID}`, title: "Lessons: fixed by itself", body: `The Lessons plugin stopped loading after a bb update and was fixed. Repair ${ID}.` }],
    ["restore", ["restore", { id: ID, hostId: "host_air1", label: "Air" }], { key: `restore:${ID}:host_air1`, title: "Lessons: the Air has a test sender on it", body: "The repair could not put the old sender back on the Air for 30 minutes. Sending from the Air waits until then. Check it is on, unlocked and online." }],
    ["worth page", ["worth", { id: ID, label: "Air", what: worth, because: "page" }], { key: `worth:${ID}`, title: "Lessons: fixed by itself", body: "WhatsApp moved its search box. It changes what you see on the page or in a command." }],
    ["worth day", ["worth", { id: ID, label: "Air", what: worth, because: "day" }], { key: `worth:${ID}`, title: "Lessons: fixed by itself", body: "WhatsApp moved its search box. Sending from the Air was broken for more than a day." }],
    ["worth test", ["worth", { id: ID, label: "Air", what: worth, because: "test" }], { key: `worth:${ID}`, title: "Lessons: fixed by itself", body: "WhatsApp moved its search box. A test was changed to follow WhatsApp." }],
  ])("each push has its words and key: %s", (_, args, push) => {
    const p = pushFor(...args);
    expect(p).toEqual(push);
    expect(p.title.length).toBeLessThanOrEqual(80);
    expect(p.body.length).toBeLessThanOrEqual(180);
  });

  test("a long reason is cut to bb's limits", () => {
    expect(pushFor("cap", { day: "d", label: "Air", F: "x".repeat(300) }).body).toHaveLength(180);
  });

  test("pushFor lives in node-only repair-rules", () => {
    const code = 'import("./src/repair-rules.ts").then((m) => process.exit(m.pushFor("stuck", { id: "r", label: "Air" }).key === "stuck:r" && m.fixWords("A. B.") === "A" ? 0 : 1))';
    expect(() => execFileSync(process.execPath, ["--no-warnings", "-e", code], { cwd: new URL("..", import.meta.url), stdio: "pipe" })).not.toThrow();
  });

  const settings = { present: true, on: true, perDay: 3, tell: "push" as const };
  const status = (all: RepairState[], cfg: Parameters<typeof statusLines>[1], problems: string[] = []) => statusLines(all, cfg, problems, NOW, TZ);

  test("statusLines", () => {
    expect(status([], { ...settings, present: false })).toEqual(["Repair: off (no repair block in settings.md).", "No repair yet.", "Today: 0 of 3 repairs."]);
    expect(status([], { ...settings, on: false }, ["repair.tell must be push or notices"])).toEqual(["Repair: off (on: false in settings.md).", "settings.md: repair.tell must be push or notices", "No repair yet.", "Today: 0 of 3 repairs."]);
    expect(status([], settings)).toEqual(["Repair: on, up to 3 a day, telling by push.", "No repair yet.", "Today: 0 of 3 repairs."]);
    const running = repair({ step: "working", threadId: "th1", workMs: 12.5 * 60_000, trials: [trial()] });
    expect(status([running], settings)).toEqual([
      "Repair: on, up to 3 a day, telling by push.",
      `Repair ${ID}: the Air, chat did not open. Now: the AI is working on it. Started 06:14.`,
      "Trials 1 of 6. Work 12 of 90 minutes. Thread th1.",
      "Copy: /home/x/Copies/lessons/repair-raaaaaaaaaaaa (branch repair/raaaaaaaaaaaa).",
      "Today: 1 of 3 repairs.",
    ]);
  });

  test("statusLines shows the newest repair and how it ended", () => {
    const older = repair({ id: "rbbbbbbbbbbbb", startedAt: "2026-12-29T02:00:00.000Z" });
    expect(status([notFixed(), older], settings).slice(1)).toEqual([
      `Repair ${ID}: the Air, chat did not open. Now: not fixed. Started 06:14.`,
      "Trials 0 of 6. Work 0 of 90 minutes. Thread none.",
      "Copy: /home/x/Copies/lessons/repair-raaaaaaaaaaaa (branch repair/raaaaaaaaaaaa).",
      "Kept for a build thread until Wed 6 Jan.",
      "Ended 07:00: 6 trials used.",
      "Today: 1 of 3 repairs.",
    ]);
    const noted = notFixed();
    expect(status([{ ...noted, ending: { ...noted.ending!, note: "Check 3 refused a name that may be an ordinary word" } }], settings)).toContain("Ended 07:00: 6 trials used. Check 3 refused a name that may be an ordinary word.");
    const tb = status([takenBack("the build failed")], settings);
    expect(tb.filter((l) => /^(Copy|Kept)/.test(l))).toEqual([]);
    expect(tb).toContain("Ended 07:00: the build failed.");
  });

  test("a copy that is gone is not named, nor said to be kept", () => {
    const gone = status([notFixed({ copyRemoved: at("03:05") })], settings);
    expect(gone.filter((l) => /^(Copy|Kept)/.test(l))).toEqual([]);
    expect(status([notFixed()], settings).filter((l) => /^(Copy|Kept)/.test(l))).toHaveLength(2);
  });

  test("step names", () => {
    expect(Object.values(STEP_NAMES)).toEqual(["starting", "the AI is working on it", "checking the fix", "waiting to go live", "building", "updating the sender", "restarting the plugin", "test runs after going live", "taking the fix back", "live", "not fixed", "stopped halfway"]);
  });

  test("repairAside leaves out a Mac in a trial and says so", () => {
    const state = { locked: false, displayAsleep: false, whatsappRunning: true, senderInstalled: true, senderFresh: true, axTrusted: true, versionProven: true, senderBusy: true, allowJids: null, idleSeconds: 500 };
    const a = { hostId: "host_air1", mac: "MacBook Air", connected: true, state } as unknown as MacCheck;
    const p = { hostId: "host_pro1", mac: "MacBook Pro", connected: true, state: { ...state, locked: true } } as unknown as MacCheck;
    const trialHeld = repairAside([a, p], new Map([["host_air1", "trial"]]), null);
    expect(trialHeld).toEqual({ pool: [p], held: "The repair is testing the MacBook Air. Try again in a minute." });
    const updating = repairAside([a, p], new Map([["host_air1", "updating"]]), null);
    expect(updating).toEqual({ pool: [p], held: "Updating the sender on the MacBook Air. Try again in a minute." });
    expect(repairAside([a, p], new Map([["host_pro1", "trial"]]), null)).toEqual({ pool: [a], held: null });
    expect(repairAside([a], new Map(), null)).toEqual({ pool: [a], held: null });
  });

  const brief = (tests: "self" | "wrapped" | "gate", localNotes = true) =>
    repairBrief({ s: repair(), lastPass: "29 Dec 06:00, WhatsApp 27.1.18", since: ["WhatsApp 27.1.18 to 27.1.19"], tests, testSh: tests === "wrapped" ? "/data/repairs/x/test.sh" : null, localNotes });

  test("the brief names every safety check and protected file, and the finish words", () => {
    const b = brief("gate");
    for (const line of [...SAFETY_LIST, ...PROTECTED_FILES]) expect(b).toContain(line);
    expect(b).toContain(`You are the Lessons repair for repair ${ID}. You work only in this folder, a copy of the plugin on branch repair/${ID}. Nothing you do goes live by your hand: when you say ready, the plugin checks your change and puts it live itself.`);
    for (const word of ["MacBook Air", "chat_not_found", "open_chat", "27.1.19", "29 Dec 06:00, WhatsApp 27.1.18", "WhatsApp 27.1.18 to 27.1.19"]) expect(b).toContain(word);
    expect(b).toContain("Start by reading sender-app/README.md, CLAUDE.local.md, and the sender's code for the failing step.");
    expect(b).toContain("If the only fix needs one of these changed, give up and say why.");
    expect(b).toContain(`fix(repair ${ID}): `);
    expect(b).toContain("Finish with exactly one of: bb lessons repair ready '<what you fixed and why, one or two sentences>' or bb lessons repair give-up '<why>'.");
    expect(b).toContain("90 minutes of work, 6 trials, checks failing twice end the repair");
  });

  test("the brief names the protected functions, the other closed paths and the ready wording", () => {
    const b = brief("gate");
    expect(CORE_FUNCTIONS).toEqual({ file: "sender-app/sender/sender.py", names: ["_press_and_confirm", "_check_header", "_contents", "_run_send", "run_send", "RealOps.idle", "RealOps.touched", "RealOps.wa_process", "RealOps.wa_version"] });
    expect(b).toContain("- In sender-app/sender/sender.py the functions _press_and_confirm, _check_header, _contents, _run_send, run_send, RealOps.idle, RealOps.touched, RealOps.wa_process and RealOps.wa_version are protected too: never edit, rename, move, copy or bypass them.");
    expect(b).toContain("- You may not touch .claude/, dispatch-workspace/, package.json or package-lock.json either (no new dependencies).");
    expect(b).toContain("Write the ready summary without abbreviations: only its first sentence is shown, and it ends at the first full stop.");
  });

  test("the brief names CLAUDE.local.md only when the copy has one", () => {
    expect(brief("gate", false)).toContain("Start by reading sender-app/README.md, and the sender's code for the failing step.");
    expect(brief("gate", false)).not.toContain("CLAUDE.local.md");
  });

  test("the brief says what the checks refuse", () => {
    const b = brief("gate");
    for (const word of DENY_TOKENS) expect(b).toContain(word);
    for (const part of [
      "What the checks refuse, whatever the reason",
      "a new file named like a protected one",
      "the name of a protected function, or RealOps, even in a comment",
      "an import of a module the sender does not import today",
      "an import of a protected module or of sender into another sender file",
      "setting or deleting an attribute (x.name = ...) whose name a protected sender module uses",
      "anything but plain ASCII in the sender's Python and in file names",
      "a line with the dry flag",
      "how tests are set up or configured",
      "merge commits, and more than 5 commits",
      "on a test run the sender may do only what it does on one today",
      "post_keys, post_char, CGEvent, AXUIElementPerformAction, _perform_named, AXConfirm",
      "any change to a call that presses or acts on an element (AXUIElementPerformAction, _perform_named)",
      "main's own copies of the sender's safety tests run against your change",
      "also written with spaces, dots or dashes",
      "a word or a path of this Mac that main does not have already",
    ])
      expect(b).toContain(part);
  });

  test("the brief says it may stop and wait for a run's end, and which trials count (A2, A3)", () => {
    const b = brief("gate");
    expect(b).toContain("After try or test you may end your turn: you are told in this thread when the run is done.");
    expect(b).toContain("A trial whose Mac was never free, or that a person came back to, does not count.");
  });

  test("the brief tells it to give up when WhatsApp is logged out", () => {
    expect(brief("gate")).toContain("'WhatsApp on the Air is logged out'");
  });

  test("the brief's commands follow the test branch: self", () => {
    const b = brief("self");
    for (const cmd of ["npx vitest run [files]", "npx tsc -p .", "cd sender-app && /usr/bin/python3 -B -m unittest"]) expect(b).toContain(cmd);
  });

  test("the wrapped brief names the test.sh outside the copy", () => {
    const b = brief("wrapped");
    expect(b).toContain("/data/repairs/x/test.sh vitest|tsc|unittest [args]");
    expect(b).not.toContain("repair-workspace/test.sh");
    expect(b).not.toContain("npx");
  });

  test("the brief's commands follow the test branch: gate", () => {
    const b = brief("gate");
    expect(b).toContain("You run no tests yourself");
    expect(b).not.toMatch(/npx|python3|test\.sh/);
    for (const cmd of ["bb lessons repair test [files]", "bb lessons repair result <run id>", "bb lessons health", "bb lessons repair look <mac>", "bb lessons repair try <mac> [--no-search] [--no-scroll] [--close-window] [--hard-recovery]", "bb lessons repair result <trial id>", "<mac> is its name in small letters", "git status|diff|log|show|add <paths>|commit -m '...'"]) expect(b).toContain(cmd);
  });

  test("no em dash in any word", () => {
    const failed = repair({ step: "not-fixed", ending: { kind: "not-fixed", why: "6 trials used", at: at("03:00") } });
    const steps = (Object.keys(STEP_NAMES) as (keyof typeof STEP_NAMES)[]).map((step) => repair({ step, changes, mergeWaitSince: at("03:00"), ready: { text: "Fixed.", commit: "c1", at: at("03:00") }, stepAt: at("03:00") }));
    const stuckRestore = repair({ trials: [trial({ state: "restoring", restoreSince: at("02:00") })] });
    const refused = (["cap", "twice", "taken-back"] as const).map((reason): Refused => ({ hostId: "host_air1", label: "Air", key: "k", reason, failure: air, at: at("03:00") }));
    const kinds = ["person", "not-fixed", "taken-back", "waiting", "cap", "twice", "stuck", "worth", "restore", "plugin-down", "plugin-fixed"] as const;
    const words = [
      ...[failed, stuckRestore, ...steps].flatMap((s) => repairLines([s], [{ hostId: "host_air1", label: "Air", action: "wake its screen" }], refused, {}, CFG, NOW, TZ).map((l) => l.text)),
      ...[failed, ...steps].flatMap((s) => statusLines([s], { present: true, on: true, perDay: 3, tell: "push" }, [], NOW, TZ)),
      ...kinds.flatMap((kind) => (["page", "day", "test"] as const).flatMap((because) => Object.values(pushFor(kind, { id: ID, label: "Air", action: "wake its screen", what: "Fixed.", because })))),
      ...(["self", "wrapped", "gate"] as const).map((tests) => repairBrief({ s: repair(), lastPass: null, since: [], tests, testSh: "/x/test.sh", localNotes: true })),
      trialRunningWords("MacBook Air"),
      updatingWords("MacBook Air"),
    ];
    for (const text of words) expect(text).not.toMatch(/\u2014/);
  });
});
