// What saving new settings would do to the bookings already there: which agreed
// totals a new price list changes, how to keep them, and which bookings stand in
// the way of fewer people or starts. Pure; the server's settings save calls it.
import type { Booking, Lesson, LessonStatus } from "./booking";
import { wanted } from "./lesson-event";
import { lessonMoney } from "./price";
import type { Rules } from "./rules";
import { utcToWall, wallToUtc } from "./tz";

/** One booking whose agreed total changes. */
export type PriceImpactRow = { id: string; client: string; lessons: number; from: number; to: number };
export type PriceImpact = { rows: PriceImpactRow[]; lessons: number; requests: number };

/** A price the client has been told. A requested lesson has none yet, so it follows the new list. */
const HELD: readonly LessonStatus[] = ["offered", "booked", "done", "paid"];

/** The lessons not cancelled whose computed price differs. Computed, not stored: an old base or extra still follows the list in part. */
function changed(b: Booking, before: Rules, after: Rules): { lesson: Lesson; from: number; to: number }[] {
  const active = b.slots.filter((s) => s.status !== "cancelled").length;
  return b.slots
    .filter((s) => s.status !== "cancelled")
    .map((lesson) => ({ lesson, from: lessonMoney(lesson, active, before).price, to: lessonMoney(lesson, active, after).price }))
    .filter((c) => c.from !== c.to);
}

/** `from` and `to` add up only the held lessons that change; `requests` counts the requested ones that do. */
export function priceImpact(rows: Booking[], before: Rules, after: Rules): PriceImpact {
  const out: PriceImpact = { rows: [], lessons: 0, requests: 0 };
  for (const b of rows) {
    const all = changed(b, before, after);
    const held = all.filter((c) => HELD.includes(c.lesson.status));
    out.requests += all.length - held.length;
    if (held.length === 0) continue;
    out.lessons += held.length;
    out.rows.push({ id: b.id, client: b.client, lessons: held.length, from: held.reduce((n, c) => n + c.from, 0), to: held.reduce((n, c) => n + c.to, 0) });
  }
  return out;
}

/** What a booking's agreed lessons cost: the number `now`, and with the new list. */
export type AgreedTotal = { id: string; client: string; now: number; next: number };

/** Every booking with an agreed price, also one no new list changes: another currency is written beside all of them. */
export function agreedTotals(rows: Booking[], before: Rules, after: Rules): AgreedTotal[] {
  return rows.flatMap((b) => {
    const active = b.slots.filter((s) => s.status !== "cancelled").length;
    const held = b.slots.filter((s) => HELD.includes(s.status));
    const sum = (rules: Rules) => held.reduce((n, s) => n + lessonMoney(s, active, rules).price, 0);
    return held.length === 0 ? [] : [{ id: b.id, client: b.client, now: sum(before), next: sum(after) }];
  });
}

/**
 * The lessons a new length reaches. `coming`: not over yet (`minutes`: the length now), any status but
 * cancelled. `inCalendar`: those of them with an event, or due one; `past`: the ended ones with an event,
 * which the sync gives the new length too. `invited`: the markers of the events with a guest.
 */
export function lengthReach(rows: Booking[], minutes: number, timeZone: string, now: Date, invited: ReadonlySet<string>): { coming: number; inCalendar: number; past: number } {
  const out = { coming: 0, inCalendar: 0, past: 0 };
  const today = utcToWall(now.toISOString(), timeZone).date;
  for (const b of rows) {
    if (b.sample) continue;
    for (const s of b.slots) {
      if (s.status === "cancelled" || s.date === null || s.start === null) continue;
      const coming = Date.parse(wallToUtc(s.date, s.start, timeZone)) + minutes * 60_000 > now.getTime();
      if (coming) out.coming++;
      if (wanted(b, s, today, invited)) out[coming ? "inCalendar" : "past"]++;
    }
  }
  return out;
}

/**
 * The lessons with their present price as their own, for the lessons Keep
 * holds; null when there are none. Write them with patchBooking: updateLesson
 * would drop a price equal to the list, which each of these still is.
 */
export function keptSlots(b: Booking, before: Rules, after: Rules): Lesson[] | null {
  const hold = new Map(changed(b, before, after).filter((c) => HELD.includes(c.lesson.status)).map((c) => [c.lesson, c.from]));
  if (hold.size === 0) return null;
  return b.slots.map((s) => {
    const price = hold.get(s);
    if (price === undefined) return s;
    const { base: _, extra: __, ...rest } = s;
    return { ...rest, price };
  });
}

const samePrice = (a: Lesson, b: Lesson): boolean => a.price === b.price && a.base === b.base && a.extra === b.extra;

/** The slots with the prices `kept` added taken back where they are unchanged since. `was`: the booking before Keep wrote. */
export function unkeptSlots(now: Booking, was: Booking, kept: Lesson[]): Lesson[] {
  return now.slots.map((s) => {
    const old = was.slots.find((l) => l.id === s.id);
    const added = kept.find((l) => l.id === s.id);
    if (old === undefined || added === undefined || samePrice(old, added) || !samePrice(s, added)) return s;
    const { price: _, base: __, extra: ___, ...rest } = s;
    const out: Lesson = rest;
    for (const key of ["price", "base", "extra"] as const) if (old[key] !== undefined) out[key] = old[key];
    return out;
  });
}

/** The first booking with more people on a lesson than `after` allows, or null. A cancelled lesson counts too: the reader calls it a problem in the file, which locks the booking and stops every later price change. */
export function tooManyPeople(rows: Booking[], after: Rules): Booking | null {
  return rows.find((b) => b.slots.some((s) => s.guests.length > after.maxPeople)) ?? null;
}

/**
 * The first booking with a lesson from `today` on, not cancelled, at a start
 * `starts` no longer has, or null. A start that was not in `before` (the old
 * starts) was odd already, so it is not this change's to refuse.
 */
export function startInUse(rows: Booking[], starts: string[], today: string, before: string[]): { booking: Booking; start: string } | null {
  for (const booking of rows) {
    for (const s of booking.slots) {
      if (s.status === "cancelled" || s.date === null || s.date < today || s.start === null) continue;
      if (before.includes(s.start) && !starts.includes(s.start)) return { booking, start: s.start };
    }
  }
  return null;
}
