// Free slots: the lesson starts in settings.md, against the real hours of every lesson in every
// booking that is not cancelled, and the days-off file. Worked out by code,
// not the AI: it reads every booking, costs no tokens and skips nothing.
// Pure: no files.
import { isDate, type Booking, type LessonStatus, type Sport } from "./booking";
import type { DayOff } from "./daysoff";
import { lessonLength } from "./format";
import type { Rules } from "./rules";
import { pairLabel, type OneDayRule, type Weekday } from "./one-day";

export const MAX_DAYS = 62;

export type SlotState = { date: string; start: string; state: "free" | "lesson" | "asked" | "off"; who?: string; note?: string }; // "asked": only requested or offered lessons in it; `note` then says if it is also off or busy

export type SlotColor = "free" | "away" | "requested" | "offered" | "booked" | "done" | "paid";
export type SlotLesson = { bookingId: string; client: string; lessonId: string; status: Exclude<LessonStatus, "cancelled">; sport: Sport; people: number; meet: string | null; start: string; minutes: number };
/** Lessons at one time (their own start and length), or a start of his that no lesson takes any of. */
export type CalSlot = { start: string; minutes: number; color: SlotColor; lessons: SlotLesson[]; away: string | null };
export type CalDay = { date: string; slots: CalSlot[]; wholeDayOff: string | null };
/** A lesson the views can't put in a slot: no date, no time, or (`far`) dated after the Calendar's last day. */
export type Unplaced = { bookingId: string; client: string; lessonId: string; sport: Sport; date: string | null; far?: true };

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const overlaps = (a: number, aEnd: number, b: number, bEnd: number) => a < bEnd && b < aEnd;
/** Least to most advanced: a slot takes the color of its most advanced lesson. */
const ADVANCE: SlotLesson["status"][] = ["requested", "offered", "booked", "done", "paid"];

function days(from: string, to: string, max: number | null): string[] {
  for (const d of [from, to]) if (!isDate(d)) throw new Error(`"${d}" is not a date (yyyy-mm-dd)`);
  if (from > to) throw new Error(`${from} is after ${to}: give the first day before the last`);
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
    if (max !== null && out.length > max) throw new Error(`At most ${max} days at a time`);
  }
  return out;
}

/** Whether a day-off entry with hours takes any of the time from `at` to `end` (minutes of the day). An end at midnight or after it reads as earlier than its start: it lasts to the end of the day. */
export const blockMeets = (d: { from: string; to: string }, at: number, end: number): boolean => overlaps(minutes(d.from), d.to <= d.from ? 24 * 60 : minutes(d.to), at, end);

/** Why a slot of `length` minutes is blocked (days off and busy times), or null. */
function awayAt(off: DayOff[], date: string, start: string, length: number): string | null {
  const at = minutes(start);
  const away = off.filter((d) => d.date === date && (d.from === null || d.to === null || blockMeets({ from: d.from, to: d.to }, at, at + length)));
  return away.length > 0 ? away.map((d) => d.what).join("; ") : null;
}

const DAY_MS = 86_400_000;
const WEEK: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
/** Statuses that close a pair: a lesson that is only requested or offered may still fall through. */
const HELD: LessonStatus[] = ["booked", "done", "paid"];

/**
 * one_day_per_week as days off: in each Monday-to-Sunday week, a held lesson on one day of the pair
 * blocks the other (when it is from `from` to `to`). Both held: neither is blocked. Sample bookings never count.
 */
export function pairBlocks(bookings: Booking[], rule: OneDayRule | null, from: string, to: string): DayOff[] {
  if (rule === null) return [];
  const held = new Set(bookings.filter((b) => !b.sample).flatMap((b) => b.slots.flatMap((s) => (s.date !== null && HELD.includes(s.status) ? [s.date] : []))));
  const pair = rule.days.map((d) => WEEK.indexOf(d));
  const blocked = new Set<string>();
  for (const date of held) {
    const t = Date.parse(`${date}T00:00:00Z`);
    const weekday = (new Date(t).getUTCDay() + 6) % 7; // Monday is 0
    if (!pair.includes(weekday)) continue;
    const other = pair[0] === weekday ? pair[1] : pair[0];
    const partner = new Date(t + (other - weekday) * DAY_MS).toISOString().slice(0, 10);
    if (!held.has(partner) && partner >= from && partner <= to) blocked.add(partner);
  }
  return [...blocked].sort().map((date) => ({ date, from: null, to: null, what: `Blocked: one of ${pairLabel(rule)}` }));
}

type Placed = SlotLesson & { date: string };

/** The lessons with a date and time on the days asked for, and the ones without. Sample and cancelled lessons never count. */
function place(bookings: Booking[], range: string[], rules: Rules): { placed: Placed[]; unplaced: Unplaced[] } {
  const inRange = new Set(range);
  const placed: Placed[] = [];
  const unplaced: Unplaced[] = [];
  for (const b of bookings) {
    if (b.sample) continue;
    for (const s of b.slots) {
      if (s.status === "cancelled") continue;
      if (s.date === null || s.start === null) {
        unplaced.push({ bookingId: b.id, client: b.client, lessonId: s.id, sport: s.sport, date: s.date });
        continue;
      }
      if (!inRange.has(s.date)) continue;
      placed.push({ date: s.date, bookingId: b.id, client: b.client, lessonId: s.id, status: s.status, sport: s.sport, people: s.guests.length, meet: s.meeting_point ?? null, start: s.start, minutes: lessonLength(s, rules.lessonMinutes) });
    }
  }
  return { placed, unplaced };
}

/** The lessons that take any of the time of a start of his. */
const onIt = (lessons: Placed[], start: string, length: number) =>
  lessons.filter((l) => overlaps(minutes(l.start), minutes(l.start) + l.minutes, minutes(start), minutes(start) + length));

/**
 * Every day from `from` to `to` (inclusive, no cap), by time: each lesson once, at its own hours, then the
 * starts no lesson takes any of, free or away. Lessons with no date or time apart.
 */
export function calendarDays(bookings: Booking[], off: DayOff[], from: string, to: string, rules: Rules): { days: CalDay[]; unplaced: Unplaced[] } {
  const range = days(from, to, null);
  const length = rules.lessonMinutes;
  const { placed, unplaced } = place(bookings, range, rules);
  const byDate = new Map<string, Placed[]>();
  for (const l of placed) byDate.set(l.date, [...(byDate.get(l.date) ?? []), l]);
  const out = range.map((date): CalDay => {
    const lessons = byDate.get(date) ?? [];
    const at = new Map<string, Placed[]>();
    for (const l of lessons) at.set(`${l.start} ${l.minutes}`, [...(at.get(`${l.start} ${l.minutes}`) ?? []), l]);
    const taken = [...at.values()].map((ls): CalSlot => ({
      start: ls[0].start, minutes: ls[0].minutes, away: null,
      color: ADVANCE[Math.max(...ls.map((l) => ADVANCE.indexOf(l.status)))],
      lessons: ls.map(({ date: _, ...l }) => l),
    }));
    const others = rules.starts.filter((start) => onIt(lessons, start, length).length === 0).map((start): CalSlot => {
      const away = awayAt(off, date, start, length);
      return { start, minutes: length, color: away === null ? "free" : "away", lessons: [], away };
    });
    const whole = off.filter((d) => d.date === date && (d.from === null || d.to === null));
    return {
      date,
      slots: [...taken, ...others].sort((a, b) => a.start.localeCompare(b.start) || a.minutes - b.minutes),
      wholeDayOff: whole.length > 0 ? whole.map((d) => d.what).join("; ") : null,
    };
  });
  return { days: out, unplaced };
}

/**
 * Each slot (a start in settings.md) from `from` to `to` (inclusive, at most 62 days): free, a
 * lesson (whose), asked for (only requested or offered lessons, so it can still
 * be offered), or a day off (what). Sample bookings never block a day. A lesson
 * with a date but no time is listed in `timeNotSet` for its day. `inviteWords`
 * says where a lesson's calendar invite stands, or null with none.
 */
export function daySlots(bookings: Booking[], off: DayOff[], from: string, to: string, rules: Rules, inviteWords?: (bookingId: string, lessonId: string) => string | null): { slots: SlotState[]; timeNotSet: { date: string; who: string }[] } {
  const range = days(from, to, MAX_DAYS);
  const inRange = new Set(range);
  const { placed, unplaced } = place(bookings, range, rules);
  const slots: SlotState[] = range.flatMap((date) => {
    const lessons = placed.filter((l) => l.date === date);
    return rules.starts.map((start): SlotState => {
      const on = onIt(lessons, start, rules.lessonMinutes);
      const away = awayAt(off, date, start, rules.lessonMinutes);
      if (on.length > 0 && on.every((l) => l.status === "requested" || l.status === "offered")) {
        const who = on.map((l) => {
          const invite = inviteWords?.(l.bookingId, l.lessonId) ?? null;
          return `${l.bookingId} ${l.lessonId} (${l.client}: ${l.status}${invite === null ? "" : `, ${invite}`})`;
        });
        // Nothing is booked, so a day off or busy time still shows: it must not read as free to offer.
        return { date, start, state: "asked", who: who.join("; "), ...(away === null ? {} : { note: away }) };
      }
      if (on.length > 0) return { date, start, state: "lesson", who: on.map((l) => `${l.bookingId} ${l.lessonId} (${l.client})`).join("; ") };
      return away === null ? { date, start, state: "free" } : { date, start, state: "off", note: away };
    });
  });
  const timeNotSet = unplaced.filter((u) => u.date !== null && inRange.has(u.date)).map((u) => ({ date: u.date as string, who: `${u.bookingId} ${u.lessonId} (${u.client})` }));
  return { slots, timeNotSet };
}

/** Real lessons that are not cancelled, dated after `after` (the Calendar's last day): most likely a mistyped year. */
export function farLessons(bookings: Booking[], after: string): Unplaced[] {
  const out: Unplaced[] = [];
  for (const b of bookings) {
    if (b.sample) continue;
    for (const s of b.slots) {
      if (s.status === "cancelled" || s.date === null || s.date <= after) continue;
      out.push({ bookingId: b.id, client: b.client, lessonId: s.id, sport: s.sport, date: s.date, far: true });
    }
  }
  return out;
}
