import { describe, expect, it } from "vitest";
import {
  abandoned,
  aside,
  begin,
  busyWords,
  checkRunningWords,
  classifyRefusal,
  classifyRow,
  closeDay,
  dueWhy,
  ensureMacs,
  failWords,
  finish,
  freshHealth,
  healthView,
  IDLE_NEED_SECONDS,
  inWindow,
  interruptWords,
  labelOf,
  needsRead,
  notReady,
  parseHealth,
  rollDay,
  setWaiting,
  statusLines,
  trimRuns,
  whenClose,
  type DueContext,
  type HealthRun,
  type HealthState,
  type MacHealth,
  type RunEnd,
} from "../src/health";
import type { MacCheck } from "../src/pick-mac";
import type { MacState } from "../src/send-contract";
import { SEND_BUSY } from "../src/send-words";

const TZ = "Asia/Dubai";
const NOW = new Date("2026-12-30T08:00:00Z");
const AIR = { hostId: "host_air1", mac: "MacBook Air", label: "Air" };
const PRO = { hostId: "host_pro1", mac: "MacBook Pro", label: "Pro" };
const VERSIONS = { whatsapp: "2.26.1", macos: "26.2", bb: "0.9.0" };

const mac = (over: Partial<MacHealth> = {}): MacHealth => ({ ...ensureMacs(freshHealth(), [AIR]).macs.host_air1, ...over });

const run = (over: Partial<HealthRun> = {}): HealthRun => ({
  at: NOW.toISOString(),
  hostId: AIR.hostId,
  mac: AIR.mac,
  why: "daily",
  sendId: "s1",
  outcome: "pass",
  code: "dry_stop",
  step: null,
  detail: null,
  versions: VERSIONS,
  ...over,
});

const stateWith = (m: MacHealth): HealthState => ({ ...freshHealth(), macs: { [m.hostId]: m } });
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const DAY = 24 * 60 * 60_000;

describe("the record", () => {
  it("parseHealth gives a fresh state for nothing, bad JSON, or another schema", () => {
    for (const text of [null, "{", "[]", '{"schema":2}']) expect(parseHealth(text)).toEqual(freshHealth());
  });

  it("parseHealth keeps a good file and drops broken entries", () => {
    const good: HealthState = { schema: 1, versionReadAt: NOW.toISOString(), macs: { host_air1: mac() }, runs: [run()] };
    expect(parseHealth(JSON.stringify(good))).toEqual(good);
    const broken = { ...good, macs: { ...good.macs, x: { mac: "y" } }, runs: [...good.runs, { mac: "y" }] };
    expect(parseHealth(JSON.stringify(broken))).toEqual(good);
  });

  it("parseHealth reads an old file with no dueSoon", () => {
    const { dueSoon: _, ...old } = mac({ fails: 1 });
    const text = JSON.stringify({ schema: 1, versionReadAt: null, macs: { host_air1: old }, runs: [] });
    expect(parseHealth(text).macs.host_air1).toEqual(mac({ fails: 1, dueSoon: null }));
  });

  it("ensureMacs keeps the listed Macs only, in order, and updates their names", () => {
    const old = { ...freshHealth(), macs: { host_air1: mac({ fails: 1 }), host_x: mac({ hostId: "host_x" }) } };
    const next = ensureMacs(old, [PRO, { ...AIR, mac: "Air two", label: "Air2" }]);
    expect(Object.keys(next.macs)).toEqual(["host_pro1", "host_air1"]);
    expect(next.macs.host_air1).toEqual(mac({ mac: "Air two", label: "Air2", fails: 1 }));
    expect(next.macs.host_pro1).toEqual({
      ...PRO,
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
    expect(Object.keys(old.macs)).toEqual(["host_air1", "host_x"]);
  });

  it("trimRuns keeps 30 days", () => {
    const runs = [run({ at: ago(31 * DAY) }), run({ at: ago(29 * DAY) }), run({ at: ago(60 * 60_000) })];
    expect(trimRuns(runs, NOW)).toEqual(runs.slice(1));
  });

  it("rollDay resets today's counts on a new day only", () => {
    const m = mac({ day: "2026-12-29", autoRuns: 3, fails: 2 });
    expect(rollDay(m, "2026-12-29")).toEqual(m);
    expect(rollDay(m, "2026-12-30")).toEqual({ ...m, day: "2026-12-30", autoRuns: 0, fails: 0 });
  });

  it("whenClose closes at until, once", () => {
    const m = mac({ day: "2026-12-30" });
    expect(whenClose(m, "2026-12-30", "21:59", "22:00")).toBeNull();
    expect(whenClose(m, "2026-12-30", "22:00", "22:00")).toBe("2026-12-30");
    expect(whenClose({ ...m, closedDay: "2026-12-30" }, "2026-12-30", "22:00", "22:00")).toBeNull();
  });

  it("whenClose closes a day that ended while the server was off", () => {
    expect(whenClose(mac({ day: "2026-12-29" }), "2026-12-30", "07:00", "22:00")).toBe("2026-12-29");
  });

  it("closeDay marks a Mac whose last run that day failed", () => {
    const failed = run({ at: "2026-12-30T05:00:00.000Z", outcome: "failed", code: "chat_not_found" });
    const closed = closeDay(mac(), "2026-12-30", [failed], TZ);
    expect(closed.failed?.at).toBe("2026-12-30T05:00:00.000Z");
    expect(closed.notChecked).toBeNull();
    expect(closed.closedDay).toBe("2026-12-30");
  });

  it("closeDay with a pass after the failure leaves it unmarked", () => {
    const runs = [run({ at: "2026-12-30T05:00:00.000Z", outcome: "failed" }), run({ at: "2026-12-30T06:00:00.000Z" })];
    const closed = closeDay(mac(), "2026-12-30", runs, TZ);
    expect(closed.failed).toBeNull();
    expect(closed.notChecked).toBeNull();
  });

  it("closeDay counts days in a row without a check, with the waiting reason", () => {
    const m = mac({ waiting: { why: "locked", since: NOW.toISOString() } });
    const first = closeDay(m, "2026-12-30", [], TZ);
    expect(first.notChecked).toEqual({ days: 1, lastDay: "2026-12-30", why: "locked" });
    expect(closeDay(first, "2026-12-31", [], TZ).notChecked?.days).toBe(2);
    expect(closeDay(first, "2027-01-02", [], TZ).notChecked?.days).toBe(1);
  });

  it("closeDay: an interrupted-only day is not checked", () => {
    const runs = [run({ outcome: "interrupted", code: "user_active" })];
    expect(closeDay(mac(), "2026-12-30", runs, TZ).notChecked).toEqual({ days: 1, lastDay: "2026-12-30", why: "not ready" });
  });

  it("closeDay uses the settings zone's date", () => {
    const late = run({ at: "2026-12-30T21:30:00Z", outcome: "failed" }); // 01:30 on the 31st in Dubai
    const closed = closeDay(mac(), "2026-12-30", [late], TZ);
    expect(closed.failed).toBeNull();
    expect(closed.notChecked?.days).toBe(1);
  });

  it("classifyRow", () => {
    const row = (state: Parameters<typeof classifyRow>[0]["state"], code: string | null, minutes = 1) =>
      classifyRow({ state, code, createdAt: ago(minutes * 60_000) }, NOW.getTime())?.outcome ?? null;
    expect(row("dry", "dry_stop")).toBe("pass");
    expect(row("failed", "user_active")).toBe("interrupted");
    expect(row("failed", "idle_unreadable")).toBe("interrupted");
    expect(row("failed", "chat_not_found")).toBe("failed");
    expect(row("handing", null)).toBeNull();
    expect(row("handed", null)).toBeNull();
    expect(row("unknown", "no_reply", 1)).toBeNull();
    expect(row("unknown", "no_reply", 7)).toBe("failed");
    expect(row("unknown", "stopped_mid_send", 1)).toBeNull();
    expect(row("unknown", "stopped_mid_send", 7)).toBe("interrupted");
    expect(row("unknown", "no_result")).toBe("failed");
    expect(row("dry", "probe_done")).toBe("failed");
    expect(classifyRow({ state: "dry", code: "dry_stop", createdAt: NOW.toISOString() }, NOW.getTime())).toEqual({ outcome: "pass", code: "dry_stop" });
  });

  it("classifyRefusal", () => {
    expect(classifyRefusal("MacBook Air locked.", "locked")).toEqual({ outcome: "interrupted", code: "not_ready", step: null, detail: "locked" });
    expect(classifyRefusal(SEND_BUSY, null)).toEqual({ outcome: "interrupted", code: "busy", step: null, detail: null });
    const words = "Couldn't find this chat on either Mac. Nothing was sent.";
    expect(classifyRefusal(words, null)).toEqual({ outcome: "failed", code: "refused", step: null, detail: words });
    expect(classifyRefusal("x".repeat(300), null).detail).toHaveLength(200);
  });

  it("begin counts the run before it starts", () => {
    const m = mac({ waiting: { why: "locked", since: NOW.toISOString() } });
    const started = begin(m, "daily", VERSIONS, NOW);
    expect(started.autoRuns).toBe(1);
    expect(started.running).toEqual({ startedAt: NOW.toISOString(), sendId: null, why: "daily", versions: VERSIONS });
    expect(started.waiting).toBeNull();
    expect(begin(m, "asked", VERSIONS, NOW).autoRuns).toBe(0);
    expect(m.running).toBeNull();
  });

  it("abandoned", () => {
    const running = (ms: number, sendId: string | null) => mac({ running: { startedAt: ago(ms), sendId, why: "daily", versions: VERSIONS } });
    expect(abandoned(running(121_000, null), NOW.getTime())).toBe(true);
    expect(abandoned(running(119_000, null), NOW.getTime())).toBe(false);
    expect(abandoned(running(121_000, "s1"), NOW.getTime())).toBe(false);
    expect(abandoned(mac(), NOW.getTime())).toBe(false);
  });

  const PASS: RunEnd = { outcome: "pass", code: "dry_stop", step: null, detail: null };
  const FAIL: RunEnd = { outcome: "failed", code: "chat_not_found", step: null, detail: null };
  const CUT: RunEnd = { outcome: "interrupted", code: "user_active", step: null, detail: null };
  const go = (s: HealthState, end: RunEnd) => finish({ ...s, macs: { host_air1: begin(s.macs.host_air1, "daily", VERSIONS, NOW) } }, AIR.hostId, end, NOW);

  it("finish records a pass and clears the marks", () => {
    const s = stateWith(mac({ failed: run({ outcome: "failed" }), notChecked: { days: 2, lastDay: "2026-12-29", why: "locked" } }));
    const after = go(s, PASS);
    const m = after.macs.host_air1;
    expect(m.failed).toBeNull();
    expect(m.notChecked).toBeNull();
    expect(m.running).toBeNull();
    expect(m.passAt).toBe(NOW.toISOString());
    expect(m.last?.at).toBe(NOW.toISOString());
    expect(m.seen).toEqual(VERSIONS);
    expect(after.runs).toHaveLength(1);
    expect(s.runs).toHaveLength(0);
  });

  it("two failures in a day mark the Mac failed; one does not", () => {
    const once = go(stateWith(mac()), FAIL);
    expect(once.macs.host_air1.fails).toBe(1);
    expect(once.macs.host_air1.failed).toBeNull();
    const twice = go(once, FAIL);
    expect(twice.macs.host_air1.failed).toEqual(twice.runs[1]);
  });

  it("interrupted is recorded but uses no retry and never marks failed", () => {
    let s = stateWith(mac());
    for (let i = 0; i < 3; i++) s = go(s, CUT);
    expect(s.macs.host_air1.fails).toBe(0);
    expect(s.macs.host_air1.failed).toBeNull();
    expect(s.macs.host_air1.waiting).toEqual({ why: "in use", since: NOW.toISOString() });
    expect(s.runs).toHaveLength(3);
  });

  it("finish ignores another run's send id", () => {
    const s = stateWith(mac({ running: { startedAt: NOW.toISOString(), sendId: "s1", why: "daily", versions: VERSIONS } }));
    expect(finish(s, AIR.hostId, PASS, NOW, "s2")).toBe(s);
    expect(finish(stateWith(mac()), AIR.hostId, PASS, NOW).runs).toHaveLength(0);
  });

  it("interruptWords says why in plain words", () => {
    const words = (code: string | null, detail: string | null = null) => interruptWords(code, detail);
    expect(words("user_active")).toBe("in use");
    expect(words("user_input_during_send")).toBe("in use");
    expect(words("idle_unreadable")).toBe("can't tell if it's in use");
    expect(words("not_ready", "locked")).toBe("locked");
    expect(words("not_ready")).toBe("not ready");
    expect(words("busy")).toBe("another test run");
    expect(words("stopped_mid_send")).toBe("bb restarted");
    expect(words("not_started")).toBe("bb restarted");
    expect(words(null)).toBe("stopped");
  });

  it("setWaiting keeps since for the same reason", () => {
    const first = setWaiting(mac(), "locked", new Date(ago(DAY)));
    expect(first.waiting).toEqual({ why: "locked", since: ago(DAY) });
    expect(setWaiting(first, "locked", NOW).waiting?.since).toBe(ago(DAY));
    expect(setWaiting(first, "asleep", NOW).waiting).toEqual({ why: "asleep", since: NOW.toISOString() });
    expect(setWaiting(first, null, NOW).waiting).toBeNull();
  });
});

describe("due and ready", () => {
  const now = Date.parse("2026-12-30T06:00:00Z"); // 10:00 in Dubai
  const window = { from: "06:00", until: "22:00" };
  const ctx: DueContext = { today: "2026-12-30", time: "10:00", now, window, timeZone: TZ };
  const minutesAgo = (n: number) => new Date(now - n * 60_000).toISOString();
  const today = (over: Partial<MacHealth> = {}) => mac({ day: ctx.today, ...over });
  const passed = (over: Partial<MacHealth> = {}) => today({ passAt: minutesAgo(60), ...over });
  const lastRun = (minutes: number) => run({ at: minutesAgo(minutes) });
  const seen = { whatsapp: "26.1.1", macos: "26.7.3", bb: "0.9.0" };
  const newer = { ...seen, whatsapp: "26.1.2" };

  it("inWindow takes from and leaves until", () => {
    expect(inWindow("05:59", window)).toBe(false);
    expect(inWindow("06:00", window)).toBe(true);
    expect(inWindow("21:59", window)).toBe(true);
    expect(inWindow("22:00", window)).toBe(false);
  });

  it("a Mac with no pass today is due daily", () => {
    expect(dueWhy(today(), ctx, null)).toBe("daily");
    expect(dueWhy(today({ failed: run({ at: "2026-12-29T06:00:00Z", outcome: "failed" }) }), ctx, null)).toBe("daily");
  });

  it("a pass today means not due", () => {
    expect(dueWhy(passed(), ctx, null)).toBeNull();
  });

  it("the day is the settings zone's day", () => {
    expect(dueWhy(today({ passAt: "2026-12-29T21:00:00Z" }), ctx, null)).toBeNull();
    expect(dueWhy(today({ passAt: "2026-12-29T19:00:00Z" }), ctx, null)).toBe("daily");
  });

  it("a running check is not due again", () => {
    expect(dueWhy(today({ running: { startedAt: minutesAgo(1), sendId: "s1", why: "daily", versions: VERSIONS } }), ctx, null)).toBeNull();
  });

  it("one failure gives one retry, 15 minutes later", () => {
    expect(dueWhy(today({ fails: 1, last: lastRun(14) }), ctx, null)).toBeNull();
    expect(dueWhy(today({ fails: 1, last: lastRun(15) }), ctx, null)).toBe("retry");
    expect(dueWhy(today({ fails: 2, last: lastRun(15) }), ctx, null)).toBeNull();
  });

  it("a version change is due at once, even after a pass", () => {
    const m = passed({ seen, last: lastRun(20) });
    expect(dueWhy(m, ctx, newer)).toBe("version");
    expect(dueWhy(m, ctx, seen)).toBeNull();
    expect(dueWhy({ ...m, seen: { ...seen, macos: null } }, ctx, seen)).toBeNull();
    expect(dueWhy(passed(), ctx, newer)).toBeNull(); // never run: nothing to differ from
  });

  it("four automatic runs a day at most, version runs included", () => {
    expect(dueWhy(passed({ seen, autoRuns: 3 }), ctx, newer)).toBe("version");
    expect(dueWhy(passed({ seen, autoRuns: 4 }), ctx, newer)).toBeNull();
    expect(dueWhy(today({ autoRuns: 4 }), ctx, null)).toBeNull();
  });

  it("dueSoon makes a Mac due at once, even after a pass today, and begin clears it", () => {
    const m = passed({ dueSoon: minutesAgo(1), last: lastRun(60) });
    expect(dueWhy(m, ctx, seen)).toBe("retry");
    expect(needsRead({ ...stateWith(m), versionReadAt: minutesAgo(1) }, ctx, [AIR.hostId])).toBe(true);
    // Still inside the window, not running, under the cap and the gap.
    expect(dueWhy(m, { ...ctx, time: "05:30" }, seen)).toBeNull();
    expect(dueWhy({ ...m, running: { startedAt: minutesAgo(1), sendId: "s1", why: "daily", versions: VERSIONS } }, ctx, seen)).toBeNull();
    expect(dueWhy({ ...m, autoRuns: 4 }, ctx, seen)).toBeNull();
    expect(dueWhy({ ...m, last: lastRun(14) }, ctx, seen)).toBeNull();
    const begun = begin(m, "retry", VERSIONS, new Date(now));
    expect(begun.dueSoon).toBeNull();
    // An interrupted run proved nothing, so the Mac stays due; one that finished settles it.
    const end = (outcome: RunEnd["outcome"], code: string) => finish(stateWith(begun), AIR.hostId, { outcome, code, step: null, detail: null }, new Date(now)).macs.host_air1;
    expect(end("interrupted", "user_active").dueSoon).toBe(m.dueSoon);
    expect(end("pass", "dry_stop").dueSoon).toBeNull();
    expect(end("failed", "chat_not_found").dueSoon).toBeNull();
  });

  it("a repair run is not counted in the daily runs", () => {
    expect(begin(today({ autoRuns: 1 }), "repair", VERSIONS, new Date(now)).autoRuns).toBe(1);
    expect(begin(today({ autoRuns: 1 }), "daily", VERSIONS, new Date(now)).autoRuns).toBe(2);
  });

  it("outside the window nothing is due", () => {
    expect(dueWhy(today({ seen }), { ...ctx, time: "05:30" }, newer)).toBeNull();
  });

  it("needsRead: nothing due and a fresh version read means no read", () => {
    const state = (versionReadAt: string | null, m = passed()): HealthState => ({ ...stateWith(m), versionReadAt });
    const listed = [AIR.hostId];
    expect(needsRead(state(minutesAgo(5)), ctx, listed)).toBe(false);
    expect(needsRead(state(minutesAgo(15)), ctx, listed)).toBe(true);
    expect(needsRead(state(null), ctx, listed)).toBe(true);
    expect(needsRead(state(minutesAgo(5), today()), ctx, listed)).toBe(true);
    expect(needsRead(state(null, today()), { ...ctx, time: "23:00" }, listed)).toBe(false);
  });

  it("needsRead: a Mac kept in the file but no longer listed is never due", () => {
    const s: HealthState = { ...stateWith(today()), versionReadAt: minutesAgo(5) };
    expect(needsRead(s, ctx, [])).toBe(false);
    expect(needsRead(s, ctx, [PRO.hostId])).toBe(false);
    expect(needsRead(s, ctx, [AIR.hostId])).toBe(true);
  });

  it("a version run cut off leaves the change due, within the four runs", () => {
    const cut: RunEnd = { outcome: "interrupted", code: "user_active", step: null, detail: null };
    const m = passed({ seen, last: lastRun(20), autoRuns: 1 });
    const after = finish(stateWith(begin(m, "version", newer, new Date(now))), AIR.hostId, cut, new Date(now)).macs.host_air1;
    expect(after.seen).toEqual(seen);
    const later: DueContext = { ...ctx, now: now + 15 * 60_000, time: "10:15" };
    expect(dueWhy(after, later, newer)).toBe("version");
    expect(dueWhy({ ...after, autoRuns: 4 }, later, newer)).toBeNull();
    // A run that finished does see the new versions.
    const failed: RunEnd = { outcome: "failed", code: "chat_not_found", step: null, detail: null };
    expect(finish(stateWith(begin(m, "version", newer, new Date(now))), AIR.hostId, failed, new Date(now)).macs.host_air1.seen).toEqual(newer);
  });

  const OK: MacState = {
    idleSeconds: 600,
    locked: false,
    displayAsleep: false,
    onPower: true,
    whatsappRunning: true,
    whatsappVersion: "27.1.19",
    versionProven: true,
    senderInstalled: true,
    senderFresh: true,
    senderBusy: false,
    axTrusted: true,
    allowJids: null,
    groups: false,
    allowGroups: null,
    create: false,
    createProven: false,
  };
  const check = (who: typeof AIR, over: Partial<MacState> = {}, connected = true): MacCheck => ({
    hostId: who.hostId,
    mac: who.mac,
    connected,
    state: connected ? { ...OK, ...over } : null,
    error: connected ? null : "not connected to bb",
  });

  it("notReady words", () => {
    const why = (over: Partial<MacState> = {}, connected = true) => notReady(check(AIR, over, connected), IDLE_NEED_SECONDS);
    expect(why()).toBeNull();
    expect(why({ idleSeconds: 239 })).toBe("in use");
    expect(why({ idleSeconds: 240 })).toBeNull();
    expect(why({ locked: true })).toBe("locked");
    expect(why({ displayAsleep: true })).toBe("screen off");
    expect(why({}, false)).toBe("not connected");
    expect(why({ senderBusy: true })).toBe("busy sending");
    expect(why({ versionProven: false })).toBeNull();
    expect(why({ allowJids: [] })).toBeNull();
    // An app keeps the screen on: in use, however long it was untouched. Not read, or not said: today's rule.
    expect(why({ screenHeld: true, idleSeconds: 90_000 })).toBe("in use: an app keeps its screen on, like a video or a call");
    expect(why({ screenHeld: true, locked: true })).toBe("locked");
    for (const screenHeld of [false, null, undefined]) {
      expect(why({ screenHeld })).toBeNull();
      expect(why({ screenHeld, idleSeconds: 239 })).toBe("in use");
    }
    // Asked why a refusal came, it is never the reason: it would hide the real one.
    expect(notReady(check(AIR, { screenHeld: true }), 0)).toBeNull();
  });

  it("busyWords", () => {
    for (const state of ["handing", "handed"]) {
      expect(busyWords([{ state }], [{ state }])).toBe("a send is running");
      expect(busyWords([], [{ state }])).toBe("a group is being made");
    }
    const done = ["dry", "sent", "unknown"].map((state) => ({ state }));
    expect(busyWords(done, done)).toBeNull();
  });

  it("aside leaves out a Mac running the check", () => {
    const jid = "999555010559@s.whatsapp.net";
    const busyAir = check(AIR, { senderBusy: true });
    const row = (state: string, health?: boolean) => ({ hostId: AIR.hostId, mac: AIR.mac, state, health });
    for (const pro of [check(PRO, { locked: true }), check(PRO)]) {
      expect(aside([busyAir, pro], [row("handed", true)], jid)).toEqual({ pool: [pro], held: "MacBook Air" });
    }
    const pro = check(PRO);
    expect(aside([busyAir, pro], [row("handing", true)], jid).held).toBe("MacBook Air");
    expect(aside([busyAir, pro], [row("dry", true)], jid)).toEqual({ pool: [busyAir, pro], held: null });
    expect(aside([busyAir, pro], [row("handed")], jid)).toEqual({ pool: [busyAir, pro], held: null });
    // A Mac that couldn't send this chat anyway is not worth waiting for.
    expect(aside([check(AIR, { locked: true }), pro], [row("handed", true)], jid)).toEqual({ pool: [pro], held: null });
  });

  it("checkRunningWords", () => {
    expect(checkRunningWords("MacBook Pro")).toBe("The daily check is running on the MacBook Pro. Try again in a minute.");
  });
});

describe("words", () => {
  const AT = new Date("2026-12-30T10:00:00Z");
  const TODAY = "2026-12-30";
  const on = { on: true, number: "447700900123" as string | null, booking: "your-test-booking", from: "06:00", until: "22:00" };
  const air = (over: Partial<MacHealth> = {}) => mac({ day: TODAY, ...over });
  const pro = (over: Partial<MacHealth> = {}) => mac({ ...PRO, day: TODAY, ...over });
  const state = (...macs: MacHealth[]): HealthState => ({ ...freshHealth(), macs: Object.fromEntries(macs.map((m) => [m.hostId, m])) });
  const passed = (at: string) => ({ passAt: at, last: run({ at }) });
  const failedRun = (at: string, over: Partial<HealthRun> = {}) => run({ at, outcome: "failed", code: "chat_not_found", step: "open_chat", ...over });
  const view = (s: HealthState, problems: string[] = [], now = AT, cfg = { on: true, number: "447700900123" as string | null }) => healthView(s, cfg, problems, now, TZ);
  const quiet = (text: string) => ({ text, warn: false });
  const warn = (text: string) => ({ text, warn: true });

  const twoPasses = state(air(passed("2026-12-30T02:02:00Z")), pro(passed("2026-12-30T07:40:00Z")));
  const oneFailed = state(air(passed("2026-12-30T02:02:00Z")), pro({ fails: 2, failed: failedRun("2026-12-30T05:14:00Z", PRO) }));
  const oldFailure = state(air({ day: "2026-12-29", failed: failedRun("2026-12-29T05:14:00Z") }));
  const notChecked = state(
    air({ notChecked: { days: 1, lastDay: TODAY, why: "locked since 01:10" } }),
    pro({ notChecked: { days: 2, lastDay: "2026-12-29", why: "screen off" } }),
  );
  const waitingAndRetry = state(
    air({ waiting: { why: "locked", since: "2026-12-29T21:10:00Z" } }),
    pro({ fails: 1, last: failedRun("2026-12-30T05:14:00Z", PRO) }),
  );

  it("labelOf", () => {
    expect(labelOf("air")).toBe("Air");
    expect(labelOf("MacBook Pro")).toBe("MacBook Pro");
  });

  it("failWords goes by code, then step, then both", () => {
    expect(failWords("open_chat", "chat_not_found", null)).toBe("chat did not open");
    expect(failWords("fill", "x", null)).toBe("text box not found");
    const refusal = "Couldn't find this chat on either Mac. Nothing was sent.";
    expect(failWords(null, "refused", refusal)).toBe(refusal);
    expect(failWords(null, "refused", null)).toBe("refused");
    expect(failWords("probe", "odd", null)).toBe("probe odd");
    expect(failWords(null, null, null)).toBe("run failed");
    expect(failWords("send", "stale", null)).toBe("waited too long");
  });

  it("two passes: one quiet line, no count", () => {
    expect(view(twoPasses)).toEqual({ count: 0, lines: [quiet("Daily check: Air passed 06:02, Pro passed 11:40.")] });
  });

  it("a failed Mac adds 1 and says sending may not work", () => {
    expect(view(oneFailed)).toEqual({
      count: 1,
      lines: [
        warn("Daily check: the Pro failed at 09:14 (chat did not open). Sending from the Pro may not work."),
        quiet("Daily check: Air passed 06:02."),
      ],
    });
  });

  it("a failure from yesterday names the day", () => {
    expect(view(oldFailure, [], new Date("2026-12-30T06:00:00Z"))?.lines[0].text).toContain("failed at Tue 29 Dec 09:14");
  });

  it("one day not checked is quiet; two days count", () => {
    expect(view(notChecked)).toEqual({
      count: 1,
      lines: [
        warn("Daily check: the Pro has not been checked for 2 days (screen off)."),
        quiet("Daily check: the Air could not be checked today (locked since 01:10)."),
      ],
    });
  });

  it("one day not checked: yesterday is named, older says nothing of it", () => {
    const at = (lastDay: string) => view(state(air({ notChecked: { days: 1, lastDay, why: "screen off" } })))?.lines;
    expect(at("2026-12-29")).toEqual([quiet("Daily check: the Air was not checked yesterday (screen off).")]);
    expect(at("2026-12-28")).toEqual([quiet("Daily check: Air not checked yet today.")]);
  });

  it("waiting and trying again are parts of the quiet line", () => {
    expect(view(waitingAndRetry)?.lines).toEqual([quiet("Daily check: Air waiting (locked since 01:10), Pro failed at 09:14, trying again.")]);
  });

  it("with the four automatic runs used up, a failure is not trying again", () => {
    const s = state(pro({ fails: 1, autoRuns: 4, last: failedRun("2026-12-30T05:14:00Z", PRO) }));
    expect(view(s)?.lines).toEqual([quiet("Daily check: Pro failed at 09:14.")]);
    expect(status(s)[1]).toMatch(/^Pro: failed at 09:14\. 4 automatic runs today\./);
  });

  it("a retry keeps the failure's time after an interrupted run", () => {
    const s = state(pro({ fails: 1, last: run({ ...PRO, outcome: "interrupted" }) }));
    s.runs = [failedRun("2026-12-30T05:14:00Z", PRO)];
    expect(view(s)?.lines).toEqual([quiet("Daily check: Pro failed at 09:14, trying again.")]);
  });

  it("a running Mac, and yesterday's counts are not today's", () => {
    const running = { startedAt: AT.toISOString(), sendId: null, why: "daily" as const, versions: VERSIONS };
    expect(view(state(air({ running }), pro({ day: "2026-12-29", fails: 1 })))?.lines).toEqual([
      quiet("Daily check: Air running now, Pro not checked yet today."),
    ]);
  });

  it("off with nothing to say is null; a settings problem is a quiet line", () => {
    const off = { on: false, number: null };
    expect(view(twoPasses, [], AT, off)).toBeNull();
    expect(view(oneFailed, [], AT, off)?.count).toBe(1);
    expect(view(freshHealth(), ["from is not a time"], AT, off)).toEqual({ count: 0, lines: [quiet("Daily check is off: settings.md from is not a time")] });
  });

  const status = (s: HealthState, cfg = on, present = true, problems: string[] = [], now = AT) => statusLines(s, cfg, present, problems, now, TZ);
  const airPassed = state(
    air({ autoRuns: 1, passAt: "2026-12-30T02:02:00Z", last: run({ at: "2026-12-30T02:02:00Z", versions: { whatsapp: "26.1.2", macos: "14.5", bb: "0.52.0" } }) }),
  );

  it("statusLines: on, one pass", () => {
    expect(status(airPassed)).toEqual([
      "Daily check: on, 06:00 to 22:00 Asia/Dubai, test booking your-test-booking.",
      "Air: passed 06:02. 1 automatic run today. Last run: pass 06:02. WhatsApp 26.1.2, macOS 14.5, bb 0.52.0.",
    ]);
  });

  it("statusLines: off, with the settings problems", () => {
    expect(status(freshHealth(), on, false)).toEqual(["Daily check: off (no health_check block in settings.md)."]);
    expect(status(freshHealth(), { ...on, on: false }, true, ["bad from"])).toEqual(["Daily check: off (on: false in settings.md).", "settings.md: bad from"]);
  });

  it("on with no test number: a plain line in both, not a fault; off says nothing of it", () => {
    const words = "No test number is set, so the check goes to the booking's client, whoever that is.";
    const none = { ...on, number: null };
    expect(view(twoPasses, [], AT, none)).toEqual({ count: 0, lines: [quiet("Daily check: Air passed 06:02, Pro passed 11:40."), quiet(words)] });
    expect(status(airPassed, none).slice(0, 2)).toEqual(["Daily check: on, 06:00 to 22:00 Asia/Dubai, test booking your-test-booking.", words]);
    expect(view(oneFailed, [], AT, { ...none, on: false })?.lines).not.toContainEqual(quiet(words));
    expect(status(airPassed, { ...none, on: false })).not.toContain(words);
    expect(status(airPassed, none, false)).not.toContain(words);
  });

  it("statusLines: failed, not checked, and a Mac with no run", () => {
    expect(status(oneFailed)[2]).toBe("Pro: failed at 09:14 (chat did not open). 0 automatic runs today. Last run: none. WhatsApp ?, macOS ?, bb ?.");
    expect(status(notChecked)[2]).toContain("Pro: not checked for 2 days (screen off).");
    const failed = failedRun("2026-12-30T05:14:00Z");
    expect(status(state(air({ autoRuns: 2, failed, last: failed })))[1]).toContain("2 automatic runs today. Last run: failed 09:14 at open_chat (chat_not_found).");
    expect(status(state(air({ day: "2026-12-29", autoRuns: 3 })))[1]).toContain("0 automatic runs today.");
  });

  it("no em dash in any line", () => {
    const texts = [twoPasses, oneFailed, oldFailure, notChecked, waitingAndRetry, airPassed].flatMap((s) => [
      ...(view(s, ["x"])?.lines.map((l) => l.text) ?? []),
      ...status(s),
    ]);
    for (const text of texts) expect(text).not.toMatch(/\u2014/);
  });

  it("a failed run after a pass the same day gets its retry and doesn't read passed", () => {
    const ran = (s: HealthState, outcome: "pass" | "failed", at: string, why: "daily" | "version") => {
      const m = begin(s.macs[PRO.hostId], why, VERSIONS, new Date(at));
      const end: RunEnd = { outcome, code: outcome === "pass" ? "dry_stop" : "chat_not_found", step: null, detail: null };
      return finish(stateWith(m), m.hostId, end, new Date(at));
    };
    const passedOnce = ran(state(pro()), "pass", "2026-12-30T02:02:00Z", "daily");
    const after = ran(passedOnce, "failed", "2026-12-30T05:14:00Z", "version");
    expect(after.macs[PRO.hostId].fails).toBe(1);
    const due: DueContext = {
      today: TODAY,
      time: "09:29",
      now: Date.parse("2026-12-30T05:29:00Z"),
      window: { from: "06:00", until: "22:00" },
      timeZone: TZ,
    };
    expect(dueWhy(after.macs[PRO.hostId], due, VERSIONS)).toBe("retry");
    expect(view(after)?.lines).toEqual([quiet("Daily check: Pro failed at 09:14, trying again.")]);

    const recovered = ran(after, "pass", "2026-12-30T05:30:00Z", "daily");
    expect(recovered.macs[PRO.hostId].fails).toBe(0);
    expect(view(recovered)?.lines).toEqual([quiet("Daily check: Pro passed 09:30.")]);
  });
});
