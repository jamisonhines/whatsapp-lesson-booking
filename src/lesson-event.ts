// Which lessons get a Google Calendar event, and what the event says. An event
// never holds money, commission, levels or notes, and the booking id only
// inside the private marker. Pure: no file access, no Google.
import type { Booking, Lesson } from "./booking";
import type { PlaceSettings } from "./settings";
import { lessonLength } from "./format";
import { addDays, wallToUtc } from "./tz";

export const WINDOW_BACK_DAYS = 60;
export const WINDOW_AHEAD_DAYS = 400;

export type EventBody = { marker: string; title: string; startUtc: string; endUtc: string; timeZone: string; location: string | null; description: string };

export const markerOf = (bookingId: string, lessonId: string) => `${bookingId}/${lessonId}`;
/** The only markers read back from Google: an event with any other would be made again on every run. */
export const MARKER = /^[a-z0-9-]+\/l\d+$/;
export const BAD_MARKER = "This booking's file name or lesson id can't be used in the calendar: rename it first";

/** The file has a problem: its events stay exactly as they are and it gets no new ones. */
export function frozen(b: Booking): boolean {
  return b.unreadable || b.legacy || b.partProblems.length > 0;
}

/** From 60 days before today to 400 days after, both ends included. */
export function inWindow(date: string, today: string): boolean {
  return date >= addDays(today, -WINDOW_BACK_DAYS) && date <= addDays(today, WINDOW_AHEAD_DAYS);
}

/** The checks in order; the first that fails is the reason. */
function reason(b: Booking, l: Lesson, today: string, invited: ReadonlySet<string>, instructorName: (id: string) => string): string | null {
  if (b.sample) return "Sample booking: never in your calendar";
  if (frozen(b)) return "This booking file has a problem: the calendar waits until it is fixed";
  if (l.handoff?.way === "out") return `${instructorName(l.handoff.instructor)} teaches this one: not in your calendar`;
  if (l.date === null || l.start === null) return "Set the date and time first";
  if (!inWindow(l.date, today)) return `Too far from today for the calendar (${WINDOW_BACK_DAYS} days back to ${WINDOW_AHEAD_DAYS} ahead)`;
  if (l.status === "cancelled") return "Cancelled: not in your calendar";
  const marker = markerOf(b.id, l.id);
  const due = l.status === "booked" || l.status === "done" || l.status === "paid" || (l.status === "offered" && invited.has(marker));
  if (!due) return "Goes in your calendar once it's booked";
  return MARKER.test(marker) ? null : BAD_MARKER;
}

/** Teaches it, real, dated, in the window, status booked|done|paid; or offered when `invited` holds its marker. */
export function wanted(b: Booking, l: Lesson, today: string, invited: ReadonlySet<string>): boolean {
  return reason(b, l, today, invited, (id) => id) === null;
}

/** Why a lesson has no event, in the page's words; null when it is wanted. */
export function whyNot(b: Booking, l: Lesson, today: string, invited: ReadonlySet<string>, instructorName: (id: string) => string): string | null {
  return reason(b, l, today, invited, instructorName);
}

/** The event for a wanted lesson (it has a date and a start), `minutes` long (settings.md) unless it has its own length. */
export function eventFor(b: Booking, l: Lesson, s: PlaceSettings, minutes: number): EventBody {
  const onLesson = [...b.guests, ...b.past_guests].filter((g) => l.guests.includes(g.id)).map((g) => g.name);
  const names = onLesson.length > 0 ? onLesson : [b.client];
  const sport = l.sport === "ski" ? "Ski" : "Snowboard";
  const startUtc = wallToUtc(l.date!, l.start!, s.timeZone);
  const endUtc = new Date(Date.parse(startUtc) + lessonLength(l, minutes) * 60_000).toISOString().replace(".000Z", "Z");
  const description = [`${sport} lesson`, `With: ${names.join(", ")}`, ...(l.meeting_point ? [`Meeting point: ${l.meeting_point}`] : []), "Lift pass and rental not included."];
  return {
    marker: markerOf(b.id, l.id),
    title: `${sport} lesson: ${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ""}`,
    startUtc,
    endUtc,
    timeZone: s.timeZone,
    location: l.meeting_point ?? s.place,
    description: description.join("\n"),
  };
}
