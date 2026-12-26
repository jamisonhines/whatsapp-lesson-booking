import { mkdtempSync, cpSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { otherClientMention } from "../src/crosscheck";
import { listBookings, readBooking } from "../src/store";
import { pb, TEST_RULES } from "./helpers/rules";

type P = { name: string; whatsapp: string | null };
const make = (id: string, people: P[], opts: { draft?: string | null; sample?: boolean } = {}) =>
  pb(
    id,
    `---\nformat: 2\nclient: ${JSON.stringify(people[0].name)}\nwhatsapp: ${JSON.stringify(people[0].whatsapp)}\nsport: "ski"\nguests: ${JSON.stringify(people.map((p, i) => ({ id: `g${i + 1}`, name: p.name, whatsapp: p.whatsapp, level: null })))}\nslots: []\ndraft: ${JSON.stringify(opts.draft ?? null)}\nsample: ${opts.sample === true}\n---\n\n## Notes\n`,
  );

const lena = make("lena-fischer-2027-01", [{ name: "Lena Fischer", whatsapp: "+49 151 2345 6789" }, { name: "Jo", whatsapp: null }, { name: "Marco Rossi", whatsapp: "+39 333 123 4567" }]);
const sampleLena = make("lena-sample-2027-01", [{ name: "Lena Fischer", whatsapp: "+49 151 2345 6789" }], { sample: true });
const mine = (draft: string | null, people: P[] = [{ name: "Tomas", whatsapp: "+966 50 123 4567" }], sample = false) => make("tomas-2026-12", people, { draft, sample });

describe("otherClientMention", () => {
  test("null for a null draft", () => {
    expect(otherClientMention(mine(null), [lena])).toBeNull();
  });
  test("another booking's client full name, any case, whole words", () => {
    expect(otherClientMention(mine("Hi! lena FISCHER is also coming on the 14th"), [lena])).toBe("This draft mentions another client: Lena Fischer");
    expect(otherClientMention(mine("Hi! Lena Fischers"), [lena])).toBeNull();
    expect(otherClientMention(mine("Hi! Lena is coming"), [lena])).toBeNull();
  });
  test("another booking's guest full name", () => {
    expect(otherClientMention(mine("Marco Rossi said yes"), [lena])).toBe("This draft mentions another client: Marco Rossi");
  });
  test("names under 3 letters never match", () => {
    expect(otherClientMention(mine("Jo, see you there"), [lena])).toBeNull();
  });
  test("another booking's number of 7 or more digits, however it is written", () => {
    expect(otherClientMention(mine("Call her on 0049 151 23456789"), [lena])).toBe("This draft mentions another client: Lena Fischer");
    expect(otherClientMention(mine("Marco is +393331234567"), [lena])).toBe("This draft mentions another client: Marco Rossi");
    expect(otherClientMention(mine("2 lessons on 2027-01-14 at 10:00, $140"), [lena])).toBeNull();
  });
  test("names and numbers that also belong to this booking's own people are skipped", () => {
    const own = mine("Lena Fischer, +49 151 2345 6789, see you", [{ name: "Lena Fischer", whatsapp: "+49 151 2345 6789" }]);
    expect(otherClientMention(own, [lena])).toBeNull();
  });
  test("the booking itself is skipped", () => {
    const self = make("lena-fischer-2027-01", [{ name: "Lena Fischer", whatsapp: "+49 151 2345 6789" }], { draft: "Hi Lena Fischer" });
    expect(otherClientMention(self, [self])).toBeNull();
  });
  test("a real booking ignores samples, and a sample ignores real ones", () => {
    expect(otherClientMention(mine("Lena Fischer too"), [sampleLena])).toBeNull();
    expect(otherClientMention(mine("Lena Fischer too", undefined, true), [lena])).toBeNull();
    expect(otherClientMention(mine("Lena Fischer too", undefined, true), [sampleLena])).toBe("This draft mentions another client: Lena Fischer");
  });
});

describe("the store fills otherClientWarning", () => {
  test("listBookings and readBooking compute it from every booking", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lessons-cross-"));
    cpSync(join(__dirname, "fixtures", "bookings"), dir, { recursive: true });
    const anna = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    const other = (await listBookings(dir, TEST_RULES)).find((b) => b.id === "ben-jones-2027-01");
    expect(other).toBeDefined();
    writeFileSync(
      join(dir, "zed-2027-01.md"),
      `---\nformat: 2\nclient: "Zed"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Zed","whatsapp":null,"level":null}]\nslots: []\ndraft: ${JSON.stringify(`Hi Zed, ${anna.client} is in too`)}\nsample: ${anna.sample}\n---\n`,
    );
    const rows = await listBookings(dir, TEST_RULES);
    expect(rows.find((b) => b.id === "zed-2027-01")?.otherClientWarning).toBe(`This draft mentions another client: ${anna.client}`);
    expect(rows.find((b) => b.id === "ben-jones-2027-01")?.otherClientWarning ?? null).toBeNull();
    expect((await readBooking(dir, "zed-2027-01", TEST_RULES)).otherClientWarning).toBe(`This draft mentions another client: ${anna.client}`);
  });
});
