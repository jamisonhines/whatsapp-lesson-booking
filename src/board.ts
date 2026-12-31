// What the list, the Overview and the booking header work out from a booking:
// its group, its ski season, the next thing to do and the steps. Pure.
import { isDate, type Booking, type Lesson, type Sport, type Status } from "./booking";
import { bookingCommission, cutMoney, lessonCut } from "./commission";
import { shortDate } from "./format";
import { instructorName, type InstructorBook } from "./instructors";
import { sortKey } from "./price";
import { money } from "./format";

export type ListGroup = "requests" | "booked" | "paid" | "cancelled";

export const LIST_GROUPS: { key: ListGroup; label: string; folded: boolean }[] = [
  { key: "requests", label: "Requests", folded: false },
  { key: "booked", label: "Booked", folded: false },
  { key: "paid", label: "Paid", folded: true },
  { key: "cancelled", label: "Cancelled", folded: true },
];

const GROUP_OF: Record<Status, ListGroup> = { new: "requests", offered: "requests", confirmed: "booked", done: "booked", paid: "paid", cancelled: "cancelled" };

export function listGroup(b: Booking): ListGroup {
  return GROUP_OF[b.status];
}

/** A ski season runs July to June and is named for the year it ends in. */
export function seasonOf(date: string): number {
  return Number(date.slice(0, 4)) + (Number(date.slice(5, 7)) >= 7 ? 1 : 0);
}

/** The day the booking was made, yyyy-mm-dd; null when the file doesn't say. */
function createdDay(b: Booking): string | null {
  const day = b.created?.slice(0, 10) ?? "";
  return isDate(day) ? day : null;
}

/** The seasons of the dated lessons, else of the day it was made, else of today. */
export function bookingSeasons(b: Booking, today: string): number[] {
  const dates = b.slots.flatMap((s) => (s.date === null ? [] : [s.date]));
  const from = dates.length > 0 ? dates : [createdDay(b) ?? today];
  return [...new Set(from.map(seasonOf))].sort((x, y) => x - y);
}

export type Filters = { sport: "all" | Sport; season: number | "all"; q: string };

export function defaultFilters(today: string): Filters {
  return { sport: "all", season: seasonOf(today), q: "" };
}

function matches(b: Booking, q: string): boolean {
  const wanted = q.trim().toLowerCase();
  if (wanted === "") return true;
  if ([b.client, ...b.guests.map((g) => g.name), ...b.past_guests.map((g) => g.name)].some((n) => n.toLowerCase().includes(wanted))) return true;
  // Only something typed like a number is looked for in the number.
  if (!/^[\d\s+().-]+$/.test(wanted)) return false;
  const digits = wanted.replace(/\D/g, "");
  return digits !== "" && (b.whatsapp ?? "").replace(/\D/g, "").includes(digits);
}

export function filterBookings(rows: Booking[], f: Filters, today: string): Booking[] {
  return rows.filter(
    (b) => (f.sport === "all" || b.sports.includes(f.sport)) && (f.season === "all" || bookingSeasons(b, today).includes(f.season)) && matches(b, f.q),
  );
}

/** The seasons in the rows plus this one and the next. */
export function seasonOptions(rows: Booking[], today: string): number[] {
  const now = seasonOf(today);
  return [...new Set([now, now + 1, ...rows.flatMap((b) => bookingSeasons(b, today))])].sort((x, y) => x - y);
}

const WAITING = "Waiting on them";
/** The next thing to do on a booking, or null. */
export function nextMove(b: Booking): string | null {
  if (b.draft !== null) return "Send the draft";
  if (b.slots.length === 0) return "Reply";
  if (b.slots.some((s) => s.status === "requested" && s.date === null)) return "Pick a date";
  if (b.status === "new") return "Offer times";
  if (b.status === "offered") return WAITING;
  return null;
}

/** The list's note is about something he has to do, not something he waits for. */
export const myMove = (b: Booking): boolean => listGroup(b) === "requests" && nextMove(b) !== null && nextMove(b) !== WAITING;

type DatedLesson = Lesson & { date: string };

/** The lessons that have a date and are not cancelled, in order. */
function datedLessons(b: Booking): DatedLesson[] {
  return b.slots
    .filter((s): s is DatedLesson => s.date !== null && s.status !== "cancelled")
    .sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
}

const weekday = (date: string): string => new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
const dayOf = (date: string): number => Number(date.slice(8, 10));
/** "2027-01-15" as "Fri 15", as a lesson's step says it. */
export const stepDay = (date: string): string => `${weekday(date)} ${dayOf(date)}`;
/** "2027-01-22" as "22 Jan". */
export const dayMonth = (date: string): string => `${dayOf(date)} ${shortDate(date).split(" ")[0]}`;

/** The line on the right of a list row: what to do for a request, else when the lessons are. */
export function rowNote(b: Booking): string {
  if (listGroup(b) === "requests") return nextMove(b) ?? "";
  const dates = [...new Set(datedLessons(b).map((s) => s.date))];
  if (dates.length === 0) return "";
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (dates.length === 1) return `${weekday(first)} ${dayMonth(first)}`;
  if (dates.length === 2 && first.slice(0, 7) === last.slice(0, 7)) return `${shortDate(first)} and ${dayOf(last)}`;
  return `${shortDate(first)} to ${shortDate(last)}`;
}

export type StepItem = {
  key: string;
  label: string;
  sub: string;
  state: "done" | "now" | "todo";
  kind: "step" | "lesson" | "paid" | "commission";
  tone?: "owed" | "owe";
  /** A lesson's start, when `sub` says who teaches it instead. */
  time?: string;
};

/** Who teaches a lesson, in a step's small word: "you teach", or the instructor it was handed to. */
function teacher(s: Lesson, book: InstructorBook | undefined): string {
  return s.handoff?.way === "out" ? instructorName(book, s.handoff.instructor) : "you teach";
}

/** The commission step: what is still open between you and the instructors, or "settled". */
function commissionStep(b: Booking, currency: string): Omit<StepItem, "state"> & { done: boolean } {
  const { toYou, youOwe, open } = bookingCommission(b);
  const net = Math.round((toYou - youOwe) * 100) / 100;
  const base = { key: "commission", label: "Commission", kind: "commission" as const };
  if (open.length === 0) return { ...base, sub: "settled", done: true };
  if (net > 0) return { ...base, sub: `+${cutMoney(net, currency)}`, tone: "owed", done: false };
  if (net < 0) return { ...base, sub: `\u2212${cutMoney(net, currency)}`, tone: "owe", done: false };
  return { ...base, sub: cutMoney(0, currency), done: false };
}

/**
 * New, Offered, Confirmed, one per dated lesson, Paid, and Commission when a
 * lesson is handed over (not cancelled); then each lesson says who teaches it.
 * The first step not done is "now", except on a cancelled booking.
 */
export function bookingSteps(b: Booking, currency: string, book?: InstructorBook): StepItem[] {
  const handed = b.slots.some((s) => lessonCut(b, s.id) !== null);
  const made = createdDay(b);
  const confirmed = b.status === "confirmed" || b.status === "done" || b.status === "paid";
  const steps: (Omit<StepItem, "state"> & { done: boolean })[] = [
    { key: "new", label: "New", sub: made === null ? "" : dayMonth(made), kind: "step", done: b.status !== "new" },
    { key: "offered", label: "Offered", sub: "", kind: "step", done: confirmed || b.status === "offered" },
    { key: "confirmed", label: "Confirmed", sub: "", kind: "step", done: confirmed },
    ...datedLessons(b).map((s) => ({
      key: `lesson-${s.id}`,
      label: stepDay(s.date),
      kind: "lesson" as const,
      done: s.status === "done" || s.status === "paid",
      ...(handed ? { sub: teacher(s, book), time: s.start ?? "" } : { sub: s.start ?? "" }),
    })),
    { key: "paid", label: "Paid", sub: b.status === "paid" ? "paid" : `${money(b.money.due, currency)} due`, kind: "paid", done: b.status === "paid" },
    ...(handed ? [commissionStep(b, currency)] : []),
  ];
  // A cancelled booking has nothing to do next.
  const now = b.status === "cancelled" ? -1 : steps.findIndex((s) => !s.done);
  return steps.map(({ done, ...step }, i) => ({ ...step, state: done ? "done" : i === now ? "now" : "todo" }));
}

export type HandChip = { kind: "hand" | "from"; id: string; text: string };

/** The list row's chips: "2 to Giorgi" per instructor lessons went to, "from Nika" per one who sent the client. Cancelled lessons never count. */
export function handChips(b: Booking, book: InstructorBook | undefined): HandChip[] {
  const out = new Map<string, number>();
  const from = new Set<string>();
  for (const s of b.slots) {
    if (s.handoff === undefined || s.status === "cancelled") continue;
    if (s.handoff.way === "out") out.set(s.handoff.instructor, (out.get(s.handoff.instructor) ?? 0) + 1);
    else from.add(s.handoff.instructor);
  }
  return [
    ...[...out].map(([id, n]): HandChip => ({ kind: "hand", id, text: `${n} to ${instructorName(book, id)}` })),
    ...[...from].map((id): HandChip => ({ kind: "from", id, text: `from ${instructorName(book, id)}` })),
  ];
}
