// What other instructors may see of this instructor's time: which hours are taken, never why, and which
// lesson starts are open. The shared Google calendar holds these spans as "Taken" and "Open" blocks. When
// in doubt a time is taken.
// Pure: no files, no Google.
import type { Booking, LessonStatus } from "./booking";
import type { DayOff } from "./daysoff";
import { daySlots, pairBlocks } from "./free";
import type { OneDayRule } from "./one-day";
import type { Rules } from "./rules";
import type { SharedEvent, Span } from "./share-types";
import { openStarts } from "./their-times";
import { addDays, wallToUtc } from "./tz";

/** Today and this many days after it are told apart start by start. */
export const SHARE_DAYS = 60;
/** From there to the end of this day it is one long block: nobody should read "not looked at yet" as open. */
export const SHARE_FAR_DAYS = 400;
/** The only two titles a shared event ever has. */
export const TAKEN = "Taken";
export const OPEN = "Open";

/** A lesson he has promised. One only asked for or offered may still fall through, so it stays open. */
const HELD: LessonStatus[] = ["booked", "done", "paid"];

const iso = (instant: number): string => new Date(instant).toISOString().replace(".000Z", "Z");

/** Sorted, with spans that touch or overlap made one. */
function joined(spans: { from: number; to: number }[]): Span[] {
  const out: { from: number; to: number }[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last !== undefined && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out.map((s) => ({ startUtc: iso(s.from), endUtc: iso(s.to) }));
}

/** Everything taken from today to the end of day SHARE_FAR_DAYS, joined where spans touch or overlap, sorted. */
export function takenSpans(i: { bookings: Booking[]; off: DayOff[]; oneDay: OneDayRule | null; rules: Rules; today: string; timeZone: string }): Span[] {
  const { rules, today } = i;
  const last = addDays(today, SHARE_DAYS);
  const instant = (date: string, hhmm: string) => Date.parse(wallToUtc(date, hhmm, i.timeZone));
  /** From one start to the end of the lesson at another (or the same) start. */
  const hours = (date: string, first: string, until = first) => ({ from: instant(date, first), to: instant(date, until) + rules.lessonMinutes * 60_000 });

  // A lesson handed to someone else takes none of his time, so it goes before the starts and the pair are worked out.
  const mine = i.bookings.filter((b) => !b.sample).map((b) => ({ ...b, slots: b.slots.filter((s) => s.handoff?.way !== "out") }));
  const off = [...i.off, ...pairBlocks(mine, i.oneDay, today, last)];

  const spans = daySlots(mine, off, today, last, rules)
    // "asked" with a note is a day off or a busy time that someone also asked for.
    .slots.filter((s) => s.state === "lesson" || s.state === "off" || s.note !== undefined)
    .map((s) => hours(s.date, s.start));

  const wholeDays = new Set(off.filter((d) => d.from === null || d.to === null).map((d) => d.date));
  for (const s of mine.flatMap((b) => b.slots)) {
    if (s.date === null || s.date < today || s.date > last || !HELD.includes(s.status)) continue;
    // With no time yet it could be any of them. With one, its real hours count too: it may not be at a usual start.
    if (s.start === null) wholeDays.add(s.date);
    else spans.push(hours(s.date, s.start));
  }
  for (const date of wholeDays) {
    // Not the night: a whole day is his working day, lunch too.
    if (date >= today && date <= last) spans.push(hours(date, rules.starts[0], rules.starts[rules.starts.length - 1]));
  }

  spans.push({ from: instant(addDays(last, 1), "00:00"), to: instant(addDays(today, SHARE_FAR_DAYS + 1), "00:00") });
  return joined(spans);
}

/** Each lesson start from today to day SHARE_DAYS that is not begun at `now` and whose whole lesson is clear of `taken`. */
export function openSpans(i: { taken: Span[]; rules: Rules; today: string; timeZone: string; now: string }): Span[] {
  return openStarts(i.taken, i.rules, i.timeZone, i.today, addDays(i.today, SHARE_DAYS), i.now).map(({ date, start }) => {
    const from = Date.parse(wallToUtc(date, start, i.timeZone));
    return { startUtc: iso(from), endUtc: iso(from + i.rules.lessonMinutes * 60_000) };
  });
}

/** What to change, in the order to do it: ids to remove, spans to create. */
export type SharePlan = {
  /** Open blocks that no longer hold, and what was changed by hand and closes nothing. */
  shut: string[];
  /** Taken blocks to add. */
  close: Span[];
  /** Taken blocks that no longer hold, and those changed by hand. */
  free: string[];
  /** Open blocks to add. */
  open: Span[];
};

/**
 * What to change so the calendar holds just `want`. `complete` false (something couldn't be read): no time
 * is opened or freed, since a block may be there for what wasn't read. Only an Open that touches a time known
 * to be taken goes, and what was changed by hand where that closes nothing. A span already there exactly stays; of doubles, all but one go.
 */
export function planShare(want: { taken: Span[]; open: Span[] }, have: SharedEvent[], complete: boolean): SharePlan {
  const key = (s: Span) => `${s.startUtc} ${s.endUtc}`;
  const match = (kind: SharedEvent["kind"], spans: Span[]) => {
    const missing = new Map(spans.map((s) => [key(s), { startUtc: s.startUtc, endUtc: s.endUtc }]));
    // The first event of a wanted span uses it up; any later one is a double. `delete` is true only once.
    const extra = have.filter((e) => e.kind === kind && !missing.delete(key(e))).map((e) => e.id);
    return { missing: [...missing.values()], extra };
  };
  const taken = match("taken", want.taken);
  const stray = match("stray", []).extra;
  if (!complete) {
    const at = (s: Span) => ({ from: Date.parse(s.startUtc), to: Date.parse(s.endUtc) });
    const known = want.taken.map(at);
    const ids = (kind: SharedEvent["kind"], goes: (e: { from: number; to: number }) => boolean) => have.filter((e) => e.kind === kind && goes(at(e))).map((e) => e.id);
    const hit = ids("open", (e) => known.some((t) => t.from < e.to && e.from < t.to));
    // A right Taken stands in for the whole of it, so nothing opens.
    const covered = ids("wrong", (e) => known.some((t) => t.from <= e.from && e.to <= t.to));
    return { shut: [...hit, ...stray], close: taken.missing, free: covered, open: [] };
  }
  const open = match("open", want.open);
  return { shut: [...open.extra, ...stray], close: taken.missing, free: [...taken.extra, ...match("wrong", []).extra], open: open.missing };
}
