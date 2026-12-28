import { describe, expect, test } from "vitest";
import { AUTO_DEFAULTS, pairLabel, parseAutoDrafts, parseOneDayPerWeek, parseSettings, resolveFile, syncState } from "../src/settings";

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

describe("parseAutoDrafts", () => {
  const md = (body: string) => `---\nauto_drafts:\n${body}---\n`;

  test("reads the block", () => {
    const r = parseAutoDrafts(
      md("  on: true\n  quiet_minutes: 2\n  files:\n    voice: ../notes/voice.md\n    teaching: ai/teaching.md\n    learned: ai/learned.md\n  study_skip: []\n"),
    );
    expect(r).toEqual({
      auto: { on: true, quietMinutes: 2, files: { voice: "../notes/voice.md", teaching: "ai/teaching.md", learned: "ai/learned.md" }, studySkip: [] },
      problems: [],
      present: true,
    });
  });
  test("the defaults", () => {
    expect(AUTO_DEFAULTS).toEqual({ on: false, quietMinutes: 2, files: { voice: null, teaching: "ai/teaching.md", learned: "ai/learned.md" }, studySkip: [] });
  });
  test.each(["", "---\nname: Alex\n---\n", "---\n: [\n---\n"])("no readable block in %j: the defaults, no problem", (text) => {
    expect(parseAutoDrafts(text)).toEqual({ auto: AUTO_DEFAULTS, problems: [], present: false });
  });
  test("a block that is not a list of settings is a problem and stays off", () => {
    const r = parseAutoDrafts("---\nauto_drafts: yes please\n---\n");
    expect(r).toMatchObject({ auto: AUTO_DEFAULTS, present: true });
    expect(r.problems).toHaveLength(1);
  });
  test("a bad on is off with a problem", () => {
    const r = parseAutoDrafts(md("  on: yes-please\n"));
    expect(r.auto.on).toBe(false);
    expect(r.problems).toEqual(["auto_drafts on must be true or false."]);
  });
  test.each(["0", "61", "1.5", "two"])("quiet_minutes %s is a problem and stays 2", (value) => {
    const r = parseAutoDrafts(md(`  on: true\n  quiet_minutes: ${value}\n`));
    expect([r.auto.on, r.auto.quietMinutes, r.problems]).toEqual([true, 2, ["auto_drafts quiet_minutes must be a whole number from 1 to 60."]]);
  });
  test.each([1, 60])("quiet_minutes %i is kept", (value) => {
    expect(parseAutoDrafts(md(`  quiet_minutes: ${value}\n`)).auto.quietMinutes).toBe(value);
  });
  test.each(['"Ben"', "[Ben, 3]", '[""]', `[${"a".repeat(121)}]`, `[${Array(201).fill("Ben").join(", ")}]`])("a bad study_skip (%#) is a problem and stays empty", (value) => {
    const r = parseAutoDrafts(md(`  study_skip: ${value}\n`));
    expect([r.auto.studySkip, r.problems.length]).toEqual([[], 1]);
  });
  test("study_skip at its limits is kept", () => {
    const names = [...Array(199).fill("Ben Jones"), "a".repeat(120)];
    expect(parseAutoDrafts(md(`  study_skip: [${names.join(", ")}]\n`)).auto.studySkip).toEqual(names);
  });
  test("a bad file path keeps its default; files that is not a list of settings keeps all three", () => {
    const one = parseAutoDrafts(md('  files:\n    voice: 3\n    teaching: ""\n    learned: notes/l.md\n'));
    expect(one.auto.files).toEqual({ voice: null, teaching: "ai/teaching.md", learned: "notes/l.md" });
    expect(one.problems).toHaveLength(2);
    const all = parseAutoDrafts(md("  files: nope\n"));
    expect([all.auto.files, all.problems.length]).toEqual([AUTO_DEFAULTS.files, 1]);
  });
  describe("a file the learning run writes is never settings.md, the voice file, a booking or another of its files", () => {
    const files = (lines: string) => parseAutoDrafts(md(`  files:\n${lines}`), "/r");
    test.each([
      ["teaching: settings.md", "teaching", "auto_drafts files teaching settings.md is settings.md; the learning run writes it, so ai/teaching.md is used."],
      ["teaching: ai/../Settings.md", "teaching", "auto_drafts files teaching ai/../Settings.md is settings.md; the learning run writes it, so ai/teaching.md is used."],
      ["teaching: /r/settings.md", "teaching", "auto_drafts files teaching /r/settings.md is settings.md; the learning run writes it, so ai/teaching.md is used."],
      ["learned: bookings/ai.md", "learned", "auto_drafts files learned bookings/ai.md is in bookings/; the learning run writes it, so ai/learned.md is used."],
      ["learned: ./bookings", "learned", "auto_drafts files learned ./bookings is in bookings/; the learning run writes it, so ai/learned.md is used."],
      ["voice: notes/voice.md\n    teaching: notes/voice.md", "teaching", "auto_drafts files teaching notes/voice.md is the voice file; the learning run writes it, so ai/teaching.md is used."],
      ["teaching: ai/learned.md", "teaching", "auto_drafts files teaching ai/learned.md is the learned file; the learning run writes it, so ai/teaching.md is used."],
      ["teaching: ai/changes.md", "teaching", "auto_drafts files teaching ai/changes.md is changes.md beside the learned file; the learning run writes it, so ai/teaching.md is used."],
      ["voice: notes/changes.md\n    learned: notes/learned.md", "learned", "auto_drafts files learned notes/learned.md has the voice file as its changes.md; the learning run writes it, so ai/learned.md is used."],
    ])("%s: a problem, and the default", (lines, key, problem) => {
      const r = files(`    ${lines}\n`);
      expect(r.problems).toEqual([problem]);
      expect(r.auto.files[key as "teaching" | "learned"]).toBe(AUTO_DEFAULTS.files[key as "teaching" | "learned"]);
    });
    test("a voice file that is a default the learning run writes is left out, with a problem", () => {
      const r = files("    voice: ai/learned.md\n");
      expect(r.auto.files).toEqual({ voice: null, teaching: "ai/teaching.md", learned: "ai/learned.md" });
      expect(r.problems).toEqual(["auto_drafts files voice ai/learned.md is a file the learning run writes (teaching, learned or changes.md), so it is left out."]);
    });
    test("a teaching file that falls back onto the learned file moves the learned file back too", () => {
      const r = files("    teaching: settings.md\n    learned: ai/teaching.md\n");
      expect(r.auto.files).toEqual({ voice: null, teaching: "ai/teaching.md", learned: "ai/learned.md" });
      expect(r.problems).toHaveLength(2);
    });
    test("files apart from each other, here or anywhere, are fine; without the folder, relative paths are still checked", () => {
      expect(files("    voice: /notes/voice.md\n    teaching: /notes/teaching.md\n    learned: ai/learned.md\n").problems).toEqual([]);
      expect(files("    teaching: bookings-notes/teaching.md\n").problems).toEqual([]);
      expect(parseAutoDrafts(md("  files:\n    teaching: settings.md\n")).problems).toHaveLength(1);
    });
  });
  test("a bad block leaves calendar sync alone", () => {
    expect(parseSettings(md("  on: yes-please\n  quiet_minutes: 0\n"), "UTC").problems).toEqual([]);
  });
});

describe("resolveFile", () => {
  test("a relative path is under the room; an absolute one stays", () => {
    expect(resolveFile("/r", "ai/x.md")).toBe("/r/ai/x.md");
    expect(resolveFile("/r", "/abs/x.md")).toBe("/abs/x.md");
  });
});
