import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { draftHash, draftSource, mayAutoReplace } from "../src/draft-by";
import { fillHeadsUp } from "../src/headsup";
import { partHash } from "../src/lessons";
import { addBookingNote, afterSendWrite, checked, createBooking, isSafeId, listBookings, patchBooking, readBooking, slug, validatePatch, writeDraftIfUnchanged } from "../src/store";
import { TEST_RULES } from "./helpers/rules";

let root: string;
let dir: string;
const NOW = new Date("2026-12-18T10:00:00Z");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lessons-"));
  dir = join(root, "bookings");
  cpSync(join(__dirname, "fixtures", "bookings"), dir, { recursive: true });
});

const file = (id: string) => readFileSync(join(dir, `${id}.md`), "utf8");
const bodyOf = (text: string) => text.slice(text.indexOf("\n---\n"));

describe("listBookings", () => {
  test("skips non-.md files and keeps going past an unparseable one", async () => {
    const rows = await listBookings(dir, TEST_RULES);
    expect(rows.map((r) => r.id)).toEqual(["anna-smith-2027-01", "ben-jones-2027-01", "broken-2027-01", "typo-2027-01"]);
    const broken = rows.find((r) => r.id === "broken-2027-01");
    expect(broken?.problems.length).toBeGreaterThan(0);
    expect(rows.find((r) => r.id === "ben-jones-2027-01")?.problems).toEqual([]);
  });
});

describe("listBookings: one bad file never hides the others", () => {
  test("a name that can't be read as a file is listed with a problem, and the rest still list", async () => {
    mkdirSync(join(dir, "folder-2027-01.md")); // readFile throws EISDIR
    const rows = await listBookings(dir, TEST_RULES);
    expect(rows.map((r) => r.id)).toEqual(["anna-smith-2027-01", "ben-jones-2027-01", "broken-2027-01", "folder-2027-01", "typo-2027-01"]);
    const folder = rows.find((r) => r.id === "folder-2027-01");
    expect(folder?.problems).toHaveLength(1);
    expect(folder?.problems[0]).toContain("Can't read folder-2027-01.md");
    expect(rows.find((r) => r.id === "anna-smith-2027-01")?.money.total).toBe(390);
  });
});

describe("ids", () => {
  test("every path refuses an unsafe id and writes nothing outside the folder", async () => {
    writeFileSync(join(root, "secret.md"), "keep");
    for (const id of ["../secret", "a/b", "Anna-2027-01", "", "-x"]) {
      expect(isSafeId(id)).toBe(false);
      await expect(readBooking(dir, id, TEST_RULES)).rejects.toThrow("Bad booking id");
      await expect(patchBooking(dir, id, { sport: "ski" }, {}, TEST_RULES)).rejects.toThrow("Bad booking id");
      await expect(addBookingNote(dir, id, "x", "2026-12-18", new Date(), TEST_RULES)).rejects.toThrow("Bad booking id");
    }
    expect(readFileSync(join(root, "secret.md"), "utf8")).toBe("keep");
  });
});

const v1 = (name: string) => readFileSync(join(__dirname, "fixtures", "v1", name), "utf8");
const legacy = (id: string) => writeFileSync(join(dir, `${id}.md`), v1(`${id}.md`));

describe("patchBooking (format 2)", () => {
  test("a stale baseHash is refused in plain words and the file is unchanged", async () => {
    const before = file("anna-smith-2027-01");
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    const baseHash = partHash(read);
    // Someone else changes the lessons meanwhile.
    await patchBooking(dir, "anna-smith-2027-01", { slots: read.slots.map((s) => ({ ...s, status: "booked" as const })) }, { now: NOW }, TEST_RULES);
    const changed = file("anna-smith-2027-01");
    expect(changed).not.toBe(before);
    await expect(patchBooking(dir, "anna-smith-2027-01", { slots: [] }, { baseHash, now: NOW }, TEST_RULES)).rejects.toThrow(
      "This booking changed while you were editing. Your change was not saved; the page now shows the latest.",
    );
    expect(file("anna-smith-2027-01")).toBe(changed);
  });

  test("the current baseHash writes guests and slots and only those (plus updated)", async () => {
    const before = file("anna-smith-2027-01");
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    const guests = [...read.guests, { id: "g3", name: "Sam", whatsapp: null, level: "beginner" as const }];
    const slots = [{ ...read.slots[0], guests: ["g1", "g3"], base: 120 }, ...read.slots.slice(1)];
    const b = await patchBooking(dir, "anna-smith-2027-01", { guests, slots }, { baseHash: partHash(read), now: NOW }, TEST_RULES);
    expect(b.guests).toHaveLength(3);
    expect(b.slots[0]).toMatchObject({ guests: ["g1", "g3"], base: 120 });
    const after = file("anna-smith-2027-01");
    const norm = (t: string) => t.replace(/^(guests|slots|updated): .*$/gm, "");
    expect(norm(after)).toBe(norm(before));
    expect(bodyOf(after)).toBe(bodyOf(before));
    expect(after).toContain('updated: "2026-12-18T10:00:00Z"');
    expect(readdirSync(dir).some((n) => n.includes(".tmp-"))).toBe(false);
  });

  test("a write to an old-format file is refused with Run bb lessons migrate", async () => {
    legacy("anna-smith-2027-01");
    const before = file("anna-smith-2027-01");
    await expect(patchBooking(dir, "anna-smith-2027-01", { sport: "ski" }, { now: NOW }, TEST_RULES)).rejects.toThrow("This booking is in the old format. Run bb lessons migrate first.");
    await expect(addBookingNote(dir, "anna-smith-2027-01", "x", "2026-12-19", NOW, TEST_RULES)).rejects.toThrow("Run bb lessons migrate");
    await expect(writeDraftIfUnchanged(dir, "anna-smith-2027-01", "Hi", { draft: "Hi Anna!\nTwo people, three lessons: $390.", draftFor: "", draftChat: { key: "g1", jid: null, phone: null } }, NOW, TEST_RULES, "ai")).rejects.toThrow("Run bb lessons migrate");
    expect(file("anna-smith-2027-01")).toBe(before);
  });

  test("a patch naming people, lessons, status or dates_wanted is refused, naming the new way", () => {
    for (const key of ["people", "lessons", "status", "dates_wanted", "price"]) {
      expect(() => validatePatch({ [key]: 2 })).toThrow('Can\'t change "' + key + '". Fields: guests, slots, client, whatsapp, sport, draft, email');
    }
    expect(() => validatePatch({ people: 2 })).toThrow(/bb lessons lesson/);
    expect(() => validatePatch({})).toThrow("Nothing to change");
  });

  test("refuses bad guests and slots and leaves the file alone", async () => {
    const before = file("anna-smith-2027-01");
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    const bad: [unknown, RegExp][] = [
      [{ slots: [{ ...read.slots[0], guests: ["g1", "g9"] }] }, /g9/],
      [{ slots: [read.slots[0], read.slots[0]] }, /same id/],
      [{ slots: [{ ...read.slots[0], date: null }] }, /needs a date/],
      [{ slots: [{ ...read.slots[0], base: -1 }] }, /price from 0 to 100000/],
      [{ slots: [{ ...read.slots[0], price: 100001 }] }, /price from 0 to 100000/],
      [{ slots: [{ ...read.slots[0], status: "planned" }] }, /status/],
      [{ guests: read.guests.slice(1) }, /The lead can.t be left out/],
      [{ guests: [] }, /The lead can.t be left out/],
      [{ slots: "nope" }, /lessons/],
    ];
    for (const [patch, why] of bad) await expect(patchBooking(dir, "anna-smith-2027-01", patch as never, { now: NOW }, TEST_RULES)).rejects.toThrow(why);
    expect(file("anna-smith-2027-01")).toBe(before);
  });

  test("changing guests[0].whatsapp also writes the top-level whatsapp, and the other way round", async () => {
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    const guests = [{ ...read.guests[0], whatsapp: "+44 7700 900999" }, ...read.guests.slice(1)];
    const b = await patchBooking(dir, "anna-smith-2027-01", { guests }, { now: NOW }, TEST_RULES);
    expect(b.whatsapp).toBe("+44 7700 900999");
    expect(file("anna-smith-2027-01")).toContain('whatsapp: "+44 7700 900999"\n');
    expect(b.problems).toEqual([]);
    const c = await patchBooking(dir, "anna-smith-2027-01", { client: "Anna S" }, { now: NOW }, TEST_RULES);
    expect(c.guests[0].name).toBe("Anna S");
    expect(c.problems).toEqual([]);
  });

  test("refuses a file whose top can't be read", async () => {
    const before = file("broken-2027-01");
    await expect(patchBooking(dir, "broken-2027-01", { sport: "ski" }, {}, TEST_RULES)).rejects.toThrow("can't be read");
    expect(file("broken-2027-01")).toBe(before);
  });

  test("a missing booking says so", async () => {
    await expect(patchBooking(dir, "nobody-2027-01", { sport: "ski" }, {}, TEST_RULES)).rejects.toThrow("No booking called nobody-2027-01");
  });
});

describe("the check that no other field changed", () => {
  const before = readFileSync(join(__dirname, "fixtures", "bookings", "anna-smith-2027-01.md"), "utf8");

  test("passes when only the named fields differ", () => {
    const after = before.replace('sport: "ski"', 'sport: "snowboard"');
    expect(checked("a", before, after, ["sport"], TEST_RULES).sport).toBe("snowboard");
  });

  test("throws, naming the field, when an unnamed field changed too", () => {
    const after = before.replace('sport: "ski"', 'sport: "snowboard"').replace('"start":"10:00","status":"offered"', '"start":"11:00","status":"offered"');
    expect(() => checked("a", before, after, ["sport"], TEST_RULES)).toThrow("this change would also alter slots");
    expect(() => checked("a", before, before.replace('"name":"Guest 2"', '"name":"Guest Two"'), ["slots"], TEST_RULES)).toThrow("this change would also alter guests");
    expect(() => checked("a", before, before.replace(/^draft_for: .*$/m, 'draft_for: "x"'), ["draft"], TEST_RULES)).toThrow("this change would also alter draft_for");
    const notes = before.replace("kids' boots", "kids' skis");
    expect(() => checked("a", before, notes, ["sport"], TEST_RULES)).toThrow("this change would also alter notes");
  });

  test("throws when the changed file no longer reads", () => {
    expect(() => checked("a", before, before.replace("client:", "client: ["), ["client"], TEST_RULES)).toThrow("would break the file");
  });
});

describe("saving a draft records the lessons it was written for", () => {
  test("a draft saved after the lessons changed is current; one saved before shows draftWarning", async () => {
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    expect(read.draftWarning).toBeNull();
    const fewer = await patchBooking(dir, "anna-smith-2027-01", { slots: read.slots.slice(0, 2) }, { now: NOW }, TEST_RULES);
    expect(fewer.draftWarning).toBe("This draft was written before the lessons changed. The total is now $280.");
    const fresh = await patchBooking(dir, "anna-smith-2027-01", { draft: "Hi, $280" }, { now: NOW }, TEST_RULES);
    expect(fresh.draftWarning).toBeNull();
    expect(fresh.draft_for).toBe("2027-01-10 10:00 ski 2 $140 | 2027-01-11 10:00 ski 2 $140");
  });

  test("a draft saved with new lessons in the same patch is current", async () => {
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    const b = await patchBooking(dir, "anna-smith-2027-01", { draft: "Hi", slots: read.slots.slice(0, 1) }, { now: NOW }, TEST_RULES);
    expect(b.draftWarning).toBeNull();
    expect(b.draft_for).toBe("2027-01-10 10:00 ski 2 $140");
  });

  test("clearing the draft clears draft_for; a patch not touching the draft leaves it", async () => {
    const keep = file("anna-smith-2027-01").match(/^draft_for: .*$/m)?.[0];
    await patchBooking(dir, "anna-smith-2027-01", { sport: "snowboard" }, { now: NOW }, TEST_RULES);
    expect(file("anna-smith-2027-01").match(/^draft_for: .*$/m)?.[0]).toBe(keep);
    const b = await patchBooking(dir, "anna-smith-2027-01", { draft: null }, { now: NOW }, TEST_RULES);
    expect(b.draft).toBeNull();
    expect(b.draft_for).toBeNull();
  });

  test("Redraft's write records the fingerprint it was built from, and refuses when the draft changed meanwhile", async () => {
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    const b = await writeDraftIfUnchanged(dir, "anna-smith-2027-01", "New draft", { draft: read.draft, draftFor: "2027-01-10 10:00 ski 2 $130", draftChat: { key: "g1", jid: null, phone: null } }, NOW, TEST_RULES, "ai");
    expect(b.draft).toBe("New draft");
    expect(b.draft_for).toBe("2027-01-10 10:00 ski 2 $130");
    expect(b.draftWarning).not.toBeNull();
    await expect(writeDraftIfUnchanged(dir, "anna-smith-2027-01", "Other", { draft: read.draft, draftFor: "", draftChat: { key: "g1", jid: null, phone: null } }, NOW, TEST_RULES, "ai")).rejects.toThrow("The draft was changed while Redraft was writing");
  });
});

describe("a file saved with Windows (CRLF) line endings", () => {
  const crlf = (id: string) => writeFileSync(join(dir, `${id}.md`), file(id).replace(/\n/g, "\r\n"));

  test("lists and reads with no problem", async () => {
    crlf("anna-smith-2027-01");
    expect((await readBooking(dir, "anna-smith-2027-01", TEST_RULES)).problems).toEqual([]);
    expect((await listBookings(dir, TEST_RULES)).find((r) => r.id === "anna-smith-2027-01")?.money.total).toBe(390);
  });

  test("a patch and a note work and keep the CRLF endings", async () => {
    crlf("anna-smith-2027-01");
    const b = await patchBooking(dir, "anna-smith-2027-01", { sport: "snowboard" }, { now: NOW }, TEST_RULES);
    expect(b.sport).toBe("snowboard");
    const n = await addBookingNote(dir, "anna-smith-2027-01", "hello", "2026-12-19", NOW, TEST_RULES);
    expect(n.notes).toContain("- 2026-12-19: hello");
    expect(file("anna-smith-2027-01").replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });
});

describe("addBookingNote", () => {
  test("appends one dated line and changes no field", async () => {
    const before = file("anna-smith-2027-01");
    const b = await addBookingNote(dir, "anna-smith-2027-01", "asked about boots", "2026-12-19", NOW, TEST_RULES);
    expect(b.notes).toBe("- 2026-12-18: asked about kids' boots.\n- 2026-12-19: asked about boots");
    expect(b.status).toBe("offered");
    expect(b.slots).toHaveLength(3);
    expect(file("anna-smith-2027-01").startsWith("---\n")).toBe(true);
    expect(before.length).toBeLessThan(file("anna-smith-2027-01").length);
  });

  test("a note typed over several lines is saved as one line", async () => {
    const b = await addBookingNote(dir, "ben-jones-2027-01", "wants mornings\nand a lift pass\n## Extra", "2026-12-19", NOW, TEST_RULES);
    expect(b.notes).toBe("- 2026-12-19: wants mornings and a lift pass ## Extra");
    expect(file("ben-jones-2027-01").split("\n").filter((l) => l.startsWith("## "))).toEqual(["## Notes"]);
  });
});

describe("createBooking", () => {
  test("creates <client-slug>-<yyyy-mm>.md", async () => {
    const b = await createBooking(dir, { client: "Zoë O'Neil", sport: "snowboard", whatsapp: "+1 555 0100" }, NOW, TEST_RULES, "UTC");
    expect(b.id).toBe("zoe-oneil-2026-12");
    expect(existsSync(join(dir, "zoe-oneil-2026-12.md"))).toBe(true);
    const read = await readBooking(dir, "zoe-oneil-2026-12", TEST_RULES);
    expect(read).toMatchObject({ client: "Zoë O'Neil", sport: "snowboard", status: "new", people: 0, lessons: 0, whatsapp: "+1 555 0100", legacy: false, slots: [] });
    expect(read.guests).toEqual([{ id: "g1", name: "Zoë O'Neil", whatsapp: "+1 555 0100", level: null }]);
    expect(read.money.total).toBe(0);
    expect(file("zoe-oneil-2026-12")).toMatch(/^---\nformat: 2\n/);
    expect(readdirSync(dir).some((n) => n.includes(".tmp-"))).toBe(false);
  });

  test("never fails on a taken id: the same client and month get -2, then -3", async () => {
    const first = await createBooking(dir, { client: "Cara Lou" }, NOW, TEST_RULES, "UTC");
    const before = file("cara-lou-2026-12");
    const second = await createBooking(dir, { client: "Cara Lou", sport: "ski" }, NOW, TEST_RULES, "UTC");
    expect([first.id, second.id]).toEqual(["cara-lou-2026-12", "cara-lou-2026-12-2"]);
    expect(file("cara-lou-2026-12")).toBe(before);
    expect(second.sport).toBe("ski");
    expect(readdirSync(dir).some((n) => n.includes(".tmp-"))).toBe(false);
  });

  test("three collisions in a row give -2, -3 and -4, all safe ids, nothing overwritten", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push((await createBooking(dir, { client: "Cara Lou", whatsapp: `+1555000${i}` }, NOW, TEST_RULES, "UTC")).id);
    expect(ids).toEqual(["cara-lou-2026-12", "cara-lou-2026-12-2", "cara-lou-2026-12-3", "cara-lou-2026-12-4"]);
    expect(ids.every(isSafeId)).toBe(true);
    ids.forEach((id, i) => expect(file(id)).toContain(`whatsapp: "+1555000${i}"`));
  });

  test("a Cyrillic name uses client as the slug and keeps the real name", async () => {
    const a = await createBooking(dir, { client: "Иван Петров" }, NOW, TEST_RULES, "UTC");
    const b = await createBooking(dir, { client: "Ольга" }, NOW, TEST_RULES, "UTC");
    expect([a.id, b.id]).toEqual(["client-2026-12", "client-2026-12-2"]);
    expect(a.client).toBe("Иван Петров");
    expect((await readBooking(dir, "client-2026-12-2", TEST_RULES)).client).toBe("Ольга");
  });

  test("a Georgian name does the same", async () => {
    const a = await createBooking(dir, { client: "თაკო" }, NOW, TEST_RULES, "UTC");
    const b = await createBooking(dir, { client: "ნინო" }, NOW, TEST_RULES, "UTC");
    expect([a.id, b.id]).toEqual(["client-2026-12", "client-2026-12-2"]);
    expect((await readBooking(dir, a.id, TEST_RULES)).client).toBe("თაკო");
  });

  test("a second trip by the same client in a later month starts at the plain id again", async () => {
    await createBooking(dir, { client: "Cara Lou" }, NOW, TEST_RULES, "UTC");
    const later = await createBooking(dir, { client: "Cara Lou" }, new Date("2027-01-05T10:00:00Z"), TEST_RULES, "UTC");
    expect(later.id).toBe("cara-lou-2027-01");
  });

  test("the month in the id is the month in settings.md's time zone", async () => {
    const newYear = new Date("2026-12-31T20:00:00Z"); // already 2027-01-01 in Auckland
    expect((await createBooking(dir, { client: "Cara Lou" }, newYear, TEST_RULES, "Pacific/Auckland")).id).toBe("cara-lou-2027-01");
    expect((await createBooking(dir, { client: "Ben Jones" }, newYear, TEST_RULES, "UTC")).id).toBe("ben-jones-2026-12");
  });

  test("a long name or WhatsApp value is refused, like a patch", async () => {
    await expect(createBooking(dir, { client: "x".repeat(121) }, NOW, TEST_RULES, "UTC")).rejects.toThrow("at most 120");
    await expect(createBooking(dir, { client: "Cara", whatsapp: "9".repeat(121) }, NOW, TEST_RULES, "UTC")).rejects.toThrow("at most 120");
    expect((await createBooking(dir, { client: "x".repeat(120), whatsapp: "+".concat("9".repeat(119)) }, NOW, TEST_RULES, "UTC")).client).toHaveLength(120);
    expect(readdirSync(dir).some((n) => n.includes(".tmp-"))).toBe(false);
  });

  test("a new file never holds a price", async () => {
    const b = await createBooking(dir, { client: "Dana", sport: "ski" }, NOW, TEST_RULES, "UTC");
    expect(file(b.id)).not.toMatch(/^price\s*:/im);
    expect(b.money.total).toBe(0);
  });

  test("slug is always a safe id", () => {
    for (const name of ["../x", "ÅÄÖ", "   ", "A/B C", "x".repeat(200)]) {
      expect(isSafeId(`${slug(name)}-2026-12`)).toBe(true);
    }
  });
});

describe("review 2c-2 fixes", () => {
  const anna = () => file("anna-smith-2027-01");
  const write = (text: string) => writeFileSync(join(dir, "anna-smith-2027-01.md"), text);
  // A page-shaped save: change lesson l1's status, sending the whole part as the page read it.
  const pageSave = async () => {
    const b = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    return patchBooking(dir, "anna-smith-2027-01", { guests: b.guests, slots: b.slots.map((s) => (s.id === "l1" ? { ...s, status: "booked" as const } : s)) }, { baseHash: partHash(b), now: NOW }, TEST_RULES);
  };

  test.each([
    ["an unknown lesson status", (t: string) => t.replace('"id":"l2","date":"2027-01-11","start":"10:00","status":"offered"', '"id":"l2","date":"2027-01-11","start":"10:00","status":"confirmed"')],
    ["an unknown guest on a lesson", (t: string) => t.replace('"id":"l2","date":"2027-01-11","start":"10:00","status":"offered","sport":"ski","guests":["g1","g2"]', '"id":"l2","date":"2027-01-11","start":"10:00","status":"offered","sport":"ski","guests":["g1","g7"]')],
    ["a price override that is not a number", (t: string) => t.replace('"id":"l2","date":"2027-01-11","start":"10:00","status":"offered","sport":"ski","guests":["g1","g2"]', '"id":"l2","date":"2027-01-11","start":"10:00","status":"offered","sport":"ski","guests":["g1","g2"],"base":"90"')],
    ["a bad date", (t: string) => t.replace('"id":"l2","date":"2027-01-11"', '"id":"l2","date":"2027-13-11"')],
    ["a duplicate lesson id", (t: string) => t.replace('"id":"l3"', '"id":"l2"')],
  ])("I4: %s elsewhere in the file refuses lesson and people writes, naming the lesson, and writes nothing", async (_why, edit) => {
    write(edit(anna()));
    const before = anna();
    await expect(pageSave()).rejects.toThrow(/Lesson l2.*ask Claude/s);
    expect(anna()).toBe(before);
  });

  test("I4: a first person who doesn't match the client refuses lesson writes; the client's number is not silently undone", async () => {
    write(anna().replace('whatsapp: "+44 7700 900123"', 'whatsapp: "+44 7700 900999"'));
    const before = anna();
    await expect(pageSave()).rejects.toThrow(/first person.*ask Claude/s);
    expect(anna()).toBe(before);
  });

  test("I4: a problem that a save keeps as it is (a guest number with no country code) does not block", async () => {
    write(anna().replace('"name":"Guest 2","whatsapp":null', '"name":"Guest 2","whatsapp":"555 12 34"'));
    expect((await pageSave()).slots[0].status).toBe("booked");
    expect(anna()).toContain('"whatsapp":"555 12 34"');
  });

  test.each([["a double space", "Anna  Smith"], ["a non-breaking space", "Anna\u00a0Smith"], ["a thin space", "Anna\u2009Smith"]])("I5: a client name with %s does not block lesson writes", async (_why, name) => {
    write(anna().split('"Anna Smith"').join(JSON.stringify(name)));
    expect((await readBooking(dir, "anna-smith-2027-01", TEST_RULES)).problems).toEqual([]);
    const b = await pageSave();
    expect(b.slots[0].status).toBe("booked");
    expect(b.problems).toEqual([]);
    expect(b.client).toBe(b.guests[0].name);
  });

  test("I5: set client with a double space is not refused", async () => {
    const b = await patchBooking(dir, "anna-smith-2027-01", { client: "Anna  S" }, { now: NOW }, TEST_RULES);
    expect(b.client).toBe(b.guests[0].name);
    expect(b.problems).toEqual([]);
  });
});

describe("reply_to on a booking", () => {
  const tag = { from_me: false, at: "2026-12-18T06:14:00.000Z", kind: "text" as const, text: "Can we do the 14th?" };
  test("patchBooking writes reply_to and leaves the draft byte-identical", async () => {
    const draftLine = file("ben-jones-2027-01").match(/^draft: .*$/m)?.[0];
    const b = await patchBooking(dir, "ben-jones-2027-01", { reply_to: tag }, { now: NOW }, TEST_RULES);
    expect(b.reply_to).toEqual(tag);
    expect(file("ben-jones-2027-01").match(/^draft: .*$/m)?.[0]).toBe(draftLine);
    expect((await readBooking(dir, "ben-jones-2027-01", TEST_RULES)).reply_to).toEqual(tag);
  });
  test("reply_to: null removes the tag", async () => {
    await patchBooking(dir, "ben-jones-2027-01", { reply_to: tag }, { now: NOW }, TEST_RULES);
    const b = await patchBooking(dir, "ben-jones-2027-01", { reply_to: null }, { now: NOW }, TEST_RULES);
    expect(b.reply_to).toBeNull();
  });
  test("saving or clearing the draft keeps the tag", async () => {
    await patchBooking(dir, "ben-jones-2027-01", { reply_to: tag }, { now: NOW }, TEST_RULES);
    expect((await patchBooking(dir, "ben-jones-2027-01", { draft: "New words" }, { now: NOW }, TEST_RULES)).reply_to).toEqual(tag);
    expect((await patchBooking(dir, "ben-jones-2027-01", { draft: null }, { now: NOW }, TEST_RULES)).reply_to).toEqual(tag);
  });
  test("a long text is cut to 200 characters on save; a bad tag is refused in plain words", async () => {
    const b = await patchBooking(dir, "ben-jones-2027-01", { reply_to: { ...tag, text: "x".repeat(500) } }, { now: NOW }, TEST_RULES);
    expect(b.reply_to?.text).toHaveLength(200);
    expect(() => validatePatch({ reply_to: "hi" })).toThrow("reply");
    expect(() => validatePatch({ reply_to: { ...tag, at: "soon" } })).toThrow("reply");
    expect(() => validatePatch({ reply_to: { ...tag, kind: "fax" } })).toThrow("reply");
    expect(() => validatePatch({ reply_to: { ...tag, extra: 1 } })).toThrow("reply");
  });
});

describe("a hand save of the draft checks the draft it started from", () => {
  test("baseDraft that no longer matches is refused and the newer draft stays", async () => {
    await patchBooking(dir, "ben-jones-2027-01", { draft: "From Dispatch" }, { now: NOW }, TEST_RULES);
    await expect(patchBooking(dir, "ben-jones-2027-01", { draft: "Mine" }, { now: NOW, baseDraft: "Old" }, TEST_RULES)).rejects.toThrow("changed while you were editing");
    expect((await readBooking(dir, "ben-jones-2027-01", TEST_RULES)).draft).toBe("From Dispatch");
  });
  test("a matching baseDraft saves; null matches no draft", async () => {
    await patchBooking(dir, "ben-jones-2027-01", { draft: null }, { now: NOW }, TEST_RULES);
    expect((await patchBooking(dir, "ben-jones-2027-01", { draft: "Mine" }, { now: NOW, baseDraft: null }, TEST_RULES)).draft).toBe("Mine");
    expect((await patchBooking(dir, "ben-jones-2027-01", { draft: "Mine 2" }, { now: NOW, baseDraft: "Mine" }, TEST_RULES)).draft).toBe("Mine 2");
  });
});

describe("an old lesson at an odd start (review I1)", () => {
  const odd = () => {
    const text = file("anna-smith-2027-01").replace(/"start":"\d\d:\d\d"/, '"start":"10:22"');
    writeFileSync(join(dir, "anna-smith-2027-01.md"), text);
    return text;
  };
  test("its other fields still save, it can be moved to a usual start, and it is no problem", async () => {
    odd();
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    expect(read.slots[0].start).toBe("10:22");
    expect([read.problems, read.partProblems]).toEqual([[], []]);
    const done = await patchBooking(dir, "anna-smith-2027-01", { slots: read.slots.map((s, i) => (i === 0 ? { ...s, status: "done" as const } : s)) }, { baseHash: partHash(read), now: NOW }, TEST_RULES);
    expect(done.slots[0]).toMatchObject({ status: "done", start: "10:22" });
    const moved = await patchBooking(dir, "anna-smith-2027-01", { slots: done.slots.map((s, i) => (i === 0 ? { ...s, start: "10:00" } : s)) }, { baseHash: partHash(done), now: NOW }, TEST_RULES);
    expect(moved.slots[0].start).toBe("10:00");
  });
  test("another time with its own length is written, and taken off again", async () => {
    odd();
    const read = await readBooking(dir, "anna-smith-2027-01", TEST_RULES);
    const own = await patchBooking(dir, "anna-smith-2027-01", { slots: read.slots.map((s, i) => (i === 0 ? { ...s, start: "10:30", minutes: 150 } : s)) }, { baseHash: partHash(read), now: NOW }, TEST_RULES);
    expect(own.slots[0]).toMatchObject({ start: "10:30", minutes: 150 });
    expect(file("anna-smith-2027-01")).toContain('"start":"10:30","minutes":150');
    // Another length is another booking: a page that saw the old one is refused.
    await expect(patchBooking(dir, "anna-smith-2027-01", { slots: read.slots }, { baseHash: partHash(read), now: NOW }, TEST_RULES)).rejects.toThrow();
    const { minutes: _, ...usual } = own.slots[0];
    await patchBooking(dir, "anna-smith-2027-01", { slots: [{ ...usual, start: "10:00" }, ...own.slots.slice(1)] }, { baseHash: partHash(own), now: NOW }, TEST_RULES);
    expect(file("anna-smith-2027-01")).not.toContain("minutes");
  });
});

describe("validatePatch, people and chats fields", () => {
  const grp = { id: "c1", jid: "120363000000000001@g.us", name: "Zermatt Jan" };
  test("accepts groups, chat, draft_chat, past_guests", () => {
    const out = validatePatch({ groups: [grp], chat: "c1", draft_chat: null, past_guests: [{ id: "g3", name: "Old Pal", whatsapp: null }] });
    expect(out.groups).toEqual([grp]);
    expect(out.chat).toBe("c1");
    expect(out.draft_chat).toBeNull();
    expect(out.past_guests).toEqual([{ id: "g3", name: "Old Pal", whatsapp: null }]);
  });
  test("refuses a bad group, chat or past guest", () => {
    expect(() => validatePatch({ groups: [{ ...grp, jid: "1@s.whatsapp.net" }] })).toThrow();
    expect(() => validatePatch({ chat: "lead" })).toThrow();
    expect(() => validatePatch({ past_guests: [{ id: "x", name: "A" }] })).toThrow();
  });
  test("reply_to keeps a chat", () => {
    const tag = { from_me: false, at: "2026-12-20T10:00:00Z", kind: "text", text: "hi", chat: "c1" };
    expect(validatePatch({ reply_to: tag }).reply_to).toEqual(tag);
    expect(() => validatePatch({ reply_to: { ...tag, chat: "zz" } })).toThrow();
  });
});

describe("where a draft goes is never guessed (final review C1, store check)", () => {
  const JID = "120363000000000001@g.us";
  const fam = (extra = "", guests = '[{"id":"g1","name":"Cara","whatsapp":"+44 7700 900456","level":null},{"id":"g2","name":"Nino","whatsapp":"+999 555 000002","level":null},{"id":"g3","name":"Dato","whatsapp":null,"level":null}]') =>
    writeFileSync(
      join(dir, "fam-2027-01.md"),
      `---\nformat: 2\nclient: "Cara"\nwhatsapp: "+44 7700 900456"\nsport: "ski"\nguests: ${guests}\nslots: []\ngroups: [{"id":"c1","jid":"${JID}","name":"Zermatt Jan"}]\ndraft: null\nemail: null\nsample: false\n${extra}created: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
    );
  const NOT_HERE = "That chat isn't on this booking.";
  const GONE = "The chat this draft was for is no longer on this booking. Nothing was saved.";

  test("a page save naming a chat the booking doesn't have is refused and writes nothing", async () => {
    fam();
    const before = file("fam-2027-01");
    await expect(patchBooking(dir, "fam-2027-01", { draft: "Hi all", draft_chat: "c7" }, { now: NOW }, TEST_RULES)).rejects.toThrow(NOT_HERE);
    await expect(patchBooking(dir, "fam-2027-01", { draft: "Hi", draft_chat: "g9" }, { now: NOW }, TEST_RULES)).rejects.toThrow(NOT_HERE);
    // Dato has no number, so no tab: a draft can't be written there by hand.
    await expect(patchBooking(dir, "fam-2027-01", { draft: "Hi Dato", draft_chat: "g3" }, { now: NOW }, TEST_RULES)).rejects.toThrow(NOT_HERE);
    expect(file("fam-2027-01")).toBe(before);
    expect((await patchBooking(dir, "fam-2027-01", { draft: "Hi all", draft_chat: "c1" }, { now: NOW }, TEST_RULES)).draft_chat).toBe("c1");
    expect((await patchBooking(dir, "fam-2027-01", { draft: "Hi Nino", draft_chat: "g2" }, { now: NOW }, TEST_RULES)).draft_chat).toBe("g2");
  });

  test("making someone else lead pins a draft to an old lead with no number; naming them by hand is refused", async () => {
    const noNumber = '[{"id":"g1","name":"Cara","whatsapp":null,"level":null},{"id":"g2","name":"Nino","whatsapp":"+999 555 000002","level":null}]';
    fam("", noNumber);
    writeFileSync(join(dir, "fam-2027-01.md"), file("fam-2027-01").replace("draft: null", 'draft: "Hi Cara"').replace('whatsapp: "+44 7700 900456"\nsport', "whatsapp: null\nsport"));
    const read = await readBooking(dir, "fam-2027-01", TEST_RULES);
    expect(read.draft).toBe("Hi Cara");
    await expect(patchBooking(dir, "fam-2027-01", { draft: "Hi Cara", draft_chat: "g1" }, { now: NOW }, TEST_RULES)).rejects.toThrow(NOT_HERE);
    const out = await patchBooking(dir, "fam-2027-01", { guests: [read.guests[1], read.guests[0]], draft_chat: "g1" }, { now: NOW, baseHash: partHash(read) }, TEST_RULES);
    expect(out.client).toBe("Nino");
    expect(out.draft_chat).toBe("g1");
  });

  test("Redraft's write for a chat that went away meanwhile writes nothing", async () => {
    fam();
    const read = await readBooking(dir, "fam-2027-01", TEST_RULES);
    // Unlinked while the AI wrote.
    writeFileSync(join(dir, "fam-2027-01.md"), file("fam-2027-01").replace(/^groups: .*\n/m, ""));
    const before = file("fam-2027-01");
    await expect(writeDraftIfUnchanged(dir, "fam-2027-01", "Hi all", { draft: read.draft, draftFor: "", draftChat: { key: "c1", jid: JID, phone: null } }, NOW, TEST_RULES, "ai")).rejects.toThrow(GONE);
    expect(file("fam-2027-01")).toBe(before);
  });

  test("Redraft's write for a group whose id now belongs to another group writes nothing", async () => {
    fam();
    const read = await readBooking(dir, "fam-2027-01", TEST_RULES);
    writeFileSync(join(dir, "fam-2027-01.md"), file("fam-2027-01").replace(JID, "120363000000000002@g.us"));
    const before = file("fam-2027-01");
    await expect(writeDraftIfUnchanged(dir, "fam-2027-01", "Hi all", { draft: read.draft, draftFor: "", draftChat: { key: "c1", jid: JID, phone: null } }, NOW, TEST_RULES, "ai")).rejects.toThrow(GONE);
    expect(file("fam-2027-01")).toBe(before);
  });

  test("Redraft's write for a person whose number changed meanwhile writes nothing; for a chat still there it saves", async () => {
    fam();
    const read = await readBooking(dir, "fam-2027-01", TEST_RULES);
    await expect(writeDraftIfUnchanged(dir, "fam-2027-01", "Hi Nino", { draft: read.draft, draftFor: "", draftChat: { key: "g2", jid: null, phone: "999555000099" } }, NOW, TEST_RULES, "ai")).rejects.toThrow(GONE);
    const b = await writeDraftIfUnchanged(dir, "fam-2027-01", "Hi Nino", { draft: read.draft, draftFor: "", draftChat: { key: "g2", jid: null, phone: "999555000002" } }, NOW, TEST_RULES, "ai");
    expect(b.draft_chat).toBe("g2");
  });

  test("a file naming a draft chat that isn't there keeps the draft and the key, with a problem line", async () => {
    fam('draft_chat: "c7"\n');
    writeFileSync(join(dir, "fam-2027-01.md"), file("fam-2027-01").replace("draft: null", 'draft: "Hi all"'));
    const b = await readBooking(dir, "fam-2027-01", TEST_RULES);
    expect(b.draft).toBe("Hi all");
    expect(b.draft_chat).toBe("c7");
    expect(b.problems.some((p) => p.includes("c7"))).toBe(true);
    // Other saves keep it as it is.
    expect((await patchBooking(dir, "fam-2027-01", { email: "c@x.com" }, { now: NOW }, TEST_RULES)).draft_chat).toBe("c7");
    // Saving the draft on a tab moves it there.
    expect((await patchBooking(dir, "fam-2027-01", { draft: "Hi Nino", draft_chat: "g2" }, { now: NOW, baseDraft: "Hi all" }, TEST_RULES)).draft_chat).toBe("g2");
  });

  test("a change that would give a lost draft chat's id to a new person is refused", async () => {
    fam('draft_chat: "g4"\n');
    writeFileSync(join(dir, "fam-2027-01.md"), file("fam-2027-01").replace("draft: null", 'draft: "Hi Luka"'));
    const read = await readBooking(dir, "fam-2027-01", TEST_RULES);
    const guests = [...read.guests, { id: "g4", name: "Mari", whatsapp: "+999 555 000004", level: null }];
    await expect(patchBooking(dir, "fam-2027-01", { guests }, { now: NOW, baseHash: partHash(read) }, TEST_RULES)).rejects.toThrow("g4");
  });

  test("a person can't vanish: an id left out of the people must go to the people taken off", async () => {
    fam();
    const read = await readBooking(dir, "fam-2027-01", TEST_RULES);
    const before = file("fam-2027-01");
    await expect(patchBooking(dir, "fam-2027-01", { guests: read.guests.filter((g) => g.id !== "g2") }, { now: NOW, baseHash: partHash(read) }, TEST_RULES)).rejects.toThrow("Nino");
    expect(file("fam-2027-01")).toBe(before);
    // Taken off properly: they go to past_guests.
    const out = await patchBooking(dir, "fam-2027-01", { guests: read.guests.filter((g) => g.id !== "g2"), past_guests: [{ id: "g2", name: "Nino", whatsapp: "+999 555 000002" }] }, { now: NOW, baseHash: partHash(read) }, TEST_RULES);
    expect(out.past_guests.map((g) => g.id)).toEqual(["g2"]);
  });

  test("the lead can't be left out, in the lead's words", async () => {
    fam();
    const read = await readBooking(dir, "fam-2027-01", TEST_RULES);
    await expect(patchBooking(dir, "fam-2027-01", { guests: read.guests.slice(1), past_guests: [{ id: "g1", name: "Cara", whatsapp: null }] }, { now: NOW, baseHash: partHash(read) }, TEST_RULES)).rejects.toThrow(
      "The lead can't be left out. Make someone else lead first.",
    );
  });
});

describe("the heads-up list", () => {
  const put = (id: string, client: string, status: string) =>
    writeFileSync(
      join(dir, `${id}.md`),
      `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-03-05","start":"10:00","status":"${status}","sport":"ski","guests":["g1"]}]\nsample: false\n---\n`,
    );

  test("the lines are never written into a booking file", async () => {
    put("anna-a-2027-03", "Anna Smith", "offered");
    put("ben-b-2027-03", "Ben Jones", "booked");
    const rows = await listBookings(dir, TEST_RULES);
    fillHeadsUp(rows, [], null, TEST_RULES.lessonMinutes);
    const anna = rows.find((b) => b.id === "anna-a-2027-03")!;
    expect(anna.headsUp.l1).toHaveLength(1);
    await patchBooking(dir, anna.id, { sport: "snowboard", slots: anna.slots }, { baseHash: partHash(anna) }, TEST_RULES);
    expect(file(anna.id)).toContain("snowboard");
    expect(file(anna.id)).not.toMatch(/headsUp|same-time|Ben Jones/);
  });
});

describe("draft_by: who made the saved draft", () => {
  const ID = "anna-smith-2027-01";
  const read = () => readBooking(dir, ID, TEST_RULES);
  const toAnna = { key: "g1", jid: null, phone: null };

  test("a page save records you and the text's hash", async () => {
    const b = await patchBooking(dir, ID, { draft: "Hi Anna" }, { now: NOW }, TEST_RULES);
    expect(b.draft_by).toEqual({ by: "you", hash: draftHash("Hi Anna") });
    expect((await read()).draft_by).toEqual({ by: "you", hash: draftHash("Hi Anna") });
  });

  test("patchBooking records the source it is given, and writeDraftIfUnchanged records its own", async () => {
    const a = await patchBooking(dir, ID, { draft: "From the Agent" }, { now: NOW, by: "agent" }, TEST_RULES);
    expect(a.draft_by).toEqual({ by: "agent", hash: draftHash("From the Agent") });
    const b = await writeDraftIfUnchanged(dir, ID, "Made alone", { draft: a.draft, draftFor: "", draftChat: toAnna }, NOW, TEST_RULES, "auto");
    expect(b.draft_by).toEqual({ by: "auto", hash: draftHash("Made alone") });
    expect(mayAutoReplace(await read())).toBe(true);
  });

  test("the hash is of the draft as it reads back, so a blank draft records none", async () => {
    const b = await patchBooking(dir, ID, { draft: "   " }, { now: NOW }, TEST_RULES);
    expect(b.draft).toBeNull();
    expect(b.draft_by).toBeNull();
  });

  test("clearing a draft clears draft_by", async () => {
    await patchBooking(dir, ID, { draft: "Hi" }, { now: NOW }, TEST_RULES);
    const b = await patchBooking(dir, ID, { draft: null }, { now: NOW }, TEST_RULES);
    expect(b.draft_by).toBeNull();
    expect(file(ID)).toContain("draft_by: null");
  });

  test("after a send, draft_by is gone with the draft", async () => {
    await patchBooking(dir, ID, { draft: "Hi" }, { now: NOW }, TEST_RULES);
    await afterSendWrite(dir, ID, { text: "Hi", replied: false }, "Sent", "2026-12-18", NOW);
    expect(await read()).toMatchObject({ draft: null, draft_by: null });
  });

  test("a draft edited in the file by hand reads as you", async () => {
    await patchBooking(dir, ID, { draft: "Made alone" }, { now: NOW, by: "auto" }, TEST_RULES);
    writeFileSync(join(dir, `${ID}.md`), file(ID).replace('draft: "Made alone"', 'draft: "Made alone, then edited"'));
    const b = await read();
    expect(draftSource(b)).toBe("you");
    expect(mayAutoReplace(b)).toBe(false);
  });

  test("a file with no draft_by reads as you, with no problem line; an unreadable one too", async () => {
    expect(file(ID)).not.toContain("draft_by");
    const b = await read();
    expect(b.problems).toEqual([]);
    expect(b.draft_by).toBeNull();
    expect(draftSource(b)).toBe("you");
    writeFileSync(join(dir, `${ID}.md`), file(ID).replace("\ndraft:", '\ndraft_by: "auto"\ndraft:'));
    expect(await read()).toMatchObject({ draft_by: null, problems: [] });
  });

  test("draft_by can't be set through a patch", () => {
    expect(() => validatePatch({ draft_by: { by: "auto", hash: "2:00000000" } })).toThrow('Can\'t change "draft_by"');
  });

  test("a note or another write leaves draft_by alone, and one that alters it unnamed is refused", async () => {
    await patchBooking(dir, ID, { draft: "Hi" }, { now: NOW, by: "auto" }, TEST_RULES);
    const line = file(ID).match(/^draft_by: .*$/m)?.[0];
    await addBookingNote(dir, ID, "x", "2026-12-18", NOW, TEST_RULES);
    await patchBooking(dir, ID, { sport: "snowboard" }, { now: NOW }, TEST_RULES);
    expect(file(ID).match(/^draft_by: .*$/m)?.[0]).toBe(line);
    const before = file(ID);
    const after = before.replace(/^draft_by: .*$/m, "draft_by: null");
    expect(() => checked(ID, before, after, ["updated"], TEST_RULES)).toThrow("would also alter draft_by");
  });
});
