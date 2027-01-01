import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { calendarDays, daySlots, farLessons, pairBlocks } from "../src/free";
import { FRIEND_RULES, pb, TEST_RULES } from "./helpers/rules";

const b = (id: string, client: string, slots: unknown[], sample = false) =>
  pb(id, `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\n---\n`);
const lesson = (id: string, date: string | null, start: string | null, status = "booked") => ({ id, date, start, status, sport: "ski", guests: ["g1"] });
const at = (r: ReturnType<typeof daySlots>, date: string, start: string) => r.slots.find((s) => s.date === date && s.start === start);

describe("daySlots", () => {
  test("the slots are the starts in settings.md; an empty day is all free", () => {
    const r = daySlots([], [], "2027-01-14", "2027-01-15", TEST_RULES);
    expect(r.slots.map((s) => `${s.date} ${s.start} ${s.state}`)).toEqual([
      "2027-01-14 10:00 free",
      "2027-01-14 12:00 free",
      "2027-01-14 15:00 free",
      "2027-01-15 10:00 free",
      "2027-01-15 12:00 free",
      "2027-01-15 15:00 free",
    ]);
    expect(r.timeNotSet).toEqual([]);
  });
  test("another table's starts: 10:00, 12:30 and 14:30 each day", () => {
    const r = daySlots([], [], "2027-01-14", "2027-01-14", FRIEND_RULES);
    expect(r.slots.map((s) => s.start)).toEqual(["10:00", "12:30", "14:30"]);
    expect(calendarDays([], [], "2027-01-14", "2027-01-14", FRIEND_RULES).days[0].slots.map((s) => s.start)).toEqual(["10:00", "12:30", "14:30"]);
  });
  test("the lesson length decides which slots a lesson busies: 60 minutes at 11:00 leaves 10:00 free", () => {
    const short = { ...TEST_RULES, lessonMinutes: 60, starts: ["10:00", "11:00", "12:00"] };
    const r = daySlots([b("tomas-2026-12", "Tomas", [lesson("l1", "2027-01-14", "11:00")])], [], "2027-01-14", "2027-01-14", short);
    expect(r.slots.map((s) => `${s.start} ${s.state}`)).toEqual(["10:00 free", "11:00 lesson", "12:00 free"]);
    const off = daySlots([], [{ date: "2027-01-14", from: "11:00", to: "12:00", what: "dentist" }], "2027-01-14", "2027-01-14", short);
    expect(off.slots.map((s) => `${s.start} ${s.state}`)).toEqual(["10:00 free", "11:00 off", "12:00 free"]);
  });
  test("a lesson at 11:00 busies both 10:00 and 12:00, and says whose it is", () => {
    const r = daySlots([b("tomas-2026-12", "Tomas", [lesson("l1", "2027-01-14", "11:00")])], [], "2027-01-14", "2027-01-14", TEST_RULES);
    expect(at(r, "2027-01-14", "10:00")).toMatchObject({ state: "lesson", who: "tomas-2026-12 l1 (Tomas)" });
    expect(at(r, "2027-01-14", "12:00")).toMatchObject({ state: "lesson", who: "tomas-2026-12 l1 (Tomas)" });
    expect(at(r, "2027-01-14", "15:00")?.state).toBe("free");
  });
  test("a lesson with a date but no time goes in timeNotSet; a requested one with no date is ignored", () => {
    const r = daySlots([b("pavel-2026-12", "Pavel", [lesson("l1", "2027-01-14", null, "requested"), lesson("l2", null, null, "requested")])], [], "2027-01-14", "2027-01-14", TEST_RULES);
    expect(r.timeNotSet).toEqual([{ date: "2027-01-14", who: "pavel-2026-12 l1 (Pavel)" }]);
  });
  test("a cancelled lesson blocks nothing; requested and offered lessons with a time do", () => {
    const r = daySlots([b("a-2027-01", "A", [lesson("l1", "2027-01-14", "10:00", "cancelled"), lesson("l2", "2027-01-14", "12:00", "requested"), lesson("l3", "2027-01-14", "15:00", "offered")])], [], "2027-01-14", "2027-01-14", TEST_RULES);
    expect(r.slots.map((s) => s.state)).toEqual(["free", "asked", "asked"]);
  });
  test("a slot with only an offered lesson reads asked, still offerable, with the invite state", () => {
    const anna = b("anna-smith-2027-01", "Anna Smith", [lesson("l1", "2027-01-22", "10:00", "offered")]);
    const r = daySlots([anna], [], "2027-01-22", "2027-01-22", TEST_RULES, () => "invite not answered");
    expect(r.slots[0]).toEqual({ date: "2027-01-22", start: "10:00", state: "asked", who: "anna-smith-2027-01 l1 (Anna Smith: offered, invite not answered)" });
    expect(daySlots([anna], [], "2027-01-22", "2027-01-22", TEST_RULES, () => null).slots[0].who).toBe("anna-smith-2027-01 l1 (Anna Smith: offered)");
    expect(daySlots([anna], [], "2027-01-22", "2027-01-22", TEST_RULES).slots[0].who).toBe("anna-smith-2027-01 l1 (Anna Smith: offered)");
  });
  test("a booked lesson in the slot keeps it a lesson, even with an offered one beside it", () => {
    const r = daySlots([b("a-2027-01", "A", [lesson("l1", "2027-01-22", "10:00", "offered")]), b("c-2027-01", "C", [lesson("l1", "2027-01-22", "10:00", "booked")])], [], "2027-01-22", "2027-01-22", TEST_RULES);
    expect(r.slots[0]).toMatchObject({ state: "lesson", who: "a-2027-01 l1 (A); c-2027-01 l1 (C)" });
  });
  test("an offered lesson in a busy or day-off slot keeps the reason; the calendar color stays the lesson's", () => {
    const anna = b("anna-smith-2027-01", "Anna Smith", [lesson("l1", "2027-01-22", "10:00", "offered")]);
    const off = [{ date: "2027-01-22", from: null, to: null, what: "busy: Family trip" }];
    const r = daySlots([anna], off, "2027-01-22", "2027-01-22", TEST_RULES);
    expect(r.slots[0]).toEqual({ date: "2027-01-22", start: "10:00", state: "asked", who: "anna-smith-2027-01 l1 (Anna Smith: offered)", note: "busy: Family trip" });
    expect(calendarDays([anna], off, "2027-01-22", "2027-01-22", TEST_RULES).days[0].slots[0]).toMatchObject({ color: "offered", away: null });
  });
  test("calendar blocks show as off with their reason", () => {
    const r = daySlots([], [{ date: "2027-01-22", from: "10:00", to: "12:00", what: "busy: Dentist" }], "2027-01-22", "2027-01-22", TEST_RULES);
    expect(r.slots[0]).toEqual({ date: "2027-01-22", start: "10:00", state: "off", note: "busy: Dentist" });
    expect(r.slots[1].state).toBe("free");
  });
  test("sample bookings never block a real day", () => {
    const r = daySlots([b("lena-2027-01", "Lena", [lesson("l1", "2027-01-14", "10:00")], true)], [], "2027-01-14", "2027-01-14", TEST_RULES);
    expect(r.slots.map((s) => s.state)).toEqual(["free", "free", "free"]);
  });
  test("a whole-day day off blocks all three; 10:00 to 11:00 blocks only 10:00", () => {
    const whole = daySlots([], [{ date: "2027-01-15", from: null, to: null, what: "doctor" }], "2027-01-15", "2027-01-15", TEST_RULES);
    expect(whole.slots.map((s) => `${s.state} ${s.note}`)).toEqual(["off doctor", "off doctor", "off doctor"]);
    const part = daySlots([], [{ date: "2027-01-15", from: "10:00", to: "11:00", what: "doctor" }], "2027-01-15", "2027-01-15", TEST_RULES);
    expect(part.slots.map((s) => s.state)).toEqual(["off", "free", "free"]);
  });
  test("two lessons in one slot name both", () => {
    const r = daySlots([b("a-2027-01", "A", [lesson("l1", "2027-01-14", "10:00")]), b("c-2027-01", "C", [lesson("l1", "2027-01-14", "11:30")])], [], "2027-01-14", "2027-01-14", TEST_RULES);
    expect(at(r, "2027-01-14", "10:00")?.who).toBe("a-2027-01 l1 (A); c-2027-01 l1 (C)");
  });
  test("at most 62 days; from after to, or a bad date, is refused in plain words", () => {
    expect(daySlots([], [], "2027-01-01", "2027-03-03", TEST_RULES).slots).toHaveLength(62 * 3);
    expect(() => daySlots([], [], "2027-01-01", "2027-03-04", TEST_RULES)).toThrow("62 days");
    expect(() => daySlots([], [], "2027-01-15", "2027-01-14", TEST_RULES)).toThrow("before");
    expect(() => daySlots([], [], "2027-02-30", "2027-03-01", TEST_RULES)).toThrow("not a date");
  });
});

const withGuests = (id: string, client: string, guests: number, slots: unknown[]) =>
  pb(
    id,
    `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "snowboard"\nguests: ${JSON.stringify(Array.from({ length: guests }, (_, i) => ({ id: `g${i + 1}`, name: i === 0 ? client : `P${i + 1}`, whatsapp: null, level: null })))}\nslots: ${JSON.stringify(slots)}\nsample: false\n---\n`,
  );
const day = (r: ReturnType<typeof calendarDays>, date: string) => r.days.find((d) => d.date === date)!;
const colors = (r: ReturnType<typeof calendarDays>, date: string) => day(r, date).slots.map((s) => s.color);

describe("calendarDays", () => {
  test("each status colors its slot", () => {
    const r = calendarDays(
      [b("a-2027-01", "A", [lesson("l1", "2027-01-14", "10:00", "requested"), lesson("l2", "2027-01-14", "12:00", "offered"), lesson("l3", "2027-01-14", "15:00", "booked"), lesson("l4", "2027-01-15", "10:00", "done"), lesson("l5", "2027-01-15", "12:00", "paid")])],
      [],
      "2027-01-14",
      "2027-01-15", TEST_RULES,
    );
    expect(colors(r, "2027-01-14")).toEqual(["requested", "offered", "booked"]);
    expect(colors(r, "2027-01-15")).toEqual(["done", "paid", "free"]);
    expect(day(r, "2027-01-14").slots.map((s) => s.start)).toEqual(["10:00", "12:00", "15:00"]);
  });

  test("a slot lists who is in it", () => {
    const one = calendarDays([withGuests("tomas-2026-12", "Tomas", 1, [{ id: "l1", date: "2027-01-22", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1"] }])], [], "2027-01-22", "2027-01-22", TEST_RULES);
    expect(day(one, "2027-01-22").slots[0].lessons[0]).toEqual({ bookingId: "tomas-2026-12", client: "Tomas", lessonId: "l1", status: "booked", sport: "snowboard", people: 1, meet: null, start: "10:00", minutes: 120 });
    const two = calendarDays([withGuests("tom-2027-01", "Tom", 2, [{ id: "l1", date: "2027-01-22", start: "10:00", status: "booked", sport: "ski", guests: ["g1", "g2"], meeting_point: "Gondola top" }])], [], "2027-01-22", "2027-01-22", TEST_RULES);
    expect(day(two, "2027-01-22").slots[0].lessons[0]).toMatchObject({ meet: "Gondola top", people: 2, sport: "ski" });
  });

  test("two lessons in one slot: both listed, the more advanced colors it", () => {
    const r = calendarDays([b("a-2027-01", "A", [lesson("l1", "2027-01-14", "10:00", "requested")]), b("c-2027-01", "C", [lesson("l1", "2027-01-14", "10:00", "booked")])], [], "2027-01-14", "2027-01-14", TEST_RULES);
    const slot = day(r, "2027-01-14").slots[0];
    expect(slot.lessons.map((l) => l.client)).toEqual(["A", "C"]);
    expect(slot.color).toBe("booked");
  });

  test("a whole day off stripes every slot and names it", () => {
    const r = calendarDays([], [{ date: "2027-01-20", from: null, to: null, what: "Mia's checkup" }], "2027-01-20", "2027-01-20", TEST_RULES);
    expect(colors(r, "2027-01-20")).toEqual(["away", "away", "away"]);
    expect(day(r, "2027-01-20").wholeDayOff).toBe("Mia's checkup");
  });

  test("a part day off stripes only the slots it overlaps; a lesson wins", () => {
    const off = [{ date: "2027-01-20", from: "10:00", to: "14:00", what: "doctor" }];
    const r = calendarDays([], off, "2027-01-20", "2027-01-20", TEST_RULES);
    expect(colors(r, "2027-01-20")).toEqual(["away", "away", "free"]);
    expect(day(r, "2027-01-20").slots[0].away).toBe("doctor");
    expect(day(r, "2027-01-20").wholeDayOff).toBeNull();
    const withLesson = calendarDays([b("a-2027-01", "A", [lesson("l1", "2027-01-20", "12:00")])], off, "2027-01-20", "2027-01-20", TEST_RULES);
    expect(colors(withLesson, "2027-01-20")).toEqual(["away", "booked", "free"]);
  });

  test("cancelled and sample lessons are left out", () => {
    const r = calendarDays([b("a-2027-01", "A", [lesson("l1", "2027-01-14", "10:00", "cancelled"), lesson("l2", null, null, "cancelled")]), b("s-2027-01", "S", [lesson("l1", "2027-01-14", "12:00"), lesson("l2", null, null, "requested")], true)], [], "2027-01-14", "2027-01-14", TEST_RULES);
    expect(colors(r, "2027-01-14")).toEqual(["free", "free", "free"]);
    expect(r.unplaced).toEqual([]);
  });

  test("lessons with no date or no time are unplaced", () => {
    const r = calendarDays([b("snowbox-co-2026-12", "SNOWBOX.CO", [lesson("l1", null, null, "requested"), lesson("l2", "2027-01-14", null, "requested")])], [], "2027-01-14", "2027-01-14", TEST_RULES);
    expect(r.unplaced).toEqual([
      { bookingId: "snowbox-co-2026-12", client: "SNOWBOX.CO", lessonId: "l1", sport: "ski", date: null },
      { bookingId: "snowbox-co-2026-12", client: "SNOWBOX.CO", lessonId: "l2", sport: "ski", date: "2027-01-14" },
    ]);
    expect(colors(r, "2027-01-14")).toEqual(["free", "free", "free"]);
  });

  const own = (start: string, minutes?: number, status = "booked") => b("tomas-2026-12", "Tomas", [{ ...lesson("l1", "2027-01-22", start, status), ...(minutes === undefined ? {} : { minutes }) }]);
  const rowsOf = (r: ReturnType<typeof calendarDays>) => day(r, "2027-01-22").slots.map((s) => `${s.start} ${s.minutes} ${s.color}`);
  test("a lesson at another time is there once, and the starts it takes any of are gone", () => {
    const view = (...bookings: ReturnType<typeof own>[]) => rowsOf(calendarDays(bookings, [], "2027-01-22", "2027-01-22", TEST_RULES));
    expect(view(own("10:22"))).toEqual(["10:22 120 booked", "15:00 120 free"]);
    expect(view(own("10:30", 150))).toEqual(["10:30 150 booked", "15:00 120 free"]);
    // Only its own length reaches 15:00.
    expect(view(own("12:45", 150))).toEqual(["10:00 120 free", "12:45 150 booked"]);
    expect(view(own("13:00", 120))).toEqual(["10:00 120 free", "13:00 120 booked", "15:00 120 free"]);
    // An early one ends before the first start.
    expect(view(own("08:00", 60))).toEqual(["08:00 60 booked", "10:00 120 free", "12:00 120 free", "15:00 120 free"]);
  });
  test("two at one time share a row only when they are as long", () => {
    const other = (minutes?: number) => b("ben-2027-01", "Ben", [{ ...lesson("l1", "2027-01-22", "10:00"), ...(minutes === undefined ? {} : { minutes }) }]);
    const slots = (minutes?: number) => day(calendarDays([own("10:00"), other(minutes)], [], "2027-01-22", "2027-01-22", TEST_RULES), "2027-01-22").slots.map((s) => [s.minutes, s.lessons.length]);
    expect(slots(120)).toEqual([[120, 2], [120, 0], [120, 0]]);
    expect(slots(60)).toEqual([[60, 1], [120, 1], [120, 0], [120, 0]]);
  });
  test("bb lessons free: every start a lesson's own hours take is taken, the others are free", () => {
    const states = (booking: ReturnType<typeof own>) => daySlots([booking], [], "2027-01-22", "2027-01-22", TEST_RULES).slots.map((s) => `${s.start} ${s.state}`);
    expect(states(own("10:30", 150))).toEqual(["10:00 lesson", "12:00 lesson", "15:00 free"]);
    expect(states(own("12:45", 150))).toEqual(["10:00 free", "12:00 lesson", "15:00 lesson"]);
    expect(states(own("10:30", 150, "offered"))).toEqual(["10:00 asked", "12:00 asked", "15:00 free"]);
    // Past midnight: to the end of the day, and no further.
    expect(states(own("14:00", 700))).toEqual(["10:00 free", "12:00 free", "15:00 lesson"]);
  });

  test("a booking with problems or from a legacy file still shows", () => {
    const typo = pb("t-2027-01", `---\nformat: 2\nclient: "T"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"T","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-01-10","start":"12:00","status":"booked","sport":"skii","guests":["g1"]}]\nsample: false\n---\n`);
    expect(typo.problems.length).toBeGreaterThan(0);
    const legacy = pb("anna-smith-2027-01", readFileSync(join(__dirname, "fixtures", "v1", "anna-smith-2027-01.md"), "utf8").replace("sample: true", "sample: false"));
    expect(legacy.legacy).toBe(true);
    const r = calendarDays([typo, legacy], [], "2027-01-10", "2027-01-10", TEST_RULES);
    expect(day(r, "2027-01-10").slots.map((s) => s.lessons.map((l) => l.client).join())).toEqual(["Anna Smith", "T", ""]);
  });

  test("no cap on the range", () => {
    expect(calendarDays([], [], "2027-01-01", "2027-06-30", TEST_RULES).days).toHaveLength(181);
  });
});

describe("farLessons (review I3)", () => {
  test("real lessons dated after the Calendar's last day, so a mistyped year is still in sight", () => {
    const r = farLessons([b("a-2027-01", "A", [lesson("l1", "2072-01-22", "10:00"), lesson("l2", "2027-01-22", "10:00"), lesson("l3", "2073-01-01", "10:00", "cancelled")]), b("s-2027-01", "S", [lesson("l1", "2072-01-22", "10:00")], true)], "2028-01-31");
    expect(r).toEqual([{ bookingId: "a-2027-01", client: "A", lessonId: "l1", sport: "ski", date: "2072-01-22", far: true }]);
  });
});

// 2027-01-11 is a Monday, 2027-01-15 the Friday of that week.
describe("pairBlocks: one day of a pair per week", () => {
  const rule = { days: ["mon", "fri"] as ["mon", "fri"], prefer: "mon" as const };
  const one = (date: string, status = "booked", sample = false) => b("anna-smith-2027-01", "Anna Smith", [lesson("l1", date, "10:00", status)], sample);
  const block = (date: string) => ({ date, from: null, to: null, what: "Blocked: one of Mon/Fri" });
  const week = (...bookings: ReturnType<typeof b>[]) => pairBlocks(bookings, rule, "2027-01-11", "2027-01-17");

  test("booked Friday blocks that week's Monday", () => {
    expect(week(one("2027-01-15"))).toEqual([block("2027-01-11")]);
  });
  test("requested and offered do not close the pair", () => {
    expect(week(one("2027-01-15", "requested"), one("2027-01-11", "offered"))).toEqual([]);
  });
  test("done and paid close it", () => {
    expect(week(one("2027-01-15", "done"))).toEqual([block("2027-01-11")]);
    expect(week(one("2027-01-11", "paid"))).toEqual([block("2027-01-15")]);
  });
  test("sample and cancelled never count", () => {
    expect(week(one("2027-01-15", "booked", true), one("2027-01-11", "cancelled"))).toEqual([]);
  });
  test("weeks are Monday to Sunday", () => {
    expect(pairBlocks([one("2027-01-18")], rule, "2027-01-11", "2027-01-24")).toEqual([block("2027-01-22")]);
    // A Sunday ends its week: the Sunday/Saturday pair of 16 and 17 January.
    expect(pairBlocks([one("2027-01-17")], { days: ["sat", "sun"], prefer: null }, "2027-01-09", "2027-01-24").map((d) => d.date)).toEqual(["2027-01-16"]);
  });
  test("two bookings on one day block the other once; several weeks come sorted", () => {
    expect(pairBlocks([one("2027-01-22"), one("2027-01-15"), one("2027-01-15")], rule, "2027-01-11", "2027-01-24")).toEqual([block("2027-01-11"), block("2027-01-18")]);
  });
  test("only days inside the range", () => {
    expect(pairBlocks([one("2027-01-15")], rule, "2027-01-12", "2027-01-17")).toEqual([]);
  });
  test("both days held: nothing blocked", () => {
    expect(week(one("2027-01-11"), one("2027-01-15"))).toEqual([]);
  });
  test("no rule: no blocks", () => {
    expect(pairBlocks([one("2027-01-15")], null, "2027-01-11", "2027-01-17")).toEqual([]);
  });
  test("daySlots with the block reads off with that note", () => {
    const bookings = [one("2027-01-15")];
    const r = daySlots(bookings, week(...bookings), "2027-01-11", "2027-01-17", TEST_RULES);
    expect(at(r, "2027-01-11", "10:00")).toEqual({ date: "2027-01-11", start: "10:00", state: "off", note: "Blocked: one of Mon/Fri" });
  });
});
