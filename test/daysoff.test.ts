import { describe, expect, test } from "vitest";
import { addDayOff, DAYS_OFF_HEADER, formatDayOff, parseDaysOff, removeDayOff } from "../src/daysoff";

const EM = String.fromCharCode(0x2014);

describe("days off", () => {
  test("formatDayOff writes a whole day or part of one", () => {
    expect(formatDayOff({ date: "2027-01-15", from: "10:00", to: "14:00", what: "doctor" })).toBe("- 2027-01-15 10:00-14:00: doctor");
    expect(formatDayOff({ date: "2027-01-15", from: null, to: null, what: "doctor" })).toBe("- 2027-01-15: doctor");
  });
  test("parseDaysOff reads both kinds, ignores the header, and reports an unreadable line", () => {
    const md = `${DAYS_OFF_HEADER}\n- 2027-01-15 10:00-14:00: doctor\n- 2027-01-16: Lou's birthday\n- next tuesday: dentist\n`;
    const { items, problems } = parseDaysOff(md);
    expect(items).toEqual([
      { date: "2027-01-15", from: "10:00", to: "14:00", what: "doctor" },
      { date: "2027-01-16", from: null, to: null, what: "Lou's birthday" },
    ]);
    expect(problems).toEqual(['Can\'t read this days-off line: "- next tuesday: dentist"']);
  });
  test("a time range that ends before it starts is a problem", () => {
    expect(parseDaysOff("- 2027-01-15 14:00-10:00: x").problems).toHaveLength(1);
  });
  test("the header says the Agent writes the file, with no em dash", () => {
    expect(DAYS_OFF_HEADER.startsWith("# Days off\n")).toBe(true);
    expect(DAYS_OFF_HEADER).toContain("The Agent writes");
    expect(DAYS_OFF_HEADER).not.toContain("Dispatch");
    expect(DAYS_OFF_HEADER).not.toContain(EM);
    expect(DAYS_OFF_HEADER).not.toMatch(/\b(he|his|him)\b/);
    expect(DAYS_OFF_HEADER).toContain("The Agent writes this file when you tell it about a day or a time you are not free; you never edit it.");
  });
  test("a file with the older header still reads, and keeps its header when added to", () => {
    const old = "# Days off\n\nDispatch writes this file when you tell it about a day or a time you are not free; you never edit it.\n\n- 2027-01-20: ski trip\n";
    expect(parseDaysOff(old)).toEqual({ items: [{ date: "2027-01-20", from: null, to: null, what: "ski trip" }], problems: [] });
    const next = addDayOff(old, { date: "2027-01-15", from: null, to: null, what: "doctor" });
    expect(next).toContain("Dispatch writes this file");
    expect(parseDaysOff(next).items.map((d) => d.date)).toEqual(["2027-01-15", "2027-01-20"]);
  });
  test("addDayOff keeps lines sorted by date and time, and keeps unreadable lines", () => {
    let md = `${DAYS_OFF_HEADER}\n- 2027-01-20: ski trip\n- someday: x\n`;
    md = addDayOff(md, { date: "2027-01-15", from: "10:00", to: "14:00", what: "doctor" });
    md = addDayOff(md, { date: "2027-01-15", from: null, to: null, what: "all day" });
    md = addDayOff(md, { date: "2027-02-01", from: "15:00", to: "17:00", what: "school" });
    const lines = md.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toEqual(["- 2027-01-15: all day", "- 2027-01-15 10:00-14:00: doctor", "- 2027-01-20: ski trip", "- 2027-02-01 15:00-17:00: school", "- someday: x"]);
    expect(md.startsWith(DAYS_OFF_HEADER)).toBe(true);
  });
  test("addDayOff on an empty file writes the header first; a bad day off is refused", () => {
    expect(addDayOff("", { date: "2027-01-15", from: null, to: null, what: "x" })).toBe(`${DAYS_OFF_HEADER}\n- 2027-01-15: x\n`);
    expect(() => addDayOff("", { date: "2027-02-30", from: null, to: null, what: "x" })).toThrow("date");
    expect(() => addDayOff("", { date: "2027-02-01", from: "14:00", to: "10:00", what: "x" })).toThrow("time");
    expect(() => addDayOff("", { date: "2027-02-01", from: null, to: null, what: "  " })).toThrow("what");
    expect(() => addDayOff("", { date: "2027-02-01", from: null, to: null, what: "a\nb" })).not.toThrow();
  });
  test("removeDayOff removes the matching line only; nothing matching is refused in plain words", () => {
    const md = addDayOff(addDayOff("", { date: "2027-01-15", from: "10:00", to: "14:00", what: "doctor" }), { date: "2027-01-15", from: null, to: null, what: "all day" });
    const out = removeDayOff(md, "2027-01-15", "10:00");
    expect(parseDaysOff(out).items).toEqual([{ date: "2027-01-15", from: null, to: null, what: "all day" }]);
    expect(parseDaysOff(removeDayOff(md, "2027-01-15", null)).items).toEqual([{ date: "2027-01-15", from: "10:00", to: "14:00", what: "doctor" }]);
    expect(() => removeDayOff(md, "2027-01-16", null)).toThrow("No day off on 2027-01-16");
  });
});
