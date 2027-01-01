// The heads-up list on a lesson: who else has a lesson at that time or that day,
// and what blocks it (days off and blocked calendars). A notice, never a hold.
// Worked out in memory, never written to a booking file. Pure.
import type { Booking, Lesson } from "./booking";
import type { CalBlock } from "./busy";
import type { DayOff } from "./daysoff";
import { lessonLength, timeRange } from "./format";
import { blockMeets } from "./free";

export type HeadsUpKind = "same-time" | "same-day" | "blocked" | "unchecked";
export type HeadsUpLine = { kind: HeadsUpKind; text: string; bookingId?: string };
export const HEADS_UP_LABEL: Record<Exclude<HeadsUpKind, "unchecked">, string> = { "same-time": "Same time", "same-day": "Same day", blocked: "Blocked" };

/** "Same time: Pavel, 10:00 (1 lesson, requested)"; the unchecked line is just its text. */
export function headsUpText(line: HeadsUpLine): string {
  return line.kind === "unchecked" ? line.text : `${HEADS_UP_LABEL[line.kind]}: ${line.text}`;
}

/** null: calendar parts off (sync off or settings problem). unchecked: the last read failed or none has finished. */
export type HeadsUpCalendar = { blocks: CalBlock[]; unchecked: boolean } | null;

/** A lesson I teach that still stands: the only kind that gets a list or shows up on one. */
type Mine = { b: Booking; l: Lesson; date: string };

const minutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** By start; no start ("time not set", a whole day) goes where `none` says. */
const byStart = (a: string | null, b: string | null, none: "first" | "last"): number => {
  if (a === null || b === null) return a === b ? 0 : (a === null) === (none === "first") ? -1 : 1;
  return a.localeCompare(b);
};

function otherLine({ b, l }: Mine, kind: "same-time" | "same-day"): HeadsUpLine {
  const n = b.lessons;
  return { kind, text: `${b.client}, ${l.start === null ? "time not set" : l.minutes === undefined ? l.start : timeRange(l.start, l.minutes)} (${n} ${n === 1 ? "lesson" : "lessons"}, ${l.status})`, bookingId: b.id };
}

function blockedLines({ l, date }: Mine, daysOff: DayOff[], cal: HeadsUpCalendar, length: number): HeadsUpLine[] {
  const at = l.start === null ? null : minutes(l.start);
  const found: { from: string | null; text: string }[] = [];
  for (const d of daysOff) {
    if (d.date !== date) continue;
    if (d.from === null || d.to === null) found.push({ from: null, text: d.what });
    else if (at !== null && blockMeets({ from: d.from, to: d.to }, at, at + length)) found.push({ from: d.from, text: `${d.what}, ${d.from} to ${d.to}` });
  }
  for (const c of cal?.blocks ?? []) {
    if (c.kind !== "blocked" || c.date !== date) continue;
    if (c.from === null || c.to === null || (at !== null && blockMeets({ from: c.from, to: c.to }, at, at + length))) found.push({ from: c.from, text: c.title });
  }
  found.sort((a, b) => byStart(a.from, b.from, "first"));
  return [...new Set(found.map((f) => f.text))].map((text) => ({ kind: "blocked", text }));
}

/** Sets b.headsUp[lessonId] for every lesson that has lines; the rest have none. `usual`: how long a lesson without its own length is (settings.md). */
export function fillHeadsUp(rows: Booking[], daysOff: DayOff[], cal: HeadsUpCalendar, usual: number): void {
  const mine: Mine[] = [];
  for (const b of rows) {
    b.headsUp = {};
    if (b.sample) continue;
    for (const l of b.slots) {
      if (l.status === "cancelled" || l.handoff?.way === "out" || l.date === null) continue;
      mine.push({ b, l, date: l.date });
    }
  }
  for (const me of mine) {
    const others = mine.filter((o) => o.b !== me.b && o.date === me.date).sort((a, b) => byStart(a.l.start, b.l.start, "last"));
    const span = ({ l }: Mine) => (l.start === null ? null : { at: minutes(l.start), end: minutes(l.start) + lessonLength(l, usual) });
    const mineAt = span(me);
    const sameTime = (o: Mine) => {
      const theirs = span(o);
      return mineAt !== null && theirs !== null && mineAt.at < theirs.end && theirs.at < mineAt.end;
    };
    const lines = [
      ...others.filter(sameTime).map((o) => otherLine(o, "same-time")),
      ...others.filter((o) => !sameTime(o)).map((o) => otherLine(o, "same-day")),
      ...blockedLines(me, daysOff, cal, lessonLength(me.l, usual)),
    ];
    if (lines.length === 0) continue;
    if (cal?.unchecked) lines.push({ kind: "unchecked", text: "Couldn't check your calendar" });
    me.b.headsUp[me.l.id] = lines;
  }
}
