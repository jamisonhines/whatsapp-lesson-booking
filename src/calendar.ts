// The Calendar and Timeline as data: which months to draw, the day cards and
// the folded runs of empty days, and each card's header text. Dates are
// yyyy-mm-dd strings worked in UTC, as in free.ts. Pure: no files.
import type { Booking } from "./booking";
import type { CalDay } from "./free";

const DAY = 86_400_000;
const at = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthStart = (y: number, m: number) => iso(new Date(Date.UTC(y, m, 1)));
const monthEnd = (y: number, m: number) => iso(new Date(Date.UTC(y, m + 1, 0)));
const fmt = (date: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(at(date));

/** "Wed 27 Jan". */
export function dayText(date: string): string {
  return `${fmt(date, { weekday: "short" })} ${at(date).getUTCDate()} ${fmt(date, { month: "short" })}`;
}

/** Google Calendar's day view of that date. */
export function googleDayUrl(date: string): string {
  return `https://calendar.google.com/calendar/r/day/${date.replaceAll("-", "/")}`;
}

/**
 * One month back to three months ahead of today, widened to take in any month
 * with a real lesson that is not cancelled, but never past a year either way:
 * a mistyped year (2072 for 2027) must not draw hundreds of months. Lessons
 * after the last day show in the strip (farLessons); older ones are history.
 * `more`: other days that need a month, such as a lesson he is asked about.
 */
export function calendarRange(today: string, bookings: Booking[], more: string[] = []): { from: string; to: string } {
  const t = at(today);
  let from = monthStart(t.getUTCFullYear(), t.getUTCMonth() - 1);
  let to = monthEnd(t.getUTCFullYear(), t.getUTCMonth() + 3);
  const earliest = monthStart(t.getUTCFullYear(), t.getUTCMonth() - 12);
  const latest = monthEnd(t.getUTCFullYear(), t.getUTCMonth() + 12);
  const dates = bookings.flatMap((b) => (b.sample ? [] : b.slots.flatMap((s) => (s.status === "cancelled" || s.date === null ? [] : [s.date]))));
  for (const date of [...dates, ...more]) {
    const d = at(date);
    const first = monthStart(d.getUTCFullYear(), d.getUTCMonth());
    const last = monthEnd(d.getUTCFullYear(), d.getUTCMonth());
    if (first < from) from = first < earliest ? earliest : first;
    if (last > to) to = last > latest ? latest : last;
  }
  return { from, to };
}

export type MonthBlock = { month: string; title: string; blanks: number; days: string[] };

/** The months from `from` to `to`, each with its days and the empty squares before the 1st (weeks start on Monday). */
export function monthBlocks(from: string, to: string): MonthBlock[] {
  const out: MonthBlock[] = [];
  let y = at(from).getUTCFullYear();
  let m = at(from).getUTCMonth();
  while (monthStart(y, m) <= to) {
    const first = monthStart(y, m);
    const days: string[] = [];
    for (let t = at(first).getTime(); t <= at(monthEnd(y, m)).getTime(); t += DAY) days.push(iso(new Date(t)));
    out.push({ month: first.slice(0, 7), title: fmt(first, { month: "long", year: "numeric" }), blanks: (at(first).getUTCDay() + 6) % 7, days });
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
  }
  return out;
}

export type TimelineItem = { kind: "day"; day: CalDay; past: boolean; today: boolean } | { kind: "free-run"; from: string; to: string; label: string; past: boolean };

const empty = (d: CalDay) => d.slots.every((s) => s.color === "free");

function runLabel(from: string, to: string): string {
  if (from === to) return `${dayText(from)}: all free`;
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  const start = sameMonth ? `${fmt(from, { weekday: "short" })} ${at(from).getUTCDate()}` : dayText(from);
  return `${start} to ${dayText(to)}: all free`;
}

/** Day cards in order; a run of days with nothing in them folds into one line. Today, the day opened from the Calendar, and the days in `asked` always get a card. */
export function timelineItems(days: CalDay[], today: string, focus: string | null = null, asked: ReadonlySet<string> = new Set()): TimelineItem[] {
  const out: TimelineItem[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const from = run[0];
    const to = run[run.length - 1];
    out.push({ kind: "free-run", from, to, label: runLabel(from, to), past: to < today });
    run = [];
  };
  for (const day of days) {
    if (empty(day) && day.date !== today && day.date !== focus && !asked.has(day.date)) {
      run.push(day.date);
      continue;
    }
    flush();
    out.push({ kind: "day", day, past: day.date < today, today: day.date === today });
  }
  flush();
  return out;
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A day card's header: "2 lessons, 1 free", "1 offered, 2 free", "day off", and ", 1 to answer" when he is asked about that day. */
export function slotCounts(day: CalDay, asked = 0): string {
  const own = ownCounts(day);
  return asked === 0 ? own : `${own}, ${asked} to answer`;
}
function ownCounts(day: CalDay): string {
  const colors = day.slots.map((s) => s.color);
  const count = (...c: string[]) => colors.filter((x) => c.includes(x)).length;
  const lessons = count("booked", "done", "paid");
  const offered = count("offered");
  const requested = count("requested");
  const away = count("away");
  const free = count("free");
  if (day.wholeDayOff !== null && lessons + offered + requested === 0) return "day off";
  const parts: string[] = [];
  if (lessons > 0) parts.push(n(lessons, "lesson", "lessons"));
  if (offered > 0) parts.push(`${offered} offered`);
  if (requested > 0) parts.push(`${requested} requested`);
  if (away > 0) parts.push(`${away} off`);
  if (free > 0) parts.push(`${free} free`);
  return parts.join(", ");
}
