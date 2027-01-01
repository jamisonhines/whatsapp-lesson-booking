// What the calendar sync asks of a calendar. `gws` implements it (gws-calendar.ts);
// another way in can be added later without touching the sync.
import type { Span } from "./availability";
import type { EventBody } from "./lesson-event";

export type Answer = "accepted" | "tentative" | "declined" | "needsAction" | "unknown";
export type EventGuest = { email: string; answer: Answer };
/** An event carrying the app's marker, as Google holds it. */
export type LessonEvent = {
  id: string;
  marker: string;
  title: string;
  startUtc: string;
  endUtc: string;
  location: string | null;
  description: string | null;
  link: string | null;
  guests: EventGuest[];
  invitedAt: string | null;
  confirmed: boolean;
};
/** Any event on the busy calendars. All-day: start and end are yyyy-mm-dd, end exclusive. Timed: UTC ISO. */
export type OtherEvent = { id?: string; /** Why a days-off event can't be changed from the page: it has guests, or it is on the main calendar and was not made here. */ fixed?: "guests" | "main"; title: string; allDay: boolean; start: string; end: string; busy: boolean; myAnswer: Answer | "none"; ours: boolean };
/** One of the account's calendars. `primary`: the account's own, which settings.md may name "primary" (its id is the account's email). */
export type CalendarInfo = { id: string; name: string; canWrite: boolean; primary?: true };

export interface CalendarConnector {
  /** Every calendar of the account, read afresh. */
  calendars(): Promise<CalendarInfo[]>;
  list(fromUtc: string, toUtc: string): Promise<LessonEvent[]>;
  get(id: string): Promise<LessonEvent | "gone">;
  create(e: EventBody): Promise<{ id: string; link: string | null }>;
  update(id: string, e: EventBody, notify: boolean): Promise<"updated" | "gone">;
  remove(id: string, notify: boolean): Promise<"removed" | "gone">;
  /** Reads the event, keeps every guest and their answers, adds `email`, stamps lessons_invited=<at>, sendUpdates all. Already a guest: does nothing. */
  invite(id: string, email: string, at: string): Promise<"invited" | "already">;
  /** Stamps lessons_confirmed=1, sendUpdates none. */
  markConfirmed(id: string): Promise<void>;
  events(calendarIds: string[], fromUtc: string, toUtc: string): Promise<OtherEvent[]>;
  /** Puts a block on a days-off calendar. Nobody is emailed. */
  blockAdd(calendarId: string, title: string, span: Span): Promise<void>;
  /**
   * Leaves `left` of one event of a days-off calendar: none deletes it, more than one makes the others beside it
   * first. `seen`: the event as events() gave it; changed since, a lesson, or with guests: refused. Nobody is emailed.
   */
  blockCut(calendarId: string, seen: OtherEvent, left: Span[]): Promise<void>;
}
