import { describe, expect, test } from "vitest";
import { parseRules } from "../src/rules";
import { parseAutoDrafts, parseOneDayPerWeek, parseSettings } from "../src/settings";
import { CANT_EDIT, CHANGED_BY_HAND, editSettings, NOTED_TRIP_SIZE, settingsHash, type SettingsChange } from "../src/settings-edit";

/** Shaped like a real settings.md: a note above every key, nested notes, an unknown block, a body with a heading. */
const FILE = `---
# The Lessons page reads this block between the two --- lines.
# A line starting with # is a note.

# name, place: whose lessons these are.
name: Ann
place: Snowpeak

# time_zone: the time every lesson is in.
time_zone: Europe/Zurich

# Prices, length and starts (from_lessons: 3 is for a longer trip).
currency: USD
lesson_minutes: 120
starts: ["10:00", "12:00", "15:00"]
prices:
  - from_lessons: 1
    by_people: [110, 140, 170, 200]
  - from_lessons: 3
    by_people: [100, 130, 160, 190]

calendar:
  # gws syncs lessons to Google Calendar.
  connector: gws
  account: /home/ann/.config/gws
  # The one calendar lessons are written into.
  lessons_calendar: Snow Lessons
  # Every event here blocks that day.
  days_off_calendars: [No lessons]
  busy_calendars: []
  color_id: null

# How long an invite can wait for a Yes.
confirm_hours: 24

# one_day_per_week: two days of which I work only one.
one_day_per_week:
  days: [mon, fri]
  prefer: mon

# auto_drafts: replies written for me, never sent.
auto_drafts:
  # on: true turns auto drafts on.
  on: true
  # quiet_minutes: how long a client must be quiet.
  quiet_minutes: 2
  # files: a path under this folder.
  files:
    teaching: ai/teaching.md
    learned: ai/learned.md
  # study_skip: names the study never reads.
  study_skip: []

# health_check: once a day, a test run.
health_check:
  on: true
  booking: your-test-booking
  number:  "+44  7700 900123"   # my second phone
  macs: [air, pro]

# repair: a block this version knows nothing about.
repair:
  on: true # until spring
  odd:   {a: 1,  b: "#2"}
---

# My rules

- starts: ["10:00", "12:00", "15:00"] is what I tell people.
- **My week:** only one of Friday or Monday.
`;

/** `text` with `old` (which must be there exactly once) as `next`. */
function swap(text: string, old: string, next: string): string {
  expect(text.split(old)).toHaveLength(2);
  return text.replace(old, () => next);
}
const crlf = (text: string) => text.replace(/\n/g, "\r\n");
/** The edit gives `want`, the CRLF copy gives its CRLF copy, and the same change again gives the same text. */
function edits(from: string, change: SettingsChange, want: string) {
  expect(editSettings(from, change)).toBe(want);
  expect(editSettings(crlf(from), change)).toBe(crlf(want));
  expect(editSettings(want, change)).toBe(want);
}

const ONE = { fromLessons: 1, byPeople: [110, 140, 170, 200] };
const THREE = { fromLessons: 3, byPeople: [100, 130, 160, 190] };
const FIVE = { fromLessons: 5, byPeople: [90, 120, 150, 180] };
const PRICES = FILE.slice(FILE.indexOf("  - from_lessons: 1"), FILE.indexOf("\ncalendar:"));
const WEEK = "one_day_per_week:\n  days: [mon, fri]\n  prefer: mon\n";
const DRAFTS = FILE.slice(FILE.indexOf("auto_drafts:\n"), FILE.indexOf("\n# health_check:"));

test("the sample has no problem to start with", () => {
  expect(parseSettings(FILE, "UTC").problems).toEqual([]);
  expect(parseRules(FILE).problems).toEqual([]);
  expect(parseOneDayPerWeek(FILE).problems).toEqual([]);
  expect(parseAutoDrafts(FILE).problems).toEqual([]);
});

describe("prices", () => {
  test("one cell: only that list changes", () => {
    edits(FILE, { kind: "prices", tiers: [{ fromLessons: 1, byPeople: [120, 140, 170, 200] }, THREE] },
      swap(FILE, "by_people: [110, 140, 170, 200]", "by_people: [120, 140, 170, 200]"));
  });
  test("several cells and a from_lessons at once", () => {
    edits(FILE, { kind: "prices", tiers: [{ fromLessons: 1, byPeople: [1, 2.5, 3, 4] }, { fromLessons: 10, byPeople: [1, 2, 3, 0] }] },
      swap(FILE, PRICES, "  - from_lessons: 1\n    by_people: [1, 2.5, 3, 4]\n  - from_lessons: 10\n    by_people: [1, 2, 3, 0]\n"));
  });
  test("a third row, given unsorted, is written sorted", () => {
    edits(FILE, { kind: "prices", tiers: [FIVE, THREE, ONE] }, swap(FILE, PRICES, `${PRICES}  - from_lessons: 5\n    by_people: [90, 120, 150, 180]\n`));
  });
  test("a row taken away", () => {
    edits(FILE, { kind: "prices", tiers: [ONE] }, swap(FILE, "  - from_lessons: 3\n    by_people: [100, 130, 160, 190]\n", ""));
  });
  test("one more person on every row", () => {
    edits(FILE, { kind: "prices", tiers: [{ ...ONE, byPeople: [...ONE.byPeople, 230] }, { ...THREE, byPeople: [...THREE.byPeople, 220] }] },
      swap(swap(FILE, "170, 200]", "170, 200, 230]"), "160, 190]", "160, 190, 220]"));
  });
  test("rows unsorted in the file: the right one changes, and the same prices change nothing", () => {
    const file = swap(FILE, PRICES, "  - from_lessons: 3\n    by_people: [100, 130, 160, 190]\n  - from_lessons: 1\n    by_people: [110, 140, 170, 200]\n");
    expect(editSettings(file, { kind: "prices", tiers: [ONE, THREE] })).toBe(file);
    edits(file, { kind: "prices", tiers: [{ ...ONE, byPeople: [115, 140, 170, 200] }, THREE] }, swap(file, "[110,", "[115,"));
  });
  test("a list that is not indented keeps its shape", () => {
    const flat = PRICES.replace(/^  /gm, "");
    edits(swap(FILE, PRICES, flat), { kind: "prices", tiers: [ONE, THREE, FIVE] }, swap(FILE, PRICES, `${flat}- from_lessons: 5\n  by_people: [90, 120, 150, 180]\n`));
  });
  test("a note inside the list: a cell can change, the number of rows can't", () => {
    const file = swap(FILE, "  - from_lessons: 3\n", "  # a longer trip\n  - from_lessons: 3 # or more\n");
    edits(file, { kind: "prices", tiers: [ONE, { ...THREE, byPeople: [95, 130, 160, 190] }] }, swap(file, "[100,", "[95,"));
    expect(() => editSettings(file, { kind: "prices", tiers: [ONE, THREE, FIVE] })).toThrow(NOTED_TRIP_SIZE);
  });
  test("a note of the last row's own: no row can be added or taken away", () => {
    const file = swap(FILE, "by_people: [100, 130, 160, 190]\n", "by_people: [100, 130, 160, 190]\n    # best price, long trips\n");
    for (const tiers of [[ONE, THREE, FIVE], [ONE]]) {
      expect(() => editSettings(file, { kind: "prices", tiers })).toThrow(NOTED_TRIP_SIZE);
      expect(() => editSettings(crlf(file), { kind: "prices", tiers })).toThrow(NOTED_TRIP_SIZE);
    }
    const list = swap(FILE, "prices:\n", "prices: # per lesson\n");
    edits(list, { kind: "prices", tiers: [ONE] }, swap(list, "  - from_lessons: 3\n    by_people: [100, 130, 160, 190]\n", ""));
  });
  test("a row with a key of its own is never lost", () => {
    const file = swap(FILE, "  - from_lessons: 3\n", "  - from_lessons: 3\n    label: long trip\n");
    edits(file, { kind: "prices", tiers: [ONE, { ...THREE, byPeople: [95, 130, 160, 190] }] }, swap(file, "[100,", "[95,"));
    expect(() => editSettings(file, { kind: "prices", tiers: [ONE] })).toThrow(NOTED_TRIP_SIZE);
  });
  describe("a row's from_lessons moves", () => {
    const NOTED = "  - from_lessons: 3\n    by_people: [100, 130, 160, 190]\n";
    const FIVES = "  - from_lessons: 5\n    by_people: [90, 120, 150, 180]\n";
    const three = (row: string) => swap(FILE, NOTED, row + FIVES);
    const moved: SettingsChange = { kind: "prices", tiers: [ONE, FIVE, { ...FIVE, fromLessons: 7 }] };
    const lastMoved: SettingsChange = { kind: "prices", tiers: [ONE, THREE, { ...FIVE, fromLessons: 7 }] };
    test.each([
      ["above it", `  # a longer trip\n${NOTED}`],
      ["beside it", NOTED.replace("3\n", "3 # or more\n")],
      ["beside its prices", NOTED.replace("]\n", "] # cheaper\n")],
      ["under it, indented as its own", `${NOTED}    # cheaper\n`],
      ["as a key of its own", `${NOTED}    label: long trip\n`],
    ])("a note %s: refused when that row moves, fine when another does", (_, row) => {
      const file = three(row);
      expect(() => editSettings(file, moved)).toThrow(NOTED_TRIP_SIZE);
      expect(() => editSettings(crlf(file), moved)).toThrow(NOTED_TRIP_SIZE);
      edits(file, lastMoved, swap(file, "from_lessons: 5", "from_lessons: 7"));
    });
    test("a note under the last row counts as its own only when indented so", () => {
      const own = three(NOTED).replace(FIVES, `${FIVES}    # the best price\n`);
      expect(() => editSettings(own, lastMoved)).toThrow(NOTED_TRIP_SIZE);
      const list = three(NOTED).replace(FIVES, `${FIVES}  # that is all\n`);
      edits(list, lastMoved, swap(list, "from_lessons: 5", "from_lessons: 7"));
    });
    test("a note on the list's own line, or none: fine", () => {
      const file = swap(three(NOTED), "prices:\n", "prices: # per lesson\n");
      edits(file, moved, swap(file, NOTED + FIVES, "  - from_lessons: 5\n    by_people: [90, 120, 150, 180]\n  - from_lessons: 7\n    by_people: [90, 120, 150, 180]\n"));
    });
    test("rows on one line each, a note after the comma", () => {
      const file = swap(FILE, `prices:\n${PRICES}`, "prices: [\n  {from_lessons: 1, by_people: [110]},\n  {from_lessons: 3, by_people: [100]}, # long\n  {from_lessons: 5, by_people: [90]}\n  ]\n");
      const tiers = (a: number, b: number): SettingsChange => ({ kind: "prices", tiers: [{ fromLessons: 1, byPeople: [110] }, { fromLessons: a, byPeople: [100] }, { fromLessons: b, byPeople: [90] }] });
      expect(() => editSettings(file, tiers(4, 5))).toThrow(NOTED_TRIP_SIZE);
      edits(file, tiers(3, 6), swap(file, "from_lessons: 5", "from_lessons: 6"));
      const beside = swap(file, "prices: [\n  {from_lessons: 1, by_people: [110]},\n  {from_lessons: 3, by_people: [100]}, # long\n", "prices: [{from_lessons: 1, by_people: [110]}, {from_lessons: 3, by_people: [100]}, # long\n");
      expect(() => editSettings(beside, tiers(4, 5))).toThrow(NOTED_TRIP_SIZE);
      const whole = swap(FILE, `prices:\n${PRICES}`, "prices: [{from_lessons: 1, by_people: [110]}, {from_lessons: 3, by_people: [100]}, {from_lessons: 5, by_people: [90]}] # per lesson\n");
      edits(whole, tiers(4, 5), swap(whole, "{from_lessons: 3", "{from_lessons: 4"));
    });
  });
  test("the currency goes with the prices in one write, or alone past a noted row", () => {
    edits(FILE, { kind: "prices", tiers: [{ ...ONE, byPeople: [300, 400, 500, 600] }, THREE], currency: "GEL" }, swap(swap(FILE, "currency: USD", "currency: GEL"), "[110, 140, 170, 200]", "[300, 400, 500, 600]"));
    const noted = swap(FILE, "  - from_lessons: 3\n", "  # a longer trip\n  - from_lessons: 3\n");
    edits(noted, { kind: "prices", tiers: [ONE, THREE], currency: "GEL" }, swap(noted, "currency: USD", "currency: GEL"));
    edits(FILE, { kind: "prices", tiers: [ONE, THREE], currency: "USD" }, FILE);
    expect(() => editSettings(FILE, { kind: "prices", tiers: [ONE, THREE], currency: "gel" })).toThrow("currency must be 3 capital letters, like USD.");
    // Words an older YAML reads as true or false.
    edits(FILE, { kind: "prices", tiers: [ONE, THREE], currency: "YES" }, swap(FILE, "currency: USD", 'currency: "YES"'));
  });
  test("bad prices get the reader's own words", () => {
    expect(() => editSettings(FILE, { kind: "prices", tiers: [THREE] })).toThrow("prices must have a row with from_lessons: 1.");
    expect(() => editSettings(FILE, { kind: "prices", tiers: [] })).toThrow("prices must be a list, each with from_lessons and by_people (see template/settings.md).");
    expect(() => editSettings(FILE, { kind: "prices", tiers: [ONE, { fromLessons: 3, byPeople: [1] }] })).toThrow("prices: every by_people list must be the same length.");
  });
  test("an anchor, an alias or a tag: refused", () => {
    const change: SettingsChange = { kind: "prices", tiers: [{ ...ONE, byPeople: [1, 2, 3, 4] }, THREE] };
    expect(() => editSettings(swap(FILE, "prices:\n", "prices: &p\n"), change)).toThrow(CANT_EDIT);
    expect(() => editSettings(swap(FILE, "by_people: [110,", "by_people: &p [110,"), change)).toThrow(CANT_EDIT);
    expect(() => editSettings(swap(FILE, "by_people: [110,", "by_people: !!seq [110,"), change)).toThrow(CANT_EDIT);
    expect(() => editSettings(swap(swap(FILE, "by_people: [110, 140, 170, 200]", "by_people: *p"), "name: Ann", "name: Ann\nold: &p [9, 9, 9, 9]"), change)).toThrow(CANT_EDIT);
  });
});

describe("starts", () => {
  test("one time changes", () => {
    edits(FILE, { kind: "starts", starts: ["09:00", "12:00", "15:00"] }, FILE.replace('starts: ["10:00", "12:00", "15:00"]\nprices', 'starts: ["09:00", "12:00", "15:00"]\nprices'));
  });
  test("length and starts are checked together, in either direction", () => {
    const starts = ["10:00", "11:00", "12:00"];
    const file = swap(swap(FILE, "lesson_minutes: 120", "lesson_minutes: 60"), '"15:00"]\nprices', '"12:00"]\nprices').replace('starts: ["10:00", "12:00", "12:00"]', 'starts: ["10:00", "11:00", "12:00"]');
    edits(FILE, { kind: "starts", starts, lessonMinutes: 60 }, file);
    edits(file, { kind: "starts", starts: ["10:00", "12:00", "15:00"], lessonMinutes: 120 }, FILE);
    edits(FILE, { kind: "starts", starts: ["10:00", "12:00", "15:00"], lessonMinutes: 90 }, swap(FILE, "lesson_minutes: 120", "lesson_minutes: 90"));
    expect(() => editSettings(FILE, { kind: "starts", starts: ["10:00", "12:00", "15:00"], lessonMinutes: 150 })).toThrow("starts 10:00 and 12:00 overlap: put them at least 150 minutes apart.");
    expect(() => editSettings(FILE, { kind: "starts", starts: ["10:00"], lessonMinutes: 7.5 })).toThrow("lesson_minutes must be");
  });
  test("times that overlap: the reader's own words", () => {
    expect(() => editSettings(FILE, { kind: "starts", starts: ["10:00", "11:00"] })).toThrow("starts 10:00 and 11:00 overlap: put them at least 120 minutes apart.");
  });
  test("a problem that was there before does not stop it", () => {
    const file = swap(FILE, "currency: USD", "currency: usd");
    expect(editSettings(file, { kind: "starts", starts: ["09:00"] })).toBe(file.replace('starts: ["10:00", "12:00", "15:00"]\nprices', 'starts: ["09:00"]\nprices'));
  });
});

describe("calendars", () => {
  test.each(["No", "2027", "Lessons: Zermatt", "#1", "it's", ` "quoted" `.trim(), "a, b", "[x]", "null", "yes", "1e3", "0o7", "- a", "a #b", "Anna's {ski}", "$& $1"])("lessons go into %s: read back the same", (value) => {
    const out = editSettings(FILE, { kind: "lessons_calendar", value });
    expect(parseSettings(out, "UTC").settings.calendar.calendarId).toBe(value);
    const days = editSettings(FILE, { kind: "days_off_calendars", values: [value, "No lessons"] });
    expect(parseSettings(days, "UTC").settings.calendar.blockedCalendars).toEqual([value, "No lessons"]);
  });
  test("a plain name is written plain, a word YAML may read as something else in quotes", () => {
    edits(FILE, { kind: "lessons_calendar", value: "Ski School" }, swap(FILE, "lessons_calendar: Snow Lessons", "lessons_calendar: Ski School"));
    edits(FILE, { kind: "lessons_calendar", value: "No" }, swap(FILE, "lessons_calendar: Snow Lessons", 'lessons_calendar: "No"'));
  });
  test("a long name stays on one line", () => {
    const value = "Lessons: ".concat("a long name ".repeat(20)).trim();
    edits(FILE, { kind: "lessons_calendar", value }, swap(FILE, "lessons_calendar: Snow Lessons", `lessons_calendar: "${value}"`));
  });
  test("an empty name: the reader's own words", () => {
    expect(() => editSettings(FILE, { kind: "lessons_calendar", value: " " })).toThrow("lessons_calendar must be the calendar's name or id, as words.");
  });
  test("days off to none, and to two", () => {
    edits(FILE, { kind: "days_off_calendars", values: [] }, swap(FILE, "[No lessons]", "[]"));
    edits(FILE, { kind: "days_off_calendars", values: ["No lessons", "Family: trips"] }, swap(FILE, "[No lessons]", '[No lessons, "Family: trips"]'));
  });
  test("a list written one per line becomes one line; a note inside it refuses", () => {
    const file = swap(FILE, "days_off_calendars: [No lessons]", "days_off_calendars:\n    - No lessons\n    - Family");
    edits(file, { kind: "days_off_calendars", values: ["Family"] }, swap(FILE, "[No lessons]", "[Family]"));
    expect(() => editSettings(swap(file, "- Family", "- Family # mine"), { kind: "days_off_calendars", values: ["Family"] })).toThrow(CANT_EDIT);
    const noted = swap(file, "days_off_calendars:\n", "days_off_calendars: # mine\n");
    edits(noted, { kind: "days_off_calendars", values: ["Family"] }, swap(noted, "    - No lessons\n    - Family\n", "    [Family]\n"));
  });
  test("the older keys are the ones written", () => {
    const file = swap(swap(FILE, "lessons_calendar:", "calendar_id:"), "days_off_calendars:", "blocked_calendars:");
    edits(file, { kind: "lessons_calendar", value: "Ski" }, swap(file, "Snow Lessons", "Ski"));
    edits(file, { kind: "days_off_calendars", values: ["Away"] }, swap(file, "[No lessons]", "[Away]"));
  });
  test("a key that is missing goes at the end of calendar; one left empty is filled", () => {
    const file = swap(FILE, "  days_off_calendars: [No lessons]\n", "");
    edits(file, { kind: "days_off_calendars", values: ["Away"] }, swap(file, "  color_id: null\n", "  color_id: null\n  days_off_calendars: [Away]\n"));
    expect(editSettings(file, { kind: "days_off_calendars", values: [] })).toBe(file);
    const empty = swap(FILE, "lessons_calendar: Snow Lessons", "lessons_calendar: # which one?");
    edits(empty, { kind: "lessons_calendar", value: "Ski" }, swap(empty, "lessons_calendar:", "lessons_calendar: Ski"));
  });
  test("no calendar section: refused", () => {
    const file = FILE.slice(0, FILE.indexOf("calendar:\n")) + FILE.slice(FILE.indexOf("# How long an invite"));
    expect(() => editSettings(file, { kind: "lessons_calendar", value: "Ski" })).toThrow(CANT_EDIT);
  });
});

describe("one day a week", () => {
  test("changed", () => {
    edits(FILE, { kind: "one_day", rule: { days: ["tue", "fri"], prefer: "fri" } }, swap(FILE, WEEK, "one_day_per_week:\n  days: [tue, fri]\n  prefer: fri\n"));
    edits(FILE, { kind: "one_day", rule: { days: ["mon", "fri"], prefer: null } }, swap(FILE, "prefer: mon", "prefer: null"));
  });
  test("prefer missing: added to the block", () => {
    const file = swap(FILE, "  prefer: mon\n", "");
    expect(editSettings(file, { kind: "one_day", rule: { days: ["mon", "fri"], prefer: null } })).toBe(file);
    edits(file, { kind: "one_day", rule: { days: ["mon", "fri"], prefer: "mon" } }, FILE);
  });
  test("taken away: its note stays", () => {
    edits(FILE, { kind: "one_day", rule: null }, swap(FILE, WEEK, ""));
    const oneLine = swap(FILE, WEEK, "one_day_per_week: {days: [mon, fri]}\n");
    edits(oneLine, { kind: "one_day", rule: null }, swap(FILE, WEEK, ""));
  });
  test("a note inside it: not taken away", () => {
    expect(() => editSettings(swap(FILE, "prefer: mon", "prefer: mon # best"), { kind: "one_day", rule: null })).toThrow(CANT_EDIT);
  });
  test("no block yet: added at the end of the top part", () => {
    const file = swap(FILE, WEEK, "");
    const end = '  odd:   {a: 1,  b: "#2"}\n';
    edits(file, { kind: "one_day", rule: { days: ["mon", "fri"], prefer: "mon" } }, swap(file, end, `${end}\n${WEEK}`));
    edits(file, { kind: "one_day", rule: { days: ["mon", "fri"], prefer: null } }, swap(file, end, `${end}\none_day_per_week:\n  days: [mon, fri]\n`));
  });
  test("a bad rule: the reader's own words", () => {
    expect(() => editSettings(FILE, { kind: "one_day", rule: { days: ["mon", "fri"], prefer: "tue" } })).toThrow("one_day_per_week prefer must be one of its two days.");
  });
});

describe("drafts", () => {
  const drafts = (over: Partial<{ on: boolean; quietMinutes: number; confirmHours: number }>): SettingsChange => ({ kind: "drafts", on: true, quietMinutes: 2, confirmHours: 24, ...over });
  const off = (text: string) => swap(text, "  # on: true turns auto drafts on.\n  on: true\n", "  # on: true turns auto drafts on.\n  on: false\n");
  test("each alone, then all three", () => {
    edits(FILE, drafts({ on: false }), off(FILE));
    edits(FILE, drafts({ quietMinutes: 5 }), swap(FILE, "quiet_minutes: 2", "quiet_minutes: 5"));
    edits(FILE, drafts({ confirmHours: 48 }), swap(FILE, "confirm_hours: 24", "confirm_hours: 48"));
    edits(FILE, drafts({ on: false, quietMinutes: 5, confirmHours: 48 }), off(swap(swap(FILE, "quiet_minutes: 2", "quiet_minutes: 5"), "confirm_hours: 24", "confirm_hours: 48")));
  });
  test("missing ones: added where they belong, and left out when they are the default", () => {
    const file = swap(swap(swap(FILE, "  on: true\n  # quiet", "  # quiet"), "  quiet_minutes: 2\n", ""), "confirm_hours: 24\n", "");
    expect(editSettings(file, drafts({ on: false }))).toBe(file);
    const skip = "  study_skip: []\n";
    const end = '  odd:   {a: 1,  b: "#2"}\n';
    edits(file, drafts({ quietMinutes: 5, confirmHours: 48 }), swap(swap(file, skip, `${skip}  on: true\n  quiet_minutes: 5\n`), end, `${end}\nconfirm_hours: 48\n`));
  });
  test("auto_drafts last in the file, everything missing", () => {
    edits("---\nauto_drafts:\n  study_skip: []\n---\n", drafts({ confirmHours: 48 }), "---\nauto_drafts:\n  study_skip: []\n  on: true\n\nconfirm_hours: 48\n---\n");
  });
  test("no block: on and quiet minutes can't change, confirm hours can", () => {
    const file = swap(FILE, DRAFTS, "");
    expect(() => editSettings(file, drafts({ on: true }))).toThrow(CANT_EDIT);
    expect(() => editSettings(file, drafts({ on: false, quietMinutes: 5 }))).toThrow(CANT_EDIT);
    edits(file, drafts({ on: false, confirmHours: 48 }), swap(file, "confirm_hours: 24", "confirm_hours: 48"));
  });
  test("bad numbers: the reader's own words", () => {
    expect(() => editSettings(FILE, drafts({ quietMinutes: 0 }))).toThrow("auto_drafts quiet_minutes must be a whole number from 1 to 60.");
    expect(() => editSettings(FILE, drafts({ confirmHours: 1000 }))).toThrow("confirm_hours must be a number from 1 to 720.");
  });
});

describe("a section that ends in an empty key: the next section's note stays below", () => {
  test.each(["  color_id:", "  color_id: # none", "  color_id:\n    # none", "  color_id:\n    -", "  color_id:\n    - 1\n    - # none"])("calendar ends in %j", (last) => {
    const file = swap(swap(FILE, "  days_off_calendars: [No lessons]\n", ""), "  color_id: null", last);
    const out = editSettings(file, { kind: "days_off_calendars", values: ["Away"] });
    const want = swap(file, `${last}\n`, `${last}\n  days_off_calendars: [Away]\n`);
    expect(out).toBe(want);
    edits(file, { kind: "days_off_calendars", values: ["Away"] }, want);
  });
  test.each(["  study_skip:", "  study_skip: # nobody", "  files:\n    learned: ai/learned.md\n    voice:", "  files:\n    learned: ai/learned.md\n    voice: # not yet"])("auto_drafts ends in %j", (last) => {
    const block = `auto_drafts:\n  on: true\n${last}\n`;
    const file = swap(FILE, DRAFTS, block);
    edits(file, { kind: "drafts", on: true, quietMinutes: 5, confirmHours: 24 }, swap(file, block, `${block}  quiet_minutes: 5\n`));
  });
  test("notes right under the last key stay with it; one after a blank line or further out does not", () => {
    const base = swap(FILE, "  days_off_calendars: [No lessons]\n", "");
    const change: SettingsChange = { kind: "days_off_calendars", values: ["Away"] };
    const key = "  days_off_calendars: [Away]\n";
    const own = "  color_id: null\n    # 1 to 11\n  # or none\n";
    for (const after of ["\n  # later\n", "# How it goes on\n"]) {
      const file = swap(base, "  color_id: null\n", own + after);
      edits(file, change, swap(file, own + after, own + key + after));
    }
  });
  test("one_day_per_week with an empty prefer is taken away, the next note stays", () => {
    const file = swap(FILE, "  prefer: mon\n", "  prefer:\n");
    edits(file, { kind: "one_day", rule: null }, swap(FILE, WEEK, ""));
    expect(() => editSettings(swap(FILE, "  prefer: mon\n", "  prefer: # none\n"), { kind: "one_day", rule: null })).toThrow(CANT_EDIT);
  });
  test("a list whose last line is empty is written anew, the next note stays", () => {
    const file = swap(swap(FILE, "  days_off_calendars: [No lessons]\n", ""), "  color_id: null\n", "  color_id: null\n  days_off_calendars:\n    - Family\n    -\n");
    edits(file, { kind: "days_off_calendars", values: ["Away"] }, swap(file, "  days_off_calendars:\n    - Family\n    -\n", "  days_off_calendars: [Away]\n"));
  });
});

describe("values that can't be read", () => {
  const bad = swap(swap(swap(FILE, "  on: true\n  # quiet", "  on: yes\n  # quiet"), "quiet_minutes: 2", "quiet_minutes: 90"), "confirm_hours: 24", "confirm_hours: soon");
  const drafts = (on: boolean, quietMinutes: number, confirmHours: number): SettingsChange => ({ kind: "drafts", on, quietMinutes, confirmHours });
  test("a drafts value the page shows as its default is left as it is", () => {
    expect(editSettings(bad, drafts(false, 2, 24))).toBe(bad);
    edits(bad, drafts(false, 5, 24), swap(bad, "quiet_minutes: 90", "quiet_minutes: 5"));
    edits(bad, drafts(true, 2, 24), swap(bad, "on: yes", "on: true"));
    edits(bad, drafts(false, 2, 48), swap(bad, "confirm_hours: soon", "confirm_hours: 48"));
  });
  test("a bad new value is thrown even when the file had the same problem line", () => {
    expect(() => editSettings(bad, drafts(false, 91, 24))).toThrow("auto_drafts quiet_minutes must be a whole number from 1 to 60.");
    expect(() => editSettings(bad, drafts(false, 2, 0))).toThrow("confirm_hours must be a number from 1 to 720.");
    const starts = (value: string) => FILE.replace('starts: ["10:00", "12:00", "15:00"]\nprices', () => `starts: ${value}\nprices`);
    expect(() => editSettings(starts("nope"), { kind: "starts", starts: ["25:99"] })).toThrow('starts must be a list of times written like ["10:00", "14:00"].');
    expect(() => editSettings(starts('["10:00", "10:30"]'), { kind: "starts", starts: ["10:00", "10:30", "15:00"] })).toThrow("starts 10:00 and 10:30 overlap: put them at least 120 minutes apart.");
    expect(() => editSettings(swap(FILE, "from_lessons: 1\n", "from_lessons: 2\n"), { kind: "prices", tiers: [THREE] })).toThrow("prices must have a row with from_lessons: 1.");
    expect(() => editSettings(swap(FILE, "prefer: mon", "prefer: sun"), { kind: "one_day", rule: { days: ["mon", "fri"], prefer: "tue" } })).toThrow("one_day_per_week prefer must be one of its two days.");
    expect(() => editSettings(swap(FILE, "Snow Lessons", "2027"), { kind: "lessons_calendar", value: "" })).toThrow("lessons_calendar must be the calendar's name or id, as words.");
    expect(() => editSettings(swap(FILE, "[No lessons]", "nope"), { kind: "days_off_calendars", values: [""] })).toThrow("days_off_calendars must be a list, like [No lessons].");
  });
  test("a bad value under an older key is thrown too", () => {
    const file = swap(swap(FILE, "lessons_calendar: Snow Lessons", "calendar_id: 5"), "days_off_calendars: [No lessons]", "blocked_calendars: nope");
    expect(() => editSettings(file, { kind: "lessons_calendar", value: "" })).toThrow("lessons_calendar must be the calendar's name or id, as words.");
    expect(() => editSettings(file, { kind: "days_off_calendars", values: [""] })).toThrow("days_off_calendars must be a list, like [No lessons].");
    edits(file, { kind: "lessons_calendar", value: "Ski" }, swap(file, "calendar_id: 5", "calendar_id: Ski"));
  });
  test("both names of a calendar key: said, not saved", () => {
    const file = swap(FILE, "  color_id: null", "  calendar_id: Old");
    expect(() => editSettings(file, { kind: "lessons_calendar", value: "Ski" })).toThrow("Use lessons_calendar or calendar_id, not both.");
    edits(file, { kind: "days_off_calendars", values: [] }, swap(file, "[No lessons]", "[]"));
  });
});

describe("the file as a whole", () => {
  const change: SettingsChange = { kind: "starts", starts: ["09:00"] };
  test.each([["empty", ""], ["no top part", "# Settings\n"], ["not closed", "---\nname: Ann\n"], ["not closed by a bare line", "---\nname: Ann\n--- x\n---\n"], ["not YAML", "---\nname: [Ann\n---\n"], ["a list", "---\n- Ann\n---\n"], ["a key twice", "---\nname: Ann\nname: Ben\n---\n"]])("%s: refused", (_, file) => {
    expect(() => editSettings(file, change)).toThrow(CANT_EDIT);
  });
  test("no body and no last line break", () => {
    const file = FILE.slice(0, FILE.indexOf("\n---\n") + 4);
    expect(editSettings(file, { kind: "lessons_calendar", value: "Ski" })).toBe(swap(file, "Snow Lessons", "Ski"));
  });
  test("the hash changes with one byte", () => {
    expect(settingsHash("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(settingsHash(FILE)).not.toBe(settingsHash(FILE.replace("Ann", "Anm")));
    expect(settingsHash(FILE)).not.toBe(settingsHash(crlf(FILE)));
  });
  test("the fixed words", () => {
    expect(CANT_EDIT).toBe("This can't be changed from here. Ask Claude to change it in settings.md.");
    expect(CHANGED_BY_HAND).toBe("settings.md was changed since this page opened. Look again, then save.");
  });
});
