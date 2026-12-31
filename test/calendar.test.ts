import { describe, expect, test } from "vitest";
import { calendarRange, googleDayUrl, monthBlocks, slotCounts, timelineItems } from "../src/calendar";
import { calendarDays } from "../src/free";
import { pb, TEST_RULES } from "./helpers/rules";

const b = (id: string, slots: unknown[], sample = false) =>
  pb(id, `---\nformat: 2\nclient: "C"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"C","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\n---\n`);
const lesson = (id: string, date: string | null, start: string | null, status = "booked") => ({ id, date, start, status, sport: "ski", guests: ["g1"] });

test("googleDayUrl is Google Calendar's day view of that date", () => {
  expect(googleDayUrl("2027-01-12")).toBe("https://calendar.google.com/calendar/r/day/2027/01/12");
});

describe("calendarRange", () => {
  test("one month back to three months ahead", () => {
    expect(calendarRange("2027-01-18", [])).toEqual({ from: "2026-12-01", to: "2027-04-30" });
  });
  test("widened to take in any month with a lesson; sample and cancelled lessons don't widen it", () => {
    expect(calendarRange("2027-01-18", [b("a-2027-01", [lesson("l1", "2027-07-03", "10:00")])]).to).toBe("2027-07-31");
    expect(calendarRange("2027-01-18", [b("a-2027-01", [lesson("l1", "2026-10-02", "10:00")])]).from).toBe("2026-10-01");
    expect(calendarRange("2027-01-18", [], ["2027-06-03"])).toEqual({ from: "2026-12-01", to: "2027-06-30" });
    expect(calendarRange("2027-01-18", [b("s-2027-01", [lesson("l1", "2027-09-03", "10:00")], true), b("a-2027-01", [lesson("l1", "2027-09-03", "10:00", "cancelled")])])).toEqual({ from: "2026-12-01", to: "2027-04-30" });
  });
});

describe("calendarRange is capped (review I3)", () => {
  test("a mistyped year widens the range by at most a year each way", () => {
    expect(calendarRange("2027-01-18", [b("a-2027-01", [lesson("l1", "2072-01-22", "10:00")])])).toEqual({ from: "2026-12-01", to: "2028-01-31" });
    expect(calendarRange("2027-01-18", [b("a-2027-01", [lesson("l1", "0207-01-22", "10:00")])])).toEqual({ from: "2026-01-01", to: "2027-04-30" });
    expect(calendarRange("2027-01-18", [b("a-2027-01", [lesson("l1", "2027-12-03", "10:00")])]).to).toBe("2027-12-31");
  });
});

describe("monthBlocks", () => {
  test("a range across a year end: titles, Monday-first blanks, day counts", () => {
    const m = monthBlocks("2026-12-01", "2027-03-31");
    expect(m.map((x) => x.title)).toEqual(["December 2026", "January 2027", "February 2027", "March 2027"]);
    expect(m.map((x) => x.month)).toEqual(["2026-12", "2027-01", "2027-02", "2027-03"]);
    expect(m.map((x) => x.blanks)).toEqual([1, 4, 0, 0]);
    expect(m.map((x) => x.days.length)).toEqual([31, 31, 28, 31]);
    expect(m[1].days[21]).toBe("2027-01-22");
  });
});

describe("timelineItems", () => {
  const busy = [b("a-2027-01", [lesson("l1", "2027-01-18", "10:00"), lesson("l2", "2027-01-23", "15:00")])];
  test("runs of empty days fold into one line; today is always its own card", () => {
    const { days } = calendarDays(busy, [], "2027-01-17", "2027-02-02", TEST_RULES);
    const items = timelineItems(days, "2027-01-18");
    expect(items.map((i) => (i.kind === "day" ? i.day.date : i.label))).toEqual([
      "Sun 17 Jan: all free",
      "2027-01-18",
      "Tue 19 to Fri 22 Jan: all free",
      "2027-01-23",
      "Sun 24 Jan to Tue 2 Feb: all free",
    ]);
    expect(items[0]).toMatchObject({ kind: "free-run", past: true });
    expect(items[1]).toMatchObject({ kind: "day", today: true, past: false });
  });
  test("an empty today is still a card; a single free day reads 'Sun 24 Jan: all free'; a day off is a card", () => {
    const { days } = calendarDays([], [{ date: "2027-01-20", from: "10:00", to: "11:00", what: "doctor" }], "2027-01-18", "2027-01-24", TEST_RULES);
    const items = timelineItems(days, "2027-01-18");
    expect(items.map((i) => (i.kind === "day" ? i.day.date : i.label))).toEqual(["2027-01-18", "Tue 19 Jan: all free", "2027-01-20", "Thu 21 to Sun 24 Jan: all free"]);
  });
});

describe("timelineItems keeps the opened day", () => {
  test("a day opened from the Calendar gets its own card even when it is empty", () => {
    const { days } = calendarDays([], [], "2027-01-18", "2027-01-24", TEST_RULES);
    const items = timelineItems(days, "2027-01-18", "2027-01-21");
    expect(items.map((i) => (i.kind === "day" ? i.day.date : i.label))).toEqual(["2027-01-18", "Tue 19 to Wed 20 Jan: all free", "2027-01-21", "Fri 22 to Sun 24 Jan: all free"]);
  });
  test("so does a day he is asked about", () => {
    const { days } = calendarDays([], [], "2027-01-18", "2027-01-24", TEST_RULES);
    const items = timelineItems(days, "2027-01-18", null, new Set(["2027-01-20"]));
    expect(items.map((i) => (i.kind === "day" ? i.day.date : i.label))).toEqual(["2027-01-18", "Tue 19 Jan: all free", "2027-01-20", "Thu 21 to Sun 24 Jan: all free"]);
  });
});

describe("slotCounts", () => {
  const one = (slots: unknown[], off: { date: string; from: null; to: null; what: string }[] = []) => calendarDays([b("a-2027-01", slots)], off, "2027-01-18", "2027-01-18", TEST_RULES).days[0];
  test("the day card's header text", () => {
    expect(slotCounts(one([lesson("l1", "2027-01-18", "10:00"), lesson("l2", "2027-01-18", "12:00", "done")]))).toBe("2 lessons, 1 free");
    expect(slotCounts(one([lesson("l1", "2027-01-18", "10:00", "offered")]))).toBe("1 offered, 2 free");
    expect(slotCounts(one([lesson("l1", "2027-01-18", "10:00", "requested"), lesson("l2", "2027-01-18", "12:00", "requested")]))).toBe("2 requested, 1 free");
    expect(slotCounts(one([lesson("l1", "2027-01-18", "10:00", "paid")]))).toBe("1 lesson, 2 free");
    expect(slotCounts(one([], [{ date: "2027-01-18", from: null, to: null, what: "x" }]))).toBe("day off");
    expect(slotCounts(one([lesson("l1", "2027-01-18", "10:00")]), 1)).toBe("1 lesson, 2 free, 1 to answer");
  });
});
