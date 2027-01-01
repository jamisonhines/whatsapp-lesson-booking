import { describe, expect, test } from "vitest";
import type { Guest, Lesson } from "../src/booking";
import { bookingMoney } from "../src/price";
import type { Rules } from "../src/rules";
import { FRIEND_RULES, TEST_RULES } from "./helpers/rules";
import {
  addGuest,
  addLesson,
  addLessonSameDay,
  checkPart,
  makeLead,
  deleteLesson,
  landedLesson,
  parsePrice,
  partHash,
  removeGuest,
  setHandoff,
  setOnLesson,
  updateGuest,
  updateLesson,
  type Part,
} from "../src/lessons";

const G = (n: number, over: Partial<Guest> = {}): Guest => ({ id: `g${n}`, name: `Person ${n}`, whatsapp: null, level: null, ...over });
const L = (over: Partial<Lesson> = {}): Lesson => ({ id: "l1", date: "2027-01-05", start: "10:00", status: "booked", sport: "ski", guests: ["g1"], ...over });
const part = (over: Partial<Part> = {}): Part => ({
  client: "Maya",
  whatsapp: "+15550100101",
  guests: [G(1, { name: "Maya", whatsapp: "+15550100101" }), G(2)],
  slots: [L({ meeting_point: "Gondola 1" })],
  past_guests: [],
  ...over,
});

describe("addLesson", () => {
  test("gives the next id and keeps the order", () => {
    const p = addLesson(part({ slots: [L({ id: "l3" }), L({ id: "l1" })] }), { date: "2027-01-02", start: "15:00", sport: "snowboard" }, TEST_RULES);
    expect(p.slots.map((s) => s.id)).toEqual(["l3", "l1", "l4"]);
    expect(p.slots[2]).toEqual({ id: "l4", date: "2027-01-02", start: "15:00", status: "requested", sport: "snowboard", guests: ["g1"] });
  });

  test("takes status, guests and meeting point", () => {
    const p = addLesson(part(), { date: "2027-01-02", start: "12:00", status: "booked", sport: "ski", guests: ["g1", "g2"], meeting_point: "Lift 2" }, TEST_RULES);
    expect(p.slots[1]).toMatchObject({ status: "booked", guests: ["g1", "g2"], meeting_point: "Lift 2" });
  });

  test("a requested lesson may have no date or time", () => {
    expect(addLesson(part(), { date: null, start: null, sport: "ski" }, TEST_RULES).slots[1]).toMatchObject({ date: null, start: null, status: "requested" });
  });

  test("refuses no date unless Requested", () => {
    expect(() => addLesson(part(), { date: null, start: null, status: "booked", sport: "ski" }, TEST_RULES)).toThrow("A lesson needs a date unless it is Requested");
  });

  test("refuses a bad date and a bad time", () => {
    expect(() => addLesson(part(), { date: "2027-13-01", start: "10:00", sport: "ski" }, TEST_RULES)).toThrow(/date/);
    expect(() => addLesson(part(), { date: "2027-01-05", start: "25:00", sport: "ski" }, TEST_RULES)).toThrow(/time/);
  });

  test("refuses an unknown guest and a 21st lesson", () => {
    expect(() => addLesson(part(), { date: null, start: null, sport: "ski", guests: ["g9"] }, TEST_RULES)).toThrow(/g9/);
    const many = part({ slots: Array.from({ length: 20 }, (_, i) => L({ id: `l${i + 1}` })) });
    expect(() => addLesson(many, { date: null, start: null, sport: "ski" }, TEST_RULES)).toThrow(/20/);
  });
});

describe("the starts in settings.md", () => {
  test("Add another lesson this day goes to the next start: 10 then 12 then 15; 15:00 is the last", () => {
    const next = (start: string) => addLessonSameDay(part({ slots: [L({ start })] }), "l1", TEST_RULES).slots[1].start;
    expect(next("10:00")).toBe("12:00");
    expect(next("12:00")).toBe("15:00");
    expect(() => next("15:00")).toThrow("15:00 is the last lesson of the day");
    expect(next("10:22")).toBe("15:00");
  });

  test("another table's starts and length: after a 10:00 lesson comes 12:30", () => {
    const next = (start: string, rules: Rules) => addLessonSameDay(part({ slots: [L({ start })] }), "l1", rules).slots[1].start;
    expect(next("10:00", FRIEND_RULES)).toBe("12:30");
    expect(next("12:30", FRIEND_RULES)).toBe("14:30");
    expect(() => next("14:30", FRIEND_RULES)).toThrow("14:30 is the last lesson of the day");
    // 60-minute lessons: the next start after 10:00 is 11:00.
    expect(next("10:00", { ...TEST_RULES, lessonMinutes: 60, starts: ["10:00", "11:00", "15:00"] })).toBe("11:00");
  });

  test("another table's starts are the only ones allowed, in its words", () => {
    const REFUSE_FRIEND = "Lessons start at 10:00, 12:30 or 14:30 only";
    expect(addLesson(part(), { date: "2027-01-22", start: "12:30", sport: "ski" }, FRIEND_RULES).slots[1].start).toBe("12:30");
    expect(() => addLesson(part(), { date: "2027-01-22", start: "12:00", sport: "ski" }, FRIEND_RULES)).toThrow(REFUSE_FRIEND);
    expect(() => updateLesson(part(), "l1", { start: "15:00" }, FRIEND_RULES)).toThrow(REFUSE_FRIEND);
  });
});

describe("lesson starts", () => {
  const REFUSE = "Lessons start at 10:00, 12:00 or 15:00 only. For another time, say when the lesson ends too";
  const LENGTH = "A lesson's length must be whole minutes, from 1 to 1440";
  test("a new lesson starts at a usual time, or has its own length too", () => {
    expect(() => addLesson(part(), { date: "2027-01-22", start: "10:30", sport: "ski" }, TEST_RULES)).toThrow(REFUSE);
    expect(addLesson(part(), { date: "2027-01-22", start: "15:00", sport: "ski" }, TEST_RULES).slots[1].start).toBe("15:00");
    expect(addLesson(part(), { date: null, start: null, sport: "ski" }, TEST_RULES).slots[1].start).toBeNull();
    expect(addLesson(part(), { date: "2027-01-22", start: "10:30", minutes: 150, sport: "ski" }, TEST_RULES).slots[1]).toMatchObject({ start: "10:30", minutes: 150 });
  });

  test("a move is the same: an odd time needs a length, and the length stays until it is changed", () => {
    expect(() => updateLesson(part(), "l1", { start: "11:00" }, TEST_RULES)).toThrow(REFUSE);
    const own = updateLesson(part(), "l1", { start: "10:30", minutes: 150 }, TEST_RULES);
    expect(own.slots[0]).toMatchObject({ start: "10:30", minutes: 150 });
    expect(updateLesson(own, "l1", { start: "11:00" }, TEST_RULES).slots[0]).toMatchObject({ start: "11:00", minutes: 150 });
    expect("minutes" in updateLesson(own, "l1", { start: "12:00", minutes: null }, TEST_RULES).slots[0]).toBe(false);
    expect(() => updateLesson(own, "l1", { start: "11:00", minutes: null }, TEST_RULES)).toThrow(REFUSE);
  });

  test("a length is whole minutes, at most a day", () => {
    for (const minutes of [0, -1, 1.5, 1441, NaN]) {
      expect(() => updateLesson(part(), "l1", { minutes }, TEST_RULES)).toThrow(LENGTH);
      expect(() => addLesson(part(), { date: "2027-01-22", start: "10:00", minutes, sport: "ski" }, TEST_RULES)).toThrow(LENGTH);
    }
    const p = part({ slots: [L({ minutes: 0 })] });
    expect(() => checkPart({ guests: p.guests, slots: p.slots, client: p.client, whatsapp: p.whatsapp }, [], TEST_RULES)).toThrow(LENGTH);
  });

  test("a lesson at an old start can still be changed, and a whole booking may hold any time", () => {
    const old = part({ slots: [L({ start: "10:22" })] });
    expect(updateLesson(old, "l1", { status: "done" }, TEST_RULES).slots[0]).toMatchObject({ status: "done", start: "10:22" });
    const whole = checkPart({ guests: old.guests, slots: [L({ start: "10:22" }), L({ id: "l2", start: "10:30", minutes: 150 })], client: old.client, whatsapp: old.whatsapp }, [], TEST_RULES);
    expect(whole.slots.map((s) => [s.start, s.minutes])).toEqual([["10:22", undefined], ["10:30", 150]]);
    expect("minutes" in whole.slots[0]).toBe(false);
  });

  test("landedLesson: another length at the same time counts as moved, for the heads-up", () => {
    expect(landedLesson(part(), updateLesson(part(), "l1", { minutes: 150 }, TEST_RULES))).toBe("l1");
    expect(landedLesson(part(), updateLesson(part(), "l1", { status: "done" }, TEST_RULES))).toBeNull();
  });
});

describe("addLessonSameDay", () => {
  test("starts 2 hours later with the same people, sport and meeting point", () => {
    const p = addLessonSameDay(part({ slots: [L({ guests: ["g1", "g2"], sport: "snowboard", meeting_point: "Gondola 1" })] }), "l1", TEST_RULES);
    expect(p.slots[1]).toEqual({ id: "l2", date: "2027-01-05", start: "12:00", status: "booked", sport: "snowboard", guests: ["g1", "g2"], meeting_point: "Gondola 1" });
  });

  test("after a longer one, the next start it leaves free", () => {
    const next = (over: Partial<Lesson>) => addLessonSameDay(part({ slots: [L(over)] }), "l1", TEST_RULES).slots[1];
    expect(next({ start: "10:30", minutes: 150 })).toMatchObject({ start: "15:00" });
    expect("minutes" in next({ start: "10:30", minutes: 150 })).toBe(false);
    expect(next({ start: "08:00", minutes: 60 })).toMatchObject({ start: "10:00" });
    expect(() => next({ start: "12:45", minutes: 150 })).toThrow("12:45 is the last lesson of the day");
  });

  test("a paid, done or cancelled source gives a booked lesson", () => {
    for (const status of ["paid", "done", "cancelled"] as const) {
      expect(addLessonSameDay(part({ slots: [L({ status })] }), "l1", TEST_RULES).slots[1].status).toBe("booked");
    }
  });

  test("refuses a lesson with no time", () => {
    expect(() => addLessonSameDay(part({ slots: [L({ status: "requested", date: null, start: null })] }), "l1", TEST_RULES)).toThrow(/time/);
  });
});

describe("updateLesson", () => {
  test("changes status, sport, date, time and meeting point", () => {
    const p = updateLesson(part(), "l1", { status: "done", sport: "snowboard", date: "2027-01-06", start: "12:00", meeting_point: "Top" }, TEST_RULES);
    expect(p.slots[0]).toMatchObject({ status: "done", sport: "snowboard", date: "2027-01-06", start: "12:00", meeting_point: "Top" });
  });

  test("an empty meeting point removes it", () => {
    expect(updateLesson(part(), "l1", { meeting_point: "  " }, TEST_RULES).slots[0]).not.toHaveProperty("meeting_point");
  });

  test("price null removes the override; a price equal to the list price removes it too", () => {
    const three = part({ slots: [L({ id: "l1", price: 120 }), L({ id: "l2" }), L({ id: "l3" })] });
    expect(updateLesson(three, "l1", { price: null }, TEST_RULES).slots[0]).not.toHaveProperty("price");
    expect(updateLesson(three, "l1", { price: 100 }, TEST_RULES).slots[0]).not.toHaveProperty("price");
    expect(updateLesson(three, "l1", { price: 90 }, TEST_RULES).slots[0].price).toBe(90);
    expect(updateLesson(three, "l1", { price: 0 }, TEST_RULES).slots[0].price).toBe(0);
  });

  test("the list price a lesson is tidied against is for its own people", () => {
    const two = part({ slots: [L({ id: "l1", guests: ["g1", "g2"] })] });
    expect(updateLesson(two, "l1", { price: 140 }, TEST_RULES).slots[0]).not.toHaveProperty("price");
    expect(updateLesson(two, "l1", { price: 110 }, TEST_RULES).slots[0].price).toBe(110);
  });

  test("changing an old base/extra lesson's price writes price and removes both", () => {
    const old = part({ slots: [L({ id: "l1", base: 120, extra: 40 })] });
    expect(updateLesson(old, "l1", { price: 150 }, TEST_RULES).slots[0]).toEqual(L({ id: "l1", price: 150 }));
    expect(updateLesson(old, "l1", { price: null }, TEST_RULES).slots[0]).toEqual(L({ id: "l1" }));
    // Any other change keeps them as they are.
    expect(updateLesson(old, "l1", { status: "done" }, TEST_RULES).slots[0]).toMatchObject({ base: 120, extra: 40 });
  });

  test("refuses a bad price, an unknown status and no date on a booked lesson", () => {
    expect(() => updateLesson(part(), "l1", { price: -5 }, TEST_RULES)).toThrow("Type a price from 0 to 100000");
    expect(() => updateLesson(part(), "l1", { price: Number.NaN }, TEST_RULES)).toThrow("Type a price from 0 to 100000");
    expect(() => updateLesson(part(), "l1", { status: "maybe" as Lesson["status"] }, TEST_RULES)).toThrow(/status/);
    expect(() => updateLesson(part(), "l1", { date: null }, TEST_RULES)).toThrow("A lesson needs a date unless it is Requested");
  });

  test("refuses an unknown lesson", () => {
    expect(() => updateLesson(part(), "l9", { status: "done" }, TEST_RULES)).toThrow("No lesson l9");
  });
});

describe("deleteLesson", () => {
  test("removes it", () => {
    expect(deleteLesson(part(), "l1").slots).toEqual([]);
  });
  test("refuses an unknown id", () => {
    expect(() => deleteLesson(part(), "l9")).toThrow("No lesson l9");
  });
});

describe("guests", () => {
  test("addGuest gives the next id, no level, and with a lesson puts them on it", () => {
    const p = addGuest(part(), { name: " Sam ", whatsapp: null }, TEST_RULES, "l1");
    expect(p.guests[2]).toEqual({ id: "g3", name: "Sam", whatsapp: null, level: null });
    expect(p.slots[0].guests).toEqual(["g1", "g3"]);
  });

  test("the most people on a lesson is the table's column count", () => {
    const two: Rules = { ...TEST_RULES, tiers: TEST_RULES.tiers.map((t) => ({ ...t, byPeople: t.byPeople.slice(0, 2) })), maxPeople: 2 };
    const p = part({ guests: [G(1, { name: "Maya", whatsapp: "+15550100101" }), G(2), G(3)], slots: [L({ guests: ["g1", "g2"] })] });
    expect(() => setOnLesson(p, "l1", "g3", true, two)).toThrow("2 people is the most per lesson");
    expect(() => addLesson(p, { date: null, start: null, sport: "ski", guests: ["g1", "g2", "g3"] }, two)).toThrow("2 people is the most per lesson");
    expect(() => checkPart({ ...p, slots: [L({ guests: ["g1", "g2", "g3"] })] }, [], two)).toThrow("2 people is the most per lesson");
    expect(setOnLesson(p, "l1", "g3", true, TEST_RULES).slots[0].guests).toEqual(["g1", "g2", "g3"]);
  });

  test("checkPart keeps price and an old base/extra, and refuses a bad price", () => {
    const p = part({ slots: [L({ id: "l1", price: 90 }), L({ id: "l2", base: 120, extra: 40 })] });
    expect(checkPart(p, p.slots, TEST_RULES).slots.map(({ price, base, extra }) => ({ price, base, extra }))).toEqual([
      { price: 90, base: undefined, extra: undefined },
      { price: undefined, base: 120, extra: 40 },
    ]);
    expect(() => checkPart({ ...p, slots: [L({ price: 100001 })] }, [], TEST_RULES)).toThrow("Type a price from 0 to 100000");
  });

  test("a 5th person on a lesson is refused and the guest list is unchanged", () => {
    const full = part({ guests: [G(1, { name: "Maya", whatsapp: "+15550100101" }), G(2), G(3), G(4)], slots: [L({ guests: ["g1", "g2", "g3", "g4"] })] });
    expect(() => addGuest(full, { name: "Five", whatsapp: null }, TEST_RULES, "l1")).toThrow("4 people is the most per lesson");
    expect(() => setOnLesson({ ...full, guests: [...full.guests, G(5)] }, "l1", "g5", true, TEST_RULES)).toThrow("4 people is the most per lesson");
  });

  test("addGuest refuses an empty or too long name", () => {
    expect(() => addGuest(part(), { name: "  ", whatsapp: null }, TEST_RULES)).toThrow(/name/);
    expect(() => addGuest(part(), { name: "x".repeat(121), whatsapp: null }, TEST_RULES)).toThrow(/120/);
  });

  test("updateGuest on g1 changes client and whatsapp; on g2 leaves them", () => {
    const one = updateGuest(part(), "g1", { name: "Maya T", whatsapp: "+15550100999" });
    expect(one).toMatchObject({ client: "Maya T", whatsapp: "+15550100999" });
    expect(one.guests[0]).toMatchObject({ name: "Maya T", whatsapp: "+15550100999" });
    const two = updateGuest(part(), "g2", { name: "Dan", whatsapp: "+15550100177" });
    expect(two).toMatchObject({ client: "Maya", whatsapp: "+15550100101" });
    expect(two.guests[1]).toMatchObject({ name: "Dan", whatsapp: "+15550100177" });
  });

  test("updateGuest sets and clears level, and refuses an unknown level", () => {
    const set = updateGuest(part(), "g2", { level: "beginner" });
    expect(set.guests[1].level).toBe("beginner");
    expect(updateGuest(set, "g2", { level: null }).guests[1].level).toBeNull();
    expect(() => updateGuest(part(), "g2", { level: "pro" as Guest["level"] })).toThrow(/level/);
  });

  test("makeLead moves g2 to the top and the booking's client and whatsapp follow", () => {
    const base = part({ guests: [G(1, { name: "Maya", whatsapp: "+15550100101" }), G(2, { name: "Nino", whatsapp: "+999555000111" }), G(3)] });
    const p = makeLead(base, "g2");
    expect(p.guests.map((g) => g.id)).toEqual(["g2", "g1", "g3"]);
    expect(p).toMatchObject({ client: "Nino", whatsapp: "+999555000111" });
    expect(p.slots).toEqual(base.slots);
    expect(makeLead(p, "g2")).toBe(p);
    expect(() => makeLead(base, "g9")).toThrow(/g9/);
    expect(checkPart(p, base.slots, TEST_RULES).guests[0].id).toBe("g2");
  });

  test("removeGuest keeps a removed person on done, paid and cancelled lessons and takes them off requested, offered, booked", () => {
    const slots = (["requested", "offered", "booked", "done", "paid", "cancelled"] as const).map((status, i) =>
      L({ id: `l${i + 1}`, status, guests: ["g1", "g2"], date: status === "requested" ? null : "2027-01-05" }),
    );
    const p = removeGuest(part({ slots }), "g2");
    expect(p.guests.map((g) => g.id)).toEqual(["g1"]);
    expect(p.past_guests).toEqual([{ id: "g2", name: "Person 2", whatsapp: null }]);
    expect(p.slots.map((s) => s.guests)).toEqual([["g1"], ["g1"], ["g1"], ["g1", "g2"], ["g1", "g2"], ["g1", "g2"]]);
    expect(checkPart(p, slots, TEST_RULES).slots.map((s) => s.guests)).toEqual(p.slots.map((s) => s.guests));
  });

  test("removing Nino after a done 2-person lesson keeps its price at $140 and Total and Paid unchanged", () => {
    const slots = [L({ status: "done", guests: ["g1", "g2"] }), L({ id: "l2", status: "paid", guests: ["g1", "g2"] })];
    const before = bookingMoney(slots, TEST_RULES);
    expect(before.lessons[0].price).toBe(140);
    const after = bookingMoney(removeGuest(part({ slots }), "g2").slots, TEST_RULES);
    expect(after.lessons[0].price).toBe(140);
    expect([after.total, after.paid]).toEqual([before.total, before.paid]);
    const three = [L({ status: "done", guests: ["g1", "g2", "g3"] }), L({ id: "l2", status: "done", guests: ["g1", "g2", "g3"] }), L({ id: "l3", status: "done", guests: ["g1", "g2", "g3"] })];
    const b3 = bookingMoney(three, TEST_RULES);
    const a3 = bookingMoney(removeGuest(part({ guests: [G(1), G(2), G(3)], slots: three }), "g2").slots, TEST_RULES);
    expect(a3.lessons.map((l) => l.price)).toEqual(b3.lessons.map((l) => l.price));
    expect(a3.total).toBe(b3.total);
  });

  test("the lead can't be removed: Make someone else lead first", () => {
    expect(() => removeGuest(part(), "g1")).toThrow("Make someone else lead first");
    const led = makeLead(part(), "g2");
    expect(removeGuest(led, "g1").past_guests.map((g) => g.id)).toEqual(["g1"]);
  });

  test("after removing g2, a new person gets g3", () => {
    const p = addGuest(removeGuest(part(), "g2"), { name: "Sam", whatsapp: null }, TEST_RULES);
    expect(p.guests.map((g) => g.id)).toEqual(["g1", "g3"]);
    expect(addGuest(p, { name: "Kim", whatsapp: null }, TEST_RULES).guests[2].id).toBe("g4");
  });

  test("checkPart refuses a lesson naming an id in neither list", () => {
    expect(() => checkPart({ ...part(), slots: [L({ guests: ["g9"] })] }, [], TEST_RULES)).toThrow("No person g9 on this booking");
  });

  test("checkPart keeps a past person on a lesson that had them and refuses a new reference", () => {
    const past = [{ id: "g3", name: "Old Pal", whatsapp: null }];
    const had = [L({ status: "done", guests: ["g1", "g3"] })];
    expect(checkPart({ ...part(), past_guests: past, slots: had }, had, TEST_RULES).slots[0].guests).toEqual(["g1", "g3"]);
    expect(() => checkPart({ ...part(), past_guests: past, slots: had }, [], TEST_RULES)).toThrow("No person g3 on this booking");
    expect(() => checkPart({ ...part(), past_guests: past, slots: [L({ id: "l2", guests: ["g3"] })] }, had, TEST_RULES)).toThrow("No person g3 on this booking");
    expect(() => checkPart({ ...part(), past_guests: [{ id: "g2", name: "Dup", whatsapp: null }] }, [], TEST_RULES)).toThrow("same id g2");
  });

  test("putting a past person on a lesson is refused", () => {
    const p = removeGuest(part(), "g2");
    expect(() => setOnLesson(p, "l1", "g2", true, TEST_RULES)).toThrow("No person g2 on this booking");
    expect(() => addLesson(p, { date: null, start: null, sport: "ski", guests: ["g2"] }, TEST_RULES)).toThrow(/g2/);
  });

  test("setOnLesson puts a person on and takes them off", () => {
    const on = setOnLesson(part(), "l1", "g2", true, TEST_RULES);
    expect(on.slots[0].guests).toEqual(["g1", "g2"]);
    expect(setOnLesson(on, "l1", "g2", true, TEST_RULES).slots[0].guests).toEqual(["g1", "g2"]);
    expect(setOnLesson(on, "l1", "g1", false, TEST_RULES).slots[0].guests).toEqual(["g2"]);
    expect(() => setOnLesson(part(), "l1", "g9", true, TEST_RULES)).toThrow(/g9/);
  });

  test("every operation leaves its input unchanged", () => {
    const p = part();
    const before = JSON.stringify(p);
    addGuest(p, { name: "Sam", whatsapp: null }, TEST_RULES, "l1");
    updateLesson(p, "l1", { status: "paid" }, TEST_RULES);
    removeGuest(p, "g2");
    expect(JSON.stringify(p)).toBe(before);
  });
});

describe("parsePrice", () => {
  test("empty or the list price clears the override", () => {
    expect(parsePrice("", 100)).toBeNull();
    expect(parsePrice("  ", 100)).toBeNull();
    expect(parsePrice("100", 100)).toBeNull();
  });
  test("reads whole numbers, a leading $ and 0", () => {
    expect(parsePrice("120", 100)).toBe(120);
    expect(parsePrice("$90", 100)).toBe(90);
    expect(parsePrice("0", 100)).toBe(0);
  });
  test("reads a price up to 100000", () => {
    expect(parsePrice("2001", 100)).toBe(2001);
    expect(parsePrice("100000", 100)).toBe(100000);
  });
  test.each(["abc", "-5", "100001", "1000000", "1e3", "12.5.1"])("refuses %j", (t) => {
    expect(() => parsePrice(t, 100)).toThrow("Type a price from 0 to 100000");
  });
});

describe("partHash", () => {
  test("is equal for equal parts and differs when one guest's number changes", () => {
    expect(partHash(part())).toBe(partHash(part()));
    const other = part();
    other.guests[1] = { ...other.guests[1], whatsapp: "+15550100000" };
    expect(partHash(other)).not.toBe(partHash(part()));
  });
  test("differs when someone is taken off", () => {
    expect(partHash(removeGuest(part(), "g2"))).not.toBe(partHash(part({ guests: [part().guests[0]] })));
  });
  test("ignores key order", () => {
    const a = part();
    const b = part({ slots: [{ meeting_point: "Gondola 1", guests: ["g1"], sport: "ski", status: "booked", start: "10:00", date: "2027-01-05", id: "l1" }] });
    expect(partHash(a)).toBe(partHash(b));
  });
});

describe("handoff", () => {
  const out = { way: "out", instructor: "giorgi", percent: 20 } as const;
  const paid = { way: "in", instructor: "nika", percent: 20, settled: "2027-01-06" } as const;
  const four = () => part({ slots: [L(), L({ id: "l2" }), L({ id: "l3", status: "cancelled" }), L({ id: "l4", handoff: paid })] });
  const handoffs = (p: Part) => p.slots.map((s) => s.handoff);
  const whole = (p: Part, handoff: unknown) => checkPart({ ...p, slots: [{ ...p.slots[0], handoff }] }, [], TEST_RULES);

  test("sets one lesson, and null removes it", () => {
    const p = setHandoff(four(), "l1", out);
    expect(handoffs(p)).toEqual([out, undefined, undefined, paid]);
    expect("handoff" in setHandoff(p, "l1", null).slots[0]).toBe(false);
    expect(() => setHandoff(p, "l9", out)).toThrow("No lesson l9");
  });

  test("allOthers reaches the other open lessons, never cancelled or settled ones, and never copies settled", () => {
    const p = setHandoff(four(), "l1", { ...out, settled: "2027-01-08" }, true);
    expect(handoffs(p)).toEqual([{ ...out, settled: "2027-01-08" }, out, undefined, paid]);
    expect(handoffs(setHandoff(p, "l1", null, true))).toEqual([undefined, undefined, undefined, paid]);
  });

  test('setHandoff "matching": only the others that had this lesson\'s handler (or none, like it) follow', () => {
    const nika = { way: "out" as const, instructor: "nika", percent: 15 };
    const five = () => part({ slots: [L(), L({ id: "l2", handoff: nika }), L({ id: "l3" }), L({ id: "l4", handoff: paid }), L({ id: "l5", status: "cancelled" })] });
    // from your own client: only the other own ones follow
    expect(handoffs(setHandoff(five(), "l1", out, "matching"))).toEqual([out, nika, out, paid, undefined]);
    // the same instructor and way follow whatever their percent
    const p = setHandoff(setHandoff(five(), "l1", out), "l3", { ...out, percent: 30 });
    expect(handoffs(setHandoff(p, "l1", { ...out, percent: 10 }, "matching"))).toEqual([{ ...out, percent: 10 }, nika, { ...out, percent: 10 }, paid, undefined]);
  });

  test("setHandoff and checkPart refuse a bad one in plain words", () => {
    expect(() => setHandoff(four(), "l1", { ...out, percent: 101 })).toThrow("Commission percent must be from 0 to 100");
    expect(() => whole(part(), { ...out, percent: -1 })).toThrow("Commission percent must be from 0 to 100");
    expect(() => whole(part(), { ...out, instructor: "-x" })).toThrow("An instructor id looks like giorgi");
    expect(() => whole(part(), { ...out, settled: "soon" })).toThrow("The settled date must be a real date");
  });

  test("checkPart keeps a valid one, only its known fields", () => {
    expect(whole(part(), { ...out, extra: 1 }).slots[0].handoff).toEqual(out);
    expect("handoff" in whole(part(), null).slots[0]).toBe(false);
  });

  test("changes the part's hash", () => {
    expect(partHash(setHandoff(part(), "l1", out))).not.toBe(partHash(part()));
  });

  test("an edit keeps it; a same-day lesson copies it, not yet settled", () => {
    const p = part({ slots: [L({ handoff: paid })] });
    expect(updateLesson(p, "l1", { status: "done" }, TEST_RULES).slots[0].handoff).toEqual(paid);
    expect(addLessonSameDay(p, "l1", TEST_RULES).slots[1].handoff).toEqual({ way: "in", instructor: "nika", percent: 20 });
    expect("handoff" in addLessonSameDay(part(), "l1", TEST_RULES).slots[1]).toBe(false);
  });
});

describe("landedLesson", () => {
  test("the lesson added the same day", () => {
    expect(landedLesson(part(), addLessonSameDay(part(), "l1", TEST_RULES))).toBe("l2");
  });

  test("the lesson moved to another start or date", () => {
    expect(landedLesson(part(), updateLesson(part(), "l1", { start: "12:00" }, TEST_RULES))).toBe("l1");
    expect(landedLesson(part(), updateLesson(part(), "l1", { date: "2027-01-06" }, TEST_RULES))).toBe("l1");
  });

  test("null for a change that moves nothing", () => {
    expect(landedLesson(part(), updateLesson(part(), "l1", { status: "paid" }, TEST_RULES))).toBeNull();
  });

  test("null until a lesson has both a date and a start", () => {
    const added = addLesson(part(), { date: null, start: null, sport: "ski" }, TEST_RULES);
    expect(landedLesson(part(), added)).toBeNull();
    const dated = updateLesson(added, "l2", { date: "2027-01-06" }, TEST_RULES);
    expect(landedLesson(added, dated)).toBeNull();
    expect(landedLesson(dated, updateLesson(dated, "l2", { start: "10:00" }, TEST_RULES))).toBe("l2");
  });

  test("null when two lessons changed", () => {
    const before = addLessonSameDay(part(), "l1", TEST_RULES);
    const after = updateLesson(updateLesson(before, "l1", { date: "2027-01-06" }, TEST_RULES), "l2", { date: "2027-01-06" }, TEST_RULES);
    expect(landedLesson(before, after)).toBeNull();
  });
});
