// What the calendar sync asks of a calendar. `gws` implements it (gws-calendar.ts);
// another way in can be added later without touching the sync.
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
export type OtherEvent = { title: string; allDay: boolean; start: string; end: string; busy: boolean; myAnswer: Answer | "none"; ours: boolean };

export interface CalendarConnector {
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
}
