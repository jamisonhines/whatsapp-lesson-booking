// Format 1 to format 2, pure. A format 1 booking held one status, a people
// count, a lessons count, dates wanted and bare slots. Format 2 holds the
// people (guests) once and one lesson per slot, each with its own
// status, sport and people. See the lessons folder's CONTEXT.md. A new or offered
// request with fewer slots than lessons gets Requested lessons with no date
// for the rest, so its size and price survive the change.
//
// This file must not import booking.ts at run time (booking.ts imports it).
import type { Guest, Lesson, LessonStatus, Sport } from "./booking";
import { MAX_LESSONS, bookingMoney, lessonsFingerprint } from "./price";
import type { Rules } from "./rules";

const V1_STATUSES = ["new", "offered", "confirmed", "done", "paid", "cancelled"];
const V1_SPORTS = ["ski", "snowboard"];
const REMOVED = ["status", "people", "lessons", "dates_wanted"];

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = typeof value === "string" ? value : typeof value === "number" ? String(value) : null;
  if (s === null) return null;
  return s.trim() === "" ? null : s;
}

function wholeNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^\d{1,6}$/.test(value.trim())) return Number(value.trim());
  return null;
}

/**
 * A format 1 slot's status in format 2, given the old booking status. A done
 * or paid booking's lessons carry its status, so a paid booking never shows
 * money due; a confirmed booking's planned slots are booked.
 */
function lessonStatus(booking: string, slot: unknown): LessonStatus {
  if (slot === "cancelled") return "cancelled";
  if (booking === "paid") return "paid";
  if (slot === "done" || booking === "done") return "done";
  return booking === "new" || booking === "offered" ? "offered" : "booked";
}

/** `rules`: the most people on a lesson and the price table, for the draft fingerprint. */
export function upgradeV1(raw: Record<string, unknown>, rules: Rules): { front: Record<string, unknown>; datesNote: string | null } {
  const front: Record<string, unknown> = { format: 2 };
  for (const [k, v] of Object.entries(raw)) if (!REMOVED.includes(k) && k !== "format") front[k] = v;

  const status = V1_STATUSES.includes(raw.status as string) ? (raw.status as string) : "new";
  const sport: Sport = V1_SPORTS.includes(raw.sport as string) ? (raw.sport as Sport) : "ski";
  const people = Math.min(Math.max(wholeNumber(raw.people) ?? 1, 1), rules.maxPeople);
  const client = text(raw.client) ?? "Client";

  const guests: Guest[] = [{ id: "g1", name: client, whatsapp: text(raw.whatsapp), level: null }];
  for (let n = 2; n <= people; n += 1) guests.push({ id: `g${n}`, name: `Guest ${n}`, whatsapp: null, level: null });
  front.guests = guests;

  const items = raw.slots === undefined || raw.slots === null ? [] : Array.isArray(raw.slots) ? raw.slots : [raw.slots];
  const slots: Lesson[] = [];
  for (const item of items) {
    const rec = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
    const date = text(rec.date);
    const start = text(rec.start);
    if (date === null || start === null) continue; // format 1 left these out too
    slots.push({ id: `l${slots.length + 1}`, date, start, status: lessonStatus(status, rec.status), sport, guests: guests.map((g) => g.id) });
  }
  // A request with no times yet keeps its size and price: one Requested lesson
  // with no date for each lesson asked for but not yet given a time.
  const asked = Math.min(wholeNumber(raw.lessons) ?? 0, MAX_LESSONS);
  if (status === "new" || status === "offered") {
    while (slots.length < asked) slots.push({ id: `l${slots.length + 1}`, date: null, start: null, status: "requested", sport, guests: guests.map((g) => g.id) });
  }
  front.slots = slots;

  // A draft that was current stays current; one that was stale stays stale.
  const was = raw.draft_for;
  if (typeof was === "object" && was !== null && !Array.isArray(was)) {
    const w = was as Record<string, unknown>;
    const matched = wholeNumber(w.people) === wholeNumber(raw.people) && wholeNumber(w.lessons) === wholeNumber(raw.lessons) && w.sport === raw.sport;
    front.draft_for = matched
      ? lessonsFingerprint({ slots, money: bookingMoney(slots, rules) }, rules.currency)
      : `written for ${text(w.people) ?? "?"} people, ${text(w.lessons) ?? "?"} lessons, ${text(w.sport) ?? "sport ?"}`;
  }

  const datesRaw = raw.dates_wanted;
  const dates = (datesRaw === undefined || datesRaw === null ? [] : Array.isArray(datesRaw) ? datesRaw : [datesRaw]).map(text).filter((d): d is string => d !== null);
  const datesNote = dates.length === 0 ? null : `Dates wanted before the lesson cards: ${dates.join("; ")}`;
  return { front, datesNote };
}
