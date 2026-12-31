// Moving the bookings to another Google calendar. The sync makes the lessons in the new one; the old
// copies are taken out here. What is still to take out is kept in calendar-move.json, in the plugin's
// own data folder, so a restart or a failure halfway is finished by a later sync. Nobody is emailed.
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeWhole } from "./auto/state";
import type { Booking } from "./booking";
import type { LessonCal } from "./calsync";
import type { CalendarConnector, CalendarInfo, LessonEvent } from "./connector";
import { frozen } from "./lesson-event";

type OldCopy = { id: string; marker: string };
/** A move not finished yet: the calendar left, and the events still to take out of it. */
export type MoveRecord = { account: string; fromId: string; fromName: string; at: string; events: OldCopy[] };

/** The calendar settings.md names: by id, "primary", exact name, then any case; null when none or two match. The same answer as idOf in gws-calendar.ts, so a value with an @ is only ever an id. */
export function findCalendar(list: CalendarInfo[], value: string): CalendarInfo | null {
  const name = value.trim();
  if (name === "") return null;
  const byId = list.find((c) => c.id === name || (name === "primary" && c.primary));
  if (byId || name === "primary" || name.includes("@")) return byId ?? null;
  let found = list.filter((c) => c.name.trim() === name);
  if (found.length === 0) found = list.filter((c) => c.name.trim().toLowerCase() === name.toLowerCase());
  return found.length === 1 ? found[0]! : null;
}

/** How settings.md names a calendar: its name, or its id when the name is shared (any case), empty, "primary" or has an @. */
export function nameFor(list: CalendarInfo[], c: CalendarInfo): string {
  const name = c.name.trim();
  const shared = list.some((x) => x.id !== c.id && x.name.trim().toLowerCase() === name.toLowerCase());
  return shared || name === "" || name === "primary" || name.includes("@") ? c.id : name;
}

const bookingOf = (marker: string) => marker.split("/")[0]!;
/** Lessons, not events: a second copy of one is not another lesson. */
const lessonCount = (events: LessonEvent[]) => new Set(events.map((e) => e.marker)).size;

/** `stay`: past lessons with an invite, left where they are. */
export type MovePlan = { move: OldCopy[]; stay: number; refuse: string | null };

/** What a move away from `fromName` would take out, or why it can't be done. `events`: the app's own in that calendar. */
export function planMove(events: LessonEvent[], bookings: Booking[], now: string, fromName: string): MovePlan {
  const no = (refuse: string): MovePlan => ({ move: [], stay: 0, refuse });
  const invited = events.filter((e) => e.guests.length > 0);
  const out = lessonCount(invited.filter((e) => Date.parse(e.endUtc) > Date.parse(now)));
  if (out === 1) return no(`1 lesson has an invite out from ${fromName}, and moving it would confuse that client. Change this once it is over, or ask Claude.`);
  if (out > 1) return no(`${out} lessons have an invite out from ${fromName}, and moving them would confuse those clients. Change this once they are over, or ask Claude.`);
  const here = new Set(events.map((e) => bookingOf(e.marker)));
  const bad = bookings.find((b) => frozen(b) && here.has(b.id));
  if (bad) return no(`${bad.client}'s booking file has a problem, so its lessons can't be moved. Fix that first.`);
  return { move: events.filter((e) => e.guests.length === 0).map(({ id, marker }) => ({ id, marker })), stay: lessonCount(invited), refuse: null };
}

/**
 * What to take out now; `drop`: the record no longer applies, because the bookings go into that very
 * calendar again. `current`: the events of the calendar in use; `lessons`: what the sync just did there.
 * A booking file that can't be read has no lessons at all, which would look like "no longer wanted":
 * `bookings` is asked too, so its copies stay.
 */
export function dueRemovals(r: MoveRecord, current: LessonEvent[], lessons: Record<string, LessonCal>, bookings: Booking[]): { remove: OldCopy[]; drop: boolean } {
  const held = new Set(current.map((e) => e.id));
  if (r.events.some((e) => held.has(e.id))) return { remove: [], drop: true };
  const stuck = new Set(bookings.filter(frozen).map((b) => b.id));
  const stays = (marker: string) => stuck.has(bookingOf(marker)) || ["waiting", "failed", "frozen"].includes(lessons[marker]?.state ?? "none");
  return { remove: r.events.filter((e) => !stays(e.marker)), drop: false };
}

const movePath = (ownData: string) => join(ownData, "calendar-move.json");

function isMove(raw: unknown): raw is MoveRecord {
  if (typeof raw !== "object" || raw === null) return false;
  const r = raw as Record<string, unknown>;
  const words = (v: unknown) => typeof v === "string" && v !== "";
  return words(r.account) && words(r.fromId) && typeof r.fromName === "string" && words(r.at) && Array.isArray(r.events) && r.events.every((e: Partial<OldCopy> | null) => words(e?.id) && words(e?.marker));
}

/** The move not finished yet; null when there is none. A file that can't be used throws: taken as none, the old copies would stay for ever. */
export async function readMove(ownData: string): Promise<MoveRecord | null> {
  let text: string;
  try {
    text = await readFile(movePath(ownData), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // JSON.parse quotes the text in its own words, and that holds booking names: they stay out of the log.
    raw = null;
  }
  if (!isMove(raw)) throw new Error("calendar-move.json can't be read.");
  return raw;
}

/** Replaces the record, private (600); null deletes it. */
export async function writeMove(ownData: string, r: MoveRecord | null): Promise<void> {
  if (r === null) await rm(movePath(ownData), { force: true });
  else await writeWhole(movePath(ownData), JSON.stringify(r, null, 2));
}

/**
 * One pass, after a sync of the calendar in use: removes what is due with notify false, writes the
 * record after each; a failure stays recorded. The old calendar is listed first, and only what is in
 * that list with no guest is removed. Due but not in it (gone, or outside the window, where it may be
 * the lesson's only event), or with a guest added since: crossed off and left alone. Never throws. Null when no move is open (or its file
 * can't be used, which `warn` says); `left` 0 when this pass finished it.
 */
export async function finishMove(o: {
  ownData: string;
  current: LessonEvent[];
  lessons: Record<string, LessonCal>;
  bookings: Booking[];
  old: (r: MoveRecord) => CalendarConnector;
  /** The sync's own window: an event outside it is never touched. */
  window: { fromUtc: string; toUtc: string };
  stopped: () => boolean;
  warn: (line: string) => void;
}): Promise<{ left: number; fromName: string } | null> {
  let record: MoveRecord | null = null;
  try {
    record = await readMove(o.ownData);
    if (record === null) return null;
    const { remove, drop } = dueRemovals(record, o.current, o.lessons, o.bookings);
    if (drop && !o.stopped()) {
      await writeMove(o.ownData, null);
      return null;
    }
    const failures: string[] = [];
    if (remove.length > 0 && !o.stopped()) {
      const old = o.old(record);
      // A list that fails ends the pass here: a calendar that can't be reached must not read as events gone.
      const there = new Map((await old.list(o.window.fromUtc, o.window.toUtc)).map((e) => [e.id, e]));
      for (const e of remove) {
        if (o.stopped()) break;
        try {
          // "gone" is as good as removed.
          if (there.get(e.id)?.guests.length === 0) await old.remove(e.id, false);
        } catch (cause) {
          failures.push((cause as Error).message);
          continue;
        }
        record = { ...record, events: record.events.filter((x) => x.id !== e.id) };
        // Stopped meanwhile: the file is the next plugin's now. It finds this event gone.
        if (o.stopped()) break;
        if (record.events.length > 0) await writeMove(o.ownData, record);
      }
    }
    if (record.events.length === 0 && !o.stopped()) await writeMove(o.ownData, null);
    if (failures.length > 0) o.warn(`Calendar change: ${failures.length} not taken out of the old calendar yet, the next sync tries again: ${failures[0]}`);
  } catch (cause) {
    o.warn(`Calendar change could not be finished, the next sync tries again: ${(cause as Error).message}`);
  }
  return record && { left: record.events.length, fromName: record.fromName };
}
