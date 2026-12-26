// Commission math over bookings: what each handed-over lesson is worth, and who
// owes whom. A lesson's percent is the one stored on it. Pure: no file access.
import type { Booking } from "./booking";
import { money } from "./format";
import type { Instructor, InstructorBook } from "./instructors";

export type CutItem = {
  bookingId: string;
  client: string;
  lessonId: string;
  date: string | null;
  price: number;
  way: "out" | "in";
  percent: number;
  cut: number;
  settled: string | null;
};
/** `sent` are `out` lessons, `received` are `in`; `balance` is positive when they owe you; `open`: something is unsettled. */
export type Ledger = { instructor: Instructor; sent: CutItem[]; received: CutItem[]; balance: number; open: boolean };

const cents = (n: number): number => Math.round(n * 100) / 100;

/** The size of an amount in settings.md's currency: "$40", or "$21.75" / "$21.50" when it has cents. */
export function cutMoney(n: number, currency: string): string {
  return money(cents(Math.abs(n)), currency);
}

/** What a cut means to you: "+$40" owed to you (out), "\u2212$28" you owe (in). */
export function signedCut(way: "out" | "in", n: number, currency: string): string {
  return `${way === "out" ? "+" : "\u2212"}${cutMoney(n, currency)}`;
}

/** Null when the lesson is your own, cancelled or not there. */
export function lessonCut(b: Booking, lessonId: string): CutItem | null {
  const at = b.slots.findIndex((s) => s.id === lessonId);
  const s = b.slots[at];
  if (s?.handoff === undefined || s.status === "cancelled") return null;
  const { way, percent, settled } = s.handoff;
  const price = b.money.lessons[at].price;
  return { bookingId: b.id, client: b.client, lessonId, date: s.date, price, way, percent, cut: Math.round(price * percent) / 100, settled: settled ?? null };
}

const unsettled = (items: CutItem[]): CutItem[] => items.filter((i) => i.settled === null);
const sum = (items: CutItem[]): number => cents(items.reduce((total, i) => total + i.cut, 0));

/** One booking's open commission. */
export function bookingCommission(b: Booking): { toYou: number; youOwe: number; open: CutItem[] } {
  const open = unsettled(b.slots.map((s) => lessonCut(b, s.id)).filter((i): i is CutItem => i !== null));
  return { toYou: sum(open.filter((i) => i.way === "out")), youOwe: sum(open.filter((i) => i.way === "in")), open };
}

const byDate = (a: CutItem, b: CutItem): number => (a.date ?? "9999").localeCompare(b.date ?? "9999");

/** A row per instructor in the book, and per id only the lessons know, sorted by name. */
export function ledger(rows: Booking[], book: InstructorBook): Ledger[] {
  const people = new Map<string, Instructor>(book.instructors.map((i) => [i.id, i]));
  const items = new Map<string, CutItem[]>();
  for (const b of rows) {
    for (const s of b.slots) {
      const item = lessonCut(b, s.id);
      if (item === null || s.handoff === undefined) continue;
      const id = s.handoff.instructor;
      if (!people.has(id)) people.set(id, { id, name: id, percent: null, sample: false });
      items.set(id, [...(items.get(id) ?? []), item]);
    }
  }
  return [...people.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((instructor) => {
      const all = [...(items.get(instructor.id) ?? [])].sort(byDate);
      const sent = all.filter((i) => i.way === "out");
      const received = all.filter((i) => i.way === "in");
      const balance = cents(sum(unsettled(sent)) - sum(unsettled(received)));
      return { instructor, sent, received, balance, open: unsettled(all).length > 0 };
    });
}
