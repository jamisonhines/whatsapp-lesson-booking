// The repair's state, its steps and its limits (src/repair-rules.ts, through src/repair.ts).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  AFTER_TAKE_BACK_MS,
  advance,
  ended,
  failureKey,
  lateRestores,
  localDate,
  macNotFree,
  MAX_STRIKES,
  newRepair,
  newRepairId,
  newRunId,
  overLimits,
  parseRepair,
  REPAIR_ID,
  startWhy,
  toInstall,
  trialFresh,
  trialsUsed,
  type Failure,
  type RepairEvent,
  type RepairState,
  type Trial,
} from "../src/repair";

const NOW = new Date("2026-12-30T06:00:00Z");
const TZ = "Asia/Dubai";
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const iso = (ms: number) => at(ms).toISOString();
const versions = { whatsapp: "27.1.19", macos: "14.5", bb: "0.52.0" };
const airFail: Failure = { hostId: "host_air1", mac: "MacBook Air", label: "Air", code: "chat_not_found", step: "open_chat", detail: null, at: iso(-HOUR), versions };
const proFail: Failure = { ...airFail, hostId: "host_pro1", mac: "MacBook Pro", label: "Pro" };
const AIR_KEY = failureKey("host_air1", "chat_not_found", "open_chat");

function fresh(over: Partial<Parameters<typeof newRepair>[0]> = {}): RepairState {
  return newRepair({
    id: "raaaaaaaaaaaa",
    kind: "plugin",
    rehearsal: false,
    failure: airFail,
    worktree: "/home/x/Copies/lessons/repair-raaaaaaaaaaaa",
    branch: "repair/raaaaaaaaaaaa",
    base: "b0",
    macs: [
      { hostId: "host_air1", label: "Air", passedBefore: true },
      { hostId: "host_pro1", label: "Pro", passedBefore: true },
    ],
    now: NOW,
    ...over,
  });
}

/** Events applied one after another, a minute apart. */
function run(s: RepairState, ...events: RepairEvent[]): RepairState {
  return events.reduce((acc, e, i) => advance(acc, e, at((i + 1) * MIN)), s);
}

const CHANGES = { sender: true, plugin: false, page: false, tests: ["test/x.test.ts"] };
const working = () => run(fresh(), { kind: "spawned", threadId: "th1" });
const merging = (changes = CHANGES) => run(working(), { kind: "ready", text: "WhatsApp moved its search box.", commit: "c1" }, { kind: "passed", commit: "c1", changes });
const building = (changes = CHANGES) => run(merging(changes), { kind: "merged", from: "b0", to: "c1", commits: ["c1"] });
const proving = (changes = { ...CHANGES, sender: false, plugin: true }) => run(building(changes), { kind: "built" }, { kind: "reload-started", terminalId: "term1" }, { kind: "reloaded" });
const pass = { outcome: "pass" as const, code: "dry_stop", step: null, detail: null };
const fail = { outcome: "failed" as const, code: "chat_not_found", step: "open_chat", detail: null };
const proved = (hostId: string, end: typeof pass | typeof fail, person = false): RepairEvent => ({ kind: "proved", hostId, sendId: `s_${hostId}`, end, person });
const mac = (s: RepairState, hostId: string) => s.macs.find((m) => m.hostId === hostId)!;

function trial(over: Partial<Trial> = {}): Trial {
  return { id: "taaaaaaaaaaaa", hostId: "host_air1", label: "Air", commit: "c1", flags: [], state: "done", check: null, waitWhy: null, installed: false, restoreSince: null, sendId: "s1", end: pass, startedAt: iso(-10 * MIN), endedAt: iso(-5 * MIN), ...over };
}

describe("state and limits", () => {
  test("a new repair starts with nothing used", () => {
    const s = fresh({ macs: [{ hostId: "host_air1", label: "Air", passedBefore: true }, { hostId: "host_pro1", label: "Pro", passedBefore: false }] });
    expect(s).toMatchObject({ schema: 1, step: "starting", seq: 0, strikes: 0, trials: [], tests: [], workMs: 0, also: [], threadId: null, rebased: false, ending: null, stepAt: NOW.toISOString(), startedAt: NOW.toISOString() });
    expect(s.macs).toEqual([
      { hostId: "host_air1", label: "Air", failing: true, passedBefore: true, installed: false, proved: null, provingSendId: null },
      { hostId: "host_pro1", label: "Pro", failing: false, passedBefore: false, installed: false, proved: null, provingSendId: null },
    ]);
  });

  test("ids have their shapes", () => {
    expect(newRepairId()).toMatch(REPAIR_ID);
    expect(newRunId("t")).toMatch(/^t[a-z2-7]{12}$/);
    expect(newRunId("x")).toMatch(/^x[a-z2-7]{12}$/);
    expect(newRepairId()).not.toBe(newRepairId());
  });

  test("spawned moves to working", () => {
    const s = working();
    expect(s.step).toBe("working");
    expect(s.threadId).toBe("th1");
    expect(s.stepAt).toBe(iso(MIN));
  });

  test("a failed start ends as not fixed", () => {
    const s = run(fresh(), { kind: "start-failed", why: "The repair thread could not be muted." });
    expect(s.step).toBe("not-fixed");
    expect(s.ending).toEqual({ kind: "not-fixed", why: "The repair thread could not be muted.", at: iso(MIN) });
  });

  test("ready starts the idle clock again", () => {
    const s = run(working(), { kind: "idle", since: iso(-HOUR) }, { kind: "ready", text: "Fixed the search box.", commit: "c1" }, { kind: "strike", fail: { check: 4, reason: "the review said no" } });
    expect(s).toMatchObject({ step: "working", idleSince: null });
  });

  test("ready moves to checking", () => {
    const s = run(working(), { kind: "ready", text: "Fixed the search box.", commit: "c1" });
    expect(s.step).toBe("checking");
    expect(s.ready).toEqual({ text: "Fixed the search box.", commit: "c1", at: iso(MIN) });
  });

  test("passed moves to merging and records the reviewed commit", () => {
    const s = merging();
    expect(s.step).toBe("merging");
    expect(s.changes).toEqual(CHANGES);
    expect(s.reviewed).toEqual({ c1: iso(2 * MIN) });
  });

  test("a try's passed checks record the commit while working", () => {
    const s = run(working(), { kind: "reviewed", commit: "c0" });
    expect(s.step).toBe("working");
    expect(s.reviewed).toEqual({ c0: iso(MIN) });
  });

  test("an event the step does not take changes nothing", () => {
    const s = working();
    expect(advance(s, { kind: "merged", from: "a", to: "b", commits: [] }, NOW)).toBe(s);
    expect(advance(s, { kind: "passed", commit: "c1", changes: CHANGES }, NOW)).toBe(s);
  });

  test("seq counts up", () => {
    const s = run(fresh(), { kind: "seq" }, { kind: "seq" });
    expect(s.seq).toBe(2);
    expect(s.step).toBe("starting");
    expect(run(building(), { kind: "seq" }).seq).toBe(1);
  });

  test("also adds a failing Mac", () => {
    const s = run(working(), { kind: "also", failure: proFail });
    expect(s.also).toEqual([proFail]);
    expect(mac(s, "host_pro1").failing).toBe(true);
  });

  test("work adds up", () => {
    expect(run(working(), { kind: "work", ms: 5 * MIN }, { kind: "work", ms: 2 * MIN }).workMs).toBe(7 * MIN);
  });

  test("idle and reminded are kept", () => {
    const s = run(working(), { kind: "idle", since: iso(0) }, { kind: "reminded" });
    expect(s.idleSince).toBe(iso(0));
    expect(s.reminded).toBe(true);
    expect(run(s, { kind: "idle", since: null }).idleSince).toBeNull();
  });

  test("trial and trial-moved keep the trials", () => {
    const t = trial({ state: "checking", end: null, endedAt: null });
    const s = run(working(), { kind: "trial", trial: t }, { kind: "trial-moved", id: t.id, patch: { state: "running", installed: true } });
    expect(s.trials).toEqual([{ ...t, state: "running", installed: true }]);
  });

  test("tested and test-moved keep the test runs", () => {
    const r = { id: "xaaaaaaaaaaaa", commit: "c1", state: "running" as const, failures: [], problem: null, startedAt: iso(0), endedAt: null };
    const s = run(working(), { kind: "tested", run: r }, { kind: "test-moved", id: r.id, patch: { state: "done", failures: ["a test"], endedAt: iso(MIN) } });
    expect(s.tests).toEqual([{ ...r, state: "done", failures: ["a test"], endedAt: iso(MIN) }]);
  });

  test("a second strike ends it as not fixed", () => {
    const one = run(working(), { kind: "strike", fail: { check: 2, reason: "a test failed" } });
    expect(one.step).toBe("working");
    expect(one.strikes).toBe(1);
    const two = run(one, { kind: "strike", fail: { check: 3, reason: "a private word" } });
    expect(two.strikes).toBe(MAX_STRIKES);
    expect(two.step).toBe("not-fixed");
    expect(two.ending?.why).toBe("checks failed twice: check 3: a private word");
    expect(two.ending?.why.startsWith("checks failed twice")).toBe(true);
  });

  test("gave-up and over end it as not fixed", () => {
    expect(run(working(), { kind: "gave-up", why: "WhatsApp on the Air is logged out" }).ending).toMatchObject({ kind: "not-fixed", why: "WhatsApp on the Air is logged out" });
    expect(run(working(), { kind: "over", why: "90 minutes of work used" }).ending).toMatchObject({ kind: "not-fixed", why: "90 minutes of work used" });
  });

  test("a strike while checking goes back to working once", () => {
    const s = run(working(), { kind: "ready", text: "Fixed the search box.", commit: "c1" }, { kind: "strike", fail: { check: 4, reason: "the review said no" } });
    expect(s.step).toBe("working");
    expect(s.strikes).toBe(1);
    const again = run(s, { kind: "ready", text: "Fixed the search box.", commit: "c2" }, { kind: "strike", fail: { check: 4, reason: "the review said no" } });
    expect(again.step).toBe("not-fixed");
    expect(again.ending?.why).toBe("checks failed twice: check 4: the review said no");
  });

  test("check 5 strikes like the others", () => {
    const s = run(working(), { kind: "ready", text: "Fixed the search box.", commit: "c1" }, { kind: "strike", fail: { check: 5, reason: "no trial of c1 passed on the Air in the last hour" } });
    expect(s.step).toBe("working");
    expect(s.strikes).toBe(1);
  });

  test("main busy keeps the first wait", () => {
    const s = run(merging(), { kind: "main-busy" }, { kind: "main-busy" });
    expect(s.step).toBe("merging");
    expect(s.mergeWaitSince).toBe(iso(MIN));
  });

  test("main moved once: back to working when the sender moved, else checked again in merging", () => {
    const back = run(merging(), { kind: "main-moved", base: "b1", head: "h1", senderMoved: true });
    expect(back).toMatchObject({ step: "working", rebased: true, base: "b1" });
    const stay = run(merging(), { kind: "main-moved", base: "b1", head: "h1", senderMoved: false });
    expect(stay).toMatchObject({ step: "merging", rebased: true, base: "b1" });
    expect(stay.ready?.commit).toBe("h1");
  });

  test("main moved twice ends it", () => {
    const s = run(merging(), { kind: "main-moved", base: "b1", head: "h1", senderMoved: false }, { kind: "main-moved", base: "b2", head: "h2", senderMoved: false });
    expect(s.step).toBe("not-fixed");
    expect(s.ending?.why).toBe("main moved twice");
  });

  test("merged moves to building; three days waiting ends it", () => {
    const s = building();
    expect(s.step).toBe("building");
    expect(s.merged).toEqual({ from: "b0", to: "c1", commits: ["c1"] });
    expect(run(merging(), { kind: "over", why: "waited 3 days" }).ending).toMatchObject({ kind: "not-fixed", why: "waited 3 days" });
  });

  test("after the build: install only when the sender changed", () => {
    expect(run(building(), { kind: "built" }).step).toBe("installing");
    expect(run(building({ ...CHANGES, sender: false, plugin: true }), { kind: "built" }).step).toBe("reloading");
    expect(run(building({ ...CHANGES, sender: false, page: true }), { kind: "built" }).step).toBe("reloading");
    expect(run(building({ ...CHANGES, sender: false }), { kind: "built" }).step).toBe("proving");
  });

  test("a failed build takes it back", () => {
    const s = run(building(), { kind: "take-back", why: "the build failed" });
    expect(s.step).toBe("taking-back");
    expect(s.takeBack).toEqual({ why: "the build failed", reverted: null, built: false, restored: [], reload: null, confirmed: false });
  });

  test("install moves on once the failing Mac is installed, the other still to install", () => {
    const s = run(building({ ...CHANGES, plugin: true }), { kind: "built" });
    expect(toInstall(s).map((m) => m.hostId)).toEqual(["host_air1", "host_pro1"]);
    const air = run(s, { kind: "installed", hostId: "host_air1" });
    expect(air.step).toBe("reloading");
    expect(toInstall(air).map((m) => m.hostId)).toEqual(["host_pro1"]);
    const pro = run(air, { kind: "installed", hostId: "host_pro1" });
    expect(mac(pro, "host_pro1").installed).toBe(true);
    expect(toInstall(pro)).toEqual([]);
    expect(run(s, { kind: "installed", hostId: "host_air1" }).step).toBe("reloading");
    expect(run(building(), { kind: "built" }, { kind: "installed", hostId: "host_air1" }).step).toBe("proving");
  });

  test("a failed install takes it back", () => {
    const s = run(building(), { kind: "built" }, { kind: "install-failed", why: "the sender app was rebuilt, so macOS dropped its grants" });
    expect(s.step).toBe("taking-back");
    expect(s.takeBack?.why).toBe("the sender app was rebuilt, so macOS dropped its grants");
  });

  test("a rehearsal installs on its own Mac only", () => {
    const s = run(fresh({ rehearsal: true }), { kind: "spawned", threadId: "th1" }, { kind: "ready", text: "Fixed the search box.", commit: "c1" }, { kind: "passed", commit: "c1", changes: CHANGES }, { kind: "merged", from: "b0", to: "c1", commits: ["c1"] }, { kind: "built" });
    expect(toInstall(s).map((m) => m.hostId)).toEqual(["host_air1"]);
  });

  test("nothing to install when the sender did not change", () => {
    expect(toInstall(proving())).toEqual([]);
  });

  test("reload-started keeps the terminal; reloaded moves to proving", () => {
    const s = run(building({ ...CHANGES, sender: false, plugin: true }), { kind: "built" }, { kind: "reload-started", terminalId: "term1" });
    expect(s.step).toBe("reloading");
    expect(s.reload).toEqual({ terminalId: "term1", at: iso(2 * MIN) });
    expect(run(s, { kind: "reloaded" }).step).toBe("proving");
    expect(run(s, { kind: "take-back", why: "the plugin did not start after the update" }).step).toBe("taking-back");
  });

  test("proving: every failing Mac passing is live", () => {
    const s = run(proving(), proved("host_air1", pass));
    expect(s.step).toBe("live");
    expect(mac(s, "host_air1")).toMatchObject({ proved: "pass", provingSendId: "s_host_air1" });
  });

  test("proving: waits for every failing Mac", () => {
    const s = run(proving(), { kind: "seq" });
    const withAlso = { ...s, step: "proving" as const, macs: s.macs.map((m) => ({ ...m, failing: true })) };
    expect(run(withAlso, proved("host_air1", pass)).step).toBe("proving");
    expect(run(withAlso, proved("host_air1", pass), proved("host_pro1", pass)).step).toBe("live");
  });

  test("proving: the failing Mac failing at any step takes it back", () => {
    for (const end of [fail, { ...fail, code: "no_result", step: "send" }]) {
      const s = run(proving(), proved("host_air1", end));
      expect(s.step).toBe("taking-back");
      expect(mac(s, "host_air1").proved).toBe("failed");
      expect(s.takeBack?.why).toMatch(/^the test run on the Air failed \(/);
    }
  });

  test("proving: the other Mac failing takes it back only if it passed before", () => {
    const back = run(proving(), proved("host_pro1", fail));
    expect(back.step).toBe("taking-back");
    expect(back.takeBack?.why).toMatch(/^the test run on the Pro failed \(/);
    const before = proving();
    const brokenBefore = { ...before, macs: before.macs.map((m) => (m.hostId === "host_pro1" ? { ...m, passedBefore: false } : m)) };
    const kept = run(brokenBefore, proved("host_pro1", fail));
    expect(kept.step).toBe("proving");
    expect(mac(kept, "host_pro1").proved).toBe("failed");
  });

  test("proving: a person failure or interrupted leaves it unproved", () => {
    const person = run(proving(), proved("host_air1", { ...fail, code: "no_accessibility" }, true));
    expect(person.step).toBe("proving");
    expect(mac(person, "host_air1").proved).toBeNull();
    const interrupted = run(proving(), proved("host_air1", { outcome: "interrupted", code: "user_active", step: null, detail: null } as never));
    expect(interrupted.step).toBe("proving");
    expect(mac(interrupted, "host_air1").proved).toBeNull();
  });

  test("live: the other Mac failing within a day takes it back", () => {
    const live = run(proving(), proved("host_air1", pass));
    const s = advance(live, proved("host_pro1", fail), new Date(Date.parse(live.stepAt) + 23 * HOUR));
    expect(s.step).toBe("taking-back");
  });

  test("after a day it stays live", () => {
    const live = run(proving(), proved("host_air1", pass));
    const s = advance(live, proved("host_pro1", fail), new Date(Date.parse(live.stepAt) + 25 * HOUR));
    expect(s.step).toBe("live");
  });

  test("live: the other Mac passing is recorded", () => {
    const live = run(proving(), proved("host_air1", pass), proved("host_pro1", pass));
    expect(live.step).toBe("live");
    expect(mac(live, "host_pro1").proved).toBe("pass");
  });

  test("take-back sub-steps are kept", () => {
    const tb = run(building(), { kind: "take-back", why: "the build failed" });
    const s = run(tb, { kind: "tb-reverted", sha: "r1" }, { kind: "tb-built" }, { kind: "tb-restored", hostId: "host_air1" }, { kind: "tb-restored", hostId: "host_air1" }, { kind: "tb-reload-started", terminalId: "term2" }, { kind: "tb-confirmed" });
    expect(s.takeBack).toEqual({ why: "the build failed", reverted: "r1", built: true, restored: ["host_air1"], reload: { terminalId: "term2", at: iso(5 * MIN) }, confirmed: true });
    expect(run(s, { kind: "take-back", why: "again" }).takeBack).toEqual(s.takeBack);
  });

  test("taken-back ends as not fixed, kind taken-back", () => {
    const s = run(building(), { kind: "take-back", why: "the build failed" }, { kind: "taken-back" });
    expect(s.step).toBe("not-fixed");
    expect(s.ending).toEqual({ kind: "taken-back", why: "the build failed", at: iso(2 * MIN) });
  });

  test("stuck from any step", () => {
    for (const s of [fresh(), working(), merging(), building(), proving(), run(building(), { kind: "take-back", why: "the build failed" })]) {
      const stuck = advance(s, { kind: "stuck", why: "the revert failed" }, NOW);
      expect(stuck.step).toBe("stuck");
      expect(stuck.ending).toEqual({ kind: "stuck", why: "the revert failed", at: NOW.toISOString() });
    }
  });

  test("a finished run is still to be told to a working thread, and its reminder starts again in the same write (A2)", () => {
    const s = run({ ...working(), reminded: true, idleSince: iso(0) }, { kind: "trial", trial: trial({ state: "running" }) });
    const done = advance(s, { kind: "trial-moved", id: "taaaaaaaaaaaa", patch: { state: "done" } }, NOW);
    expect(done).toMatchObject({ toTell: ["taaaaaaaaaaaa"], reminded: false, idleSince: null });
    // Once: a later note on the same trial is no news.
    expect(advance(done, { kind: "trial-moved", id: "taaaaaaaaaaaa", patch: { waitWhy: null } }, NOW).toTell).toEqual(["taaaaaaaaaaaa"]);
    expect(advance(done, { kind: "run-told", id: "taaaaaaaaaaaa" }, NOW).toTell).toEqual([]);
    // One that waits again is not done, and the end of the work has its own words.
    expect(advance(s, { kind: "trial-moved", id: "taaaaaaaaaaaa", patch: { state: "waiting" } }, NOW).toTell).toBeUndefined();
    expect(advance(done, { kind: "gave-up", why: "x" }, NOW).toTell).toEqual([]);
    const tested = run(working(), { kind: "tested", run: { id: "xaaaaaaaaaaaa", commit: "c", state: "running", failures: [], problem: null, startedAt: iso(0), endedAt: null } }, { kind: "test-moved", id: "xaaaaaaaaaaaa", patch: { state: "done" } });
    expect(tested.toTell).toEqual(["xaaaaaaaaaaaa"]);
  });

  test("trials that never got their Mac are not counted, and the Mac has a day (A3)", () => {
    const away = trial({ state: "done", end: { outcome: "interrupted", code: "not_ready", step: null, detail: null } });
    const s = { ...working(), trials: Array.from({ length: 9 }, () => away) };
    expect(trialsUsed(s)).toBe(0);
    expect(overLimits(s, "c9")).toBeNull();
    expect(macNotFree(s, Date.parse(s.startedAt) + 24 * HOUR - 1)).toBeNull();
    expect(macNotFree(s, Date.parse(s.startedAt) + 24 * HOUR)).toBe("the Air was not free");
    // One that is on its Mac, or got a real end, is let go on.
    for (const last of [{ state: "running" as const, end: null }, { state: "done" as const, end: { outcome: "failed" as const, code: "x", step: null, detail: null } }]) expect(macNotFree({ ...s, trials: [away, { ...away, ...last }] }, Date.parse(s.startedAt) + 30 * HOUR)).toBeNull();
    expect(macNotFree({ ...s, trials: [{ ...away, state: "waiting", end: null }] }, Date.parse(s.startedAt) + 24 * HOUR)).toBe("the Air was not free");
    // Nor is one a person came back to: it says nothing about the fix, and is run again.
    const cameBack = trial({ state: "done", end: { outcome: "interrupted", code: "user_active", step: null, detail: null } });
    expect(trialsUsed({ ...s, trials: Array.from({ length: 9 }, () => cameBack) })).toBe(0);
    expect(trialsUsed({ ...s, trials: [{ ...cameBack, end: { ...cameBack.end!, code: "user_input_during_send" } }] })).toBe(0);
    expect(trialsUsed({ ...s, trials: [cameBack, { ...away, end: { outcome: "failed", code: "ax_blind", step: "open_chat", detail: null } }] })).toBe(1);
    expect(macNotFree({ ...s, trials: [] }, Date.parse(s.startedAt) + 24 * HOUR)).toBeNull();
    const over = advance(s, { kind: "over", why: "the Air was not free", notFree: true }, NOW);
    expect(over.ending).toMatchObject({ kind: "not-fixed", why: "the Air was not free", notFree: true });
  });

  describe("`clear` for an old sender that is overdue (A5)", () => {
    const LATE = 30 * MIN;
    const back = trial({ state: "restoring", restoreSince: iso(0) });
    test("a trial's: the repair ends, and the restore is still owed", () => {
      const s = { ...working(), trials: [back] };
      expect(lateRestores(s, NOW.getTime() + LATE - 1)).toEqual([]);
      expect(lateRestores(s, NOW.getTime() + LATE)).toEqual(["Air"]);
      expect(advance(s, { kind: "cleared" }, NOW)).toBe(s);
      const c = advance(s, { kind: "cleared" }, new Date(NOW.getTime() + LATE));
      expect(c).toMatchObject({ step: "not-fixed", ending: { kind: "not-fixed", why: "cleared by hand" }, trials: [{ state: "restoring", cleared: true, now: true }] });
      expect(lateRestores(c, NOW.getTime() + 2 * LATE)).toEqual([]);
      // One that had ended before keeps its ending.
      const gone = advance(s, { kind: "gave-up", why: "no idea" }, NOW);
      expect(advance(gone, { kind: "cleared" }, new Date(NOW.getTime() + LATE))).toMatchObject({ ending: { why: "no idea" }, trials: [{ cleared: true, now: true }] });
    });
    test("a take-back's: it ends once main's own part is done", () => {
      const owed = run(building(), { kind: "take-back", why: "the build failed" });
      const s = { ...owed, macs: owed.macs.map((m) => (m.failing ? { ...m, changing: { what: "restore" as const, why: null, at: iso(0) } } : m)) };
      const late = new Date(NOW.getTime() + LATE);
      const c = advance(s, { kind: "cleared" }, late);
      expect(c).toMatchObject({ step: "taking-back", takeBack: { cleared: true } });
      expect(c.macs.find((m) => m.failing)!.changing).toMatchObject({ what: "restore", cleared: true, now: true });
      expect(advance(c, { kind: "taken-back" }, late).ending).toMatchObject({ kind: "not-fixed", why: "cleared by hand" });
      const done = { ...s, changes: { sender: true, plugin: false, page: false, tests: [] }, takeBack: { ...s.takeBack!, reverted: "r1", built: true } };
      expect(advance(done, { kind: "cleared" }, late)).toMatchObject({ step: "not-fixed", ending: { why: "cleared by hand" } });
    });
  });

  test("cleared ends a stuck repair", () => {
    const s = run(building(), { kind: "stuck", why: "the revert failed" }, { kind: "cleared" });
    expect(s.step).toBe("not-fixed");
    expect(s.ending).toEqual({ kind: "not-fixed", why: "cleared by hand", at: iso(2 * MIN) });
    expect(advance(working(), { kind: "cleared" }, NOW).step).toBe("working");
  });

  test("overLimits", () => {
    expect(overLimits({ ...working(), workMs: 89 * MIN }, "c1")).toBeNull();
    expect(overLimits({ ...working(), workMs: 90 * MIN }, "c1")).toBe("90 minutes of work used");
    const six = Array.from({ length: 6 }, (_, i) => trial({ id: `t${i}`, commit: `c${i}`, end: fail }));
    expect(overLimits({ ...working(), trials: six }, "c9")).toBe("6 trials used");
    const lastPass = [...six.slice(0, 5), trial({ id: "t5", commit: "c9", end: pass })];
    expect(overLimits({ ...working(), trials: lastPass }, "c9")).toBeNull();
    const oneRunning = [...six.slice(0, 5), trial({ id: "t5", state: "running", end: null, endedAt: null })];
    expect(overLimits({ ...working(), trials: oneRunning }, "c9")).toBeNull();
  });

  test("trialFresh", () => {
    const s = (t: Trial) => ({ ...working(), trials: [t] });
    expect(trialFresh(s(trial({ endedAt: iso(-59 * MIN) })), "c1", NOW.getTime())).toBe(true);
    expect(trialFresh(s(trial({ endedAt: iso(-61 * MIN) })), "c1", NOW.getTime())).toBe(false);
    expect(trialFresh(s(trial({ endedAt: iso(-5 * MIN) })), "c2", NOW.getTime())).toBe(false);
    expect(trialFresh(s(trial({ endedAt: iso(-5 * MIN), end: fail })), "c1", NOW.getTime())).toBe(false);
    const onPro = trial({ hostId: "host_pro1", label: "Pro", endedAt: iso(-5 * MIN) });
    expect(trialFresh(s(onPro), "c1", NOW.getTime())).toBe(false);
    const withAlso = run(working(), { kind: "also", failure: proFail });
    expect(trialFresh({ ...withAlso, trials: [onPro] }, "c1", NOW.getTime())).toBe(true);
  });

  test("ended: live with the other Mac unproved is not ended until it proved or a day passed", () => {
    const live = proving();
    // the sender changed: both Macs installed
    const installed = run(building({ ...CHANGES, plugin: true }), { kind: "built" }, { kind: "installed", hostId: "host_air1" }, { kind: "installed", hostId: "host_pro1" }, { kind: "reload-started", terminalId: "t" }, { kind: "reloaded" }, proved("host_air1", pass));
    expect(installed.step).toBe("live");
    const wentLive = Date.parse(installed.stepAt);
    expect(ended(installed, wentLive + 23 * HOUR)).toBe(false);
    expect(ended(installed, wentLive + 25 * HOUR)).toBe(true);
    expect(ended(run(installed, proved("host_pro1", pass)), wentLive + MIN)).toBe(true);
    expect(live.step).toBe("proving");
    expect(ended(live, NOW.getTime())).toBe(false);
    expect(ended(run(working(), { kind: "gave-up", why: "x" }), NOW.getTime())).toBe(true);
    expect(ended(run(working(), { kind: "stuck", why: "x" }), NOW.getTime())).toBe(true);
    for (const s of [fresh(), working(), merging(), building()]) expect(ended(s, NOW.getTime() + 40 * 86_400_000)).toBe(false);
  });

  test("localDate is the zone's day", () => {
    expect(localDate("2026-12-29T21:00:00Z", TZ)).toBe("2026-12-30");
    expect(localDate("2026-12-29T19:59:00Z", TZ)).toBe("2026-12-29");
  });

  describe("startWhy", () => {
    const repair = (id: string, over: Partial<RepairState>): RepairState => ({ ...fresh(), id, ...over });
    const done = (id: string, startedAt: string, over: Partial<RepairState> = {}): RepairState =>
      repair(id, { startedAt, stepAt: startedAt, step: "not-fixed", ending: { kind: "not-fixed", why: "x", at: startedAt }, ...over });

    test("clear gives null", () => {
      expect(startWhy([], AIR_KEY, NOW, 3, TZ)).toBeNull();
      expect(startWhy([done("rbbbbbbbbbbbb", iso(-30 * HOUR))], AIR_KEY, NOW, 3, TZ)).toBeNull();
    });

    test("one that ended because its Mac never came free is no try at the failure (A3)", () => {
      const away = (id: string) => done(id, iso(-30 * HOUR), { ending: { kind: "not-fixed", why: "the Air was not free", notFree: true, at: iso(-6 * HOUR) } });
      expect(startWhy([away("rbbbbbbbbbbbb"), away("rcccccccccccc")], AIR_KEY, NOW, 3, TZ)).toBeNull();
      expect(startWhy([done("rbbbbbbbbbbbb", iso(-30 * HOUR)), done("rcccccccccccc", iso(-30 * HOUR))], AIR_KEY, NOW, 3, TZ)).toMatch(/^This failure was repaired twice/);
    });

    test("1: a repair still running", () => {
      expect(startWhy([repair("rbbbbbbbbbbbb", { step: "working" })], AIR_KEY, NOW, 3, TZ)).toBe("A repair is already running (repair rbbbbbbbbbbbb).");
    });

    test("2: a stuck repair", () => {
      const stuck = repair("rbbbbbbbbbbbb", { step: "stuck", startedAt: iso(-5 * 86_400_000), ending: { kind: "stuck", why: "x", at: iso(-5 * 86_400_000) } });
      expect(startWhy([stuck], AIR_KEY, NOW, 3, TZ)).toBe("Repair rbbbbbbbbbbbb stopped halfway. A build thread must look at it and run bb lessons repair clear rbbbbbbbbbbbb.");
      expect(startWhy([stuck, repair("rcccccccccccc", { step: "working" })], AIR_KEY, NOW, 3, TZ)).toBe("A repair is already running (repair rcccccccccccc).");
    });

    test("3: no more repairs today", () => {
      const other = { failure: { ...airFail, code: "no_result" } };
      const three = ["rbbbbbbbbbbbb", "rcccccccccccc", "rdddddddddddd"].map((id, i) => done(id, iso(-(i + 1) * HOUR), other));
      expect(startWhy(three, AIR_KEY, NOW, 3, TZ)).toBe("No more repairs today (3 a day).");
      expect(startWhy(three.slice(0, 2), AIR_KEY, NOW, 3, TZ)).toBeNull();
      expect(startWhy(three.slice(0, 2), AIR_KEY, NOW, 2, TZ)).toBe("No more repairs today (2 a day).");
    });

    test("a watchdog repair counts for the day", () => {
      const other = { failure: { ...airFail, code: "no_result" } };
      const all = [done("rbbbbbbbbbbbb", iso(-HOUR), other), done("rcccccccccccc", iso(-2 * HOUR), { ...other, kind: "watchdog" })];
      expect(startWhy(all, AIR_KEY, NOW, 2, TZ)).toBe("No more repairs today (2 a day).");
    });

    test("the day is the settings zone's day", () => {
      const other = { failure: { ...airFail, code: "no_result" } };
      const late = done("rbbbbbbbbbbbb", "2026-12-29T21:00:00.000Z", other);
      expect(startWhy([late], AIR_KEY, NOW, 1, TZ)).toBe("No more repairs today (1 a day).");
      const earlier = done("rbbbbbbbbbbbb", "2026-12-29T19:00:00.000Z", other);
      expect(startWhy([earlier], AIR_KEY, NOW, 1, TZ)).toBeNull();
    });

    test("4: repaired twice in 3 days", () => {
      const two = [done("rbbbbbbbbbbbb", iso(-50 * HOUR)), done("rcccccccccccc", iso(-30 * HOUR))];
      expect(startWhy(two, AIR_KEY, NOW, 3, TZ)).toBe("This failure was repaired twice in 3 days. It waits for a person.");
      expect(startWhy([done("rbbbbbbbbbbbb", iso(-73 * HOUR)), done("rcccccccccccc", iso(-30 * HOUR))], AIR_KEY, NOW, 3, TZ)).toBeNull();
      expect(startWhy(two, failureKey("host_air1", "no_result", "send"), NOW, 3, TZ)).toBeNull();
    });

    test("5: taken back less than a day ago", () => {
      const tb = (ago: number) => done("rbbbbbbbbbbbb", iso(-30 * HOUR), { ending: { kind: "taken-back", why: "the build failed", at: iso(-ago) } });
      expect(startWhy([tb(AFTER_TAKE_BACK_MS - MIN)], AIR_KEY, NOW, 3, TZ)).toBe("A fix for this failure was taken back less than a day ago.");
      expect(startWhy([tb(AFTER_TAKE_BACK_MS + MIN)], AIR_KEY, NOW, 3, TZ)).toBeNull();
      expect(startWhy([tb(MIN)], failureKey("host_pro1", "chat_not_found", "open_chat"), NOW, 3, TZ)).toBeNull();
    });

    test("in that order", () => {
      const running = repair("rbbbbbbbbbbbb", { step: "working", startedAt: iso(-HOUR) });
      const stuck = repair("rcccccccccccc", { step: "stuck", startedAt: iso(-2 * HOUR), ending: { kind: "stuck", why: "x", at: iso(-HOUR) } });
      const tb = done("rdddddddddddd", iso(-3 * HOUR), { ending: { kind: "taken-back", why: "x", at: iso(-HOUR) } });
      expect(startWhy([running, stuck, tb], AIR_KEY, NOW, 1, TZ)).toMatch(/^A repair is already running/);
      expect(startWhy([stuck, tb], AIR_KEY, NOW, 1, TZ)).toMatch(/stopped halfway/);
      expect(startWhy([tb], AIR_KEY, NOW, 1, TZ)).toBe("No more repairs today (1 a day).");
      expect(startWhy([tb, done("reeeeeeeeeeee", iso(-30 * HOUR))], AIR_KEY, NOW, 3, TZ)).toBe("This failure was repaired twice in 3 days. It waits for a person.");
      expect(startWhy([tb], AIR_KEY, NOW, 3, TZ)).toBe("A fix for this failure was taken back less than a day ago.");
    });
  });

  test("parseRepair", () => {
    expect(parseRepair(null)).toBeNull();
    expect(parseRepair("{ not json")).toBeNull();
    expect(parseRepair("[]")).toBeNull();
    const s = run(building(), { kind: "built" }, { kind: "installed", hostId: "host_air1" });
    expect(parseRepair(JSON.stringify({ ...s, schema: 2 }))).toBeNull();
    expect(parseRepair(JSON.stringify(s))).toEqual(s);
  });

  test("repair-rules loads in plain node", () => {
    const code = 'import("./src/repair-rules.ts").then((m) => process.exit(typeof m.advance === "function" ? 0 : 1))';
    expect(() => execFileSync(process.execPath, ["--no-warnings", "-e", code], { cwd: new URL("..", import.meta.url), stdio: "pipe" })).not.toThrow();
    const text = readFileSync(new URL("../src/repair-rules.ts", import.meta.url), "utf8");
    const imports = text.split("\n").filter((l) => /^(import|export)\b.*\bfrom\s/.test(l) && !/^(import|export) type\b/.test(l));
    for (const line of imports) expect(line).toMatch(/from "(node:[a-z/]+|\.\/repair-[a-z-]+\.ts)";$/);
  });
});

describe("state and limits: the gaps closed", () => {
  const live = (s: RepairState) => run(s, proved("host_air1", pass));
  const senderLive = () => live(run(building({ ...CHANGES, plugin: true }), { kind: "built" }, { kind: "installed", hostId: "host_air1" }, { kind: "reload-started", terminalId: "t" }, { kind: "reloaded" }));

  test("ended: a plugin-only repair in live is not ended until both Macs are proved", () => {
    const s = live(proving());
    expect(s.step).toBe("live");
    expect(mac(s, "host_pro1").installed).toBe(false);
    const wentLive = Date.parse(s.stepAt);
    expect(ended(s, wentLive + MIN)).toBe(false);
    expect(ended(run(s, proved("host_pro1", pass)), wentLive + MIN)).toBe(true);
    expect(ended(s, wentLive + 25 * HOUR)).toBe(true);
  });

  test("ended: a sender repair with the Pro's install pending is not ended", () => {
    const s = senderLive();
    expect(s.step).toBe("live");
    expect(toInstall(s).map((m) => m.hostId)).toEqual(["host_pro1"]);
    expect(ended(s, Date.parse(s.stepAt) + MIN)).toBe(false);
  });

  test("ended: a rehearsal counts only the failing Mac", () => {
    const s = live(run(fresh({ rehearsal: true }), { kind: "spawned", threadId: "th1" }, { kind: "ready", text: "Fixed the search box.", commit: "c1" }, { kind: "passed", commit: "c1", changes: { ...CHANGES, sender: false, plugin: true } }, { kind: "merged", from: "b0", to: "c1", commits: ["c1"] }, { kind: "built" }, { kind: "reloaded" }));
    expect(s.step).toBe("live");
    expect(ended(s, Date.parse(s.stepAt) + MIN)).toBe(true);
  });

  test("merging: a strike goes back to working, a second ends it", () => {
    const one = run(merging(), { kind: "strike", fail: { check: 2, reason: "a test failed" } });
    expect(one).toMatchObject({ step: "working", strikes: 1 });
    const moved = run(merging(), { kind: "strike", fail: { check: 2, reason: "a test failed" } }, { kind: "ready", text: "Fixed the search box.", commit: "c2" }, { kind: "passed", commit: "c2", changes: CHANGES });
    const two = run(moved, { kind: "main-moved", base: "b1", head: "h1", senderMoved: false }, { kind: "strike", fail: { check: 4, reason: "the review said no" } });
    expect(two.step).toBe("not-fixed");
    expect(two.ending?.why).toBe("checks failed twice: check 4: the review said no");
  });

  test("merging: the checks passing again on the new head are recorded", () => {
    const s = run(merging(), { kind: "main-moved", base: "b1", head: "h1", senderMoved: false }, { kind: "reviewed", commit: "h1" });
    expect(s.step).toBe("merging");
    expect(s.reviewed.h1).toBe(iso(2 * MIN));
  });

  test("take-back is taken in installing, proving and live while not ended", () => {
    const installing = run(building(), { kind: "built" });
    expect(run(installing, { kind: "take-back", why: "x" }).step).toBe("taking-back");
    expect(run(proving(), { kind: "take-back", why: "x" }).step).toBe("taking-back");
    const l = live(proving());
    expect(advance(l, { kind: "take-back", why: "x" }, new Date(Date.parse(l.stepAt) + HOUR)).step).toBe("taking-back");
    expect(advance(l, { kind: "take-back", why: "x" }, new Date(Date.parse(l.stepAt) + 25 * HOUR)).step).toBe("live");
  });

  test("over is taken in starting and checking", () => {
    expect(run(fresh(), { kind: "over", why: "x" }).ending).toMatchObject({ kind: "not-fixed", why: "x" });
    const checking = run(working(), { kind: "ready", text: "Fixed the search box.", commit: "c1" });
    expect(run(checking, { kind: "over", why: "x" }).ending).toMatchObject({ kind: "not-fixed", why: "x" });
  });

  test("building: main busy keeps the first wait; merged resets it", () => {
    const waited = run(merging(), { kind: "main-busy" });
    expect(waited.mergeWaitSince).not.toBeNull();
    const b = run(waited, { kind: "merged", from: "b0", to: "c1", commits: ["c1"] });
    expect(b.mergeWaitSince).toBeNull();
    const busy = run(b, { kind: "main-busy" }, { kind: "main-busy" });
    expect(busy.step).toBe("building");
    expect(busy.mergeWaitSince).toBe(iso(MIN));
  });

  test("building: giving up takes the fix back, main holds it", () => {
    const s = run(building(), { kind: "over", why: "waited 3 days" });
    expect(s.step).toBe("taking-back");
    expect(s.takeBack?.why).toBe("waited 3 days");
  });

  test("install-failed takes it back in reloading, proving and live", () => {
    const reloading = run(building({ ...CHANGES, plugin: true }), { kind: "built" }, { kind: "installed", hostId: "host_air1" });
    expect(reloading.step).toBe("reloading");
    expect(run(reloading, { kind: "install-failed", why: "x" }).step).toBe("taking-back");
    const provingSender = run(building(), { kind: "built" }, { kind: "installed", hostId: "host_air1" });
    expect(provingSender.step).toBe("proving");
    expect(run(provingSender, { kind: "install-failed", why: "x" }).step).toBe("taking-back");
    const l = senderLive();
    expect(advance(l, { kind: "install-failed", why: "x" }, new Date(Date.parse(l.stepAt) + HOUR)).step).toBe("taking-back");
  });

  test("installed is recorded while taking back", () => {
    const s = run(building(), { kind: "built" }, { kind: "installed", hostId: "host_air1" }, { kind: "take-back", why: "x" }, { kind: "installed", hostId: "host_pro1" });
    expect(s.step).toBe("taking-back");
    expect(mac(s, "host_pro1").installed).toBe(true);
  });

  test("stuck leaves not-fixed and live alone", () => {
    const nf = run(working(), { kind: "gave-up", why: "x" });
    expect(advance(nf, { kind: "stuck", why: "y" }, NOW)).toBe(nf);
    const l = live(proving());
    expect(advance(l, { kind: "stuck", why: "y" }, NOW)).toBe(l);
  });

  test("proving-started keeps the run's send id", () => {
    const p = run(proving(), { kind: "proving-started", hostId: "host_air1", sendId: "s9" });
    expect(mac(p, "host_air1").provingSendId).toBe("s9");
    expect(mac(p, "host_air1").proved).toBeNull();
    const tb = run(proving(), { kind: "take-back", why: "x" }, { kind: "proving-started", hostId: "host_pro1", sendId: "s8" });
    expect(mac(tb, "host_pro1").provingSendId).toBe("s8");
    const l = run(live(proving()), { kind: "proving-started", hostId: "host_pro1", sendId: "s7" });
    expect(mac(l, "host_pro1").provingSendId).toBe("s7");
    expect(advance(working(), { kind: "proving-started", hostId: "host_air1", sendId: "s6" }, NOW).macs).toEqual(working().macs);
  });

  test("parseRepair refuses a file whose parts have the wrong shape", () => {
    const s = building();
    expect(parseRepair(JSON.stringify(s))).toEqual(s);
    const { takeBack: _t, ...noTakeBack } = s;
    expect(parseRepair(JSON.stringify(noTakeBack))).toBeNull();
    for (const field of ["takeBack", "ready", "changes", "merged"]) {
      expect(parseRepair(JSON.stringify({ ...s, [field]: "x" }))).toBeNull();
      expect(parseRepair(JSON.stringify({ ...s, [field]: [] }))).toBeNull();
    }
    expect(parseRepair(JSON.stringify({ ...s, reviewed: null }))).toBeNull();
    expect(parseRepair(JSON.stringify({ ...s, reviewed: { c1: 5 } }))).toBeNull();
  });
});

/** What Task 13 (going live) needs of the steps. */
describe("going live", () => {
  const mac = (s: RepairState, hostId: string) => s.macs.find((m) => m.hostId === hostId)!;
  const installing = () => run(building({ ...CHANGES, plugin: true }), { kind: "built" });

  test("what is being done to a Mac's sender is kept at every step, and an install that is done clears it", () => {
    const at1 = iso(MIN);
    const s = run(installing(), { kind: "mac-changing", hostId: "host_air1", changing: { what: "install", why: null, at: at1 } });
    expect(mac(s, "host_air1").changing).toEqual({ what: "install", why: null, at: at1 });
    expect(mac(run(s, { kind: "installed", hostId: "host_air1" }), "host_air1")).toMatchObject({ installed: true, changing: null });
    const owed = run(s, { kind: "mac-changing", hostId: "host_air1", changing: { what: "restore", why: "x", at: at1 } }, { kind: "take-back", why: "x" });
    expect(mac(owed, "host_air1").changing?.what).toBe("restore");
    expect(mac(run(owed, { kind: "tb-restored", hostId: "host_air1" }), "host_air1").changing).toBeNull();
    const stuck = run(owed, { kind: "stuck", why: "y" });
    expect(mac(run(stuck, { kind: "mac-changing", hostId: "host_air1", changing: null }), "host_air1").changing).toBeNull();
  });

  test("the reload waits on main with the same timers, and giving up takes the fix back", () => {
    const s = run(installing(), { kind: "installed", hostId: "host_air1" });
    const busy = run(s, { kind: "main-busy" }, { kind: "main-busy" });
    expect(busy).toMatchObject({ step: "reloading", mergeWaitSince: iso(MIN) });
    expect(run(busy, { kind: "main-free" }).mergeWaitSince).toBeNull();
    expect(run(busy, { kind: "over", why: "main stayed busy for 3 days" })).toMatchObject({ step: "taking-back", mergeWaitSince: null, takeBack: { why: "main stayed busy for 3 days" } });
    expect(run(s, { kind: "reload-started", terminalId: "t1" }, { kind: "reload-undone" }).reload).toBeNull();
  });

  test("a take-back keeps its own wait and its own reload, and forgets the proving runs before it", () => {
    const tb = run(proving(), { kind: "proving-started", hostId: "host_air1", sendId: "s1" }, proved("host_air1", fail));
    expect(mac(tb, "host_air1")).toMatchObject({ proved: "failed", provingSendId: null });
    const waits = run(tb, { kind: "main-busy" }, { kind: "main-busy" });
    expect(waits.takeBack?.waitSince).toBe(iso(MIN));
    expect(run(waits, { kind: "tb-reverted", sha: "r1" }).takeBack?.waitSince).toBeUndefined();
    expect(run(waits, { kind: "main-free" }).takeBack?.waitSince).toBeUndefined();
    const started = run(tb, { kind: "tb-reload-started", terminalId: "t2" });
    expect(run(started, { kind: "reload-undone" }).takeBack?.reload).toBeNull();
    expect(run(started, { kind: "reloaded" })).toMatchObject({ step: "taking-back", takeBack: { reloaded: true } });
  });

  test("the old sender is owed to every Mac with the fix on it from the moment it is taken back, until it is there (R4, R10)", () => {
    const both = run(installing(), { kind: "installed", hostId: "host_air1" }, { kind: "installed", hostId: "host_pro1" });
    expect(both.mergedAt).toBe(iso(MIN));
    const tb = run(both, { kind: "take-back", why: "x" });
    expect(tb.macs.map((m) => m.changing)).toEqual([{ what: "restore", why: null, at: iso(MIN) }, { what: "restore", why: null, at: iso(MIN) }]);
    const stuck = run(tb, { kind: "stuck", why: "y" }, { kind: "tb-restored", hostId: "host_pro1" });
    expect(stuck).toMatchObject({ step: "stuck", takeBack: { restored: ["host_pro1"] } });
    expect(mac(stuck, "host_pro1").changing).toBeNull();
    const cleared = run(stuck, { kind: "cleared" });
    expect([cleared.step, mac(cleared, "host_air1").changing, mac(cleared, "host_pro1").changing]).toEqual(["not-fixed", { what: "restore", why: null, at: iso(MIN), cleared: true, now: true }, null]);
    expect(mac(run(cleared, { kind: "tb-restored", hostId: "host_air1" }), "host_air1").changing).toBeNull();
    // A Mac the fix never reached is owed nothing.
    expect(run(installing(), { kind: "take-back", why: "x" }).macs.map((m) => m.changing ?? null)).toEqual([null, null]);
  });

  test("a failed install owes the old sender, with its reason, in the write that takes the fix back", () => {
    const s = run(installing(), { kind: "mac-changing", hostId: "host_air1", changing: { what: "install", why: null, at: iso(0) } }, { kind: "install-failed", why: "z", hostId: "host_air1" });
    expect([s.step, s.takeBack?.why, mac(s, "host_air1").changing]).toEqual(["taking-back", "z", { what: "restore", why: "z", at: iso(2 * MIN) }]);
  });

  test("a revert that main's own sender went past asks for the restores again (R7)", () => {
    const tb = run(installing(), { kind: "installed", hostId: "host_air1" }, { kind: "take-back", why: "x" }, { kind: "tb-restored", hostId: "host_air1" });
    expect(run(tb, { kind: "tb-reverted", sha: "r1" }).takeBack?.restored).toEqual(["host_air1"]);
    const again = run(tb, { kind: "tb-reverted", sha: "r1", again: true });
    expect([again.takeBack?.restored, mac(again, "host_air1").changing?.what, mac(again, "host_pro1").changing ?? null]).toEqual([[], "restore", null]);
  });

  test("a reload keeps the Macs it holds until it is over, and its refused starts are counted for each reload (R8)", () => {
    const at = run(installing(), { kind: "installed", hostId: "host_air1" });
    const asked = run(at, { kind: "reload-started", terminalId: "t1", hosts: ["h1", "h2"] });
    expect(asked.reload).toEqual({ terminalId: "t1", at: iso(MIN), hosts: ["h1", "h2"] });
    expect(run(asked, { kind: "reloaded" }, { kind: "reload-over", terminalId: "t0" }).reload?.over).toBeUndefined();
    expect(run(asked, { kind: "reloaded" }, { kind: "reload-over", terminalId: "t1" })).toMatchObject({ step: "proving", reload: { over: true } });
    const no = run(asked, { kind: "reload-undone", failed: true });
    expect([no.reload, no.reloadFails]).toEqual([null, 1]);
    const back = run(no, { kind: "take-back", why: "x" });
    expect(back.reloadFails).toBe(0);
    const tb = run(back, { kind: "tb-reload-started", terminalId: "t2" });
    expect(run(tb, { kind: "reload-over", terminalId: "t2" }).takeBack?.reload?.over).toBe(true);
    expect(run(tb, { kind: "reload-undone", failed: true })).toMatchObject({ reloadFails: 1, takeBack: { reload: null } });
  });

  test("main moved under a tried sender: the thread starts clean, and the old trees kept on its Macs are out of date", () => {
    const tried = { ...merging(), trials: [trial(), trial({ id: "tbbbbbbbbbbbb" })], reminded: true, mergeWaitSince: iso(0) };
    const back = run(tried, { kind: "main-moved", base: "b1", head: "h1", senderMoved: true });
    expect(back).toMatchObject({ step: "working", reminded: false, idleSince: null, mergeWaitSince: null, stale: ["host_air1"] });
    expect(run(back, { kind: "tree-dropped", hostId: "host_air1" }).stale).toEqual([]);
    expect(run(tried, { kind: "main-moved", base: "b1", head: "h1", senderMoved: false }).stale).toBeUndefined();
  });

  test("the checks passing on the new head say what it changes", () => {
    const changes = { ...CHANGES, plugin: true };
    const s = run(merging(), { kind: "main-moved", base: "b1", head: "h1", senderMoved: false }, { kind: "reviewed", commit: "h1", changes });
    expect(s.changes).toEqual(changes);
  });

  test("a private name on the branch is remembered until the checks pass it", () => {
    const leak = run(working(), { kind: "strike", fail: { check: 3, reason: "x", leaks: true } });
    expect(leak.leaks).toBe(true);
    // Check 1 comes before check 3: it says nothing about the name.
    expect(run(leak, { kind: "strike", fail: { check: 1, reason: "x" } }).leaks).toBe(true);
    // The review comes after it.
    expect(run(leak, { kind: "strike", fail: { check: 4, reason: "x" } }).leaks).toBe(false);
    expect(run(leak, { kind: "reviewed", commit: "c1" }).leaks).toBe(false);
  });

  test("what was cleaned up is kept", () => {
    const s = run(working(), { kind: "gave-up", why: "x" }, { kind: "copy-removed" }, { kind: "trees-removed" });
    expect([s.copyRemoved, s.treesRemoved]).toEqual([iso(2 * MIN), iso(3 * MIN)]);
  });
});
