// The one price function. The price table lives in the instructor's settings.md
// (see rules.ts): the whole lesson's price by number of people, from a number of
// lessons on. The tier is the one with the highest from_lessons at most the
// booking's count of lessons not cancelled.
// A lesson may override its whole price (`price`); only an override is ever stored.
// An old file's `base` and `extra` are still read, never written.
import type { Lesson, LessonMoney, Money } from "./booking";
import { lengthText, money, startsText } from "./format";
import type { PriceTier, Rules } from "./rules";

export const MAX_LESSONS = 20;
/** The highest price a box accepts. */
export const MAX_PRICE = 100000;

/** The tier for this many lessons not cancelled: the highest from_lessons at most that, else the first. */
function tierFor(rules: Rules, activeLessons: number): PriceTier {
  let tier = rules.tiers[0];
  for (const t of rules.tiers) if (t.fromLessons <= activeLessons) tier = t;
  return tier;
}

/** The table's price of one lesson; people beyond the table's columns are priced at the last column; 0 people is 0. */
export function listPrice(rules: Rules, people: number, activeLessons: number): number {
  if (people <= 0) return 0;
  const by = tierFor(rules, activeLessons).byPeople;
  return by[Math.min(people, rules.maxPeople) - 1];
}

/** The lesson's own price, if it has one: `price`, else an old base and/or extra worked out against the table. */
function ownPrice(l: Lesson, people: number, activeLessons: number, rules: Rules): number | null {
  if (l.price !== undefined) return l.price;
  if (l.base === undefined && l.extra === undefined) return null;
  if (people === 0) return 0;
  const one = listPrice(rules, 1, activeLessons);
  const base = l.base ?? one;
  const extra = l.extra ?? listPrice(rules, 2, activeLessons) - one;
  return base + extra * (people - 1);
}

export function lessonMoney(l: Lesson, activeLessons: number, rules: Rules): LessonMoney {
  const people = Math.min(l.guests.length, rules.maxPeople);
  const list = listPrice(rules, people, activeLessons);
  const own = ownPrice(l, people, activeLessons, rules);
  return { id: l.id, price: own ?? list, listPrice: list, own: own !== null, tier: tierFor(rules, activeLessons).fromLessons, people };
}

/** Total = lessons not cancelled; Paid = lessons marked paid; Due = the difference. */
export function bookingMoney(slots: Lesson[], rules: Rules): Money {
  const active = slots.filter((s) => s.status !== "cancelled").length;
  const lessons = slots.map((s) => lessonMoney(s, active, rules));
  let total = 0;
  let paid = 0;
  slots.forEach((s, i) => {
    if (s.status === "cancelled") return;
    total += lessons[i].price;
    if (s.status === "paid") paid += lessons[i].price;
  });
  return { total, paid, due: total - paid, lessons };
}

/**
 * What a draft was written for: the lessons not cancelled, sorted by date then
 * start (no date last), each "<date> <start> <sport> <people> <price>", with
 * its own length after the start when it has one ("10:30 150min"; the
 * price in settings.md's currency: "$140", "140 GEL"), joined with " | ".
 * A draft whose draft_for differs is stale.
 */
export function lessonsFingerprint(b: { slots: Lesson[]; money: Money }, currency: string): string {
  const rows = b.slots
    .map((s, i) => ({ s, m: b.money.lessons[i] }))
    .filter(({ s }) => s.status !== "cancelled")
    .sort((x, y) => sortKey(x.s).localeCompare(sortKey(y.s)));
  return rows.map(({ s, m }) => `${s.date ?? "no date"} ${s.start ?? "no time"}${s.minutes === undefined ? "" : ` ${s.minutes}min`} ${s.sport} ${m.people} ${money(m.price, currency)}`).join(" | ");
}

/** Date then start; a missing date or time sorts after every real one. */
export function sortKey(s: Pick<Lesson, "date" | "start">): string {
  return `${s.date ?? "9999-99-99"} ${s.start ?? "99:99"}`;
}

/** A tier's column: "1 or 2 lessons", "3 to 5 lessons", "6 or more lessons", "any number of lessons". */
function tierLabel(rules: Rules, i: number): string {
  const from = i === 0 ? 1 : rules.tiers[i].fromLessons;
  const next = rules.tiers[i + 1]?.fromLessons;
  const lessons = (n: number) => (n === 1 ? "1 lesson" : `${n} lessons`);
  if (next === undefined) return rules.tiers.length === 1 ? "any number of lessons" : `${from} or more lessons`;
  const to = next - 1;
  if (to === from) return lessons(from);
  return to === from + 1 ? `${from} or ${to} lessons` : `${from} to ${to} lessons`;
}

/**
 * settings.md's price table in words and one table, for the AI draft and the
 * Agent: the currency, lesson length and starts, then a column per tier (the
 * number of lessons in the booking) and a row per number of people.
 */
export function priceTable(rules: Rules): string {
  const cols = rules.tiers.map((_, i) => tierLabel(rules, i));
  const rows = Array.from({ length: rules.maxPeople }, (_, p) => {
    const people = p + 1 === rules.maxPeople ? `${p + 1} (max)` : String(p + 1);
    return `| ${[people, ...rules.tiers.map((t) => money(t.byPeople[p], rules.currency))].join(" | ")} |`;
  });
  return [
    `All prices in ${rules.currency}, per lesson of ${lengthText(rules.lessonMinutes)}, for the whole group (up to ${rules.maxPeople} ${rules.maxPeople === 1 ? "person" : "people"}). The column is the number of lessons in the booking, not cancelled.`,
    `Lessons start at ${startsText(rules.starts)}. A lesson that is written down at another time, or with another length, is right as it is.`,
    "",
    `| ${["People", ...cols].join(" | ")} |`,
    `|${"---|".repeat(cols.length + 1)}`,
    ...rows,
  ].join("\n");
}
