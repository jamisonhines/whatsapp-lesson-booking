import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { readReplyTo } from "../src/chat";
import { patchBooking } from "../src/store";
import { appendNote, bookingStatus, isSafeId, lessonsFingerprint, newBookingText, parseBooking, patchBookingText, type Lesson } from "../src/booking";
import { FRIEND_RULES, pb, TEST_RULES } from "./helpers/rules";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", "bookings", name), "utf8");
const v1 = (name: string) => readFileSync(join(__dirname, "fixtures", "v1", name), "utf8");

const MAYA = `---
format: 2
client: "Maya Torres"
whatsapp: "+15550100101"
sport: "snowboard"
guests: [{"id":"g1","name":"Maya Torres","whatsapp":"+15550100101","level":"beginner"},{"id":"g2","name":"Daniel Kim","whatsapp":null,"level":null}]
slots: [{"id":"l1","date":"2027-01-05","start":"10:00","status":"paid","sport":"snowboard","guests":["g1","g2"],"meeting_point":"Gondola 1, bottom station"},{"id":"l2","date":"2027-01-07","start":"10:00","status":"booked","sport":"snowboard","guests":["g1"],"base":120}]
draft: null
email: null
sample: false
created: "2026-12-18T09:00:00Z"
updated: "2026-12-18T09:00:00Z"
---

## Notes

- 2026-12-18: likes mornings.
`;

/** A v2 file with these guests and slots (JSON), the rest as in MAYA. */
const v2 = (guests: unknown[], slots: unknown[], extra = "") =>
  `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: "+15550100101"\nsport: "snowboard"\nguests: ${JSON.stringify(guests)}\nslots: ${JSON.stringify(slots)}\n${extra}---\n\n## Notes\n`;
const G1 = { id: "g1", name: "Maya Torres", whatsapp: "+15550100101", level: null };
const G = (n: number) => ({ id: `g${n}`, name: `Person ${n}`, whatsapp: null, level: null });
const S = (over: Partial<Lesson> = {}) => ({ id: "l1", date: "2027-01-05", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1"], ...over });

describe("parseBooking, format 2", () => {
  test("a full v2 file parses with derived money, status and sport", () => {
    const b = pb("maya-torres-2027-01", MAYA);
    expect(b.guests).toHaveLength(2);
    expect(b.guests[0]).toEqual({ id: "g1", name: "Maya Torres", whatsapp: "+15550100101", level: "beginner" });
    expect(b.slots[1].base).toBe(120);
    expect(b.slots[0].meeting_point).toBe("Gondola 1, bottom station");
    // 2 active lessons: list base 110. l1: 110 + 30 = 140 (paid); l2: 120.
    expect(b.money).toMatchObject({ total: 260, paid: 140, due: 120 });
    expect(b.status).toBe("confirmed");
    expect(b.sports).toEqual(["snowboard"]);
    expect(b.people).toBe(2);
    expect(b.lessons).toBe(2);
    expect(b.problems).toEqual([]);
    expect(b.legacy).toBe(false);
    expect(b.notes).toBe("- 2026-12-18: likes mornings.");
  });

  test("booking status is the least advanced lesson that is not cancelled", () => {
    const st = (...s: Lesson["status"][]) => bookingStatus(s.map((status, i) => ({ ...S({ id: `l${i + 1}` }), status }) as Lesson));
    expect(st("requested", "paid")).toBe("new");
    expect(st("offered", "booked")).toBe("offered");
    expect(st("booked", "done")).toBe("confirmed");
    expect(st("done", "paid")).toBe("done");
    expect(st("paid", "paid")).toBe("paid");
    expect(st("paid", "cancelled")).toBe("paid");
    expect(st("cancelled", "cancelled")).toBe("cancelled");
    expect(st()).toBe("new");
  });

  test("a lesson naming an unknown guest keeps only known guests and says so", () => {
    const b = pb("t", v2([G1], [S({ guests: ["g1", "g7"] })]));
    expect(b.slots[0].guests).toEqual(["g1"]);
    expect(b.problems.some((p) => p.includes("unknown guest"))).toBe(true);
  });

  test("a lesson with 5 guests is priced for 4 and says so", () => {
    const b = pb("t", v2([G1, G(2), G(3), G(4), G(5)], [S({ guests: ["g1", "g2", "g3", "g4", "g5"] })]));
    expect(b.money.lessons[0].people).toBe(4);
    expect(b.money.total).toBe(200);
    expect(b.problems.some((p) => p.includes("at most 4"))).toBe(true);
  });

  test("duplicate lesson ids are flagged", () => {
    const b = pb("t", v2([G1], [S(), S({ date: "2027-01-06" })]));
    expect(b.slots).toHaveLength(2);
    expect(b.problems.some((p) => p.includes("same id"))).toBe(true);
  });

  test("a booked lesson with no date is flagged; a requested one is not", () => {
    const booked = pb("t", v2([G1], [S({ date: null, start: null })]));
    expect(booked.problems.some((p) => p.includes("no date"))).toBe(true);
    const requested = pb("t", v2([G1], [S({ date: null, start: null, status: "requested" })]));
    expect(requested.problems).toEqual([]);
    expect(requested.slots[0]).toMatchObject({ date: null, start: null, status: "requested" });
  });

  test("both sports on lessons give sports ['ski','snowboard']; no lessons gives [sport]", () => {
    const both = pb("t", v2([G1], [S({ sport: "snowboard" }), S({ id: "l2", sport: "ski" })]));
    expect(both.sports).toEqual(["ski", "snowboard"]);
    const none = pb("t", v2([G1], []));
    expect(none.sports).toEqual(["snowboard"]);
    expect(none.people).toBe(0);
    expect(none.lessons).toBe(0);
    expect(none.status).toBe("new");
  });

  test("bad price overrides, levels and statuses are flagged, never NaN", () => {
    const b = pb("t", v2([{ ...G1, level: "pro" }], [S({ base: -5 as number }), S({ id: "l2", status: "maybe" as Lesson["status"], extra: "x" as unknown as number })]));
    expect(b.guests[0].level).toBeNull();
    expect(b.slots[0].base).toBeUndefined();
    expect(b.slots[1].status).toBe("requested");
    expect(b.slots[1].extra).toBeUndefined();
    expect(Number.isNaN(b.money.total)).toBe(false);
    expect(b.problems.length).toBeGreaterThanOrEqual(3);
  });

  test("the first person must be the client", () => {
    const b = pb("t", v2([{ ...G1, name: "Someone Else" }], []));
    expect(b.problems.some((p) => p.includes("first person"))).toBe(true);
  });

  test("a v2 file with no guest list shows the client as the only person and says so", () => {
    const b = pb("t", `---\nformat: 2\nclient: "Ann"\nwhatsapp: null\nsport: "ski"\nslots: []\n---\n`);
    expect(b.guests).toEqual([{ id: "g1", name: "Ann", whatsapp: null, level: null }]);
    expect(b.problems.some((p) => p.includes("no list of people"))).toBe(true);
  });

  test("an old-format file reads through upgradeV1, is legacy, and says run bb lessons migrate", () => {
    const b = pb("anna-smith-2027-01", v1("anna-smith-2027-01.md"));
    expect(b.legacy).toBe(true);
    expect(b.problems).toEqual(["Old format: run bb lessons migrate"]);
    expect(b.guests.map((g) => g.name)).toEqual(["Anna Smith", "Guest 2"]);
    // One slot with a time, and two Requested lessons with no date for the rest of the 3 asked for.
    expect(b.slots).toEqual([
      { id: "l1", date: "2027-01-10", start: "10:00", status: "offered", sport: "ski", guests: ["g1", "g2"] },
      { id: "l2", date: null, start: null, status: "requested", sport: "ski", guests: ["g1", "g2"] },
      { id: "l3", date: null, start: null, status: "requested", sport: "ski", guests: ["g1", "g2"] },
    ]);
    expect(b.money.total).toBe(390);
    expect(b.status).toBe("new");
    expect(b.draft).toBe("Hi Anna!\nTwo people, three lessons: $390.");
    expect(b.notes).toBe("- 2026-12-18: asked about kids' boots.");
  });

  test("unreadable YAML never throws and is flagged", () => {
    const b = pb("broken-2027-01", fixture("broken-2027-01.md"));
    expect(b.client).toBe("broken-2027-01");
    expect(b.problems.length).toBeGreaterThan(0);
    expect(b.money.total).toBe(0);
  });

  test("a file with no frontmatter never throws", () => {
    const b = pb("x", "just words\n\n## Notes\n\n- a note\n");
    expect(b.problems.length).toBeGreaterThan(0);
    expect(b.notes).toBe("- a note");
  });

  test("a CRLF file reads like the same file with LF", () => {
    expect(pb("m", MAYA.replace(/\n/g, "\r\n"))).toEqual(pb("m", MAYA));
  });
});

describe("draft_for: the lessons a draft was written for", () => {
  const withDraft = (draftFor: string) => pb("t", MAYA.replace("draft: null", `draft: "Hi"\ndraft_for: ${JSON.stringify(draftFor)}`));

  test("the fingerprint lists the lessons not cancelled, sorted, with people and price", () => {
    const b = pb("t", MAYA);
    expect(lessonsFingerprint(b, "USD")).toBe("2027-01-05 10:00 snowboard 2 $140 | 2027-01-07 10:00 snowboard 1 $120");
  });

  test("fingerprint unchanged for USD", () => {
    expect(lessonsFingerprint(pb("t", MAYA), "USD")).toBe("2027-01-05 10:00 snowboard 2 $140 | 2027-01-07 10:00 snowboard 1 $120");
  });

  test("another currency is written after the price", () => {
    expect(lessonsFingerprint(pb("t", MAYA), "GEL")).toBe("2027-01-05 10:00 snowboard 2 140 GEL | 2027-01-07 10:00 snowboard 1 120 GEL");
  });

  test("the stale-draft warning names the total in the settings.md currency", () => {
    const b = parseBooking("t", MAYA.replace("draft: null", 'draft: "Hi"\ndraft_for: "x"'), FRIEND_RULES);
    expect(b.draftWarning).toBe(`This draft was written before the lessons changed. The total is now ${b.money.total} GEL.`);
  });

  test("a requested lesson with no date sorts last and reads no date, no time", () => {
    const b = pb("t", v2([G1], [S({ id: "l1", date: null, start: null, status: "requested" }), S({ id: "l2", date: "2027-01-02" })]));
    expect(lessonsFingerprint(b, "USD")).toBe("2027-01-02 10:00 snowboard 1 $110 | no date no time snowboard 1 $110");
  });

  test("a current draft has no warning", () => {
    expect(withDraft("2027-01-05 10:00 snowboard 2 $140 | 2027-01-07 10:00 snowboard 1 $120").draftWarning).toBeNull();
  });

  test("draftWarning appears when the fingerprint differs and names the new total", () => {
    expect(withDraft("2027-01-05 10:00 snowboard 1 $110").draftWarning).toBe("This draft was written before the lessons changed. The total is now $260.");
  });

  test("no draft, or no draft_for, means no warning", () => {
    expect(pb("t", MAYA.replace("draft: null", 'draft: null\ndraft_for: "x"')).draftWarning).toBeNull();
    expect(pb("t", MAYA.replace("draft: null", 'draft: "Hi"')).draftWarning).toBeNull();
  });

  test("an unreadable draft_for is flagged and the draft counts as current", () => {
    const b = pb("t", MAYA.replace("draft: null", 'draft: "Hi"\ndraft_for: {"people":2}'));
    expect(b.draftWarning).toBeNull();
    expect(b.problems.some((p) => p.includes("draft_for"))).toBe(true);
  });
});

describe("WhatsApp number problems", () => {
  const wa = (n: string) => pb("t", v2([{ ...G1, whatsapp: n }], []).replace('whatsapp: "+15550100101"', `whatsapp: ${JSON.stringify(n)}`));
  test("a number with a country code has no problem", () => {
    for (const n of ["+999 555 12 34 56", "00999555123456", "999555123456"]) expect(wa(n).problems).toEqual([]);
  });
  test("a number without one is flagged in plain words", () => {
    for (const n of ["555 12 34 56", "call me"]) {
      expect(wa(n).problems.some((p) => p.includes("Add the country code (for example +44)"))).toBe(true);
    }
  });
});

describe("a new booking file", () => {
  const text = newBookingText({ client: "Dana", sport: "ski", whatsapp: "+1 555 0100", now: "2026-12-18T10:00:00Z" });
  test("is format 2 with the client as g1, no lessons and no price", () => {
    expect(text).not.toMatch(/^price\s*:/im);
    expect(text).not.toMatch(/\$\d/);
    for (const k of ["status", "people", "lessons", "dates_wanted"]) expect(text).not.toMatch(new RegExp(`^${k}\\s*:`, "m"));
    const b = pb("dana-2026-12", text);
    expect(b.legacy).toBe(false);
    expect(b.guests).toEqual([{ id: "g1", name: "Dana", whatsapp: "+1 555 0100", level: null }]);
    expect(b.slots).toEqual([]);
    expect(b.problems).toEqual([]);
  });
});

describe("isSafeId", () => {
  test("accepts a normal id", () => {
    expect(isSafeId("anna-smith-2027-01")).toBe(true);
  });
  test.each(["../x", "a/b", "Anna-2027-01", "", "-x", "a b", "a.md"])("refuses %j", (id) => {
    expect(isSafeId(id)).toBe(false);
  });
});


describe("patchBookingText and appendNote", () => {
  test("a patch changes only the named key and keeps the body byte for byte", () => {
    const before = fixture("anna-smith-2027-01.md");
    const after = patchBookingText(before, { sport: "snowboard" });
    expect(after.slice(after.indexOf("\n---\n"))).toBe(before.slice(before.indexOf("\n---\n")));
    expect(after).toContain('sport: "snowboard"');
    expect(after.replace('sport: "snowboard"', 'sport: "ski"')).toBe(before);
  });

  test("a new note goes under ## Notes", () => {
    const after = appendNote(fixture("ben-jones-2027-01.md"), "likes powder", "2026-12-19");
    expect(pb("b", after).notes).toBe("- 2026-12-19: likes powder");
  });
});


describe("mixed line endings (N1)", () => {
  // Frontmatter: first lines CRLF, status and the closing line LF; body CRLF.
  const mixed = '---\r\nclient: "Mix"\r\nsport: "ski"\nstatus: "new"\r\npeople: 2\nlessons: 3\r\n---\r\n\r\n## Notes\r\n\n- 2026-12-18: one\r\n';

  test("a patch keeps each line's own ending: only the changed lines differ", () => {
    const patched = patchBookingText(mixed, { status: "paid", people: 3 });
    expect(patched).toBe('---\r\nclient: "Mix"\r\nsport: "ski"\nstatus: "paid"\r\npeople: 3\nlessons: 3\r\n---\r\n\r\n## Notes\r\n\n- 2026-12-18: one\r\n');
  });

  test("a new key takes the ending of the last frontmatter line", () => {
    expect(patchBookingText(mixed, { email: "a@b.co" })).toBe(mixed.replace("lessons: 3\r\n", 'lessons: 3\r\nemail: "a@b.co"\r\n'));
    const lfLast = '---\r\nclient: "Mix"\nsport: "ski"\n---\r\n';
    expect(patchBookingText(lfLast, { email: null })).toBe('---\r\nclient: "Mix"\nsport: "ski"\nemail: null\n---\r\n');
  });

  test("a note keeps the other lines' endings", () => {
    const noted = appendNote(mixed, "two", "2026-12-19");
    expect(noted.startsWith('---\r\nclient: "Mix"\r\nsport: "ski"\nstatus: "new"\r\npeople: 2\nlessons: 3\r\n---\r\n')).toBe(true);
    expect(noted).toContain("- 2026-12-18: one\r\n- 2026-12-19: two");
    expect(pb("m", noted).notes).toBe("- 2026-12-18: one\n- 2026-12-19: two");
  });
});

describe("a note keeps every existing line's own ending (m1, m2)", () => {
  const FRONT_CRLF = '---\r\nclient: "Mix"\r\nstatus: "new"\r\n---\r\n\r\n';
  const FRONT_LF = '---\nclient: "Mix"\nstatus: "new"\n---\n\n';

  test("CRLF heading, LF note lines, CRLF after: the new line takes the last note line's LF and nothing else moves", () => {
    const src = `${FRONT_CRLF}## Notes\r\n\r\n- 2026-12-18: one\n- 2026-12-18: two\n\r\n## Other\r\nx\r\n`;
    expect(appendNote(src, "three", "2026-12-19")).toBe(`${FRONT_CRLF}## Notes\r\n\r\n- 2026-12-18: one\n- 2026-12-18: two\n- 2026-12-19: three\n\r\n## Other\r\nx\r\n`);
  });

  test("LF heading, CRLF note line, LF after: the new line takes CRLF and the LF lines after stay LF", () => {
    const src = `${FRONT_LF}## Notes\n\n- 2026-12-18: one\r\n\n## Other\nx\n`;
    expect(appendNote(src, "two", "2026-12-19")).toBe(`${FRONT_LF}## Notes\n\n- 2026-12-18: one\r\n- 2026-12-19: two\r\n\n## Other\nx\n`);
  });

  test("a last note line with no ending gets the file's ending before the new line", () => {
    expect(appendNote(`${FRONT_CRLF}## Notes\r\n\r\n- 2026-12-18: one`, "two", "2026-12-19")).toBe(`${FRONT_CRLF}## Notes\r\n\r\n- 2026-12-18: one\r\n- 2026-12-19: two\r\n`);
    expect(appendNote(`${FRONT_LF}## Notes\n\n- 2026-12-18: one`, "two", "2026-12-19")).toBe(`${FRONT_LF}## Notes\n\n- 2026-12-18: one\n- 2026-12-19: two\n`);
  });

  test("an empty Notes section in a CRLF file gets a blank line and the note, both CRLF", () => {
    expect(appendNote(`${FRONT_CRLF}## Notes\r\n`, "one", "2026-12-19")).toBe(`${FRONT_CRLF}## Notes\r\n\r\n- 2026-12-19: one\r\n`);
    expect(appendNote(`${FRONT_CRLF}## Notes\r\n\r\n## Other\r\n`, "one", "2026-12-19")).toBe(`${FRONT_CRLF}## Notes\r\n\r\n- 2026-12-19: one\r\n\r\n## Other\r\n`);
  });

  test("a CRLF file with no Notes section gets the section, every new line CRLF", () => {
    const src = `${FRONT_CRLF}Some words about the client.\r\n`;
    expect(appendNote(src, "hello", "2026-12-19")).toBe(`${src}\r\n## Notes\r\n\r\n- 2026-12-19: hello\r\n`);
    // and when the last line has no ending at all
    expect(appendNote(src.slice(0, -2), "hello", "2026-12-19")).toBe(`${src}\r\n## Notes\r\n\r\n- 2026-12-19: hello\r\n`);
  });
});


describe("patching block-style fields", () => {
  const block = `---
client: "Blocky"
sport: "ski"
status: "new"
people: 2
lessons: 3
dates_wanted:
  - Jan 10
  - Jan 11

  - Jan 12
slots:
- date: "2027-01-10"
  start: "10:00"
- date: "2027-01-11"
  start: "11:00"
draft: |
  Hi there

  Second paragraph
email: null
---

## Notes
`;

  test("replacing a block list swallows all its lines and nothing after", () => {
    const after = patchBookingText(block, { dates_wanted: ["Feb 1"] });
    expect(after).toContain('dates_wanted: ["Feb 1"]\n');
    expect(after).not.toContain("Jan 10");
    expect(after).not.toContain("Jan 12");
    expect(after).toContain('slots:\n- date: "2027-01-10"');
    const raw = parseYaml(after.split("---")[1]) as Record<string, unknown>;
    expect(raw.dates_wanted).toEqual(["Feb 1"]);
    expect(raw.slots).toHaveLength(2);
    expect(raw.draft).toBe("Hi there\n\nSecond paragraph\n");
  });

  test("replacing a column-0 list and a block scalar leaves the next key alone", () => {
    const slots = patchBookingText(block, { slots: [] });
    expect(slots).toContain("slots: []\ndraft: |");
    expect(slots).not.toContain("11:00");
    const draft = patchBookingText(block, { draft: "short" });
    expect(draft).toContain('draft: "short"\nemail: null');
    expect(draft).not.toContain("Second paragraph");
  });

  test("a patch to another key keeps every block exactly as it was", () => {
    const after = patchBookingText(block, { status: "offered" });
    expect(after.replace('status: "offered"', 'status: "new"')).toBe(block);
  });
});


describe("appendNote", () => {
  test("a note typed over several lines becomes one dated line", () => {
    const after = appendNote(fixture("ben-jones-2027-01.md"), "line one\n\n  line two\n## Not a heading", "2026-12-19");
    const b = pb("b", after);
    expect(b.notes).toBe("- 2026-12-19: line one line two ## Not a heading");
    expect(after.split("\n").filter((l) => l.startsWith("## "))).toEqual(["## Notes"]);
  });
});

describe("reply_to: the chat message a draft answers", () => {
  const withReply = (line: string) => MAYA.replace("draft: null\n", `draft: null\n${line}\n`);
  test("reads reply_to and defaults it to null", () => {
    expect(pb("maya-2027-01", MAYA).reply_to).toBeNull();
    const b = pb("maya-2027-01", withReply('reply_to: {"from_me":false,"at":"2026-12-18T06:14:00.000Z","kind":"text","text":"Can we do the 14th?"}'));
    expect(b.reply_to).toEqual({ from_me: false, at: "2026-12-18T06:14:00.000Z", kind: "text", text: "Can we do the 14th?" });
    expect(b.problems).toEqual([]);
  });
  test("a bad reply_to gives a problem line and null", () => {
    for (const bad of ['reply_to: "hello"', 'reply_to: {"from_me":false,"at":"yesterday","kind":"text","text":"x"}', 'reply_to: {"from_me":"no","at":"2026-12-18T06:14:00.000Z","kind":"text","text":"x"}', 'reply_to: {"from_me":false,"at":"2026-12-18T06:14:00.000Z","kind":"fax","text":"x"}']) {
      const b = pb("maya-2027-01", withReply(bad));
      expect(b.reply_to).toBeNull();
      expect(b.problems.some((p) => p.includes("reply"))).toBe(true);
    }
  });
  test("a stored text longer than 200 characters reads as its first 200", () => {
    const b = pb("maya-2027-01", withReply(`reply_to: {"from_me":true,"at":"2026-12-18T06:14:00.000Z","kind":"text","text":"${"a".repeat(300)}"}`));
    expect(b.reply_to?.text).toHaveLength(200);
  });
});

describe("only the starts in settings.md", () => {
  test("a lesson at 11:00 gets the problem line listing the starts and keeps its time", () => {
    const b = pb("maya-torres-2027-01", v2([G1], [S({ date: "2027-01-22", start: "11:00" })]));
    expect(b.problems).toContain("Lesson l1 (Jan 22): start 11:00 is not 10:00, 12:00 or 15:00.");
    expect(b.slots[0].start).toBe("11:00");
  });
  test("after the starts change, a lesson at an old start lists the new ones and is not moved", () => {
    const b = parseBooking("maya-torres-2027-01", v2([G1], [S({ date: "2027-01-22", start: "12:00" })]), FRIEND_RULES);
    expect(b.problems).toContain("Lesson l1 (Jan 22): start 12:00 is not 10:00, 12:30 or 14:30.");
    expect(b.slots[0].start).toBe("12:00");
    expect(parseBooking("maya-torres-2027-01", v2([G1], [S({ start: "12:30" })]), FRIEND_RULES).problems).toEqual([]);
  });
  test("a lesson at an odd start gets a problem line and keeps its time", () => {
    const b = pb("maya-torres-2027-01", v2([G1], [S({ date: "2027-01-22", start: "10:22" })]));
    expect(b.problems.join("\n")).toContain("Lesson l1 (Jan 22): start 10:22 is not 10:00, 12:00 or 15:00.");
    expect(b.slots[0].start).toBe("10:22");
  });
  test("a lesson that is over or cancelled keeps an old start without a problem line; one still coming has it", () => {
    const line = "Lesson l1 (Jan 22): start 09:00 is not 10:00, 12:00 or 15:00.";
    const at = (status: Lesson["status"]) => pb("maya-torres-2027-01", v2([G1], [S({ date: "2027-01-22", start: "09:00", status })]));
    for (const status of ["done", "paid", "cancelled"] as const) expect(at(status).problems).toEqual([]);
    for (const status of ["requested", "offered", "booked"] as const) expect(at(status).problems).toEqual([line]);
  });
  test("a usual start gets no problem line", () => {
    const b = pb("maya-torres-2027-01", v2([G1], [S({ start: "15:00" })]));
    expect(b.problems).toEqual([]);
  });
});

describe("people and chats fields", () => {
  const GJ = "120363000000000001@g.us";
  const grp = { id: "c1", jid: GJ, name: "Zermatt Jan" };
  const past = { id: "g3", name: "Old Pal", whatsapp: null };
  const withExtra = (extra: string) => v2([G1, G(2)], [S()], extra);

  test("old file has no groups and chat null", () => {
    const b = pb("maya-torres-2027-01", MAYA);
    expect(b.groups).toEqual([]);
    expect(b.chat).toBeNull();
    expect(b.draft_chat).toBeNull();
    expect(b.past_guests).toEqual([]);
    expect(b.problems).toEqual([]);
  });

  test("reads groups, chat, draft_chat, past_guests", () => {
    const b = pb("m", withExtra(`groups: ${JSON.stringify([grp])}\nchat: c1\ndraft_chat: g2\npast_guests: ${JSON.stringify([past])}\n`));
    expect(b.groups).toEqual([grp]);
    expect(b.chat).toBe("c1");
    expect(b.draft_chat).toBe("g2");
    expect(b.past_guests).toEqual([past]);
    expect(b.problems).toEqual([]);
  });

  test("chat and draft_chat may name a past guest", () => {
    const b = pb("m", withExtra(`past_guests: ${JSON.stringify([past])}\nchat: g3\ndraft_chat: g3\n`));
    expect(b.chat).toBe("g3");
    expect(b.draft_chat).toBe("g3");
    expect(b.problems).toEqual([]);
  });

  test("a bad group jid is a problem line and the group is dropped", () => {
    const b = pb("m", withExtra(`groups: ${JSON.stringify([{ ...grp, jid: "123@s.whatsapp.net" }])}\n`));
    expect(b.groups).toEqual([]);
    expect(b.problems.some((p) => p.includes("Zermatt Jan"))).toBe(true);
  });

  test("chat naming an unknown id is a problem line and reads as null", () => {
    const b = pb("m", withExtra("chat: c9\n"));
    expect(b.chat).toBeNull();
    expect(b.problems).toContain("The chat this booking is on (c9) isn't in the file. Showing the lead's chat.");
  });

  test("draft_chat naming an unknown id is a problem line and keeps the key, so the draft is never the lead's", () => {
    const b = pb("m", withExtra("draft_chat: c9\n"));
    expect(b.draft_chat).toBe("c9");
    expect(b.problems).toContain("The chat the draft is for (c9) isn't on this booking. The draft stays, but it can't be sent until it is saved in a chat.");
    expect(pb("m", withExtra("draft_chat: 7\n")).draft_chat).toBe("7");
  });

  test("reply_to with chat round-trips; without chat stays without", () => {
    const tag = { from_me: false, at: "2026-12-20T10:00:00Z", kind: "text", text: "hi" };
    const withChat = pb("m", withExtra(`reply_to: ${JSON.stringify({ ...tag, chat: "g2" })}\n`));
    expect(withChat.reply_to).toEqual({ ...tag, chat: "g2" });
    const without = pb("m", withExtra(`reply_to: ${JSON.stringify(tag)}\n`));
    expect(without.reply_to).toEqual(tag);
    expect("chat" in (without.reply_to ?? {})).toBe(false);
  });

  test("a patch that leaves the new fields alone keeps the file as it was", () => {
    const out = patchBookingText(MAYA, { draft: "hi" });
    expect(out).not.toMatch(/groups|chat|past_guests/);
    expect(out.replace('draft: "hi"', "draft: null")).toBe(MAYA);
  });

  test("patchBookingText writes the new keys when set", () => {
    const out = patchBookingText(MAYA, { chat: "g2", groups: [grp] });
    expect(out).toContain('chat: "g2"');
    expect(pb("m", out).groups).toEqual([grp]);
  });
});

describe("readReplyTo needs a time zone in at, as the sender's job.parse does", () => {
  const tag = (at: string) => ({ from_me: false, at, kind: "text", text: "Can we do the 14th?" });
  test("Z and an offset read; a time with no zone is bad, never a later bad_reply stop", () => {
    expect(readReplyTo(tag("2026-12-18T06:14:00.000Z"))).toMatchObject({ at: "2026-12-18T06:14:00.000Z" });
    expect(readReplyTo(tag("2026-12-18T10:14:00+04:00"))).toMatchObject({ at: "2026-12-18T10:14:00+04:00" });
    for (const at of ["2026-12-18T06:14:00.000", "2026-12-18T06:14:00", "2026-12-18T06:14"]) expect(readReplyTo(tag(at))).toBe("bad");
  });
  test("a stored zoneless tag is a problem line and no tag", () => {
    const b = pb("maya-2027-01", MAYA.replace("draft: null\n", 'draft: null\nreply_to: {"from_me":false,"at":"2026-12-18T06:14:00.000","kind":"text","text":"x"}\n'));
    expect(b.reply_to).toBeNull();
    expect(b.problems.some((p) => p.includes("reply"))).toBe(true);
  });
});

describe("a lesson's handoff (commission)", () => {
  const one = (handoff: unknown) => pb("maya", v2([G1], [{ ...S(), handoff }]));
  const inTmp = (text: string) => {
    const dir = mkdtempSync(join(tmpdir(), "lessons-handoff-"));
    writeFileSync(join(dir, "maya.md"), text);
    return { dir, read: () => readFileSync(join(dir, "maya.md"), "utf8") };
  };

  test("a file with no handoff saves back byte-for-byte", async () => {
    const f = inTmp(MAYA);
    const b = pb("maya", MAYA);
    expect(b.slots.every((s) => !("handoff" in s))).toBe(true);
    await patchBooking(f.dir, "maya", { sport: "snowboard" }, { keepUpdated: true }, TEST_RULES);
    expect(f.read()).toBe(MAYA);
    // Saving the lessons themselves adds nothing either.
    await patchBooking(f.dir, "maya", { slots: b.slots }, { keepUpdated: true }, TEST_RULES);
    expect(f.read()).toBe(MAYA);
  });

  test("a handoff is read, and written as one compact map", async () => {
    const b = one({ way: "out", instructor: "giorgi", percent: 20 });
    expect(b.slots[0].handoff).toEqual({ way: "out", instructor: "giorgi", percent: 20 });
    expect(b.problems).toEqual([]);
    expect(one({ way: "in", instructor: "nika", percent: 12.5, settled: "2027-01-09" }).slots[0].handoff).toEqual({ way: "in", instructor: "nika", percent: 12.5, settled: "2027-01-09" });
    const f = inTmp(v2([G1], [{ ...S(), handoff: { way: "out", instructor: "giorgi", percent: 20 } }]));
    await patchBooking(f.dir, "maya", { slots: b.slots }, { keepUpdated: true }, TEST_RULES);
    expect(f.read()).toContain('"handoff":{"way":"out","instructor":"giorgi","percent":20}}]');
  });

  test("a bad handoff refuses a lessons save and leaves the file unchanged", async () => {
    const text = v2([G1], [{ ...S(), handoff: { way: "out", instructor: "giorgi", percent: 140 } }]);
    const f = inTmp(text);
    const b = pb("maya", text);
    await expect(patchBooking(f.dir, "maya", { slots: b.slots.map((s) => ({ ...s, status: "done" as const })) }, {}, TEST_RULES)).rejects.toThrow(
      "Commission percent must be from 0 to 100. Showing it as your own lesson. Lessons and people can't be changed until that is fixed",
    );
    expect(f.read()).toBe(text);
  });

  test.each([
    [{ way: "out", instructor: "giorgi", percent: 140 }, "Commission percent must be from 0 to 100"],
    [{ way: "out", instructor: "giorgi", percent: "20" }, "Commission percent must be from 0 to 100"],
    [{ way: "out", instructor: "Giorgi B", percent: 20 }, "An instructor id looks like giorgi"],
    [{ way: "sideways", instructor: "giorgi", percent: 20 }, "A handoff is either out or in"],
    [{ way: "out", instructor: "giorgi", percent: 20, settled: "2027-02-30" }, "The settled date must be a real date (yyyy-mm-dd)"],
    ["giorgi", "A handoff needs a way, an instructor and a percent"],
  ])("a bad handoff %j is a part problem and reads as missing", (handoff, why) => {
    const b = one(handoff);
    expect(b.slots[0].handoff).toBeUndefined();
    expect(b.partProblems).toEqual([`Lesson l1 (Jan 5): the commission can't be read. ${why}. Showing it as your own lesson.`]);
  });
});

test("format 2 with no slots line: a problem, as its lessons are lost; an empty list is none", () => {
  const b = pb("maya-2027-01", MAYA.replace(/^slots: .*\n/m, ""));
  expect(b.partProblems).toEqual(["The lessons are missing: the file has no slots line."]);
  expect(b.problems).toEqual(b.partProblems);
  expect(pb("maya-2027-01", v2([G1], [])).partProblems).toEqual([]);
});
