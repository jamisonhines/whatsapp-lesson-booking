import { describe, expect, test } from "vitest";
import { AUTO_DEFAULTS, HEALTH_DEFAULTS, pairLabel, parseAutoDrafts, parseHealthCheck, parseOneDayPerWeek, parseRepairBlock, parseSettings, REPAIR_DEFAULTS, resolveFile, syncState, testNumberProblem } from "../src/settings";
import { TEST_NUMBER_MISSING, TEST_NUMBER_OTHER } from "../src/send-words";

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

describe("parseHealthCheck", () => {
  const md = (body: string) => `---\nhealth_check:\n${body}---\n`;
  const FULL = '  on: true\n  booking: your-test-booking\n  number: "+44 7700 900123"\n  macs: [air, pro]\n  from: "06:00"\n  until: "22:00"\n';
  const NEEDS = "health_check on: true needs a booking and macs.";

  test("reads every setting", () => {
    expect(parseHealthCheck(md(FULL))).toEqual({
      health: { on: true, booking: "your-test-booking", number: "447700900123", macs: ["air", "pro"], from: "06:00", until: "22:00" },
      problems: [],
      present: true,
    });
  });
  test.each(["", "---\nname: Alex\n---\n", "---\n: [\n---\n"])("no file or no block: off, no problem (%j)", (text) => {
    expect(parseHealthCheck(text)).toEqual({ health: HEALTH_DEFAULTS, problems: [], present: false });
  });
  test("from and until may be left out", () => {
    const r = parseHealthCheck(md("  on: true\n  booking: test-ben\n  macs: [air]\n"));
    expect(r.health).toEqual({ on: true, booking: "test-ben", number: null, macs: ["air"], from: "06:00", until: "22:00" });
    expect(r.problems).toEqual([]);
  });
  test("a block that is not a list of settings is one problem", () => {
    expect(parseHealthCheck("---\nhealth_check: yes please\n---\n")).toEqual({
      health: HEALTH_DEFAULTS,
      problems: ["health_check must be a list of settings, one per line."],
      present: true,
    });
  });
  const ON = "health_check on must be true or false.";
  const BOOKING = "health_check booking must be a booking id, like your-test-booking.";
  const NUMBER = 'health_check number must be a WhatsApp number in quotes, with + and the country code, like "+44 7700 900123".';
  const MACS = "health_check macs must be a list of Mac names, like [air, pro].";
  const FROM = 'health_check from must be a time in quotes, like "06:00".';
  const UNTIL = 'health_check until must be a time in quotes, like "22:00".';
  test.each([
    ["on: yes-please", ON],
    ["booking: Not An Id", BOOKING],
    ["booking: 3", BOOKING],
    ["number: +447700900123", NUMBER],
    ['number: "07700 900123"', NUMBER],
    ['number: "+44"', NUMBER],
    ['number: ""', NUMBER],
    ["macs: air", MACS],
    ["macs: []", MACS],
    ['macs: [air, ""]', MACS],
    ["macs: [a, b, c, d, e]", MACS],
    [`macs: [${"a".repeat(61)}]`, MACS],
    ["from: 6", FROM],
    ['from: "6:00"', FROM],
    ['until: "24:00"', UNTIL],
  ])("a bad value is one problem line and keeps the check off: %s", (line, problem) => {
    const key = line.slice(0, line.indexOf(":") + 1);
    const lines = FULL.split("\n").filter((l) => l !== "" && !l.trim().startsWith(key));
    const r = parseHealthCheck(md([...lines, `  ${line}`, ""].join("\n")));
    expect(r.problems).toEqual([problem]);
    expect(r.health.on).toBe(false);
  });
  test("the number is its digits, whatever the spacing; a bad one is never the same as none", () => {
    for (const n of ["+44 7700 900123", "+447700900123", " +44 (7700) 900-123 ", "0044 7700 900123"]) expect(parseHealthCheck(md(`  number: ${JSON.stringify(n)}\n`))).toMatchObject({ health: { number: "447700900123" }, problems: [] });
    expect(parseHealthCheck(md("  number: 7\n")).health.number).toBe("");
    expect(testNumberProblem(null, "447700900123", false)).toBeNull();
    expect(testNumberProblem(null, "447700900123", true)).toBe(TEST_NUMBER_MISSING);
    for (const needed of [true, false]) {
      expect(testNumberProblem("447700900123", "447700900123", needed)).toBeNull();
      for (const [own, client] of [["447700900123", "447700900124"], ["447700900123", null], ["", "447700900123"], ["", null], ["", ""]] as const) expect(testNumberProblem(own, client, needed)).toBe(TEST_NUMBER_OTHER);
    }
  });
  test("a bad until does not also complain about the order", () => {
    expect(parseHealthCheck(md('  from: "23:00"\n  until: 6\n')).problems).toEqual([UNTIL]);
  });
  test("four macs of 60 characters are kept", () => {
    const names = ["a", "b", "c", "d"].map((c) => c.repeat(60));
    expect(parseHealthCheck(md(`  macs: [${names.join(", ")}]\n`)).health.macs).toEqual(names);
  });
  test.each(["  on: true\n  macs: [air]\n", "  on: true\n  booking: test-ben\n", "  on: true\n"])("on with no booking or no macs is refused (%#)", (body) => {
    const r = parseHealthCheck(md(body));
    expect(r.problems).toEqual([NEEDS]);
    expect(r.health.on).toBe(false);
  });
  test.each(['  from: "22:00"\n  until: "06:00"\n', '  from: "09:00"\n  until: "09:00"\n', '  from: "23:00"\n'])("from after until is refused (%#)", (times) => {
    const r = parseHealthCheck(md(`  on: true\n  booking: test-ben\n  macs: [air]\n${times}`));
    expect(r.problems).toEqual(["health_check from must be before until."]);
    expect(r.health.on).toBe(false);
  });
  test("a bad block leaves calendar sync and auto drafts alone", () => {
    const text = "---\ntime_zone: Asia/Dubai\nhealth_check:\n  on: yes-please\n---\n";
    expect(parseHealthCheck(text).problems).toHaveLength(1);
    expect(parseSettings(text, "UTC").problems).toEqual([]);
    expect(parseAutoDrafts(text).problems).toEqual([]);
  });
});

describe("parseRepairBlock", () => {
  const HOME = "/home/x";
  const md = (body: string) => `---\nrepair:\n${body}---\n`;
  const FULL = "  on: true\n  repo: ~/Projects/bb-plugin-lessons\n  per_day: 3\n  tell: push\n  scan: ~/tools/scan.py\n";
  const REPO = "repair repo must be the full path of the plugin's folder, like ~/Projects/bb-plugin-lessons.";
  const SCAN = "repair scan must be the full path of a scan script, or left out.";

  test("reads every setting", () => {
    expect(parseRepairBlock(md(FULL), HOME)).toEqual({
      repair: { on: true, repo: "/home/x/Projects/bb-plugin-lessons", perDay: 3, tell: "push", scan: "/home/x/tools/scan.py" },
      problems: [],
      present: true,
    });
    expect(parseRepairBlock(md("  on: true\n  repo: /srv/plugin\n  per_day: 1\n  tell: notices\n"), HOME).repair).toEqual({ on: true, repo: "/srv/plugin", perDay: 1, tell: "notices", scan: null });
  });

  test("no file or no block: off, no problem", () => {
    for (const text of ["", "---\nname: Alex\n---\n"]) {
      expect(parseRepairBlock(text, HOME)).toEqual({ repair: REPAIR_DEFAULTS, problems: [], present: false });
    }
    // A slash at the end is not another folder (A10).
    for (const repo of ["~/Projects/bb-plugin-lessons/", "/home/x/Projects/bb-plugin-lessons//"]) expect(parseRepairBlock(md(`  on: true\n  repo: ${repo}\n`), "/home/x").repair.repo).toBe("/home/x/Projects/bb-plugin-lessons");
    expect(REPAIR_DEFAULTS).toEqual({ on: false, repo: null, perDay: 3, tell: "push", scan: null });
  });

  test("a file that can't be read is left to parseSettings", () => {
    expect(parseRepairBlock("---\nrepair: [\n---\n", HOME)).toEqual({ repair: REPAIR_DEFAULTS, problems: [], present: false });
  });

  test.each([
    ["on: yes please", "repair on must be true or false."],
    ["on: yes", "repair on must be true or false."],
    ["per_day: 5", "repair per_day must be a whole number from 1 to 3."],
    ["per_day: 0", "repair per_day must be a whole number from 1 to 3."],
    ["per_day: 1.5", "repair per_day must be a whole number from 1 to 3."],
    ["tell: phone", "repair tell must be push or notices."],
    ["repo: relative/path", REPO],
    ["repo: 7", REPO],
    [`repo: /a/it's`, REPO],
    [`repo: '/a/"b"'`, REPO],
    ["repo: /a\\b", REPO],
    [`repo: "/a\\nb"`, REPO],
    ["scan: scan.py", SCAN],
    ["repo: /a/$HOME", REPO],
    ["repo: '/a/`b`'", REPO],
    ["scan: /a/$b.py", SCAN],
    ["scan: '/a/`b`.py'", SCAN],
  ])("a bad value is one problem line and keeps repair off: %s", (line, problem) => {
    const lines = ["  on: true", "  repo: /srv/plugin"].filter((l) => l.split(":")[0].trim() !== line.split(":")[0]);
    const r = parseRepairBlock(md([...lines, `  ${line}`, ""].join("\n")), HOME);
    expect(r.problems).toEqual([problem]);
    expect(r.repair.on).toBe(false);
  });

  test("a block that is not a list is one problem line", () => {
    expect(parseRepairBlock("---\nrepair: yes please\n---\n", HOME)).toEqual({ repair: REPAIR_DEFAULTS, problems: ["repair must be a list of settings, one per line."], present: true });
  });

  test("on with no repo is refused", () => {
    const r = parseRepairBlock(md("  on: true\n"), HOME);
    expect(r.problems).toEqual(["repair on: true needs a repo."]);
    expect(r.repair.on).toBe(false);
  });

  test("a bad repair block leaves health_check alone", () => {
    const text = "---\nhealth_check:\n  on: true\n  booking: test-ben\n  macs: [air]\nrepair:\n  on: true\n  per_day: 9\n---\n";
    expect(parseRepairBlock(text, HOME).problems).not.toEqual([]);
    expect(parseHealthCheck(text)).toMatchObject({ health: { on: true }, problems: [] });
  });
});

describe("resolveFile", () => {
  test("a relative path is under the room; an absolute one stays", () => {
    expect(resolveFile("/r", "ai/x.md")).toBe("/r/ai/x.md");
    expect(resolveFile("/r", "/abs/x.md")).toBe("/abs/x.md");
  });
});
