import { describe, expect, it } from "vitest";
import { parseRules } from "../src/rules";
import { FRIEND_RULES, TEST_RULES } from "./helpers/rules";

const MINE: Record<string, string> = {
  currency: "currency: USD",
  lesson_minutes: "lesson_minutes: 120",
  starts: 'starts: ["10:00", "12:00", "15:00"]',
  prices: `prices:
  - from_lessons: 1
    by_people: [110, 140, 170, 200]
  - from_lessons: 3
    by_people: [100, 130, 160, 190]`,
};

/** A settings.md with these lines replaced; a null one is left out. */
const file = (over: Record<string, string | null> = {}) =>
  `---\nname: Anna\n${Object.values({ ...MINE, ...over }).filter((v) => v !== null).join("\n")}\n---\n\nNotes for people.\n`;

const tiers = (...rows: [string, string][]) => `prices:\n${rows.map(([from, by]) => `  - from_lessons: ${from}\n    by_people: ${by}`).join("\n")}`;

/** The file is refused, with exactly one problem line that names the key. */
function refused(key: string, line: string) {
  const out = parseRules(file({ [key]: line }));
  expect(out.rules, line).toBeNull();
  expect(out.problems, line).toHaveLength(1);
  expect(out.problems[0], line).toContain(key);
}

describe("parseRules", () => {
  it("parses the USD table", () => {
    expect(parseRules(file())).toEqual({ rules: TEST_RULES, problems: [] });
  });

  it("parses the friend's block", () => {
    const md = file({
      currency: "currency: GEL",
      starts: 'starts: ["10:00", "12:30", "14:30"]',
      prices: tiers(["1", "[330, 480, 600, 700]"], ["2", "[300, 450, 550, 650]"]),
    });
    expect(parseRules(md)).toEqual({ rules: FRIEND_RULES, problems: [] });
  });

  it("missing prices, currency, lesson_minutes or starts", () => {
    const lines: Record<string, string> = {
      prices: "prices is missing: add your price table (see template/settings.md).",
      currency: "currency is missing: add your currency, like USD (see template/settings.md).",
      lesson_minutes: "lesson_minutes is missing: add how long a lesson is in minutes, like 120 (see template/settings.md).",
      starts: 'starts is missing: add your start times, like ["10:00", "14:00"] (see template/settings.md).',
    };
    for (const [key, line] of Object.entries(lines)) {
      expect(parseRules(file({ [key]: null }))).toEqual({ rules: null, problems: [line] });
      expect(parseRules(file({ [key]: `${key}:` }))).toEqual({ rules: null, problems: [line] });
    }
  });

  it("bad values: currency", () => {
    for (const v of ["usd", "US", "USDD", "$", "12", "[USD]"]) refused("currency", `currency: ${v}`);
  });

  it("bad values: lesson_minutes", () => {
    for (const v of ["0", "4", "601", '"2h"', '"120"', "90.5"]) refused("lesson_minutes", `lesson_minutes: ${v}`);
    for (const v of ["5", "600"]) expect(parseRules(file({ lesson_minutes: `lesson_minutes: ${v}`, starts: 'starts: ["10:00"]' })).problems).toEqual([]);
  });

  it("bad values: starts", () => {
    for (const v of ['"10:00"', "[]", '["25:00"]', '["9:00"]', "[1000]", '["10:00", "10:00"]', '["10:00", "11:00"]', '["15:00", "10:00", "11:59"]']) {
      refused("starts", `starts: ${v}`);
    }
  });

  it("bad values: prices", () => {
    const ok = "[110, 140]";
    const bad = [
      "prices: 110",
      "prices: []",
      "prices: [110, 140]",
      tiers(["2", ok]),
      tiers(["1", ok], ["1", ok]),
      tiers(["1", ok], ["0", ok]),
      tiers(["1", ok], ["2.5", ok]),
      tiers(["1", ok], ["3", "[100]"]),
      tiers(["1", "[]"]),
      tiers(["1", "110"]),
      tiers(["1", "[-1]"]),
      tiers(["1", "[100001]"]),
      tiers(["1", "[abc]"]),
      tiers(["1", '["110"]']),
      tiers(["1", "[.nan]"]),
      "prices:\n  - by_people: [110]",
      "prices:\n  - from_lessons: 1",
    ];
    for (const v of bad) refused("prices", v);
  });

  it("accepts prices of 0 and 100000, and lessons that only touch", () => {
    const out = parseRules(file({ prices: tiers(["1", "[0, 100000]"]), starts: 'starts: ["10:00", "12:00"]' }));
    expect(out.problems).toEqual([]);
    expect(out.rules?.maxPeople).toBe(2);
  });

  it("lists every problem at once", () => {
    const out = parseRules(file({ currency: null, starts: "starts: 10" }));
    expect(out.rules).toBeNull();
    expect(out.problems).toHaveLength(2);
  });

  it("empty file", () => {
    for (const md of ["", " \n\n"]) expect(parseRules(md)).toEqual({ rules: null, problems: ["settings.md is missing or empty."] });
  });

  it("a file that can't be read", () => {
    for (const md of ["currency: USD\n", "---\nstarts: [\n---\n"]) {
      const out = parseRules(md);
      expect(out.rules).toBeNull();
      expect(out.problems).toHaveLength(1);
      expect(out.problems[0]).toMatch(/^The file can't be read \(.*\)\. Ask Claude to fix it\.$/);
    }
  });

  it("starts come back sorted", () => {
    expect(parseRules(file({ starts: 'starts: ["15:00", "10:00", "12:00"]' })).rules?.starts).toEqual(["10:00", "12:00", "15:00"]);
  });

  it("tiers come back sorted", () => {
    const md = file({ prices: tiers(["3", "[100, 130, 160, 190]"], ["1", "[110, 140, 170, 200]"]) });
    expect(parseRules(md)).toEqual({ rules: TEST_RULES, problems: [] });
  });
});
