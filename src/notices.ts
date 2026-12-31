// What the Overview's Notices button counts: the lessons still to place, and
// whether auto drafts need a look. Pure: no files.
import type { AutoStatus } from "../server";
import type { Booking, Sport } from "./booking";
import type { Unplaced } from "./free";

export type PlaceItem = { kind: "no-date"; booking: Booking; lessonId: string; sport: Sport } | { kind: "unplaced"; item: Unplaced };

/**
 * Each lesson still to place, once: first those with no date (not a sample booking, not cancelled),
 * then those in `unplaced` (the Calendar's and the far-off ones) with a date or marked far.
 * A far entry takes the place of an earlier one for the same lesson, so its year warning is kept.
 */
export function placeItems(rows: Booking[], unplaced: Unplaced[]): PlaceItem[] {
  const out: PlaceItem[] = [];
  const listed = new Map<string, number>(); // lesson to its place in `out`
  const add = (bookingId: string, lessonId: string, item: PlaceItem) => {
    const key = JSON.stringify([bookingId, lessonId]);
    const at = listed.get(key);
    if (at === undefined) {
      listed.set(key, out.length);
      out.push(item);
      return;
    }
    // A far-off lesson with no time is in the Calendar's list too, without `far`.
    const first = out[at];
    if (first.kind === "unplaced" && item.kind === "unplaced" && item.item.far === true) out[at] = item;
  };
  for (const booking of rows) {
    if (booking.sample) continue;
    for (const s of booking.slots) {
      if (s.date === null && s.status !== "cancelled") add(booking.id, s.id, { kind: "no-date", booking, lessonId: s.id, sport: s.sport });
    }
  }
  for (const item of unplaced) {
    if (item.date !== null || item.far === true) add(item.bookingId, item.lessonId, { kind: "unplaced", item });
  }
  return out;
}

/** Auto drafts are set up and have something to say: paused, a problem, or a study that failed. */
export function autoAlert(auto: AutoStatus | null): boolean {
  if (auto === null || !auto.present) return false;
  return auto.paused !== null || auto.problems.length > 0 || Boolean(auto.study?.error);
}
