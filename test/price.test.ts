import { describe, expect, test } from "vitest";
import type { Lesson } from "../src/booking";
import { bookingMoney, lessonMoney, listPrice, priceTable } from "../src/price";
import { FRIEND_RULES, TEST_RULES, pb } from "./helpers/rules";

const L = (over: Partial<Lesson> = {}): Lesson => ({ id: "l1", date: "2027-01-05", start: "10:00", status: "booked", sport: "ski", guests: ["g1"], ...over });

describe("the price table", () => {
  test("the USD table matches the old price list", () => {
    for (let p = 1; p <= 4; p += 1) {
      for (let n = 1; n <= 20; n += 1) expect(listPrice(TEST_RULES, p, n), `${p} people, ${n} lessons`).toBe((n >= 3 ? 100 : 110) + 30 * (p - 1));
    }
  });

  test("the friend's table", () => {
    expect(listPrice(FRIEND_RULES, 2, 1)).toBe(480);
    expect(listPrice(FRIEND_RULES, 2, 3)).toBe(450);
    const two = ["g1", "g2"];
    expect(bookingMoney([L({ id: "l1", guests: two }), L({ id: "l2", guests: two }), L({ id: "l3", guests: two })], FRIEND_RULES).total).toBe(1350);
  });

  test("0 people is 0", () => {
    expect(listPrice(TEST_RULES, 0, 3)).toBe(0);
    expect(lessonMoney(L({ guests: [] }), 3, TEST_RULES).price).toBe(0);
  });

  test("0 lessons uses the first tier", () => {
    expect(listPrice(TEST_RULES, 1, 0)).toBe(110);
  });
});

describe("per-lesson money", () => {
  test("a lesson with no override follows the list", () => {
    expect(lessonMoney(L({ guests: ["g1", "g2"] }), 3, TEST_RULES)).toMatchObject({ price: 130, listPrice: 130, own: false, tier: 3, people: 2 });
    expect(lessonMoney(L({ guests: ["g1", "g2"] }), 2, TEST_RULES)).toMatchObject({ price: 140, listPrice: 140, own: false, tier: 1 });
  });

  test("override price wins and is own", () => {
    expect(lessonMoney(L({ guests: ["g1", "g2"], price: 120 }), 3, TEST_RULES)).toMatchObject({ price: 120, listPrice: 130, own: true });
  });

  test("old base/extra still read", () => {
    expect(lessonMoney(L({ guests: ["g1", "g2"], base: 120, extra: 40 }), 3, TEST_RULES)).toMatchObject({ price: 160, own: true });
  });

  test("an old base alone keeps the table's extra person", () => {
    // 120 + (130 - 100)
    expect(lessonMoney(L({ guests: ["g1", "g2"], base: 120 }), 3, TEST_RULES)).toMatchObject({ price: 150, listPrice: 130, own: true });
  });

  test("an old extra alone keeps the table's first person", () => {
    // 110 + 2 * 50
    expect(lessonMoney(L({ guests: ["g1", "g2", "g3"], extra: 50 }), 1, TEST_RULES)).toMatchObject({ price: 210, own: true });
  });

  test("price wins over an old base and extra", () => {
    expect(lessonMoney(L({ guests: ["g1"], price: 90, base: 120, extra: 40 }), 1, TEST_RULES).price).toBe(90);
  });

  test("more people than columns", () => {
    expect(lessonMoney(L({ guests: ["g1", "g2", "g3", "g4", "g5"] }), 1, TEST_RULES)).toMatchObject({ people: 4, price: 200 });
    const file = [
      "---",
      "format: 2",
      'client: "Anna Smith"',
      "whatsapp: null",
      "sport: ski",
      "guests:",
      ...["Anna Smith", "Ben", "Cara", "Dan", "Eve"].map((name, i) => `  - { id: g${i + 1}, name: "${name}", whatsapp: null, level: null }`),
      "slots:",
      '  - { id: l1, date: "2027-01-05", start: "10:00", status: booked, sport: ski, guests: [g1, g2, g3, g4, g5] }',
      "---",
      "",
    ].join("\n");
    const b = pb("anna-smith-2027-01", file);
    expect(b.partProblems).toContainEqual(expect.stringContaining("at most 4 can be on a lesson"));
    expect(b.money.total).toBe(200);
  });

  test("total skips cancelled, paid sums lessons marked paid, due is the difference", () => {
    const m = bookingMoney(
      [
        L({ id: "l1", status: "paid", guests: ["g1", "g2"] }),
        L({ id: "l2", status: "booked", guests: ["g1", "g2"] }),
        L({ id: "l3", status: "booked", guests: ["g1", "g2"], price: 150 }),
        L({ id: "l4", status: "cancelled", guests: ["g1"] }),
      ],
      TEST_RULES,
    );
    expect(m).toMatchObject({ total: 410, paid: 130, due: 280 });
    expect(m.lessons.map((l) => l.id)).toEqual(["l1", "l2", "l3", "l4"]);
  });

  test("cancelled lessons don't count toward the tier", () => {
    expect(bookingMoney([L({ id: "l1", guests: ["g1"] }), L({ id: "l2", guests: ["g1"] }), L({ id: "l3", status: "cancelled", guests: ["g1"] })], TEST_RULES).total).toBe(220);
  });

  test("requested lessons count toward the tier", () => {
    const ask = (id: string) => L({ id, status: "requested", guests: ["g1"] });
    expect(bookingMoney([ask("l1"), ask("l2"), ask("l3")], TEST_RULES).total).toBe(300);
  });

  test("a free lesson (price 0) counts as 0, never NaN", () => {
    expect(bookingMoney([L({ price: 0 })], TEST_RULES)).toMatchObject({ total: 0, paid: 0, due: 0 });
  });
});

describe("priceTable: the settings.md table in words, for the AI draft and the Agent", () => {
  test("the USD table: currency, length, starts, a column per tier and a row per people", () => {
    const t = priceTable(TEST_RULES);
    expect(t).toContain("All prices in USD, per lesson of 2 hours, for the whole group (up to 4 people).");
    expect(t).toContain("Lessons start at 10:00, 12:00 or 15:00. A lesson that is written down at another time, or with another length, is right as it is.");
    expect(t).toContain("| People | 1 or 2 lessons | 3 or more lessons |");
    expect(t).toContain("| 1 | $110 | $100 |");
    expect(t).toContain("| 2 | $140 | $130 |");
    expect(t).toContain("| 4 (max) | $200 | $190 |");
  });

  test("a currency with no symbol, and a tier from 2 lessons", () => {
    const t = priceTable(FRIEND_RULES);
    expect(t).toContain("All prices in GEL");
    expect(t).toContain("| People | 1 lesson | 2 or more lessons |");
    expect(t).toContain("| 1 | 330 GEL | 300 GEL |");
    expect(t).not.toContain("$");
  });

  test("one tier reads as any number of lessons; more tiers name each range", () => {
    expect(priceTable({ ...TEST_RULES, tiers: [{ fromLessons: 1, byPeople: [90] }], maxPeople: 1 })).toContain("| People | any number of lessons |\n|---|---|\n| 1 (max) | $90 |");
    const three = priceTable({ ...TEST_RULES, tiers: [{ fromLessons: 1, byPeople: [90] }, { fromLessons: 3, byPeople: [80] }, { fromLessons: 6, byPeople: [70.5] }], maxPeople: 1 });
    expect(three).toContain("| People | 1 or 2 lessons | 3 to 5 lessons | 6 or more lessons |");
    expect(three).toContain("| 1 (max) | $90 | $80 | $70.50 |");
  });
});
