// The words a lesson's calendar block shows: where its event stands, then what
// the client did with the invite. Pure: no files, no Google, no page.
import type { Booking, Lesson } from "./booking";
import type { CalendarView, LessonCal } from "./calsync";
import type { EventGuest } from "./connector";
import { markerOf } from "./lesson-event";

export type CalLine = { text: string; amber: boolean; link?: string };

const HOUR = 3_600_000;

/** "just now", "3 hours ago", or from 48 hours on "3 days ago". */
function ago(hours: number): string {
  if (hours < 1) return "just now";
  if (hours >= 48) return `${Math.floor(hours / 24)} days ago`;
  return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

function stateLine(cal: LessonCal): CalLine {
  if (cal.state === "in") return { text: "In your calendar", amber: false, ...(cal.link === null ? {} : { link: cal.link }) };
  if (cal.state === "failed") return { text: `Couldn't put it in your calendar: ${sentence(cal.why)} Tries again by itself.`, amber: true };
  if (cal.state === "waiting") return { text: "Going into your calendar", amber: false };
  return { text: cal.why, amber: cal.state === "frozen" };
}

/** Their answer to the invite. `moved`: they had said yes, then the time changed and Google cleared the answer. */
function answerLine(first: string, g: EventGuest, moved: boolean): CalLine {
  if (g.answer === "accepted") return { text: `${first} accepted`, amber: false };
  if (g.answer === "tentative") return { text: `${first} said maybe`, amber: false };
  if (g.answer === "declined") return { text: `${first} declined`, amber: true };
  if (g.answer === "unknown") return { text: `Couldn't read ${first}'s answer`, amber: false };
  return { text: moved ? "New time sent; no answer to it yet" : `Invited ${first} (${g.email}), no answer yet`, amber: false };
}

/** The calendar block's lines for one lesson, most important first. `now` ISO. */
export function calendarLines(v: CalendarView, b: Booking, l: Lesson, now: string): CalLine[] {
  if (!v.on) return v.why === null ? [] : [{ text: v.why, amber: false }];
  // A failed read leaves what the last good run saw, so it is said first.
  const lines: CalLine[] = v.error === null ? [] : [{ text: `Couldn't read your calendar: ${sentence(v.error)} Tries again by itself.`, amber: true }];
  const cal = v.lessons[markerOf(b.id, l.id)];
  if (cal === undefined) return lines;
  lines.push(stateLine(cal));
  // A frozen booking keeps its event, so it can still be opened.
  if (cal.state === "frozen" && cal.event?.link) lines.push({ text: "Open the event", amber: false, link: cal.event.link });
  if (cal.state !== "in") return lines;

  const email = b.email?.toLowerCase();
  const guest = cal.guests.find((g) => g.email.toLowerCase() === email) ?? cal.guests[0];
  if (guest === undefined) return lines;
  const first = (b.guests[0]?.name ?? b.client).trim().split(/\s+/)[0];
  if (b.email !== null && guest.email.toLowerCase() !== email) lines.push({ text: `Invited ${guest.email} (the booking now says ${b.email})`, amber: false });
  lines.push(answerLine(first, guest, cal.confirmed));

  // The deadline only flags: nothing is cancelled, released or sent. An answer that could not be read may be a yes.
  if (l.status === "offered" && cal.invitedAt !== null && !cal.guests.some((g) => g.answer === "accepted" || g.answer === "unknown")) {
    const hours = Math.floor((Date.parse(now) - Date.parse(cal.invitedAt)) / HOUR);
    if (hours >= v.confirmHours) lines.push({ text: `Not confirmed: invited ${ago(hours)}`, amber: true });
  }
  return lines;
}
