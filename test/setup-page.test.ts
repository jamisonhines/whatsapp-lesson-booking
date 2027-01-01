// bb lessons setup page: a new lessons folder from a person's answers, whole or not at all.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { frontmatter } from "../src/booking";
import { parseInstructors } from "../src/instructors";
import { parseRules } from "../src/rules";
import { parseHealthCheck, parseRepairBlock, parseSettings, settingsNotes } from "../src/settings";
import { fillSettings, makePage, readAnswers } from "../src/setup-page";

const TEMPLATE = join(__dirname, "..", "template");
const ZONE = "America/Denver";
let base: string;
beforeEach(() => void (base = mkdtempSync(join(tmpdir(), "lessons-setup-"))));
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** The answers as an AI would type them, some changed or (null) left out. */
const typed = (over: Record<string, string | null> = {}): string[] =>
  Object.entries({ "--folder": join(base, "Lessons"), "--name": "Robin", "--place": "High Pass", "--currency": "EUR", "--minutes": "60", "--starts": "09:00,10:00,13:30", "--prices": "80,100,115", ...over }).flatMap(([k, v]) => (v === null ? [] : [k, v]));
const read = (over: Record<string, string | null> = {}) => readAnswers(typed(over), ZONE);
const make = (over: Record<string, string | null> = {}, keepOut: string[] = []) => makePage(read(over), TEMPLATE, keepOut);
const settingsOf = (folder: string) => readFileSync(join(folder, "settings.md"), "utf8");

describe("the answers", () => {
  test("read as typed, with the Mac's time zone when none is given", () => {
    expect(read({ "--from-3": "70, 90, 105", "--from-6": "60,80,95.50", "--starts": "13:30,9:00,10:00", "--currency": "eur" })).toEqual({
      folder: join(base, "Lessons"), name: "Robin", place: "High Pass", timeZone: ZONE, currency: "EUR", minutes: 60, starts: ["09:00", "10:00", "13:30"],
      tiers: [{ fromLessons: 1, byPeople: [80, 100, 115] }, { fromLessons: 3, byPeople: [70, 90, 105] }, { fromLessons: 6, byPeople: [60, 80, 95.5] }],
    });
    expect(read({ "--time-zone": "Asia/Dubai" }).timeZone).toBe("Asia/Dubai");
    expect(readAnswers(typed().reduce<string[]>((out, x, i, all) => (i % 2 === 0 ? [...out, `${x}=${all[i + 1]}`] : out), []), ZONE)).toEqual(read());
  });
  test.each<[string, Record<string, string | null>, RegExp]>([
    ["no name and no prices", { "--name": null, "--prices": null }, /^Missing: --name, --prices\./],
    ["an empty name", { "--name": " " }, /--name needs a value/],
    ["a name of two lines", { "--name": "Robin\nplace: x" }, /one short line/],
    ["a time zone that is none", { "--time-zone": "Mars/Base" }, /not a time zone/],
    ["an offset as time zone", { "--time-zone": "+02:00" }, /not a time zone/],
    ["a currency that is none", { "--currency": "EURO" }, /not a currency/],
    ["three letters that are no currency", { "--currency": "ABC" }, /not a currency/],
    ["minutes in words", { "--minutes": "2 hours" }, /whole number/],
    ["a start that is no time", { "--starts": "09:00,25:00" }, /--starts must be times/],
    ["prices with a sign", { "--prices": "€80,€100" }, /numbers only/],
    ["a price left out", { "--prices": "80,,115" }, /numbers only/],
    ["fewer prices in a discount", { "--from-3": "70,90" }, /--from-3 must have as many prices as --prices \(3\)/],
    ["a discount from lesson 1", { "--from-1": "70,90,105" }, /what --prices is for/],
    ["an unknown flag", { "--email": "x" }, /There is no --email/],
  ])("%s is refused", (_, over, words) => {
    expect(() => read(over)).toThrow(words);
  });
  test("a word with no flag, a flag twice and a flag with nothing after it are refused", () => {
    expect(() => readAnswers([...typed(), "Smith"], ZONE)).toThrow('"Smith" belongs to no answer');
    expect(() => readAnswers([...typed(), "--name", "Sam"], ZONE)).toThrow("--name is there twice");
    expect(() => readAnswers(["--folder", "--name", "Sam"], ZONE)).toThrow("--folder needs a value");
  });
});

describe("the folder", () => {
  test("is the template without its samples, with settings.md as the answers say", async () => {
    const folder = await make({ "--from-3": "70,90,105" });
    expect(readdirSync(folder).sort()).toEqual(["CONTEXT.md", "ai", "bookings", "days-off.md", "dispatch", "instructors.md", "settings.md"]);
    expect(readdirSync(join(folder, "bookings"))).toEqual([]);
    expect(readdirSync(base)).toEqual(["Lessons"]);
    expect(parseInstructors(readFileSync(join(folder, "instructors.md"), "utf8"))).toMatchObject({ book: { default_percent: 20, instructors: [] }, problems: [] });
    const md = settingsOf(folder);
    expect(parseSettings(md, "UTC")).toMatchObject({ settings: { name: "Robin", place: "High Pass", timeZone: ZONE }, problems: [] });
    expect(parseRules(md)).toEqual({ rules: { currency: "EUR", lessonMinutes: 60, starts: ["09:00", "10:00", "13:30"], tiers: [{ fromLessons: 1, byPeople: [80, 100, 115] }, { fromLessons: 3, byPeople: [70, 90, 105] }], maxPeople: 3 }, problems: [] });
  });
  test("one price row stays one: the template's discount is not the person's", async () => {
    expect(parseRules(settingsOf(await make())).rules?.tiers).toEqual([{ fromLessons: 1, byPeople: [80, 100, 115] }]);
  });
  test("keeps every note of the template, and none of its example values", async () => {
    const md = settingsOf(await make());
    for (const line of readFileSync(join(TEMPLATE, "settings.md"), "utf8").split("\n").filter((l) => /^\s*#/.test(l) && l !== "# My own rules")) expect(md, line).toContain(line);
    for (const sample of ["Alex", "Snowpeak", "your-test-booking", "7700", "[air, pro]", "Kids under 6", "Lift pass", "~/Projects"]) expect(md, sample).not.toContain(sample);
    expect(settingsNotes(md)).toBe("# My own rules");
    expect(parseHealthCheck(md)).toMatchObject({ health: { on: false, booking: null, number: null, macs: [] }, problems: [] });
    expect(parseRepairBlock(md, "/home/x")).toMatchObject({ repair: { on: false, repo: null }, problems: [] });
  });
  test.each(["No", "2027", "true", "Anne-Marie: the #1", "O'Neil \"Bo\"", "José"])("the name %s reads back as it is", (name) => {
    expect(frontmatter(fillSettings(readFileSync(join(TEMPLATE, "settings.md"), "utf8"), read({ "--name": name }))).name).toBe(name);
  });
  test("takes the place of an empty folder", async () => {
    mkdirSync(join(base, "Lessons"));
    expect(existsSync(join(await make(), "settings.md"))).toBe(true);
    expect(readdirSync(base)).toEqual(["Lessons"]);
  });
});

describe("refused, with nothing half made", () => {
  const nothing = async (over: Record<string, string | null>, words: RegExp | string, keepOut: string[] = []) => {
    const before = readdirSync(base, { recursive: true }).sort();
    await expect(make(over, keepOut)).rejects.toThrow(words);
    expect(readdirSync(base, { recursive: true }).sort()).toEqual(before);
  };
  test("a folder with anything in it, also a hidden file", async () => {
    mkdirSync(join(base, "Lessons"));
    writeFileSync(join(base, "Lessons", ".hidden"), "mine");
    await nothing({}, /has something in it already/);
    expect(readFileSync(join(base, "Lessons", ".hidden"), "utf8")).toBe("mine");
  });
  test("a file or a link by that name", async () => {
    writeFileSync(join(base, "file"), "mine");
    await nothing({ "--folder": join(base, "file") }, /is not a folder/);
    mkdirSync(join(base, "empty"));
    symlinkSync(join(base, "empty"), join(base, "link"));
    await nothing({ "--folder": join(base, "link") }, /is not a folder/);
  });
  test("a ~ path, a relative one, and one the Agent folder can't hold", async () => {
    await nothing({ "--folder": "~/Lessons" }, /A path with ~ does not work/);
    await nothing({ "--folder": "Documents/Lessons" }, /must be a full path/);
    await nothing({ "--folder": join(base, "Robin's") }, /can't have quotes/);
  });
  test("a place that isn't there, or that an update can delete", async () => {
    await nothing({ "--folder": join(base, "no", "Lessons") }, /There is no folder/);
    mkdirSync(join(base, "plugin"));
    symlinkSync(join(base, "plugin"), join(base, "other-way"));
    await nothing({ "--folder": join(base, "plugin", "Lessons") }, /an update can delete/, [join(base, "plugin")]);
    await nothing({ "--folder": join(base, "other-way", "Lessons") }, /an update can delete/, [join(base, "plugin")]);
  });
  test("starts that overlap and a lesson that is too long, in the reader's own words", async () => {
    await nothing({ "--minutes": "90" }, "starts 09:00 and 10:00 overlap: put them at least 90 minutes apart.");
    await nothing({ "--minutes": "900", "--starts": "09:00" }, /lesson_minutes must be a whole number/);
  });
  test("a template this command doesn't know, and one that fails halfway", async () => {
    const odd = join(base, "odd");
    cpSync(TEMPLATE, odd, { recursive: true });
    writeFileSync(join(odd, "settings.md"), readFileSync(join(odd, "settings.md"), "utf8").replace("  macs: [air, pro]\n", ""));
    await expect(makePage(read(), odd, [])).rejects.toThrow(/not as this command knows it/);
    cpSync(join(TEMPLATE, "settings.md"), join(odd, "settings.md"));
    writeFileSync(join(odd, "days-off.md"), "- 2027-99-99: no such day\n");
    await expect(makePage(read(), odd, [])).rejects.toThrow(/did not read as an empty one/);
    expect(readdirSync(base)).toEqual(["odd"]);
  });
});
