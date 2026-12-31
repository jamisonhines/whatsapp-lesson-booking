// The template/ folder a new instructor copies: every file must read cleanly with
// today's parsers, the samples must show on the page without a problem line, and
// nothing in it may name a real person, place or path.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";
import { frontmatter, lessonsFingerprint, parseBooking } from "../src/booking";
import { LEARNED_SECTIONS, LEARNED_TEMPLATE, TEACHING_HEADINGS, TEACHING_TEMPLATE } from "../src/auto/learned";
import { parseDaysOff } from "../src/daysoff";
import { parseInstructors } from "../src/instructors";
import { parseRules, type Rules } from "../src/rules";
import { parseAutoDrafts, parseHealthCheck, parseOneDayPerWeek, parseRepairBlock, parseSettings, settingsNotes, syncState } from "../src/settings";

const ROOT = join(__dirname, "..");
const TEMPLATE = join(ROOT, "template");
const read = (name: string) => readFileSync(join(TEMPLATE, name), "utf8");

/** Every file under template/, as paths relative to it. */
function allFiles(dir = TEMPLATE): string[] {
  return readdirSync(dir).flatMap((n) => {
    const full = join(dir, n);
    return statSync(full).isDirectory() ? allFiles(full) : [relative(TEMPLATE, full)];
  });
}

const templateRules = (): Rules => {
  const { rules, problems } = parseRules(read("settings.md"));
  expect(problems).toEqual([]);
  return rules!;
};

const sampleNames = () => readdirSync(join(TEMPLATE, "bookings")).filter((n) => n.endsWith(".md")).sort();
const sample = (name: string) => parseBooking(name.slice(0, -3), read(join("bookings", name)), templateRules());

describe("template/settings.md", () => {
  test("the rules read with no problem, with the made-up instructor's values", () => {
    expect(parseRules(read("settings.md"))).toEqual({
      rules: {
        currency: "USD",
        lessonMinutes: 120,
        starts: ["09:00", "11:00", "14:00"],
        tiers: [
          { fromLessons: 1, byPeople: [120, 160, 200, 240] },
          { fromLessons: 3, byPeople: [110, 150, 190, 230] },
        ],
        maxPeople: 4,
      },
      problems: [],
    });
  });

  test("the settings read with no problem, and calendar sync is off", () => {
    const { settings, problems } = parseSettings(read("settings.md"), "UTC");
    expect(problems).toEqual([]);
    expect(settings.name).toBe("Alex");
    expect(settings.place).toBe("Snowpeak");
    expect(settings.timeZone).toBe("Europe/Zurich");
    expect(settings.confirmHours).toBe(24);
    expect(settings.calendar.connector).toBe("off");
    expect(frontmatter(read("settings.md")).calendar).toBeUndefined();
    expect(syncState(settings, problems).on).toBe(false);
  });

  test("each key is explained in a comment, including a 60 or 30 minute lesson", () => {
    const md = read("settings.md");
    const front = md.slice(0, md.indexOf("\n---", 3));
    const comments = front.split("\n").filter((l) => l.trim().startsWith("#")).join("\n");
    for (const key of ["name", "place", "time_zone", "currency", "lesson_minutes", "starts", "prices", "confirm_hours", "calendar"]) {
      expect(comments, key).toContain(key);
    }
    expect(comments).toMatch(/lesson_minutes: 60/);
    expect(comments).toMatch(/lesson_minutes: 30/);
    expect(comments).toContain("Google Calendar");
  });

  test("each lesson_minutes and starts example in the comments is itself valid", () => {
    const examples = [...read("settings.md").matchAll(/^#.*lesson_minutes: (\d+)\s+starts: (\[.*\])\s*$/gm)];
    expect(examples).toHaveLength(3);
    for (const [line, minutes, starts] of examples) {
      const md = `---\ncurrency: USD\nlesson_minutes: ${minutes}\nstarts: ${starts}\nprices:\n  - from_lessons: 1\n    by_people: [100]\n---\n`;
      expect(parseRules(md).problems, line).toEqual([]);
    }
  });

  test("auto drafts are there and off, with the voice file left commented out", () => {
    const md = read("settings.md");
    expect(parseAutoDrafts(md)).toEqual({
      auto: { on: false, quietMinutes: 2, files: { voice: null, teaching: "ai/teaching.md", learned: "ai/learned.md" }, studySkip: [] },
      problems: [],
      present: true,
    });
    expect(md).toMatch(/^\s*# voice: \.\.\/notes\/voice\.md$/m);
  });

  test("the template's health_check block reads cleanly and is off", () => {
    const { health, problems, present } = parseHealthCheck(read("settings.md"));
    expect([present, health.on, problems]).toEqual([true, false, []]);
    expect(health.booking).toBe("your-test-booking");
    expect(health.number).toBe("447700900123");
  });

  test("the template's repair block reads cleanly and is off", () => {
    const { repair, problems, present } = parseRepairBlock(read("settings.md"), "/home/x");
    expect([present, repair.on, problems]).toEqual([true, false, []]);
    expect(repair).toEqual({ on: false, repo: "/home/x/Projects/bb-plugin-lessons", perDay: 3, tell: "push", scan: null });
  });

  test("one_day_per_week is only a commented example, which reads when uncommented", () => {
    const md = read("settings.md");
    expect(parseOneDayPerWeek(md)).toEqual({ rule: null, problems: [] });
    const example = /^# one_day_per_week:\n#   days: \[mon, fri\]\n#   prefer: mon$/m.exec(md);
    expect(example).not.toBeNull();
    expect(parseOneDayPerWeek(`---\n${example![0].replace(/^# /gm, "")}\n---\n`)).toEqual({ rule: { days: ["mon", "fri"], prefer: "mon" }, problems: [] });
    expect(md).toMatch(/Booked[\s\S]{0,120}blocked/);
  });

  test("the body is the instructor's own notes, not the key explanations", () => {
    const notes = settingsNotes(read("settings.md"));
    expect(notes).not.toBe("");
    expect(notes.length).toBeLessThan(800);
    for (const key of ["lesson_minutes", "time_zone", "confirm_hours", "from_lessons"]) expect(notes, key).not.toContain(key);
  });
});

describe("template/bookings", () => {
  test("two samples, each read with no problem against the template's rules", () => {
    const rules = templateRules();
    expect(sampleNames()).toEqual(["sample-anna-2027-01.md", "sample-ben-2027-01.md"]);
    for (const name of sampleNames()) {
      const b = sample(name);
      expect(b.problems, name).toEqual([]);
      expect(b.legacy, name).toBe(false);
      expect(b.sample, name).toBe(true);
      expect(b.draftWarning, name).toBeNull();
      if (b.draft !== null) expect(b.draft_for, name).toBe(lessonsFingerprint(b, rules.currency));
      for (const g of b.guests) if (g.whatsapp !== null) expect(g.whatsapp.replace(/\s/g, ""), name).toMatch(/^\+999555\d+$/);
    }
  });

  test("Anna is New: every lesson requested, with no date or time yet", () => {
    const b = sample("sample-anna-2027-01.md");
    expect(b.status).toBe("new");
    expect(b.slots.length).toBeGreaterThan(0);
    for (const s of b.slots) expect([s.status, s.date, s.start]).toEqual(["requested", null, null]);
  });

  test("Ben is Booked: two booked lessons at the template's start times", () => {
    const rules = templateRules();
    const b = sample("sample-ben-2027-01.md");
    expect(b.status).toBe("confirmed");
    expect(b.slots).toHaveLength(2);
    for (const s of b.slots) {
      expect(s.status).toBe("booked");
      expect(s.date).not.toBeNull();
      expect(rules.starts).toContain(s.start);
    }
  });
});

describe("template/instructors.md and days-off.md", () => {
  test("instructors read with no problem, and every one is made-up", () => {
    const { book, problems } = parseInstructors(read("instructors.md"));
    expect(problems).toEqual([]);
    expect(book.instructors.length).toBeGreaterThan(0);
    for (const i of book.instructors) expect(i.sample, i.id).toBe(true);
  });

  test("days off read with no problem and hold no day yet", () => {
    expect(parseDaysOff(read("days-off.md"))).toEqual({ items: [], problems: [] });
  });

  test("the folder has a dispatch/ folder for the Agent's logs", () => {
    expect(existsSync(join(TEMPLATE, "dispatch", ".gitkeep"))).toBe(true);
  });
});

describe("template/CONTEXT.md", () => {
  const md = () => read("CONTEXT.md");

  test("it leaves prices, times, the place and the time zone to settings.md", () => {
    const text = md();
    expect(text).toContain("settings.md");
    expect(text).not.toMatch(/\$\d/);
    expect(text).not.toMatch(/\b\d+-hour\b|\b\d+ hours?\b/);
    expect(text).not.toMatch(/\b\d{2}:\d{2}\b/);
    for (const word of ["Snowpeak", "Zurich", "Air", "MacBook", "lunch"]) expect(text, word).not.toContain(word);
  });

  test("it says never to send anything", () => {
    expect(md()).toMatch(/Never send anything/);
  });

  test("every bb lessons command it and START-HERE.md name is a real one", () => {
    const server = readFileSync(join(ROOT, "server.ts"), "utf8");
    for (const file of ["CONTEXT.md", "START-HERE.md"]) {
      const named = [...read(file).matchAll(/bb lessons ([a-z][a-z-]*)/g)].map((m) => m[1]);
      for (const cmd of new Set(named)) expect(server, `${file}: bb lessons ${cmd}`).toContain(`"  bb lessons ${cmd}`);
    }
  });
});

describe("template/ai", () => {
  test("the two files are the ones the plugin starts with", () => {
    expect(read("ai/teaching.md")).toBe(TEACHING_TEMPLATE);
    expect(read("ai/learned.md")).toBe(LEARNED_TEMPLATE);
  });

  test("every teaching heading and learned section is a ## heading", () => {
    for (const h of TEACHING_HEADINGS) expect(read("ai/teaching.md").split("\n"), h).toContain(`## ${h}`);
    for (const s of LEARNED_SECTIONS) expect(read("ai/learned.md").split("\n"), s).toContain(`## ${s}`);
  });
});

describe("the whole template", () => {
  test("no real person, place, path or number, and no em dash", () => {
    const files = allFiles();
    expect(files.length).toBeGreaterThanOrEqual(10);
    expect(files).toEqual(expect.arrayContaining(["ai/teaching.md", "ai/learned.md"]));
    const docs = [...files.map((f) => join("template", f)), join("docs", "learning-loop.md")];
    for (const f of docs) {
      const text = readFileSync(join(ROOT, f), "utf8");
      expect(text, f).not.toMatch(/\/Users\/|host_[a-z0-9]{6,}|proj_[a-z0-9]{6,}/);
      expect(text, f).not.toMatch(/(\+995|00995)[0-9 ]{7,}/);
      expect(text, f).not.toContain("\u2014");
    }
  });

  test("START-HERE.md walks through the first steps and points at the README for the rest", () => {
    const text = read("START-HERE.md");
    for (const words of ["Lessons folder", "settings.md", "Lessons page", "README", "Google Calendar", "WhatsApp reading", "Lessons Sender", "The Agent"]) {
      expect(text, words).toContain(words);
    }
  });

  test("START-HERE.md asks for a full path and a reload after every plugin setting", () => {
    const text = read("START-HERE.md");
    expect(text).not.toContain("~/");
    expect(text).toContain("full path");
    const settingLines = text.split("\n").filter((l) => /plugin settings|Settings, and set/.test(l));
    expect(settingLines.length).toBeGreaterThanOrEqual(3);
    for (const line of settingLines) expect(line).toMatch(/reload/);
    expect(text).toContain("`bb plugin reload lessons`");
  });
});
