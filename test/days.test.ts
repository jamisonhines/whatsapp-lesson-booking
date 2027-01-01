import { describe, expect, test } from "vitest";
import type { Lesson } from "../src/booking";
import { dayHead, daySpan, lessonDays } from "../src/days";
import { timeRange } from "../src/view";

const L = (id: string, date: string | null, start: string | null, over: Partial<Lesson> = {}): Lesson => ({ id, date, start, status: "booked", sport: "ski", guests: ["g1"], ...over });

describe("lessonDays", () => {
  test("groups a booking's four lessons into two days", () => {
    const l1 = L("l1", "2027-01-22", "10:00");
    const l2 = L("l2", "2027-01-22", "12:00");
    const l3 = L("l3", "2027-01-23", "10:00");
    const l4 = L("l4", "2027-01-23", "12:00");
    expect(lessonDays([l3, l1, l4, l2])).toEqual([
      { date: "2027-01-22", items: [l1, l2] },
      { date: "2027-01-23", items: [l3, l4] },
    ]);
  });

  test('undated lessons come last in one "No date yet" group', () => {
    const days = lessonDays([L("l1", null, null), L("l2", "2027-01-22", "10:00"), L("l3", null, "10:00")]);
    expect(days.map((d) => d.date)).toEqual(["2027-01-22", null]);
    expect(days[1].items.map((l) => l.id)).toEqual(["l3", "l1"]);
  });

  test("cancelled lessons stay in their day", () => {
    const l1 = L("l1", "2027-01-22", "10:00", { status: "cancelled" });
    const l2 = L("l2", "2027-01-22", "12:00");
    expect(lessonDays([l2, l1])).toEqual([{ date: "2027-01-22", items: [l1, l2] }]);
  });

  test("an odd stored date is its own group, shown as written", () => {
    const days = lessonDays([L("l1", "22/01", null), L("l2", "2027-01-22", "10:00")]);
    expect(days.map((d) => d.date)).toEqual(["2027-01-22", "22/01"]);
    expect(dayHead("22/01")).toBe("22/01");
    expect(dayHead("2027-13-01")).toBe("2027-13-01");
    expect(dayHead("2027-02-30")).toBe("2027-02-30");
    expect(dayHead("2027-01-22")).toBe("Fri 22 Jan");
    expect(dayHead(null)).toBe("No date yet");
  });

  test("the key function form groups pairs", () => {
    const a = { s: L("l1", "2027-01-23", "10:00"), m: 1 };
    const b = { s: L("l2", "2027-01-22", "10:00"), m: 2 };
    expect(lessonDays([a, b], (x) => x.s)).toEqual([
      { date: "2027-01-22", items: [b] },
      { date: "2027-01-23", items: [a] },
    ]);
  });
});

describe("daySpan", () => {
  const at = (start: string | null, minutes?: number) => ({ start, ...(minutes === undefined ? {} : { minutes }) });
  test("runs from the first start to the end of the last lesson", () => {
    expect(daySpan([at("10:00"), at("12:00")], 120)).toBe("10:00 to 14:00");
    expect(daySpan([at("12:00"), at(null), at("10:00")], 120)).toBe("10:00 to 14:00");
    expect(daySpan([at("10:00")], 120)).toBe(timeRange("10:00", 120));
  });

  test("a lesson's own length counts, also when an earlier one ends last", () => {
    expect(daySpan([at("10:30", 150)], 120)).toBe("10:30 to 13:00");
    expect(daySpan([at("10:00", 300), at("12:00")], 120)).toBe("10:00 to 15:00");
    expect(daySpan([at("15:00"), at("23:00", 90)], 120)).toBe("15:00 to 00:30");
  });

  test("is null when no start is set", () => {
    expect(daySpan([at(null)], 120)).toBeNull();
    expect(daySpan([], 120)).toBeNull();
  });
});
