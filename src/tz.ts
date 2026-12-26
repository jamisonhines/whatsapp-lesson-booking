// Wall-clock time in a named time zone to UTC and back, using only Intl. Pure.

/** The date and time a zone's clocks show at an instant, as if they were UTC (milliseconds). */
function wallAt(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"));
}

/** "2027-01-22" and "10:00" in the zone, as an instant: "2027-01-22T06:00:00Z". */
export function wallToUtc(date: string, hhmm: string, timeZone: string): string {
  const guess = Date.parse(`${date}T${hhmm}:00Z`);
  const offset = (instant: number) => wallAt(instant, timeZone) - instant;
  // The offset is read at the guess, then once more at the corrected instant, for days the clocks change.
  const instant = guess - offset(guess - offset(guess));
  return new Date(instant).toISOString().replace(".000Z", "Z");
}

/** The date and time in the zone at an instant written with Z or an offset. */
export function utcToWall(iso: string, timeZone: string): { date: string; time: string } {
  const wall = new Date(wallAt(Date.parse(iso), timeZone)).toISOString();
  return { date: wall.slice(0, 10), time: wall.slice(11, 16) };
}

/** The date n days after (before, when negative) a yyyy-mm-dd date. */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
