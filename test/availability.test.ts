// What a tap on a day's or a time's toggle means (src/availability.ts).
import { describe, expect, test } from "vitest";
import { asSpans, blockWords, changeDays, closing, cutEvent, keptReason, type Block, type DayChange } from "../src/availability";
import { pb, TEST_RULES } from "./helpers/rules";

const TZ = "Asia/Dubai";
const booking = (...slots: [string, string, string?][]) =>
  pb("tomas-2027-01", `---\nformat: 2\nclient: "Tomas"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Tomas","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots.map(([date, start, status = "booked"], i) => ({ id: `l${i + 1}`, date, start, status, sport: "ski", guests: ["g1"] })))}\nsample: false\n---\n`);
const ctx = (...slots: [string, string, string?][]) => ({ rows: slots.length === 0 ? [] : [booking(...slots)], rules: TEST_RULES, today: "2027-01-18" });
const day = (date: string, open: boolean, start: string | null = null): DayChange => ({ from: date, to: date, start, open });
const whole = (date: string, what = "Busy"): Block => ({ date, from: null, to: null, what });
const part = (date: string, from: string, to: string, what = "Busy"): Block => ({ date, from, to, what });

describe("closing", () => {
  test("a time: one lesson long", () => expect(closing(day("2027-01-20", false, "12:00"), [], ctx())).toEqual([part("2027-01-20", "12:00", "14:00")]));
  test("no longer than up to the next start", () => {
    const rules = { ...TEST_RULES, starts: ["10:00", "11:00"] };
    expect(closing(day("2027-01-20", false, "10:00"), [], { ...ctx(), rules })).toEqual([part("2027-01-20", "10:00", "11:00")]);
  });
  test("an empty day: the whole day; off already: nothing", () => {
    expect(closing(day("2027-01-20", false), [], ctx())).toEqual([whole("2027-01-20")]);
    expect(closing(day("2027-01-20", false), [whole("2027-01-20", "Trip")], ctx())).toEqual([]);
  });
  test.each(["requested", "offered", "booked"])("a day with a lesson (%s): only its free times", (status) => {
    expect(closing(day("2027-01-20", false), [], ctx(["2027-01-20", "10:00", status]))).toEqual([part("2027-01-20", "12:00", "14:00"), part("2027-01-20", "15:00", "17:00")]);
    expect(closing(day("2027-01-20", false, "10:00"), [], ctx(["2027-01-20", "10:00", status]))).toEqual([]);
  });
  test("days that are over stay out, and his reason is kept", () => {
    expect(closing({ from: "2027-01-16", to: "2027-01-19", start: null, open: false, what: " Family\n trip " }, [], ctx())).toEqual([whole("2027-01-18", "Family trip"), whole("2027-01-19", "Family trip")]);
  });
  test("a day blocked only by the one-of-two-days rule is still closed", () => {
    expect(closing(day("2027-01-22", false), [{ ...whole("2027-01-22"), kind: "rule" }], ctx())).toHaveLength(1);
  });
});

test("asSpans: days in a row are one event, a time keeps his clock", () => {
  expect(asSpans([whole("2027-01-19"), whole("2027-01-20"), part("2027-01-21", "12:00", "14:00"), whole("2027-01-22")], TZ).map((s) => s.span)).toEqual([
    { allDay: true, start: "2027-01-19", end: "2027-01-21" },
    { allDay: false, startUtc: "2027-01-21T08:00:00Z", endUtc: "2027-01-21T10:00:00Z", timeZone: TZ },
    { allDay: true, start: "2027-01-22", end: "2027-01-23" },
  ]);
});

describe("opening", () => {
  test("a whole day's time: the other times stay closed, with the reason", () => {
    expect(changeDays(day("2027-01-20", true, "12:00"), [whole("2027-01-20", "Trip"), whole("2027-01-21", "Trip")], ctx())).toEqual([part("2027-01-20", "10:00", "12:00", "Trip"), part("2027-01-20", "15:00", "17:00", "Trip"), whole("2027-01-21", "Trip")]);
  });
  test("a time out of a longer block; a whole day drops all its blocks, never a locked one", () => {
    const off = [part("2027-01-20", "09:00", "18:00", "Doctor")];
    expect(changeDays(day("2027-01-20", true, "12:00"), off, ctx())).toEqual([part("2027-01-20", "09:00", "12:00", "Doctor"), part("2027-01-20", "14:00", "18:00", "Doctor")]);
    const fixed: Block = { ...whole("2027-01-20"), kind: "busy", title: "Dentist" };
    expect(changeDays(day("2027-01-20", true), [...off, fixed], ctx())).toEqual([fixed]);
  });
  test("closed then opened leaves nothing behind, time by time too", () => {
    let off: Block[] = changeDays(day("2027-01-20", false), [], ctx());
    for (const s of TEST_RULES.starts) off = changeDays(day("2027-01-20", true, s), off, ctx());
    expect(off).toEqual([]);
  });
});

describe("cutEvent", () => {
  const trip = { allDay: true, start: "2027-01-16", end: "2027-01-24" };
  const cut = (e: typeof trip, c: DayChange) => cutEvent(e, c, ctx(), TZ);
  const dinner = { allDay: false, start: "2027-01-20T15:00:00Z", end: "2027-01-20T17:00:00Z" };
  const doctor = { allDay: false, start: "2027-01-20T06:00:00Z", end: "2027-01-20T08:00:00Z" };
  test("opening a day leaves what takes none of his free lesson times: an evening, or a time behind a lesson", () => {
    expect(cut(dinner, day("2027-01-20", true))).toBeNull();
    expect(cut(doctor, day("2027-01-20", true))).toEqual([]);
    expect(cutEvent(doctor, day("2027-01-20", true), ctx(["2027-01-20", "10:00"]), TZ)).toBeNull();
    const evening = part("2027-01-20", "19:00", "21:00", "Dinner");
    expect(changeDays(day("2027-01-20", true), [whole("2027-01-20", "Trip"), evening, part("2027-01-20", "10:00", "12:00")], ctx())).toEqual([evening]);
  });
  test("a day out of a trip splits it; the last one shortens it; the only one leaves nothing", () => {
    expect(cut(trip, day("2027-01-20", true))).toEqual([{ allDay: true, start: "2027-01-16", end: "2027-01-20" }, { allDay: true, start: "2027-01-21", end: "2027-01-24" }]);
    expect(cut(trip, day("2027-01-23", true))).toEqual([{ allDay: true, start: "2027-01-16", end: "2027-01-23" }]);
    expect(cut({ allDay: true, start: "2027-01-20", end: "2027-01-21" }, day("2027-01-20", true))).toEqual([]);
  });
  test("days that are over stay blocked; an event on other days is left alone", () => {
    expect(cut(trip, { from: "2027-01-16", to: "2027-01-31", start: null, open: true })).toEqual([{ allDay: true, start: "2027-01-16", end: "2027-01-18" }]);
    expect(cut(trip, day("2027-01-24", true))).toBeNull();
  });
  test("one time out of a trip: the days around it, and the day's other times", () => {
    expect(cut(trip, day("2027-01-20", true, "12:00"))).toEqual([
      { allDay: true, start: "2027-01-16", end: "2027-01-20" },
      { allDay: true, start: "2027-01-21", end: "2027-01-24" },
      { allDay: false, startUtc: "2027-01-20T06:00:00Z", endUtc: "2027-01-20T08:00:00Z", timeZone: TZ },
      { allDay: false, startUtc: "2027-01-20T11:00:00Z", endUtc: "2027-01-20T13:00:00Z", timeZone: TZ },
    ]);
  });
  test("a timed event over midnight keeps its part on the other day", () => {
    const night = { allDay: false, start: "2027-01-20T16:00:00Z", end: "2027-01-21T07:00:00Z" };
    expect(cut(night, day("2027-01-21", true))).toEqual([{ allDay: false, startUtc: "2027-01-20T16:00:00Z", endUtc: "2027-01-20T20:00:00Z", timeZone: TZ }]);
    expect(cut(night, day("2027-01-21", true, "12:00"))).toBeNull();
  });
});

test("the small line: the reason, none for a tapped block, and where a fixed one is from", () => {
  const b = (o: Partial<Block>): Block[] => [{ ...whole("2027-01-20", "Blocked: Family"), kind: "blocked", title: "Family", ...o }];
  expect(blockWords(b({}), true)).toBe("Family");
  expect(blockWords(b({ title: "Busy" }), true)).toBeNull();
  expect(blockWords(b({ kind: "busy", title: "Dentist" }), true)).toBe("In another calendar: Dentist. Change it there.");
  expect(blockWords(b({ kind: "busy", title: "Dentist" }), false)).toBe("Dentist");
  expect(blockWords(b({ kind: "rule", what: "Blocked: one of Mon/Fri", title: undefined }), true)).toBe("Only one of Mon/Fri in a week. Change it in Settings.");
  expect(blockWords(b({ fixed: "guests" }), true)).toBe("Family. It has guests: change it in Google Calendar.");
  expect(keptReason([...b({}), ...b({ kind: "busy", title: "Dentist" })])).toBe("Family");
});
