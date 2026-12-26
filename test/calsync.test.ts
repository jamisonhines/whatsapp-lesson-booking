import { describe, expect, test } from "vitest";
import { type Booking } from "../src/booking";
import { describeAction, planSync, runSync, sameEvent, type Action, type SyncInput } from "../src/calsync";
import type { EventGuest, LessonEvent } from "../src/connector";
import { eventFor } from "../src/lesson-event";
import { fakeConnector } from "./fake-connector";
import { pb, TEST_RULES } from "./helpers/rules";

const PLACE = { name: "Alex", place: "Zermatt", timeZone: "Asia/Dubai" };
const TODAY = "2026-12-24";
const NOW = "2026-12-24T10:00:00Z";
const ID = "tomas-2026-12";
const M = `${ID}/l1`;

/** The client is always the first person on a booking. */
const people = (client: string) => [{ id: "g1", name: client, whatsapp: null, level: null }, { id: "g2", name: "Anna Smith", whatsapp: null, level: null }];
const LESSON = { id: "l1", date: "2027-01-22", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1"] };

type Over = Record<string, unknown>;
function booking(lessons: Over[] = [{}], extra = "", id = ID, client = "Tomas"): Booking {
  const slots = lessons.map((l, i) => ({ ...LESSON, id: `l${i + 1}`, ...l }));
  return pb(id, `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "snowboard"\nguests: ${JSON.stringify(people(client))}\nslots: ${JSON.stringify(slots)}\n${extra}---\n\n## Notes\n`);
}
const one = (lesson: Over = {}) => booking([lesson]);

const input = (bookings: Booking[], events: LessonEvent[] = []): SyncInput => ({ bookings, events, today: TODAY, now: NOW, place: PLACE, lessonMinutes: TEST_RULES.lessonMinutes, instructorName: (id) => (id === "giorgi" ? "Giorgi" : id) });

/** The event as it would be for the booked lesson of `one()`. */
function event(over: Partial<LessonEvent> = {}): LessonEvent {
  const b = one();
  const { timeZone: _, ...fields } = eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes);
  return { id: "e1", ...fields, link: "https://calendar.example/e1", guests: [], invitedAt: null, confirmed: false, ...over };
}
const guest = (answer: EventGuest["answer"] = "needsAction"): EventGuest => ({ email: "anna@example.com", answer });
const actions = (bookings: Booking[], events: LessonEvent[] = []) => planSync(input(bookings, events)).actions;
const removal = (id: string, notify = false, why: "not wanted" | "duplicate" = "not wanted", marker = M) => ({ op: "remove", marker, id, notify, why });

describe("planSync", () => {
  test("booked lesson with no event: create", () => {
    expect(actions([one()])).toEqual([{ op: "create", marker: M, body: expect.objectContaining({ title: "Snowboard lesson: Tomas" }) }]);
  });

  test("no change when Google returns the same event in its own shape", () => {
    const b = one();
    const body = eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes);
    const google = event({ startUtc: "2027-01-22T10:00:00+04:00", endUtc: "2027-01-22T12:00:00+04:00", description: `${body.description.replace(/\n/g, "\r\n")}\r\n`, location: `${body.location} ` });
    expect(actions([b], [google])).toEqual([]);
    expect(sameEvent(google, body)).toEqual([]);
  });

  test("an empty location from Google is the same as none", () => {
    const b = one();
    const body = { ...eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes), location: null };
    expect(sameEvent(event({ location: "" }), body)).toEqual([]);
  });

  test("sameEvent names each field that differs", () => {
    const b = one();
    const body = eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes);
    expect(sameEvent(event({ title: "x", endUtc: "2027-01-22T09:00:00Z", location: null, description: null }), body)).toEqual(["title", "time", "location", "description"]);
  });

  test("moved lesson: update with changed ['time'], notify false without a guest, true with one", () => {
    const b = one({ start: "12:00" });
    const expected = { op: "update", marker: M, id: "e1", body: eventFor(b, b.slots[0], PLACE, TEST_RULES.lessonMinutes), changed: ["time"] };
    expect(actions([b], [event()])).toEqual([{ ...expected, notify: false }]);
    expect(actions([b], [event({ guests: [guest()] })])).toEqual([{ ...expected, notify: true }]);
  });

  test("cancelled, handed out, back to requested, deleted lesson, deleted booking, sample: remove", () => {
    const cases: Booking[][] = [
      [one({ status: "cancelled" })],
      [one({ handoff: { way: "out", instructor: "giorgi", percent: 20 } })],
      [one({ status: "requested" })],
      [booking([])],
      [],
      [booking([{}], "sample: true\n")],
    ];
    for (const bookings of cases) expect(actions(bookings, [event()])).toEqual([removal("e1")]);
  });

  test("a removal notifies only when the event has a guest", () => {
    expect(actions([one({ status: "cancelled" })], [event({ guests: [guest()] })])).toEqual([removal("e1", true)]);
    expect(actions([], [event({ guests: [guest()] })])).toEqual([removal("e1", true)]);
  });

  test("an event that has ended never emails anyone: not on removal, a duplicate removal or a change", () => {
    const ended = { startUtc: "2026-12-01T06:00:00Z", endUtc: "2026-12-01T08:00:00Z", guests: [guest()] };
    const past = { date: "2026-12-01", status: "done" };
    expect(actions([one({ ...past, status: "cancelled" })], [event(ended)])).toEqual([removal("e1", false)]);
    expect(actions([one(past)], [event({ ...ended, id: "e1" }), event({ ...ended, id: "e2" })])).toContainEqual(removal("e2", false, "duplicate"));
    expect(actions([one({ ...past, start: "12:00" })], [event(ended)])).toEqual([expect.objectContaining({ op: "update", notify: false })]);
    // The same three, still ahead, do email.
    expect(actions([one({ status: "cancelled" })], [event({ guests: [guest()] })])).toEqual([removal("e1", true)]);
    expect(actions([one({ start: "12:00" })], [event({ guests: [guest()] })])).toEqual([expect.objectContaining({ op: "update", notify: true })]);
  });

  test("an offered lesson whose event has a guest stays; one with no guest is removed", () => {
    const b = one({ status: "offered" });
    expect(actions([b], [event({ guests: [guest()] })])).toEqual([]);
    expect(actions([b], [event()])).toEqual([removal("e1")]);
    expect(actions([b])).toEqual([]);
  });

  test("two events with one marker: keep the one with most guests, else the first by id; remove the rest as duplicate", () => {
    const two = [guest(), { email: "b@example.com", answer: "needsAction" as const }];
    expect(actions([one()], [event({ id: "e2" }), event({ id: "e10" })])).toEqual([removal("e2", false, "duplicate")]);
    expect(actions([one()], [event({ id: "e1" }), event({ id: "e2", guests: [guest()] })])).toEqual([removal("e1", false, "duplicate")]);
    expect(actions([one()], [event({ id: "e1", guests: [guest()] }), event({ id: "e2", guests: two })])).toEqual([removal("e1", true, "duplicate")]);
  });

  test("an offered lesson is invited when any copy has a guest", () => {
    const out = actions([one({ status: "offered" })], [event({ id: "e1" }), event({ id: "e2", guests: [guest()] })]);
    expect(out).toEqual([removal("e1", false, "duplicate")]);
  });

  test("duplicates of an unwanted lesson are all removed", () => {
    expect(actions([], [event({ id: "e2" }), event({ id: "e1" })])).toEqual([removal("e1"), removal("e2")]);
  });

  test("a frozen booking keeps its events", () => {
    const broken = pb("broken-2027-01", "---\nclient: [\n---\n");
    const tom = booking([{}, { date: "soon" }], "", "tom-brandt-2027-01", "Tom Brandt");
    expect(broken.unreadable).toBe(true);
    expect(tom.partProblems.length).toBeGreaterThan(0);
    const plan = planSync(input([broken, tom], [event({ marker: "broken-2027-01/l1" }), event({ id: "e2", marker: "tom-brandt-2027-01/l1", title: "old" }), event({ id: "e3", marker: "tom-brandt-2027-01/l1" }), event({ id: "e4", marker: "tom-brandt-2027-01/l9" })]));
    expect(plan.actions).toEqual([]);
    expect(plan.confirmations).toEqual([]);
    expect(plan.lessons["tom-brandt-2027-01/l1"]).toEqual({ state: "frozen", why: "This booking file has a problem: the calendar waits until it is fixed", event: { link: "https://calendar.example/e1" } });
    expect(plan.lessons["tom-brandt-2027-01/l2"]).toMatchObject({ state: "frozen", event: null });
  });

  test("an event for a lesson outside the window is never touched and the lesson is not made", () => {
    const old = one({ date: "2026-09-01", status: "done" });
    expect(actions([old])).toEqual([]);
    // Listed anyway (a window drawn too wide): still left alone.
    expect(actions([old], [event({ startUtc: "2026-09-01T06:00:00Z", endUtc: "2026-09-01T08:00:00Z" })])).toEqual([]);
    expect(actions([], [event({ startUtc: "2028-09-01T06:00:00Z", endUtc: "2028-09-01T08:00:00Z" })])).toEqual([]);
    expect(planSync(input([old])).lessons[M]).toMatchObject({ state: "none", why: expect.stringMatching(/^Too far/) });
  });

  test("a lesson moved out of the window loses its event inside it", () => {
    expect(actions([one({ date: "2029-01-22" })], [event()])).toEqual([removal("e1")]);
  });

  test("an accepted guest on an offered lesson is a confirmation", () => {
    const plan = planSync(input([one({ status: "offered" })], [event({ guests: [guest("accepted")] })]));
    expect(plan.confirmations).toEqual([{ bookingId: ID, lessonId: "l1", eventId: "e1", who: "Tomas" }]);
  });

  test("a moved lesson is not confirmed by the Yes to its old time", () => {
    const plan = planSync(input([one({ status: "offered", start: "12:00" })], [event({ guests: [guest("accepted")] })]));
    expect(plan.actions).toEqual([expect.objectContaining({ op: "update", changed: ["time"], notify: true })]);
    expect(plan.confirmations).toEqual([]);
  });

  test("a change to only the location or the description still confirms", () => {
    const b = one({ status: "offered" });
    for (const over of [{ location: "old place" }, { description: "old words" }]) {
      const plan = planSync(input([b], [event({ guests: [guest("accepted")], ...over })]));
      expect(plan.actions).toEqual([expect.objectContaining({ op: "update", changed: Object.keys(over) })]);
      expect(plan.confirmations).toHaveLength(1);
    }
  });

  test("who is the lesson's first person, else the booking's client", () => {
    const nino = one({ status: "offered", guests: ["g2"] });
    expect(planSync(input([nino], [event({ guests: [guest("accepted")] })])).confirmations[0]?.who).toBe("Anna");
    const b = booking([{ status: "offered", guests: [] }], "", ID, "Anna Smith");
    expect(planSync(input([b], [event({ guests: [guest("accepted")] })])).confirmations[0]?.who).toBe("Anna");
  });

  test("no confirmation when booked, already confirmed, tentative, declined or handed out", () => {
    const none = (b: Booking, e: LessonEvent) => expect(planSync(input([b], [e])).confirmations).toEqual([]);
    none(one(), event({ guests: [guest("accepted")] }));
    none(one({ status: "offered" }), event({ guests: [guest("accepted")], confirmed: true }));
    none(one({ status: "offered" }), event({ guests: [guest("tentative")] }));
    none(one({ status: "offered" }), event({ guests: [guest("declined")] }));
    none(one({ status: "offered", handoff: { way: "out", instructor: "giorgi", percent: 20 } }), event({ guests: [guest("accepted")] }));
  });

  test("a lesson whose marker Google could not give back is never created", () => {
    const why = "This booking's file name or lesson id can't be used in the calendar: rename it first";
    for (const [b, marker] of [
      [booking([{}], "", "Tomas-2026-12"), "Tomas-2026-12/l1"],
      [booking([{ id: "x1" }]), `${ID}/x1`],
    ] as const) {
      expect(b.partProblems).toEqual([]);
      const plan = planSync(input([b]));
      expect(plan.actions).toEqual([]);
      expect(plan.lessons).toEqual({ [marker]: { state: "none", why } });
    }
  });

  test("lessons map: in, none and waiting, for every lesson of every booking not cancelled", () => {
    const b = booking([{}, { date: "2027-01-23" }, { status: "requested" }, { status: "cancelled" }]);
    const sample = booking([{}], "sample: true\n", "sample-2027-01");
    const gone = booking([{ status: "cancelled" }], "", "gone-2027-01");
    const e = event({ guests: [guest("accepted")], invitedAt: "2026-12-20T10:00:00Z", confirmed: true });
    expect(planSync(input([b, sample, gone], [e])).lessons).toEqual({
      [M]: { state: "in", link: "https://calendar.example/e1", guests: [guest("accepted")], invitedAt: "2026-12-20T10:00:00Z", confirmed: true },
      [`${ID}/l2`]: { state: "waiting" },
      [`${ID}/l3`]: { state: "none", why: "Goes in your calendar once it's booked" },
      [`${ID}/l4`]: { state: "none", why: "Cancelled: not in your calendar" },
      "sample-2027-01/l1": { state: "none", why: "Sample booking: never in your calendar" },
    });
  });
});

describe("runSync", () => {
  const a = () => booking([{}], "", "a-2027-01", "Ann");
  const b = () => booking([{ date: "2027-01-23" }], "", "b-2027-01", "Bo");

  test("creates, and the lesson counts as in", async () => {
    const c = fakeConnector();
    const plan = planSync(input([a()]));
    const out = await runSync(c, plan);
    expect(out).toEqual({ failures: [], lessons: { "a-2027-01/l1": { state: "in", link: "https://calendar.example/ev1", guests: [], invitedAt: null, confirmed: false } } });
    expect(plan.lessons["a-2027-01/l1"]).toEqual({ state: "waiting" });
  });

  test("a failed write is a failure line for that lesson, the others carry on", async () => {
    const c = fakeConnector();
    c.failNext("create", "before");
    const out = await runSync(c, planSync(input([a(), b()])));
    expect(out.failures).toEqual([{ marker: "a-2027-01/l1", why: expect.stringMatching(/^Google Calendar/) }]);
    expect(out.lessons["a-2027-01/l1"]).toEqual({ state: "failed", why: out.failures[0].why });
    expect(out.lessons["b-2027-01/l1"]).toMatchObject({ state: "in" });
  });

  test("one action at a time", async () => {
    const c = fakeConnector();
    const release = c.hold("create");
    const running = runSync(c, planSync(input([a(), b()])));
    await new Promise((r) => setTimeout(r, 0));
    expect(c.calls).toHaveLength(1);
    release();
    await running;
    expect(c.calls).toHaveLength(2);
  });

  test("updates and removes are carried out with their notify", async () => {
    const c = fakeConnector();
    c.events_.set("e1", event({ guests: [guest()] }));
    c.events_.set("e9", event({ id: "e9", marker: "old-2027-01/l1" }));
    const out = await runSync(c, planSync(input([one({ start: "12:00" })], [...c.events_.values()])));
    expect(out.failures).toEqual([]);
    expect(c.calls).toEqual([{ op: "update", id: "e1", notify: true }, { op: "remove", id: "e9", notify: false }]);
    expect(c.events_.get("e1")?.startUtc).toBe("2027-01-22T08:00:00Z");
    expect(out.lessons[M]).toMatchObject({ state: "in", guests: [guest()] });
  });

  test("a failed removal of a second copy leaves the lesson in", async () => {
    const c = fakeConnector();
    c.failNext("remove", "before");
    const out = await runSync(c, planSync(input([one()], [event(), event({ id: "e2" })])));
    expect(out.failures).toHaveLength(1);
    expect(out.lessons[M]).toMatchObject({ state: "in" });
  });

  test("stops before the next write once stopped() turns true", async () => {
    const c = fakeConnector();
    let stopped = false;
    const release = c.hold("create");
    const running = runSync(c, planSync(input([a(), b()])), () => stopped);
    await new Promise((r) => setTimeout(r, 0));
    stopped = true;
    release();
    const out = await running;
    expect(c.calls).toHaveLength(1);
    expect(out.failures).toEqual([]);
    expect(out.lessons["b-2027-01/l1"]).toEqual({ state: "waiting" });
  });

  test("stopped: an update that finds the event gone does not make it again", async () => {
    const c = fakeConnector();
    let stopped = false;
    const release = c.hold("update");
    const running = runSync(c, planSync(input([one({ start: "12:00" })], [event()])), () => stopped);
    await new Promise((r) => setTimeout(r, 0));
    stopped = true;
    release();
    await running;
    expect(c.calls.map((x) => x.op)).toEqual(["update"]);
  });

  test("an update that finds the event gone makes it again", async () => {
    const c = fakeConnector();
    const out = await runSync(c, planSync(input([one({ start: "12:00" })], [event({ guests: [guest()], invitedAt: "x" })])));
    expect(c.calls.map((x) => x.op)).toEqual(["update", "create"]);
    expect([...c.events_.values()].map((e) => e.marker)).toEqual([M]);
    expect(out.lessons[M]).toEqual({ state: "in", link: "https://calendar.example/ev1", guests: [], invitedAt: null, confirmed: false });
  });
});

describe("describeAction", () => {
  const line = (bookings: Booking[], events: LessonEvent[] = []) => actions(bookings, events).map((x: Action) => describeAction(x, bookings));

  test("words", () => {
    expect(line([one()])).toEqual(["create Tomas, Fri 22 Jan 10:00 (snowboard)"]);
    expect(line([one({ start: "12:00" })], [event()])).toEqual(["change Tomas, Fri 22 Jan 12:00 (snowboard): time"]);
    expect(line([one({ start: "12:00" })], [event({ guests: [guest()] })])).toEqual(["change Tomas, Fri 22 Jan 12:00 (snowboard): time, emails the guest"]);
    expect(line([one({ status: "cancelled" })], [event()])).toEqual(["remove Tomas, Fri 22 Jan 10:00 (snowboard)"]);
    expect(line([one()], [event(), event({ id: "e2", guests: [guest()] })])).toEqual(["remove a second copy of Tomas, Fri 22 Jan 10:00 (snowboard)"]);
    expect(line([booking([])], [event()])).toEqual(["remove Tomas, deleted lesson l1"]);
    expect(line([], [event()])).toEqual([`remove lesson l1 of the deleted booking ${ID}`]);
  });
});
