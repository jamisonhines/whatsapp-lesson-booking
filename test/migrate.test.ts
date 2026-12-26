import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { LEGACY_PROBLEM } from "../src/booking";
import { migrateAll, migrateFile } from "../src/migrate";
import { pb, TEST_RULES } from "./helpers/rules";

const V1 = join(__dirname, "fixtures", "v1");
const v1 = (name: string) => readFileSync(join(V1, name), "utf8");
const TODAY = "2026-12-19";

describe("migrateFile", () => {
  test.each(["anna-smith-2027-01", "ben-jones-2027-01", "typo-2027-01"])("%s migrates to format 2 with no problems other than ones it had", (id) => {
    const before = pb(id, v1(`${id}.md`));
    const text = migrateFile(v1(`${id}.md`), TODAY, TEST_RULES);
    const after = pb(id, text);
    expect(after.legacy).toBe(false);
    expect(text).toMatch(/^---\r?\nformat: 2\r?\n/);
    expect(after.problems).toEqual(before.problems.filter((p) => p !== LEGACY_PROBLEM));
    // What the page showed before is what it shows after.
    const view = (b: typeof after) => ({ ...b, legacy: false, problems: [], notes: "", updated: null });
    expect(view(after)).toEqual(view(before));
  });

  test("keeps notes, draft, email, sample, created and adds the dates-wanted note line dated today", () => {
    const text = migrateFile(v1("anna-smith-2027-01.md"), TODAY, TEST_RULES);
    const b = pb("anna-smith-2027-01", text);
    expect(b.notes).toBe("- 2026-12-18: asked about kids' boots.\n- 2026-12-19: Dates wanted before the lesson cards: Jan 10 to 12");
    expect(b).toMatchObject({ draft: "Hi Anna!\nTwo people, three lessons: $390.", email: null, sample: true, created: "2026-12-18T08:00:00Z" });
    for (const k of ["status", "people", "lessons", "dates_wanted"]) expect(text).not.toMatch(new RegExp(`^${k}\\s*:`, "m"));
  });

  test("a current v1 draft stays current, a stale one stays stale", () => {
    const head = (draftFor: string) =>
      `---\nclient: "Pat"\nwhatsapp: "+999555123456"\nsport: "ski"\nstatus: "confirmed"\npeople: 2\nlessons: 1\nslots: [{"date":"2027-01-10","start":"10:00","status":"planned"}]\ndraft: "Hi"\ndraft_for: ${draftFor}\n---\n`;
    expect(pb("p", migrateFile(head('{"people":2,"lessons":1,"sport":"ski"}'), TODAY, TEST_RULES)).draftWarning).toBeNull();
    expect(pb("p", migrateFile(head('{"people":3,"lessons":1,"sport":"ski"}'), TODAY, TEST_RULES)).draftWarning).toBe(
      "This draft was written before the lessons changed. The total is now $140.",
    );
  });

  test("a CRLF file stays CRLF", () => {
    const text = migrateFile(v1("anna-smith-2027-01.md").replace(/\n/g, "\r\n"), TODAY, TEST_RULES);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(pb("a", text).legacy).toBe(false);
  });

  test("a block-style v1 file migrates and drops every line of the removed fields", () => {
    const block = `---\nclient: "Blocky"\nsport: "ski"\nstatus: "offered"\npeople: 2\nlessons: 3\ndates_wanted:\n  - Jan 10\n  - Jan 11\nslots:\n- date: "2027-01-10"\n  start: "10:00"\nemail: null\n---\n\n## Notes\n`;
    const text = migrateFile(block, TODAY, TEST_RULES);
    expect(text).not.toContain("  - Jan 11");
    expect(text).not.toContain("  start:");
    const b = pb("b", text);
    expect(b.problems).toEqual([]);
    expect(b.slots.map((s) => s.status)).toEqual(["offered", "requested", "requested"]);
    expect(b.notes).toBe("- 2026-12-19: Dates wanted before the lesson cards: Jan 10; Jan 11");
  });

  test("refuses a file already in format 2 and one that can't be read", () => {
    expect(() => migrateFile(readFileSync(join(__dirname, "fixtures", "bookings", "anna-smith-2027-01.md"), "utf8"), TODAY, TEST_RULES)).toThrow(/already/);
    expect(() => migrateFile(v1("broken-2027-01.md"), TODAY, TEST_RULES)).toThrow(/can't be read/);
  });
});

describe("migrateAll", () => {
  let dir: string;
  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), "lessons-")), "bookings");
    cpSync(V1, dir, { recursive: true });
    cpSync(join(__dirname, "fixtures", "bookings", "ben-jones-2027-01.md"), join(dir, "already-2027-01.md"));
    writeFileSync(join(dir, "notes.txt"), "not a booking");
  });
  const snapshot = () => Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n), "utf8")]));

  test("a dry run writes nothing and returns before/after for v1 files only; a second real run finds nothing to do", async () => {
    const before = snapshot();
    const dry = await migrateAll(dir, { dryRun: true, today: TODAY }, TEST_RULES);
    expect(dry.map((r) => r.id)).toEqual(["anna-smith-2027-01", "ben-jones-2027-01", "typo-2027-01"]);
    expect(dry[0].before).toBe(before["anna-smith-2027-01.md"]);
    expect(dry[0].after).toBe(migrateFile(before["anna-smith-2027-01.md"], TODAY, TEST_RULES));
    expect(snapshot()).toEqual(before);

    const real = await migrateAll(dir, { dryRun: false, today: TODAY }, TEST_RULES);
    expect(real.map((r) => r.id)).toEqual(dry.map((r) => r.id));
    expect(readFileSync(join(dir, "anna-smith-2027-01.md"), "utf8")).toBe(dry[0].after);
    expect(readFileSync(join(dir, "broken-2027-01.md"), "utf8")).toBe(before["broken-2027-01.md"]);
    expect(readdirSync(dir).some((n) => n.includes(".tmp-"))).toBe(false);
    expect(await migrateAll(dir, { dryRun: false, today: TODAY }, TEST_RULES)).toEqual([]);
  });
});

describe("N3: a format 2 file is never migrated again", () => {
  const v2 = readFileSync(join(__dirname, "fixtures", "bookings", "anna-smith-2027-01.md"), "utf8");
  test('format: "2" (quoted) and a file with a guests list but no format line read as format 2', () => {
    expect(pb("a", v2.replace("format: 2", 'format: "2"')).legacy).toBe(false);
    const noLine = pb("a", v2.replace("format: 2\n", ""));
    expect(noLine.legacy).toBe(false);
    expect(noLine.slots).toHaveLength(3);
  });
  test("migrateFile refuses them and migrateAll leaves them alone", async () => {
    expect(() => migrateFile(v2.replace("format: 2\n", ""), TODAY, TEST_RULES)).toThrow(/already/);
    const dir = join(mkdtempSync(join(tmpdir(), "lessons-")), "bookings");
    cpSync(V1, dir, { recursive: true });
    writeFileSync(join(dir, "quoted-2027-01.md"), v2.replace("format: 2", 'format: "2"'));
    writeFileSync(join(dir, "noline-2027-01.md"), v2.replace("format: 2\n", ""));
    const ids = (await migrateAll(dir, { dryRun: true, today: TODAY }, TEST_RULES)).map((r) => r.id);
    expect(ids).not.toContain("quoted-2027-01");
    expect(ids).not.toContain("noline-2027-01");
  });
});
