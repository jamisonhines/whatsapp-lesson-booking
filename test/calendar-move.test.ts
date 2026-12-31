import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Booking } from "../src/booking";
import { dueRemovals, findCalendar, finishMove, nameFor, planMove, readMove, writeMove, type MoveRecord } from "../src/calendar-move";
import type { LessonCal } from "../src/calsync";
import type { CalendarInfo, LessonEvent } from "../src/connector";
import { fakeConnector, type FakeConnector } from "./fake-connector";
import { pb } from "./helpers/rules";

const NOW = "2026-12-30T10:00:00Z";
/** The sync's own: 60 days back to 400 ahead. */
const WINDOW = { fromUtc: "2026-10-30T20:00:00Z", toUtc: "2028-02-04T20:00:00Z" };
const removes = (c: FakeConnector) => c.calls.filter((x) => x.op === "remove");
const cal = (id: string, name: string, over: Partial<CalendarInfo> = {}): CalendarInfo => ({ id, name, canWrite: true, ...over });

function booking(client: string, extra = ""): Booking {
  const id = `${client.toLowerCase()}-2027-01`;
  return pb(id, `---\nformat: 2\nclient: "${client}"\nguests: [{ id: g1, name: "${client}" }]\nslots: [{ id: l1, date: "2027-01-22", start: "10:00", status: booked, sport: ski, guests: [g1] }]\n${extra}---\n`);
}
/** Its front matter can't be read, so it has no lessons at all and only the file's name. */
const broken = (client: string) => pb(`${client.toLowerCase()}-2027-01`, "---\nclient: [\n---\n");

function event(id: string, marker: string, over: Partial<LessonEvent> = {}): LessonEvent {
  return { id, marker, title: "Ski lesson", startUtc: "2027-01-22T06:00:00Z", endUtc: "2027-01-22T08:00:00Z", location: null, description: null, link: null, guests: [], invitedAt: null, confirmed: false, ...over };
}
const guests = [{ email: "ann@example.com", answer: "accepted" as const }];
const past = { startUtc: "2026-12-20T06:00:00Z", endUtc: "2026-12-20T08:00:00Z" };

const IN: LessonCal = { state: "in", link: null, guests: [], invitedAt: null, confirmed: false };
const A = { id: "a", marker: "anna-2027-01/l1" };
const B = { id: "b", marker: "ben-2027-01/l1" };
const T = { id: "t", marker: "tomas-2027-01/l1" };
const record = (...events: MoveRecord["events"]): MoveRecord => ({ account: "/tmp/acct", fromId: "old@group", fromName: "Old Lessons", at: NOW, events });

describe("findCalendar", () => {
  const list = [cal("me@example.com", "Me", { primary: true }), cal("a@group", "Zermatt Lessons"), cal("b@group", "zermatt lessons"), cal("c@group", " Days Off "), cal("d@group", "Twice"), cal("e@group", "Twice")];

  test.each([
    ["its id", "b@group", "b@group"],
    ["primary", "primary", "me@example.com"],
    ["an exact name, over one in another case", "Zermatt Lessons", "a@group"],
    ["a name in another case, spaces aside", "days off ", "c@group"],
  ])("by %s", (_, value, id) => expect(findCalendar(list, value)?.id).toBe(id));

  test.each([
    ["none", "Gone"],
    ["two exact", "Twice"],
    ["two in another case", "ZERMATT LESSONS"],
    ["nothing written", " "],
  ])("null for %s", (_, value) => expect(findCalendar(list, value)).toBeNull());

  test("a value with an @ is only ever an id, as the sync reads it", () => {
    expect(findCalendar([cal("x@group", "ski@work")], "ski@work")).toBeNull();
  });
});

describe("nameFor", () => {
  test.each([
    ["its name", "Lessons", "Lessons"],
    ["its id when another has the name in any case", "Days off", "x@group"],
    ["its id when it has no name", " ", "x@group"],
    ["its id when it is called primary", "primary", "x@group"],
    ["its id when the name has an @", "me@example.com", "x@group"],
  ])("%s", (_, name, out) => {
    const c = cal("x@group", name);
    const list = [cal("y@group", "days OFF"), c];
    expect(nameFor(list, c)).toBe(out);
    expect(findCalendar(list, out)).toBe(c);
  });
});

describe("planMove", () => {
  test("events with no guest move, a past one with a guest stays", () => {
    const plan = planMove([event("a", A.marker), event("b", B.marker, { ...past, guests }), event("t", T.marker, past)], [booking("Anna"), booking("Ben"), booking("Tomas")], NOW, "Old");
    expect(plan).toEqual({ move: [A, T], stay: 1, refuse: null });
  });

  test("an event of a deleted booking moves too: the sync no longer wants it", () => {
    expect(planMove([event("a", A.marker)], [], NOW, "Old").move).toEqual([A]);
  });

  test("an invite out for a lesson not over refuses, one or more, a second copy not counted", () => {
    const one = [event("a", A.marker, { guests }), event("a2", A.marker, { guests }), event("t", T.marker)];
    expect(planMove(one, [booking("Anna")], NOW, "Old")).toEqual({ move: [], stay: 0, refuse: "1 lesson has an invite out from Old, and moving it would confuse that client. Change this once it is over, or ask Claude." });
    expect(planMove([...one, event("b", B.marker, { guests })], [], NOW, "Old").refuse).toBe("2 lessons have an invite out from Old, and moving them would confuse those clients. Change this once they are over, or ask Claude.");
  });

  test("a lesson still running is not over", () => {
    expect(planMove([event("a", A.marker, { startUtc: "2026-12-30T09:00:00Z", endUtc: "2026-12-30T11:00:00Z", guests })], [], NOW, "Old").refuse).toContain("1 lesson has");
  });

  test("a booking file with a problem refuses, naming it; without an event there it does not", () => {
    const words = "'s booking file has a problem, so its lessons can't be moved. Fix that first.";
    const part = { ...booking("Anna"), partProblems: ["x"] };
    expect(planMove([event("a", A.marker)], [part], NOW, "Old")).toEqual({ move: [], stay: 0, refuse: `Anna${words}` });
    expect(planMove([event("b", B.marker)], [broken("Ben")], NOW, "Old").refuse).toBe(`ben-2027-01${words}`);
    expect(planMove([event("t", T.marker)], [part], NOW, "Old").refuse).toBeNull();
  });
});

describe("dueRemovals", () => {
  const r = record(A, B, T);
  test("goes when the new calendar has the lesson, or nothing wants it", () => {
    expect(dueRemovals(r, [event("new", A.marker)], { [A.marker]: IN, [B.marker]: { state: "none", why: "" } }, [])).toEqual({ remove: [A, B, T], drop: false });
  });

  test("waiting, failed and frozen stay", () => {
    const lessons: Record<string, LessonCal> = { [A.marker]: { state: "waiting" }, [B.marker]: { state: "failed", why: "" }, [T.marker]: { state: "frozen", why: "", event: null } };
    expect(dueRemovals(r, [], lessons, [])).toEqual({ remove: [], drop: false });
  });

  test("a booking file that broke since the move has no lessons to look at, and its copies stay", () => {
    expect(dueRemovals(r, [], { [A.marker]: IN }, [broken("Ben")]).remove).toEqual([A, T]);
  });

  test("the current calendar holds a recorded event: it is the same calendar", () => {
    expect(dueRemovals(r, [event("b", B.marker)], { [A.marker]: IN }, [])).toEqual({ remove: [], drop: true });
  });
});

describe("calendar-move.json and finishMove", () => {
  let dir: string;
  let old: FakeConnector;
  let warned: string[];
  const path = () => join(dir, "calendar-move.json");
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lessons-move-"));
    old = fakeConnector();
    for (const e of [A, B, T]) old.events_.set(e.id, event(e.id, e.marker));
    warned = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const lessons = { [A.marker]: IN, [B.marker]: IN, [T.marker]: IN };
  const finish = (over: Partial<Parameters<typeof finishMove>[0]> = {}) => finishMove({ ownData: dir, current: [], lessons, bookings: [], old: () => old, window: WINDOW, stopped: () => false, warn: (line) => warned.push(line), ...over });

  test("written private, read back the same, null deletes it, and again is fine", async () => {
    expect(await readMove(dir)).toBeNull();
    await writeMove(dir, record(A));
    expect(statSync(path()).mode & 0o777).toBe(0o600);
    expect(await readMove(dir)).toEqual(record(A));
    await writeMove(dir, null);
    await writeMove(dir, null);
    expect(existsSync(path())).toBe(false);
  });

  test("no record: nothing to do", async () => {
    expect(await finish()).toBeNull();
    expect(old.calls).toEqual([]);
  });

  test("takes every copy out of the recorded calendar without an email, then deletes the file", async () => {
    await writeMove(dir, record(A, B, T));
    const asked: MoveRecord[] = [];
    expect(await finish({ old: (r) => (asked.push(r), old) })).toEqual({ left: 0, fromName: "Old Lessons" });
    expect(asked).toEqual([record(A, B, T)]);
    expect(old.calls).toEqual([{ op: "list" }, ...["a", "b", "t"].map((id) => ({ op: "remove", id, notify: false }))]);
    expect(old.events_.size).toBe(0);
    expect(existsSync(path())).toBe(false);
    expect(warned).toEqual([]);
  });

  test("one that fails stays recorded, the others go, and the next pass takes it", async () => {
    await writeMove(dir, record(A, B, T));
    old.failNext("remove", "before");
    expect(await finish()).toEqual({ left: 1, fromName: "Old Lessons" });
    expect((await readMove(dir))!.events).toEqual([A]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).not.toContain("anna");
    expect(await finish()).toEqual({ left: 0, fromName: "Old Lessons" });
    expect(existsSync(path())).toBe(false);
  });

  const longAgo = { startUtc: "2026-10-30T06:00:00Z", endUtc: "2026-10-30T08:00:00Z" };
  const none: LessonCal = { state: "none", why: "Too far from today" };

  test("a lesson now outside the window keeps its only event, and the record closes", async () => {
    await writeMove(dir, record(A));
    old.events_.set("a", event("a", A.marker, longAgo));
    expect(await finish({ lessons: { [A.marker]: none } })).toEqual({ left: 0, fromName: "Old Lessons" });
    expect([...old.events_.keys()]).toContain("a");
    expect(removes(old)).toEqual([]);
    expect(existsSync(path())).toBe(false);
  });

  test("the same after switching back, when the calendar in use is the old one", async () => {
    await writeMove(dir, record(A));
    old.events_.clear();
    old.events_.set("a", event("a", A.marker, longAgo));
    const current = await old.list(WINDOW.fromUtc, WINDOW.toUtc);
    expect(current).toEqual([]);
    await finish({ current, lessons: { [A.marker]: none } });
    expect([...old.events_.keys()]).toEqual(["a"]);
    expect(existsSync(path())).toBe(false);
  });

  test("a guest added since the move: that copy is left, the others go", async () => {
    await writeMove(dir, record(A, B));
    old.events_.get("a")!.guests = guests;
    expect(await finish()).toEqual({ left: 0, fromName: "Old Lessons" });
    expect(removes(old).map((c) => c.id)).toEqual(["b"]);
    expect([...old.events_.keys()]).toEqual(["a", "t"]);
    expect(existsSync(path())).toBe(false);
  });

  test("the old calendar can't be listed: nothing is removed and the record stays whole", async () => {
    await writeMove(dir, record(A, B));
    old.failNext("list", "before");
    expect(await finish()).toEqual({ left: 2, fromName: "Old Lessons" });
    expect(removes(old)).toEqual([]);
    expect((await readMove(dir))!.events).toEqual([A, B]);
    expect(warned).toHaveLength(1);
  });

  test("a lesson in the window that nothing wants any more still goes", async () => {
    await writeMove(dir, record(A));
    await finish({ lessons: { [A.marker]: { state: "none", why: "Cancelled" } } });
    expect(removes(old).map((c) => c.id)).toEqual(["a"]);
  });

  test("the old calendar is listed once over the given window, and not at all when nothing is due", async () => {
    await writeMove(dir, record(A, B));
    const asked: string[][] = [];
    const spy: FakeConnector = { ...old, list: (from, to) => (asked.push([from, to]), old.list(from, to)) };
    await finish({ old: () => spy, lessons: { [A.marker]: { state: "waiting" }, [B.marker]: { state: "waiting" } } });
    expect(asked).toEqual([]);
    await finish({ old: () => spy });
    expect(asked).toEqual([[WINDOW.fromUtc, WINDOW.toUtc]]);
  });

  test("stopped while the old calendar is read: nothing is removed or written", async () => {
    await writeMove(dir, record(A));
    let stopped = false;
    const release = old.hold("list");
    const pass = finish({ stopped: () => stopped });
    await expect.poll(() => old.calls.length).toBe(1);
    stopped = true;
    release();
    await pass;
    expect(removes(old)).toEqual([]);
    expect((await readMove(dir))!.events).toEqual([A]);
  });

  test("one already gone counts as done", async () => {
    await writeMove(dir, record(A));
    old.events_.clear();
    expect(await finish()).toEqual({ left: 0, fromName: "Old Lessons" });
    expect(existsSync(path())).toBe(false);
  });

  test("the record is written after each one, so a restart halfway loses nothing", async () => {
    await writeMove(dir, record(A, B));
    const release = [old.hold("remove"), old.hold("remove")];
    const pass = finish();
    release[0]!();
    await expect.poll(() => removes(old).length).toBe(2);
    expect((await readMove(dir))!.events).toEqual([B]);
    release[1]!();
    await pass;
  });

  test("what is not due yet stays recorded and in the calendar", async () => {
    await writeMove(dir, record(A, B));
    expect(await finish({ lessons: { ...lessons, [B.marker]: { state: "waiting" } } })).toEqual({ left: 1, fromName: "Old Lessons" });
    expect((await readMove(dir))!.events).toEqual([B]);
    expect([...old.events_.keys()]).toEqual(["b", "t"]);
  });

  test("switched back: the record goes and nothing is removed", async () => {
    await writeMove(dir, record(A, B));
    expect(await finish({ current: [event("a", A.marker)] })).toBeNull();
    expect(existsSync(path())).toBe(false);
    expect(old.calls).toEqual([]);
  });

  test("a stopped plugin removes nothing", async () => {
    await writeMove(dir, record(A, B));
    expect(await finish({ stopped: () => true })).toEqual({ left: 2, fromName: "Old Lessons" });
    expect(old.calls).toEqual([]);
    expect((await readMove(dir))!.events).toEqual([A, B]);
  });

  test("stopped during a remove: no more removes, and the file is left to the plugin that took over", async () => {
    await writeMove(dir, record(A, B));
    let stopped = false;
    const release = old.hold("remove");
    const pass = finish({ stopped: () => stopped });
    await expect.poll(() => removes(old).length).toBe(1);
    stopped = true;
    const next = { ...record(T), fromId: "next@group" };
    await writeMove(dir, next);
    release();
    await pass;
    expect(removes(old)).toHaveLength(1);
    expect(await readMove(dir)).toEqual(next);
  });

  test.each([
    ["cut short", (s: string) => s.slice(0, 80)],
    ["not a record", () => "[]"],
    ["an event without its marker", () => JSON.stringify({ ...record(), events: [{ id: "a" }] })],
  ])("a file %s throws, and finishMove warns and removes nothing", async (_, spoil) => {
    await writeMove(dir, record(A, B));
    writeFileSync(path(), spoil(readFileSync(path(), "utf8")));
    const before = readFileSync(path(), "utf8");
    await expect(readMove(dir)).rejects.toThrow("calendar-move.json can't be read");
    expect(await finish()).toBeNull();
    expect(warned).toHaveLength(1);
    expect(old.calls).toEqual([]);
    expect(readFileSync(path(), "utf8")).toBe(before);
  });

  test("a connector that can't be made warns and never throws", async () => {
    await writeMove(dir, record(A));
    const out = await finish({ old: () => { throw new Error("no account"); } });
    expect(out).toEqual({ left: 1, fromName: "Old Lessons" });
    expect(warned).toHaveLength(1);
  });
});
