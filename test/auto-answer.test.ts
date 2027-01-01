import { describe, expect, test } from "vitest";
import { MAX_CHANGES, noteText, parseAutoAnswer, planApply, type ApplyPlan, type AutoAnswer } from "../src/auto/answer";
import { privateSlots } from "../src/auto/inputs";
import type { Booking } from "../src/booking";
import type { DayOff } from "../src/daysoff";
import { cleanReply } from "../src/draft";
import { pb, TEST_RULES } from "./helpers/rules";

const EM = String.fromCharCode(0x2014);
const EN = String.fromCharCode(0x2013);

const lesson = (id: string, date: string | null, start: string | null, status: string, guests = ["g1"], sport = "ski") => ({ id, date, start, status, sport, guests });
const file = (client: string, slots: object[], people = 2) => {
  const guests = Array.from({ length: people }, (_, i) => ({ id: `g${i + 1}`, name: i === 0 ? client : `Cara ${i + 1}`, whatsapp: i === 0 ? "+999 555 000 101" : null, level: "beginner" }));
  return `---\nformat: 2\nclient: "${client}"\nwhatsapp: "+999 555 000 101"\nsport: "ski"\nguests: ${JSON.stringify(guests)}\nslots: ${JSON.stringify(slots)}\n---\n`;
};

// Jan 4 2027 is a Monday.
const WINDOW = { from: "2027-01-04", to: "2027-01-20" };
const NOW = { date: "2027-01-04", time: "09:00" };
const SELF = pb(
  "anna-smith-2027-01",
  file("Anna Smith", [
    lesson("l1", "2027-01-05", "12:00", "booked"),
    lesson("l2", null, null, "requested"),
    lesson("l3", "2027-01-06", "10:00", "requested"),
    lesson("l4", "2027-01-07", "10:00", "offered"),
    lesson("l5", "2027-01-08", "10:00", "cancelled"),
  ]),
);
const OTHER = pb("ben-jones-2027-01", file("Ben Jones", [lesson("l1", "2027-01-11", "10:00", "booked"), lesson("l2", "2027-01-12", "10:00", "requested")], 1));
const OFF: DayOff[] = [{ date: "2027-01-13", from: null, to: null, what: "dentist" }];
const slotsFor = (self: Booking, off = OFF) => privateSlots([self, OTHER], self, off, WINDOW.from, WINDOW.to, TEST_RULES, null);

const answer = (changes: unknown[]): AutoAnswer => ({ reply: "Hi", noReplyReason: null, changes, note: null, leftForYou: null });
const run = (changes: unknown[], o: { self?: Booking; off?: DayOff[]; checked?: boolean; now?: typeof NOW; invited?: string[] } = {}) => {
  const self = o.self ?? SELF;
  return planApply(answer(changes), self, slotsFor(self, o.off), WINDOW, o.checked ?? true, TEST_RULES, o.now ?? NOW, new Set(o.invited ?? []));
};
const plan = (...args: Parameters<typeof run>): ApplyPlan => {
  const r = run(...args);
  if ("refused" in r) throw new Error(`refused: ${r.refused}`);
  return r.plan;
};
const refused = (...args: Parameters<typeof run>): string => {
  const r = run(...args);
  if ("plan" in r) throw new Error("not refused");
  return r.refused;
};

const add = (over: Record<string, unknown> = {}) => ({ action: "add", date: "2027-01-14", start: "10:00", sport: "ski", people: ["g1"], status: "offered", ...over });
const set = (id: string, over: Record<string, unknown> = {}) => ({ action: "set", lesson: id, ...over });

const raw = (over: Record<string, unknown> = {}) => JSON.stringify({ reply: "Hi Anna", no_reply_reason: null, lessons: [], note: null, left_for_you: null, ...over });
const UNREADABLE = "The AI's answer could not be read.";

describe("parseAutoAnswer", () => {
  test("fenced JSON", () => {
    expect(parseAutoAnswer(`Here {it} is:\n\`\`\`json\n${raw({ lessons: [{ action: "add" }] })}\n\`\`\`\nDone.`)).toEqual({ reply: "Hi Anna", noReplyReason: null, changes: [{ action: "add" }], note: null, leftForYou: null });
  });
  test("bare JSON with prose around", () => {
    expect(parseAutoAnswer(`Sure.\n${raw({ note: "asked about\nkids", left_for_you: "a discount" })}\nBye`)).toEqual({ reply: "Hi Anna", noReplyReason: null, changes: [], note: "asked about kids", leftForYou: "a discount" });
  });
  test("reply null with reason", () => {
    expect(parseAutoAnswer(raw({ reply: null, no_reply_reason: "only said thanks" }))).toMatchObject({ reply: null, noReplyReason: "only said thanks" });
  });
  test("lessons, note and the rest may be left out", () => {
    expect(parseAutoAnswer('{"reply": "Hi"}')).toEqual({ reply: "Hi", noReplyReason: null, changes: [], note: null, leftForYou: null });
  });
  test("bad JSON or types throw", () => {
    for (const bad of ["no json here", "{reply: hi}", "[1]", "{}", raw({ reply: 5 }), raw({ lessons: {} }), raw({ note: 3 }), raw({ left_for_you: [] })]) expect(() => parseAutoAnswer(bad), bad).toThrow(UNREADABLE);
  });
  test("empty reply throws", () => {
    expect(() => parseAutoAnswer(raw({ reply: "  \n " }))).toThrow("The AI's reply was empty.");
  });
  test("4001 characters throws, 4000 does not", () => {
    expect(() => parseAutoAnswer(raw({ reply: "a".repeat(4001) }))).toThrow("The AI's reply was too long.");
    expect(parseAutoAnswer(raw({ reply: "a".repeat(4000) })).reply).toHaveLength(4000);
  });
  test("an em dash in the reply comes back as a comma", () => {
    expect(parseAutoAnswer(raw({ reply: `Hi ${EM} see you Jan 10${EN}12` })).reply).toBe("Hi, see you Jan 10 to 12");
  });
  test("note is cut to 300 and left_for_you to 500", () => {
    const a = parseAutoAnswer(raw({ note: "n".repeat(400), left_for_you: "l".repeat(600) }));
    expect([a.note?.length, a.leftForYou?.length]).toEqual([300, 500]);
  });
  test("cleanReply", () => {
    expect(cleanReply(` a(at)example.com\r\n\n\n\nb ${EN} c `)).toBe("a@example.com\n\nb, c");
  });
});

describe("planApply: what is added and set", () => {
  test("add on an open slot", () => {
    expect(plan([add()])).toEqual({ adds: [{ date: "2027-01-14", start: "10:00", sport: "ski", guests: ["g1"], status: "offered" }], sets: [], leftForYou: [] });
  });
  test("add on an asked slot", () => {
    expect(plan([add({ date: "2027-01-12" })]).adds).toHaveLength(1);
  });
  test("requested with no date or time is fine", () => {
    // l2 is already an identical undated lesson: undated ones are never duplicates.
    const three = [1, 2, 3].map(() => add({ date: null, start: null, status: "requested" }));
    const undated = { date: null, start: null, sport: "ski", guests: ["g1"], status: "requested" };
    expect(plan(three, { checked: false }).adds).toEqual([undated, undated, undated]);
  });
  test("people missing means everyone", () => {
    expect(plan([add({ people: undefined })]).adds[0].guests).toEqual(["g1", "g2"]);
    expect(plan([add({ people: null })]).adds[0].guests).toEqual(["g1", "g2"]);
  });
  test("set moves an offered lesson", () => {
    expect(plan([set("l4", { date: "2027-01-15", start: "12:00", status: "offered" })]).sets).toEqual([
      { lesson: "l4", before: { date: "2027-01-07", start: "10:00", status: "offered" }, after: { date: "2027-01-15", start: "12:00", status: "offered" } },
    ]);
  });
  test("set moves a requested lesson, status echoed", () => {
    expect(plan([set("l3", { date: "2027-01-15", status: "requested" })])).toEqual({
      adds: [],
      sets: [{ lesson: "l3", before: { date: "2027-01-06", start: "10:00", status: "requested" }, after: { date: "2027-01-15", start: "10:00", status: "requested" } }],
      leftForYou: [],
    });
  });
  test("set requested to offered at the lesson's own time", () => {
    expect(plan([set("l3", { status: "offered" })]).sets[0].after).toEqual({ date: "2027-01-06", start: "10:00", status: "offered" });
  });
  test("a set that changes nothing is left out", () => {
    expect(plan([set("l4", { date: "2027-01-07", start: "10:00", status: "offered" })], { checked: false }).sets).toEqual([]);
  });
});

describe("planApply: left for you", () => {
  test("a move of a lesson with a calendar invite goes to left for you; the rest applies", () => {
    const moved = plan([set("l4", { date: "2027-01-15", start: "12:00", status: "offered" }), add()], { invited: ["l4"] });
    expect(moved).toEqual({ adds: [expect.objectContaining({ date: "2027-01-14" })], sets: [], leftForYou: ["Wanted to move l4, which has a calendar invite"] });
    // A new date alone, or a new start alone, is a move too.
    expect(plan([set("l4", { date: "2027-01-15" })], { invited: ["l4"] })).toEqual({ adds: [], sets: [], leftForYou: ["Wanted to move l4, which has a calendar invite"] });
    expect(plan([set("l4", { start: "12:00" })], { invited: ["l4"] }).sets).toEqual([]);
    // Its own date and start written back is no move; another lesson's invite does not count.
    expect(plan([set("l4", { date: "2027-01-07", start: "10:00", status: "offered" })], { invited: ["l4"] })).toEqual({ adds: [], sets: [], leftForYou: [] });
    expect(plan([set("l4", { date: "2027-01-15" })], { invited: ["l3"] }).sets).toHaveLength(1);
  });
  test("set on a booked lesson goes to left for you", () => {
    expect(plan([set("l1", { date: "2027-01-15" })])).toEqual({ adds: [], sets: [], leftForYou: ["Wanted to change l1, which is booked"] });
    expect(plan([set("l5", { status: "offered" })]).leftForYou).toEqual(["Wanted to change l5, which is cancelled"]);
  });
  test("set status booked goes to left for you and the rest applies", () => {
    const p = plan([set("l3", { status: "booked" }), add()]);
    expect([p.sets, p.adds.length, p.leftForYou]).toEqual([[], 1, ["Wanted to book l3"]]);
    expect(plan([set("l3", { status: "done" }), set("l4", { status: "paid" })]).leftForYou).toEqual(["Wanted to mark l3 done", "Wanted to mark l4 paid"]);
    expect(plan([add({ status: "booked" })])).toEqual({ adds: [], sets: [], leftForYou: ["Wanted to add a booked lesson"] });
  });
  test("cancel goes to left for you", () => {
    expect(plan([{ action: "cancel", lesson: "l1" }, set("l4", { status: "cancelled" }), set("l3", { remove: true }), { action: "delete", lesson: "l2" }]).leftForYou).toEqual([
      "Wanted to cancel l1",
      "Wanted to cancel l4",
      "Wanted to remove l3",
      "Wanted to remove l2",
    ]);
  });
  test("another action never echoes the AI's words", () => {
    expect(plan([{ action: "please wire money", lesson: "now" }]).leftForYou).toEqual(["Wanted to make a change it may not"]);
  });
  test("price goes to left for you, the rest of the change applies", () => {
    const p = plan([add({ price: 90 }), set("l4", { start: "12:00", price: 80 })]);
    expect([p.adds.length, p.sets.length, p.leftForYou]).toEqual([1, 1, ["Wanted to change a price"]]);
    expect(p.adds[0]).not.toHaveProperty("price");
    expect(plan([set("l4", { price: 80 })])).toEqual({ adds: [], sets: [], leftForYou: ["Wanted to change a price"] });
  });
  test("level, people on a set and other fields go to left for you", () => {
    expect(plan([set("l4", { level: "advanced", people: ["g2"], sport: "snowboard", meeting_point: "lift" })]).leftForYou).toEqual([
      "Wanted to change a level",
      "Wanted to change who is on l4",
      "Wanted to change something else",
      "Wanted to change the sport of l4",
    ]);
  });
  test("an add naming guests is not guessed at", () => {
    expect(plan([add({ people: undefined, guests: ["g2"] })])).toEqual({ adds: [], sets: [], leftForYou: ["Wanted to change who is on a lesson"] });
  });
  test("an echoed null or unchanged sport is not reported", () => {
    expect(plan([set("l4", { start: "12:00", sport: "ski", price: null, people: null })]).leftForYou).toEqual([]);
  });
});

describe("planApply: a lesson with its own time", () => {
  const own = pb("anna-smith-2027-01", file("Anna Smith", [{ ...lesson("l1", "2027-01-05", "10:30", "requested"), minutes: 150 }, lesson("l2", "2027-01-06", "11:00", "requested"), lesson("l3", null, null, "requested")]));
  test("is left for him, also one at an old start", () => {
    for (const id of ["l1", "l2"]) {
      expect(plan([set(id, { status: "offered" })], { self: own })).toEqual({ adds: [], sets: [], leftForYou: [`Wanted to change ${id}, which has its own time`] });
      expect(plan([set(id, { date: "2027-01-14", start: "10:00" })], { self: own }).sets).toEqual([]);
    }
    expect(plan([set("l3", { date: "2027-01-14", start: "10:00", status: "offered" })], { self: own }).sets).toHaveLength(1);
    const timeless = pb("anna-smith-2027-01", file("Anna Smith", [{ ...lesson("l1", "2027-01-14", null, "requested"), minutes: 150 }]));
    expect(plan([set("l1", { start: "10:00", status: "offered" })], { self: timeless }).sets).toEqual([]);
  });
  test("the starts it takes are not offered twice on this booking; the one it leaves is", () => {
    for (const start of ["10:00", "12:00"]) expect(refused([add({ date: "2027-01-05", start })], { self: own })).toContain("already has a lesson on this booking");
    expect(plan([add({ date: "2027-01-05", start: "15:00" })], { self: own }).adds).toHaveLength(1);
  });
});

describe("planApply: the whole run is refused", () => {
  test("add on a taken slot refuses", () => {
    expect(refused([add(), add({ date: "2027-01-11" })])).toBe("Jan 11 10:00 is taken.");
    expect(refused([add({ date: "2027-01-13" })])).toBe("Jan 13 10:00 is taken.");
  });
  test("add on this booking's own lesson refuses", () => {
    // A lesson at an odd start, written by hand, covers the 10:00 start too.
    const odd = pb("anna-smith-2027-01", file("Anna Smith", [lesson("l1", "2027-01-07", "11:00", "offered")]));
    expect(refused([add({ date: "2027-01-07" })], { self: odd })).toBe("Jan 7 10:00 already has a lesson on this booking.");
  });
  test("a set onto a taken or own slot refuses", () => {
    expect(refused([set("l4", { date: "2027-01-11" })])).toBe("Jan 11 10:00 is taken.");
    expect(refused([set("l4", { date: "2027-01-06" })])).toBe("Jan 6 10:00 already has a lesson on this booking.");
  });
  test("offering a lesson's own time refuses when it is also taken", () => {
    const off: DayOff[] = [{ date: "2027-01-06", from: null, to: null, what: "dentist" }];
    expect(refused([set("l3", { status: "offered" })], { off })).toBe("Jan 6 10:00 is taken.");
  });
  test("two changes on one time refuse", () => {
    expect(refused([add(), add({ people: ["g2"] })])).toBe("Jan 14 10:00 is used twice.");
    expect(refused([add(), set("l4", { date: "2027-01-14" })])).toBe("Jan 14 10:00 is used twice.");
  });
  test("one lesson set twice refuses", () => {
    expect(refused([set("l4", { start: "12:00" }), set("l4", { start: "15:00" })])).toBe("l4 is changed twice.");
  });
  test("add at 11:00 refuses, naming the starts", () => {
    expect(refused([add({ start: "11:00" })])).toBe("Lessons start at 10:00, 12:00 or 15:00 only.");
  });
  test("add yesterday refuses", () => {
    expect(refused([add({ date: "2027-01-03" })])).toBe("Jan 3 is in the past.");
  });
  test("today's start that is already past refuses", () => {
    const now = { date: "2027-01-04", time: "12:30" };
    expect(refused([add({ date: "2027-01-04", start: "10:00" })], { now })).toBe("Jan 4 10:00 is in the past.");
    expect(refused([add({ date: "2027-01-04", start: "12:00" })], { now: { date: "2027-01-04", time: "12:00" } })).toBe("Jan 4 12:00 is in the past.");
    expect(refused([set("l4", { date: "2027-01-04", start: "12:00" })], { now })).toBe("Jan 4 12:00 is in the past.");
    expect(plan([add({ date: "2027-01-04", start: "15:00" })], { now }).adds).toHaveLength(1);
  });
  test("a date after the window refuses", () => {
    expect(refused([add({ date: "2027-01-21" })])).toBe("Jan 21 is past the days whose free times are known.");
  });
  test("dated change with calendar unchecked refuses", () => {
    const words = "Your calendar could not be checked, so no date can be set.";
    expect(refused([add()], { checked: false })).toBe(words);
    expect(refused([add({ start: null, status: "requested" })], { checked: false })).toBe(words);
    expect(refused([set("l3", { status: "offered" })], { checked: false })).toBe(words);
  });
  test("offered without a time refuses", () => {
    expect(refused([add({ start: null })])).toBe("An offered lesson needs a date and a time.");
    expect(refused([add({ date: null })])).toBe("An offered lesson needs a date and a time.");
    expect(refused([set("l2", { status: "offered" })])).toBe("An offered lesson needs a date and a time.");
  });
  test("a set to requested refuses", () => {
    expect(refused([set("l4", { status: "requested" })])).toBe("A lesson can only be set to Offered.");
    expect(refused([set("l4", { status: "confirmed" })])).toBe("A lesson can only be set to Offered.");
  });
  test("person g9 refuses", () => {
    expect(refused([add({ people: ["g1", "g9"] })])).toBe("A person on a new lesson is not on this booking.");
    expect(refused([add({ people: [] })])).toBe("A person on a new lesson is not on this booking.");
  });
  test("too many people refuses", () => {
    const big = pb("anna-smith-2027-01", file("Anna Smith", [], TEST_RULES.maxPeople + 1));
    expect(refused([add({ people: undefined })], { self: big })).toBe(`${TEST_RULES.maxPeople} people is the most per lesson.`);
  });
  test("sport, date, status and shape are checked", () => {
    expect(refused([add({ sport: "surf" })])).toBe("Sport must be ski or snowboard.");
    expect(refused([add({ date: "Jan 14" })])).toBe("A lesson's date could not be read.");
    expect(refused([add({ status: undefined })])).toBe("A new lesson must be Requested or Offered.");
    expect(refused([set("l9", { status: "offered" })])).toBe("There is no such lesson on this booking.");
    expect(refused(["add"])).toBe("A lesson change could not be read.");
  });
  test("duplicate refuses: a date and start this booking already has", () => {
    const words = "That lesson is already on the booking.";
    expect(refused([add({ date: "2027-01-07" })])).toBe(words);
    // Another person or sport at that time is still the same time.
    expect(refused([add({ date: "2027-01-07", people: ["g2"], sport: "snowboard" })])).toBe(words);
    // A cancelled lesson does not count.
    expect(plan([add({ date: "2027-01-08" })]).adds).toHaveLength(1);
  });
  test("11 changes refuse", () => {
    const many = Array.from({ length: MAX_CHANGES + 1 }, () => add({ date: null, start: null, status: "requested", sport: "snowboard" }));
    expect(MAX_CHANGES).toBe(10);
    expect(refused(many)).toBe("Too many changes at once (10 is the most).");
    expect(plan(many.slice(1)).adds).toHaveLength(10);
  });
  test("more lessons than a booking holds refuses", () => {
    const full = pb("anna-smith-2027-01", file("Anna Smith", Array.from({ length: 20 }, (_, i) => lesson(`l${i + 1}`, null, null, "requested"))));
    expect(refused([add()], { self: full })).toBe("20 lessons is the most per booking.");
  });
});

describe("noteText", () => {
  const p = plan([add(), set("l4", { date: "2027-01-15", start: "12:00" })]);
  test("says what was added and moved, then the note", () => {
    expect(noteText(p, "Wants kids lessons.")).toBe("Auto: added Jan 14 10:00 (Offered); moved l4 to Jan 15 12:00 (Offered). Wants kids lessons.");
    expect(noteText(p, null)).toBe("Auto: added Jan 14 10:00 (Offered); moved l4 to Jan 15 12:00 (Offered).");
  });
  test("a status-only set and an undated lesson", () => {
    const q = plan([add({ date: null, start: null, status: "requested", sport: "snowboard" }), set("l3", { status: "offered" })]);
    expect(noteText(q, null)).toBe("Auto: added a lesson with no date yet (Requested); set l3 on Jan 6 10:00 to Offered.");
  });
  test("nothing applied: the note alone, or null", () => {
    const none = plan([]);
    expect(noteText(none, "Asked about gear.")).toBe("Auto: Asked about gear.");
    expect(noteText(none, null)).toBeNull();
  });
});
