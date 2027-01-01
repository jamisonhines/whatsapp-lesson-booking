// A Google Calendar "add to my calendar" link for one lesson, put into a
// WhatsApp draft once a client has booked (no invite email). Made by code so
// the date and time are always exact. Pure: no files.
import type { Booking } from "./booking";
import { lessonLength } from "./format";
import type { PlaceSettings } from "./settings";

/** "2027-01-14" + "10:00" plus some minutes, as 20270114T100000 (wall clock, no zone). */
function stamp(date: string, start: string, plus: number): string {
  const t = new Date(`${date}T${start}:00Z`).getTime() + plus * 60_000;
  return new Date(t).toISOString().slice(0, 19).replace(/[-:]/g, "");
}

/** `minutes`: how long a lesson without its own length is (settings.md). */
export function calendarLink(b: Booking, lessonId: string, where: PlaceSettings, minutes: number): string {
  const s = b.slots.find((l) => l.id === lessonId);
  if (s === undefined) throw new Error(`No lesson ${lessonId} on ${b.id}`);
  if (s.status === "cancelled") throw new Error(`Lesson ${lessonId} is cancelled: no calendar link`);
  if (s.date === null || s.start === null) throw new Error(`Lesson ${lessonId} has no date or time yet: set them first`);
  const names = s.guests.map((g) => b.guests.find((p) => p.id === g)?.name).filter((n): n is string => n !== undefined);
  const e = encodeURIComponent;
  const sport = s.sport === "snowboard" ? "Snowboard" : "Ski";
  const location = s.meeting_point ?? where.place;
  return [
    "https://calendar.google.com/calendar/render?action=TEMPLATE",
    `text=${e(where.name === null ? `${sport} lesson` : `${sport} lesson with ${where.name}`)}`,
    `dates=${stamp(s.date, s.start, 0)}/${stamp(s.date, s.start, lessonLength(s, minutes))}`,
    // A bare "+" reads as a space in a link; the rest of a zone's name stays as it is.
    `ctz=${where.timeZone.replaceAll("+", "%2B")}`,
    ...(location === null ? [] : [`location=${e(location)}`]),
    `details=${e(names.join(", "))}`,
  ].join("&");
}
