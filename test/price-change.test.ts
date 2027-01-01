import { describe, expect, test } from "vitest";
import type { Booking, Lesson } from "../src/booking";
import { bookingMoney } from "../src/price";
import { agreedTotals, keptLengths, keptSlots, lessonsStaying, priceImpact, tooManyPeople, unkeptLengths, unkeptSlots } from "../src/price-change";
import type { Rules } from "../src/rules";
import { pb, TEST_RULES } from "./helpers/rules";

/** TEST_RULES with every price 10 more. */
const DEARER: Rules = {
  ...TEST_RULES,
  tiers: [
    { fromLessons: 1, byPeople: [120, 150, 180, 210] },
    { fromLessons: 3, byPeople: [110, 140, 170, 210] },
  ],
};
/** Only the price of one person on one or two lessons changes, so the gap to two people shrinks. */
const DEARER_ONE: Rules = { ...TEST_RULES, tiers: [{ fromLessons: 1, byPeople: [120, 140, 170, 200] }, TEST_RULES.tiers[1]] };

/** DEARER's one-person price on three or more lessons, and a wider gap to two people: an old base moves too. */
const DEARER_GAP: Rules = { ...TEST_RULES, tiers: [DEARER.tiers[0], { fromLessons: 3, byPeople: [110, 150, 170, 210] }] };

const NAMES = ["Anna", "Ben", "Tomas", "Ira", "Nino"];

const slot = (id: string, over: Partial<Lesson> = {}): Lesson => ({ id, date: "2027-01-05", start: "10:00", status: "booked", sport: "ski", guests: ["g1"], ...over });

/** A booking read with TEST_RULES; the client is Anna, with `people` people in the list. */
const booking = (id: string, slots: Lesson[], people = 2): Booking => {
  const guests = NAMES.slice(0, people).map((name, i) => ({ id: `g${i + 1}`, name, whatsapp: null, level: null }));
  return pb(id, `---\nformat: 2\nclient: "Anna"\nsport: "ski"\nguests: ${JSON.stringify(guests)}\nslots: ${JSON.stringify(slots)}\n---\n`);
};

describe("priceImpact", () => {
  test("one booked lesson goes from 110 to 120", () => {
    expect(priceImpact([booking("anna", [slot("l1")])], TEST_RULES, DEARER)).toEqual({
      rows: [{ id: "anna", client: "Anna", lessons: 1, from: 110, to: 120 }],
      lessons: 1,
      requests: 0,
    });
  });

  test("three lessons are compared at the 3 or more prices", () => {
    const b = booking("anna", [slot("l1"), slot("l2", { date: "2027-01-06" }), slot("l3", { date: "2027-01-07" })]);
    expect(priceImpact([b], TEST_RULES, DEARER).rows).toEqual([{ id: "anna", client: "Anna", lessons: 3, from: 300, to: 330 }]);
  });

  test("every held status counts, over every booking, and sample bookings too", () => {
    const a = booking("anna", [slot("l1", { status: "offered" }), slot("l2", { status: "done" })]);
    const s = { ...booking("sample", [slot("l1", { status: "paid" })]), sample: true };
    const impact = priceImpact([a, s], TEST_RULES, DEARER);
    expect(impact.rows).toEqual([
      { id: "anna", client: "Anna", lessons: 2, from: 220, to: 240 },
      { id: "sample", client: "Anna", lessons: 1, from: 110, to: 120 },
    ]);
    expect(impact.lessons).toBe(3);
  });

  test("a lesson with its own price never counts", () => {
    expect(priceImpact([booking("anna", [slot("l1", { price: 90 })])], TEST_RULES, DEARER)).toEqual({ rows: [], lessons: 0, requests: 0 });
  });

  test("a lesson with only an old base still counts when the part that follows the list changes", () => {
    const b = booking("anna", [slot("l1", { base: 100, guests: ["g1", "g2"] })]);
    // Base 100 plus the gap between one and two people: 30 before, 20 after.
    expect(priceImpact([b], TEST_RULES, DEARER_ONE).rows).toEqual([{ id: "anna", client: "Anna", lessons: 1, from: 130, to: 120 }]);
  });

  test("a cancelled lesson is ignored", () => {
    expect(priceImpact([booking("anna", [slot("l1", { status: "cancelled" })])], TEST_RULES, DEARER)).toEqual({ rows: [], lessons: 0, requests: 0 });
  });

  test("a requested lesson is counted apart from the booked one", () => {
    const b = booking("anna", [slot("l1"), slot("l2", { status: "requested", date: null, start: null })]);
    expect(priceImpact([b], TEST_RULES, DEARER)).toEqual({ rows: [{ id: "anna", client: "Anna", lessons: 1, from: 110, to: 120 }], lessons: 1, requests: 1 });
  });

  test("requests alone give no row", () => {
    const b = booking("anna", [slot("l1", { status: "requested" })]);
    expect(priceImpact([b], TEST_RULES, DEARER)).toEqual({ rows: [], lessons: 0, requests: 1 });
  });
});

describe("keptSlots", () => {
  test("sets the present price as the lesson's own and leaves the others as they are", () => {
    const b = booking("anna", [
      slot("l1", { base: 100, guests: ["g1", "g2"] }),
      slot("l2", { status: "requested" }),
      slot("l3", { status: "cancelled" }),
      slot("l4", { price: 90 }),
    ]);
    const kept = keptSlots(b, TEST_RULES, DEARER_GAP)!;
    // Three lessons not cancelled: base 100 plus the gap of 30.
    expect(kept[0]).toEqual({ id: "l1", date: "2027-01-05", start: "10:00", status: "booked", sport: "ski", guests: ["g1", "g2"], price: 130 });
    expect(kept[0]).not.toHaveProperty("base");
    for (const i of [1, 2, 3]) expect(kept[i]).toBe(b.slots[i]);
    expect(b.slots[0].price).toBeUndefined();
  });

  test("drops an old extra too", () => {
    const b = booking("anna", [slot("l1", { extra: 25, guests: ["g1", "g2"] })]);
    const [kept] = keptSlots(b, TEST_RULES, DEARER)!;
    expect(kept.price).toBe(135);
    expect(kept).not.toHaveProperty("extra");
  });

  test("a kept booking costs the same on the new list", () => {
    const b = booking("anna", [slot("l1", { status: "paid" }), slot("l2", { guests: ["g1", "g2"] }), slot("l3", { status: "done", extra: 25, guests: ["g1", "g2"] })]);
    const { total, paid, due } = bookingMoney(keptSlots(b, TEST_RULES, DEARER)!, DEARER);
    expect({ total, paid, due }).toEqual({ total: b.money.total, paid: b.money.paid, due: b.money.due });
  });

  test("is null when nothing has to be held", () => {
    const b = booking("anna", [slot("l1", { price: 90 }), slot("l2", { status: "requested" })]);
    expect(keptSlots(b, TEST_RULES, DEARER)).toBeNull();
    expect(keptSlots(booking("anna", [slot("l1")]), TEST_RULES, TEST_RULES)).toBeNull();
  });
});

describe("unkeptSlots", () => {
  const was = () => booking("anna", [slot("l1", { base: 100, guests: ["g1", "g2"] }), slot("l2"), slot("l3", { price: 90 })]);

  test("takes back the added prices and brings back an old base", () => {
    const w = was();
    const kept = keptSlots(w, TEST_RULES, DEARER_GAP)!;
    expect(kept[0]).toMatchObject({ id: "l1", price: 130 });
    expect(unkeptSlots({ ...w, slots: kept }, w, kept)).toEqual(w.slots);
  });

  test("leaves a price changed since, and keeps what else changed since", () => {
    const w = was();
    const kept = keptSlots(w, TEST_RULES, DEARER_GAP)!;
    const now = { ...w, slots: [{ ...kept[0], price: 75 }, { ...kept[1], status: "done" as const }, { ...kept[2] }] };
    expect(unkeptSlots(now, w, kept)).toEqual([{ ...kept[0], price: 75 }, { ...w.slots[1], status: "done" }, w.slots[2]]);
  });

  test("leaves a lesson added since", () => {
    const w = was();
    const kept = keptSlots(w, TEST_RULES, DEARER_GAP)!;
    const added = slot("l4", { price: 100 });
    expect(unkeptSlots({ ...w, slots: [...kept, added] }, w, kept)[3]).toBe(added);
  });
});

describe("tooManyPeople", () => {
  const TWO: Rules = { ...TEST_RULES, maxPeople: 2 };
  const three = ["g1", "g2", "g3"];

  test("gives the first booking with more people on a lesson than the new list takes", () => {
    const fine = booking("ben", [slot("l1", { guests: ["g1", "g2"] })], 3);
    const over = booking("anna", [slot("l1", { guests: three })], 3);
    const later = booking("tomas", [slot("l1", { guests: three })], 3);
    expect(tooManyPeople([fine, over, later], TWO)).toBe(over);
  });

  test("counts a cancelled lesson: the reader calls it a problem in the file too", () => {
    const over = booking("anna", [slot("l1", { status: "cancelled", guests: three })], 3);
    expect(tooManyPeople([over], TWO)).toBe(over);
  });
});

describe("lessonsStaying", () => {
  const before = TEST_RULES.starts;
  const starts = ["12:00", "15:00"];
  const staying = (rows: Booking[]) => lessonsStaying(rows, starts, "2027-01-05", before);

  test("every lesson from today on at a start taken away, whatever its status but cancelled", () => {
    const rows = [booking("ben", [slot("l1", { date: "2027-01-04" })]), booking("anna", [slot("l1"), slot("l2", { date: "2027-01-06", status: "requested" }), slot("l3", { status: "paid" })])];
    expect(staying(rows)).toEqual(Array(3).fill({ client: "Anna", start: "10:00" }));
  });

  test("not past or cancelled ones, ones with no date or time, kept starts, one at its own time already, or a sample", () => {
    const b = booking("anna", [
      slot("l1", { date: "2027-01-04" }),
      slot("l2", { status: "cancelled" }),
      slot("l3", { status: "requested", start: null }),
      slot("l4", { status: "requested", date: null }),
      slot("l5", { start: "12:00" }),
      slot("l6", { start: "09:00" }),
    ]);
    expect(staying([b, { ...booking("ben", [slot("l1")]), sample: true }])).toEqual([]);
  });
});

describe("keptLengths and unkeptLengths", () => {
  const was = () => booking("anna", [slot("l1"), slot("l2", { start: "10:30", minutes: 150 }), slot("l3", { status: "cancelled" }), slot("l4", { status: "requested", date: null, start: null })]);

  test("every lesson with a time and no length of its own gets the one it has now; none: null", () => {
    expect(keptLengths(was(), 120)!.map((s) => s.minutes)).toEqual([120, 150, 120, undefined]);
    expect(keptLengths(booking("anna", [slot("l1", { minutes: 90 }), slot("l2", { status: "requested", start: null })]), 120)).toBeNull();
  });

  test("taken back they are as they were, but for one changed since or added since", () => {
    const w = was();
    const kept = keptLengths(w, 120)!;
    expect(unkeptLengths({ ...w, slots: kept }, w, kept)).toEqual(w.slots);
    const added = slot("l5", { minutes: 120 });
    const now = { ...w, slots: [{ ...kept[0], minutes: 60 }, kept[1], { ...kept[2], status: "booked" as const }, kept[3], added] };
    expect(unkeptLengths(now, w, kept)).toEqual([{ ...w.slots[0], minutes: 60 }, w.slots[1], { ...w.slots[2], status: "booked" }, w.slots[3], added]);
  });
});

describe("agreedTotals", () => {
  test("every held lesson, also at its own price; requested and cancelled ones have none", () => {
    const a = booking("anna", [slot("l1", { price: 90 }), slot("l2"), slot("l3", { status: "requested" }), slot("l4", { status: "cancelled" })]);
    const b = booking("ben", [slot("l1", { status: "requested" })]);
    expect(agreedTotals([a, b], TEST_RULES, TEST_RULES)).toEqual([{ id: "anna", client: "Anna", now: 190, next: 190 }]);
    expect(agreedTotals([a, b], TEST_RULES, DEARER)).toEqual([{ id: "anna", client: "Anna", now: 190, next: 200 }]);
  });
});
