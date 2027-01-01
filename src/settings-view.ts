// What the Settings tab and the server say to each other: the values, the questions, the fixed
// words. The page imports this, so nothing here may reach a Node module (types may).
import type { OneDayRule } from "./one-day";
import type { AgreedTotal, PriceImpact } from "./price-change";
import type { PriceTier } from "./rules";
import type { CalendarInfo } from "./connector";

/** settings.md as the tab shows it. `hash` goes back with a save, so an edit made by hand since is never written over. */
export type SettingsView = {
  hash: string;
  currency: string; lessonMinutes: number; tiers: PriceTier[]; starts: string[];
  name: string | null; place: string | null; timeZone: string;
  confirmHours: number;
  oneDay: OneDayRule | null;
  auto: { present: boolean; on: boolean; quietMinutes: number };
  /** The calendars as the file names them; `why`: the reason the sync is off. */
  calendar: { on: boolean; why: string | null; bookings: string | null; daysOff: string[] };
  /** Old copies still to take out after a calendar change; two copies of one lesson count once. */
  left: { count: number; from: string } | null;
};

/** The account's calendars, or why they can't be listed. `chosen`: the ids of the ones settings.md names; one that is not found is left out. */
export type SettingsCalendars = { calendars: CalendarInfo[] | null; error: string | null; chosen: { bookings: string | null; daysOff: string[] } };

/**
 * What a save would do, asked before it does it. `move` and `stay` count lessons.
 * `stay`: Past lessons with an invite: copied too, and left in the old calendar.
 * `currency`: `rows` is every booking with an agreed price; `lessons` counts the agreed lessons whose number
 * a new price list saved with it changes (0: there is nothing to keep), `requests` the requested ones.
 */
export type SaveAsk =
  | { about: "prices"; impact: PriceImpact }
  | { about: "currency"; from: string; to: string; rows: AgreedTotal[]; lessons: number; requests: number }
  | { about: "calendar"; from: string; to: string; move: number; stay: number; missing: boolean };
export type SaveChoice = "keep" | "change" | "move";
/** `drafts`: bookings with a draft that may quote the old prices, after a price save. */
export type SaveOut =
  | { status: "saved"; view: SettingsView; drafts: { id: string; client: string }[]; note: string | null }
  | { status: "ask"; token: string; ask: SaveAsk };

const BLOCKS_DAY = "Anything you add to that calendar yourself would block your day.";
export const BOOKINGS_GO_THERE = `Bookings already go into that calendar. ${BLOCKS_DAY}`;
export const DAYS_OFF_FROM_THERE = `Days off already come from that calendar. ${BLOCKS_DAY} Pick another one for days off first, or None, and save.`;
export const CALENDAR_GONE = "That calendar isn't in your Google account any more. Look again.";
export const CANT_WRITE_THERE = "You can't add events to that calendar.";
/** The calendar other instructors see holds only taken times: no lessons go in, and it is no days off calendar. */
export const SHARED_THERE = "That calendar is the one you share with other instructors. Pick another.";
export const SHARED_IS_LESSONS = "The calendar in lessons_calendar is the one you share with other instructors. Pick another.";
export const MOVE_OPEN = "The last calendar change is still being finished. Try again in a few minutes.";
export const MOVE_UNREADABLE = "The notes of the last calendar change can't be read, so the calendar can't be changed now. Ask Claude to look at calendar-move.json.";
export const RULES_MAY_DIFFER = "Your own rules in settings.md may still say the old thing. Ask Claude to update them.";
/** After a change back to the calendar an unfinished move left. */
export const backAgain = (to: string, from: string) => `Bookings go into ${to} again. ${from} may still hold copies: remove them there by hand.`;
/** The calendar asked for holds the app's own events that clients are invited to: a sync there could change or cancel them, by email. */
export const invitesThere = (calendar: string, lessons: number) =>
  `${calendar} already holds ${lessons === 1 ? "1 lesson" : `${lessons} lessons`} with an invite out, and changing to it could email ${lessons === 1 ? "that client" : "those clients"}. Ask Claude to look at it first.`;
/** The switch is saved, the sync after it is not clean. `lessons`: how many failed (made, changed or taken out); null when the whole run did. */
export const notInYet = (lessons: number | null, why: string) =>
  `The calendar was changed, but ${lessons === null ? "the lessons aren't" : lessons === 1 ? "1 lesson isn't right" : `${lessons} lessons aren't right`} in it yet: ${why}`;
const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
export const cantCheckPrice = (who: string) => `${who}'s booking has a problem in its file, so its price can't be checked. Fix that first. Nothing was saved.`;
export const cantKeepLength = (who: string) => `${who}'s booking has a problem in its file, so its lessons can't keep the length they have. Fix that first. Nothing was saved.`;
export const LESSONS_KEEP_LENGTH = "Lessons you already have keep the length they had.";
/** Every one by client and time, each once: "Anna (12:00) stays at the old time." */
export const lessonsStay = (stay: { client: string; start: string }[]) => {
  const who = [...new Set(stay.map((s) => `${s.client} (${s.start})`))];
  return `${listed(who)} ${who.length === 1 ? "stays" : "stay"} at the old time.`;
};
export const RELOADING = "The plugin is reloading: nothing was saved. Try again.";
