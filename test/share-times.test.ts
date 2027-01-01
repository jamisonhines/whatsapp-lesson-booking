import { describe, expect, test } from "vitest";
import type { DayOff } from "../src/daysoff";
import type { OneDayRule } from "../src/one-day";
import { OPEN, openSpans, planShare, SHARE_DAYS, SHARE_FAR_DAYS, TAKEN, takenSpans } from "../src/share-times";
import type { SharedEvent, Span } from "../src/share-types";
import { addDays, utcToWall } from "../src/tz";
import { pb, TEST_RULES } from "./helpers/rules";

const TODAY = "2027-01-04"; // a Monday
const ZONE = "Asia/Dubai";
const DAY = "2027-01-11"; // a Monday
const FRIDAY = "2027-01-15";
const MON_FRI: OneDayRule = { days: ["mon", "fri"], prefer: null };

type L = { date?: string | null; start?: string | null; minutes?: number; status?: string; handoff?: unknown };
const booking = (id: string, lessons: L[], sample = false) => {
  const slots = lessons.map((l, i) => ({ id: `l${i + 1}`, date: DAY, start: "10:00", status: "booked", sport: "ski", guests: ["g1"], ...l }));
  return pb(id, `---\nformat: 2\nclient: "Ben"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Ben","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\n---\n`);
};
const spansOf = (lessons: L[], more: { off?: DayOff[]; oneDay?: OneDayRule | null; sample?: boolean } = {}): Span[] =>
  takenSpans({ bookings: [booking("ben-2027-01", lessons, more.sample)], off: more.off ?? [], oneDay: more.oneDay ?? null, rules: TEST_RULES, today: TODAY, timeZone: ZONE });
/** The spans before the far block, as his clock shows them. */
const near = (spans: Span[], timeZone = ZONE): string[] =>
  spans.slice(0, -1).map((s) => {
    const [a, z] = [utcToWall(s.startUtc, timeZone), utcToWall(s.endUtc, timeZone)];
    return `${a.date} ${a.time}-${z.date === a.date ? "" : `${z.date} `}${z.time}`;
  });
const out = { way: "out", instructor: "nino", percent: 10 };

test("the names other parts use", () => {
  expect([SHARE_DAYS, SHARE_FAR_DAYS, TAKEN, OPEN]).toEqual([60, 400, "Taken", "Open"]);
});

describe("takenSpans: lessons", () => {
  test.each(["booked", "done", "paid"])("a %s lesson is taken", (status) => {
    expect(near(spansOf([{ status }]))).toEqual([`${DAY} 10:00-12:00`]);
  });
  test.each(["requested", "offered", "cancelled"])("a %s lesson leaves its time open", (status) => {
    expect(near(spansOf([{ status }]))).toEqual([]);
  });
  test("a lesson handed out is open; one handed in is taken", () => {
    expect(near(spansOf([{ handoff: out }]))).toEqual([]);
    expect(near(spansOf([{ handoff: { ...out, way: "in" } }]))).toEqual([`${DAY} 10:00-12:00`]);
  });
  test("one handed out hides neither a lesson he teaches at that time nor a day off", () => {
    expect(near(spansOf([{ handoff: out }, {}]))).toEqual([`${DAY} 10:00-12:00`]);
    expect(near(spansOf([{ handoff: out }], { off: [{ date: DAY, from: null, to: null, what: "doctor" }] }))).toEqual([`${DAY} 10:00-17:00`]);
  });
  test("a sample booking never counts, not even for the pair", () => {
    expect(near(spansOf([{}], { sample: true, oneDay: MON_FRI }))).toEqual([]);
  });
  test("10:00 and 12:00 join; 15:00 stays apart, so lunch is a gap", () => {
    expect(near(spansOf([{ start: "15:00" }, { start: "12:00" }, { start: "10:00" }]))).toEqual([`${DAY} 10:00-14:00`, `${DAY} 15:00-17:00`]);
  });
  test("a held lesson with no time takes the whole day; one only asked for takes nothing", () => {
    for (const status of ["booked", "done", "paid"]) expect(near(spansOf([{ start: null, status }]))).toEqual([`${DAY} 10:00-17:00`]);
    for (const status of ["requested", "offered", "cancelled"]) expect(near(spansOf([{ start: null, status }]))).toEqual([]);
    expect(near(spansOf([{ start: null, handoff: out }]))).toEqual([]);
  });
  test("a lesson at another time takes its real hours, its own length too, and no more", () => {
    expect(near(spansOf([{ start: "09:30" }]))).toEqual([`${DAY} 09:30-11:30`]);
    expect(near(spansOf([{ start: "10:30", minutes: 150 }]))).toEqual([`${DAY} 10:30-13:00`]);
  });
  test("a lesson at an hour no start touches still takes its real hours, also over midnight", () => {
    expect(near(spansOf([{ start: "18:00" }]))).toEqual([`${DAY} 18:00-20:00`]);
    expect(near(spansOf([{ start: "23:00" }]))).toEqual([`${DAY} 23:00-2027-01-12 01:00`]);
  });
  test("today counts, yesterday doesn't", () => {
    expect(near(spansOf([{ date: TODAY }, { date: "2027-01-03" }]))).toEqual([`${TODAY} 10:00-12:00`]);
  });
});

describe("takenSpans: days off and the pair", () => {
  test("a whole day off is first start to last end, not the night", () => {
    expect(near(spansOf([], { off: [{ date: DAY, from: null, to: null, what: "doctor" }] }))).toEqual([`${DAY} 10:00-17:00`]);
  });
  test("part of a day off takes the starts it overlaps", () => {
    expect(near(spansOf([], { off: [{ date: DAY, from: "13:00", to: "15:30", what: "doctor" }] }))).toEqual([`${DAY} 12:00-14:00`, `${DAY} 15:00-17:00`]);
    expect(near(spansOf([], { off: [{ date: DAY, from: "14:00", to: "15:00", what: "lunch" }] }))).toEqual([]);
  });
  test("a time that is only asked for is still taken on a day off", () => {
    expect(near(spansOf([{ status: "requested" }], { off: [{ date: DAY, from: "10:00", to: "12:00", what: "busy: x" }] }))).toEqual([`${DAY} 10:00-12:00`]);
  });
  test("a held lesson takes the other day of the pair; asked for or handed out doesn't", () => {
    expect(near(spansOf([{}], { oneDay: MON_FRI }))).toEqual([`${DAY} 10:00-12:00`, `${FRIDAY} 10:00-17:00`]);
    expect(near(spansOf([{ status: "offered" }], { oneDay: MON_FRI }))).toEqual([]);
    expect(near(spansOf([{ handoff: out }], { oneDay: MON_FRI }))).toEqual([]);
  });
  test("a lesson earlier this week, before today, still takes the other day", () => {
    const spans = takenSpans({ bookings: [booking("ben", [{ date: "2027-01-04", status: "done" }])], off: [], oneDay: MON_FRI, rules: TEST_RULES, today: "2027-01-06", timeZone: ZONE });
    expect(near(spans)).toEqual(["2027-01-08 10:00-17:00"]);
  });
});

describe("takenSpans: the window", () => {
  test("nothing known: only the far block, from 00:00 of day 61 to the end of day 400", () => {
    expect(spansOf([])).toEqual([{ startUtc: "2027-03-05T20:00:00Z", endUtc: "2028-02-08T20:00:00Z" }]);
  });
  test("day 60 is still told apart; a lesson after it is inside the far block", () => {
    const spans = spansOf([{ date: "2027-03-05" }, { date: "2027-03-06" }, { date: "2029-01-11" }]);
    expect(near(spans)).toEqual(["2027-03-05 10:00-12:00"]);
    expect(spans).toHaveLength(2);
  });
  test("a lesson on day 60 that runs past midnight joins the far block", () => {
    expect(spansOf([{ date: "2027-03-05", start: "23:00" }])).toEqual([{ startUtc: "2027-03-05T19:00:00Z", endUtc: "2028-02-08T20:00:00Z" }]);
  });
  test("the hours are right on both sides of a clock change", () => {
    const off = ["2027-03-27", "2027-03-28"].map((date): DayOff => ({ date, from: null, to: null, what: "x" }));
    const spans = takenSpans({ bookings: [], off, oneDay: null, rules: TEST_RULES, today: "2027-03-01", timeZone: "Europe/Zurich" });
    expect(spans).toEqual([
      { startUtc: "2027-03-27T09:00:00Z", endUtc: "2027-03-27T16:00:00Z" },
      { startUtc: "2027-03-28T08:00:00Z", endUtc: "2027-03-28T15:00:00Z" },
      { startUtc: "2027-04-30T22:00:00Z", endUtc: `${addDays("2027-03-01", 400)}T22:00:00Z` },
    ]);
  });
});

test("the same data in any order gives the same spans, the input stays as it was, and a span is two times and nothing else", () => {
  const bookings = [booking("a", [{}, { handoff: out, start: "12:00" }]), booking("b", [{ start: "09:30" }, { date: FRIDAY, start: null }])];
  const off: DayOff[] = [{ date: "2027-01-12", from: "15:00", to: "17:00", what: "doctor" }, { date: "2027-01-13", from: null, to: null, what: "family" }];
  const before = JSON.stringify({ bookings, off });
  const input = { bookings, off, oneDay: MON_FRI, rules: TEST_RULES, today: TODAY, timeZone: ZONE };
  const spans = takenSpans(input);
  expect(takenSpans({ ...input, bookings: [...bookings].reverse(), off: [...off].reverse() })).toEqual(spans);
  expect(JSON.stringify({ bookings, off })).toBe(before);
  expect(spans.length).toBeGreaterThan(3);
  for (const s of spans) {
    expect(Object.keys(s).sort()).toEqual(["endUtc", "startUtc"]);
    for (const at of [s.startUtc, s.endUtc]) expect(at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  }
});

describe("openSpans", () => {
  const openOf = (taken: Span[], now = "2027-01-03T20:00:00Z", timeZone = ZONE, today = TODAY) => openSpans({ taken, rules: TEST_RULES, today, timeZone, now });
  const wall = (spans: Span[], date: string, timeZone = ZONE) => spans.map((s) => [utcToWall(s.startUtc, timeZone), utcToWall(s.endUtc, timeZone)]).filter(([a]) => a!.date === date).map(([a, z]) => `${a!.time}-${z!.time}`);

  test("each free start is a block of its own, as long as a lesson", () => {
    const open = openOf(spansOf([]));
    expect(wall(open, DAY)).toEqual(["10:00-12:00", "12:00-14:00", "15:00-17:00"]);
    expect(open).toHaveLength(61 * 3);
    for (const s of open) expect(Object.keys(s).sort()).toEqual(["endUtc", "startUtc"]);
  });
  test("a start whose lesson touches a taken time is not open", () => {
    expect(wall(openOf(spansOf([{ start: "12:00" }])), DAY)).toEqual(["10:00-12:00", "15:00-17:00"]);
    expect(wall(openOf(spansOf([{ start: "09:30" }])), DAY)).toEqual(["12:00-14:00", "15:00-17:00"]);
    expect(wall(openOf(spansOf([{ start: "13:30" }])), DAY)).toEqual(["10:00-12:00"]);
    expect(wall(openOf(spansOf([{ start: "10:30", minutes: 150 }])), DAY)).toEqual(["15:00-17:00"]);
    expect(wall(openOf(spansOf([{ start: "12:45", minutes: 150 }])), DAY)).toEqual(["10:00-12:00"]);
    expect(wall(openOf(spansOf([], { off: [{ date: DAY, from: null, to: null, what: "doctor" }] })), DAY)).toEqual([]);
  });
  test("day 60 is the last with open starts", () => {
    const open = openOf(spansOf([]));
    expect(wall(open, "2027-03-05")).toHaveLength(3);
    expect(wall(open, "2027-03-06")).toEqual([]);
  });
  test("a start that has begun is no longer open", () => {
    expect(wall(openOf(spansOf([]), "2027-01-04T06:00:00Z"), TODAY)).toEqual(["12:00-14:00", "15:00-17:00"]);
  });
  test("the hours are right on both sides of a clock change", () => {
    const zone = "Europe/Zurich";
    const open = openOf([], "2027-03-01T00:00:00Z", zone, "2027-03-01");
    for (const day of ["2027-03-27", "2027-03-28"]) expect(wall(open, day, zone)).toEqual(["10:00-12:00", "12:00-14:00", "15:00-17:00"]);
  });
});

describe("planShare", () => {
  const a: Span = { startUtc: "2027-01-11T06:00:00Z", endUtc: "2027-01-11T08:00:00Z" };
  const b: Span = { startUtc: "2027-01-11T11:00:00Z", endUtc: "2027-01-11T13:00:00Z" };
  const ev = (id: string, s: Span, kind: SharedEvent["kind"] = "taken"): SharedEvent => ({ ...s, id, kind });
  const none = { shut: [], close: [], free: [], open: [] };
  const plan = (taken: Span[], open: Span[], have: SharedEvent[], complete = true) => planShare({ taken, open }, have, complete);

  test("adds what is missing, removes what no longer holds, keeps what is there exactly", () => {
    expect(plan([a], [b], [])).toEqual({ ...none, close: [a], open: [b] });
    expect(plan([a], [], [ev("1", a), ev("2", b)])).toEqual({ ...none, free: ["2"] });
    expect(plan([], [a], [ev("1", a, "open"), ev("2", b, "open")])).toEqual({ ...none, shut: ["2"] });
    expect(plan([a], [b], [ev("1", a), ev("2", b, "open")])).toEqual(none);
  });
  test("a time that turns: its Open goes and Taken comes, or the other way round", () => {
    expect(plan([a], [], [ev("1", a, "open")])).toEqual({ ...none, shut: ["1"], close: [a] });
    expect(plan([], [a], [ev("1", a)])).toEqual({ ...none, free: ["1"], open: [a] });
  });
  test("a span with another end is a new one, and the old one goes", () => {
    const longer = { ...a, endUtc: "2027-01-11T10:00:00Z" };
    expect(plan([longer], [], [ev("1", a)])).toEqual({ ...none, close: [longer], free: ["1"] });
    expect(plan([], [longer], [ev("1", a, "open")])).toEqual({ ...none, shut: ["1"], open: [longer] });
  });
  test("a partial read opens nothing and frees nothing; only an Open that touches a known taken time goes", () => {
    const long = { ...a, endUtc: "2027-01-11T12:00:00Z" };
    const next = { startUtc: "2027-01-11T12:00:00Z", endUtc: "2027-01-11T14:00:00Z" };
    expect(plan([a], [next], [ev("1", b), ev("2", b), ev("3", b, "open")], false)).toEqual({ ...none, close: [a] });
    expect(plan([long], [], [ev("1", a, "open"), ev("2", b, "open"), ev("3", next, "open")], false)).toEqual({ ...none, shut: ["1", "2"], close: [long] });
  });
  test("doubles: one stays", () => {
    expect(plan([a], [b], [ev("1", a), ev("2", a), ev("3", b, "open"), ev("4", b, "open")])).toEqual({ ...none, shut: ["4"], free: ["2"] });
    expect(plan([], [], [ev("1", a), ev("2", a)])).toEqual({ ...none, free: ["1", "2"] });
  });
  test("one changed by hand counts as neither: a right one is made, and it goes at a full read", () => {
    expect(plan([a], [b], [ev("1", a, "wrong"), ev("2", b, "wrong")])).toEqual({ ...none, close: [a], open: [b], free: ["1", "2"] });
    // On a partial read only where a right Taken stands in for it.
    expect(plan([a], [], [ev("1", a, "wrong"), ev("2", b, "wrong")], false)).toEqual({ ...none, close: [a], free: ["1"] });
  });
  test("one changed by hand that keeps no time closed goes first, also on a partial read", () => {
    expect(plan([a], [b], [ev("1", a, "stray"), ev("2", b, "stray")])).toEqual({ ...none, shut: ["1", "2"], close: [a], open: [b] });
    expect(plan([a], [b], [ev("1", a, "stray"), ev("2", b, "stray")], false)).toEqual({ ...none, shut: ["1", "2"], close: [a] });
  });
  test("what it creates carries the two times only", () => {
    const more = { ...a, what: "Ben" } as Span;
    expect(plan([more], [], []).close).toEqual([a]);
    expect(plan([], [more], []).open).toEqual([a]);
  });
});
