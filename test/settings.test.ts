import { describe, expect, test } from "vitest";
import { pairLabel, parseOneDayPerWeek, parseSettings, syncState } from "../src/settings";

const SAMPLE = `---\nname: Alex\nplace: Zermatt\ntime_zone: Asia/Dubai\ncalendar:\n  connector: gws\n  account: /home/x/.config/gws\n  calendar_id: abc@group.calendar.google.com\n  busy_calendars: [primary, life@group.calendar.google.com]\n  all_day_blocks: [primary]\n  color_id: null\nconfirm_hours: 24\n---\n\n# Settings\n`;

describe("parseSettings", () => {
  test("reads every setting", () => {
    const { settings, problems } = parseSettings(SAMPLE, "Europe/Berlin");
    expect(problems).toEqual([]);
    expect(settings).toEqual({ name: "Alex", place: "Zermatt", timeZone: "Asia/Dubai", confirmHours: 24,
      calendar: { connector: "gws", account: "/home/x/.config/gws", calendarId: "abc@group.calendar.google.com", busyCalendars: ["primary", "life@group.calendar.google.com"], allDayBlocks: ["primary"], blockedCalendars: [], colorId: null, gwsPath: null } });
    expect(syncState(settings, problems)).toEqual({ on: true, dryRunOk: true, why: null });
  });
  test("no file: sync off, the Mac's zone, no name or place, primary for busy and all-day", () => {
    const { settings, problems } = parseSettings("", "Europe/Berlin");
    expect(problems).toEqual([]);
    expect(settings).toMatchObject({ name: null, place: null, timeZone: "Europe/Berlin", confirmHours: 24, calendar: { connector: "off", busyCalendars: ["primary"], allDayBlocks: ["primary"] } });
    expect(syncState(settings, problems)).toEqual({ on: false, dryRunOk: false, why: "Calendar sync is off (settings.md)" });
  });
  test("connector off with account and calendar_id: off, but a dry run may read", () => {
    const r = parseSettings(SAMPLE.replace("connector: gws", "connector: off"), "UTC");
    expect(syncState(r.settings, r.problems)).toEqual({ on: false, dryRunOk: true, why: "Calendar sync is off (settings.md)" });
  });
  test("claude connector: accepted, nothing syncs", () => {
    const r = parseSettings(SAMPLE.replace("connector: gws", "connector: claude"), "UTC");
    expect(r.problems).toEqual([]);
    expect(syncState(r.settings, r.problems).why).toBe("The claude connector isn't built yet");
  });
  test.each([
    ["connector: gws", "connector: outlook", /connector/],
    ["account: /home/x/.config/gws", "account: .config/gws", /absolute/],
    ["  account: /home/x/.config/gws\n", "", /account/],
    ["time_zone: Asia/Dubai", "time_zone: Dubai", /time zone/],
    ["  calendar_id: abc@group.calendar.google.com\n", "", /^lessons_calendar is missing: say which calendar the lessons go into\.$/],
    ["color_id: null", "color_id: 12", /color_id/],
    ["color_id: null", "gws_path: bin/gws", /gws_path/],
    ["confirm_hours: 24", "confirm_hours: -1", /confirm_hours/],
    ["busy_calendars: [primary, life@group.calendar.google.com]", "busy_calendars: primary", /busy_calendars/],
    ["all_day_blocks: [primary]", "all_day_blocks: [\"\"]", /all_day_blocks/],
    ["name: Alex", "name: [a, b]", /name/],
  ])("a bad value is a problem line and stops the sync: %s to %s", (from, to, words) => {
    const r = parseSettings(SAMPLE.replace(from, to), "UTC");
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatch(words);
    expect(syncState(r.settings, r.problems).on).toBe(false);
    expect(syncState(r.settings, r.problems).why).toMatch(/^Calendar sync is off: settings.md/);
  });
  test.each(["gws", "claude"])("connector %s needs a time_zone", (connector) => {
    const r = parseSettings(SAMPLE.replace("time_zone: Asia/Dubai\n", "").replace("connector: gws", `connector: ${connector}`), "UTC");
    expect(r.problems).toEqual(["time_zone is needed when the calendar is on, for example Europe/Zurich"]);
    expect(syncState(r.settings, r.problems).on).toBe(false);
  });
  test("connector off needs no time_zone", () => {
    expect(parseSettings(SAMPLE.replace("time_zone: Asia/Dubai\n", "").replace("connector: gws", "connector: off"), "UTC").problems).toEqual([]);
  });
  test("a color as a number or as text is stored as text", () => {
    for (const color of ["5", "\"5\""]) expect(parseSettings(SAMPLE.replace("color_id: null", `color_id: ${color}`), "UTC").settings.calendar.colorId).toBe("5");
  });
  test("a top that can't be read is one problem, never a throw", () => {
    expect(parseSettings("---\nname: [\n---\n", "UTC").problems).toHaveLength(1);
  });
  test("blocked_calendars defaults to an empty list", () => {
    const { settings, problems } = parseSettings("---\ncalendar:\n  connector: off\n---\n", "Asia/Dubai");
    expect([settings.calendar.blockedCalendars, problems]).toEqual([[], []]);
  });
  test("blocked_calendars is read as a list", () => {
    const md = "---\ncalendar:\n  connector: off\n  blocked_calendars: [abc@group.calendar.google.com]\n---\n";
    expect(parseSettings(md, "Asia/Dubai").settings.calendar.blockedCalendars).toEqual(["abc@group.calendar.google.com"]);
  });
  test("a bad blocked_calendars is a problem line and stays empty", () => {
    const { settings, problems } = parseSettings("---\ncalendar:\n  connector: off\n  blocked_calendars: nope\n---\n", "Asia/Dubai");
    expect([settings.calendar.blockedCalendars, problems]).toEqual([[], ["days_off_calendars must be a list, like [No lessons]."]]);
  });
  const calendarMd = (lines: string) => `---\ncalendar:\n  connector: off\n${lines}---\n`;
  test("lessons_calendar and days_off_calendars fill the same fields, by name", () => {
    const { settings, problems } = parseSettings(calendarMd("  lessons_calendar: Zermatt Lessons      # where bookings go\n  days_off_calendars: [No lessons]       # where blocked days go\n"), "UTC");
    expect([settings.calendar.calendarId, settings.calendar.blockedCalendars, problems]).toEqual(["Zermatt Lessons", ["No lessons"], []]);
  });
  test.each([
    ["  lessons_calendar: A\n  calendar_id: b@x\n", "Use lessons_calendar or calendar_id, not both."],
    ["  days_off_calendars: [A]\n  blocked_calendars: [b@x]\n", "Use days_off_calendars or blocked_calendars, not both."],
    ["  lessons_calendar: [A]\n", "lessons_calendar must be the calendar's name or id, as words."],
    ["  days_off_calendars: A\n", "days_off_calendars must be a list, like [No lessons]."],
  ])("calendar keys: %s", (lines, problem) => {
    expect(parseSettings(calendarMd(lines), "UTC").problems).toEqual([problem]);
  });
});

describe("parseOneDayPerWeek", () => {
  const md = (body: string) => `---\none_day_per_week:\n${body}---\n`;
  const DAYS = "one_day_per_week days must be two different days, like [mon, fri].";

  test("reads the pair and the preferred day", () => {
    const r = parseOneDayPerWeek(md("  days: [mon, fri]\n  prefer: mon\n"));
    expect(r).toEqual({ rule: { days: ["mon", "fri"], prefer: "mon" }, problems: [] });
    expect(pairLabel(r.rule!)).toBe("Mon/Fri");
  });
  test("prefer may be left out; the label keeps the order written", () => {
    const r = parseOneDayPerWeek(md("  days: [fri, mon]\n"));
    expect(r.rule).toEqual({ days: ["fri", "mon"], prefer: null });
    expect(pairLabel(r.rule!)).toBe("Fri/Mon");
  });
  test("no file or no block: no rule, no problem", () => {
    expect(parseOneDayPerWeek("")).toEqual({ rule: null, problems: [] });
    expect(parseOneDayPerWeek("---\nname: Alex\n---\n")).toEqual({ rule: null, problems: [] });
  });
  test.each(["[mon]", "[mon, mon]", "[mon, funday]", "[mon, tue, fri]", "mon"])("days %s is refused", (days) => {
    expect(parseOneDayPerWeek(md(`  days: ${days}\n`))).toEqual({ rule: null, problems: [DAYS] });
  });
  test("a block that is not a list of settings is refused", () => {
    expect(parseOneDayPerWeek("---\none_day_per_week: yes please\n---\n")).toEqual({ rule: null, problems: [DAYS] });
  });
  test("prefer must be one of the two days", () => {
    expect(parseOneDayPerWeek(md("  days: [mon, fri]\n  prefer: tue\n"))).toEqual({ rule: null, problems: ["one_day_per_week prefer must be one of its two days."] });
  });
  test("a file that can't be read never throws (parseSettings reports it)", () => {
    expect(parseOneDayPerWeek("---\n: [\n---\n")).toEqual({ rule: null, problems: [] });
  });
  test("a bad block leaves calendar sync alone", () => {
    expect(parseSettings(md("  days: [mon]\n"), "UTC").problems).toEqual([]);
  });
});
