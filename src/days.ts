// A booking's lessons grouped by day, with each day's heading and hours. Pure: no React, no files.
import { isDate, type Lesson } from "./booking";
import { dayText } from "./calendar";
import { endTime } from "./format";
import { sortKey } from "./price";

export type LessonDay<T> = { date: string | null; items: T[] };

type When = Pick<Lesson, "date" | "start">;

/** One group per date, in date then start order, the undated group last. Every item is kept, cancelled ones too. */
export function lessonDays<T extends When>(lessons: T[]): LessonDay<T>[];
export function lessonDays<T>(items: T[], of: (t: T) => When): LessonDay<T>[];
export function lessonDays<T>(items: T[], of: (t: T) => When = (t) => t as unknown as When): LessonDay<T>[] {
  // Undated goes last by its own test: a stored date that is not a date could sort after sortKey's stand-in.
  const sorted = [...items].sort((a, b) => Number(of(a).date === null) - Number(of(b).date === null) || sortKey(of(a)).localeCompare(sortKey(of(b))));
  const days: LessonDay<T>[] = [];
  for (const item of sorted) {
    const { date } = of(item);
    const last = days[days.length - 1];
    if (last !== undefined && last.date === date) last.items.push(item);
    else days.push({ date, items: [item] });
  }
  return days;
}

/** A day's hours, "10:00 to 14:00": the first start to the end of the last lesson. null when no start is set. */
export function daySpan(starts: (string | null)[], minutes: number): string | null {
  const set = starts.filter((s): s is string => s !== null).sort();
  if (set.length === 0) return null;
  const end = endTime(set[set.length - 1], minutes);
  return end === null ? set[0] : `${set[0]} to ${end}`;
}

/** A day's heading: "Fri 22 Jan"; a stored date that is not a date as written. */
export function dayHead(date: string | null): string {
  if (date === null) return "No date yet";
  return isDate(date) ? dayText(date) : date;
}
