// Dates, times and levels in plain words, shared by the page and the AI draft. Pure.
import type { Level } from "./booking";

/** Today's date (yyyy-mm-dd) in `timeZone` (settings.md's time_zone). */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** "2027-01-05" as "Jan 5" (no weekday). Falls back to the raw text. */
export function shortDate(date: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : new Date(Number.NaN);
  if (Number.isNaN(d.getTime())) return date;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(d);
}

/** "10:00" plus some minutes, as "hh:mm" on a 24-hour clock (past midnight wraps). null when `start` is not hh:mm. */
export function endTime(start: string, minutes: number): string | null {
  const m = /^(\d{2}):(\d{2})$/.exec(start);
  if (m === null) return null;
  const end = (((Number(m[1]) * 60 + Number(m[2]) + minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`;
}

/** How long a lesson is: its own length, else the usual one (settings.md's lesson_minutes). */
export const lessonLength = (l: { minutes?: number }, usual: number): number => l.minutes ?? usual;

/** Minutes from one time of day to a later one; 00:00 as the end is midnight. */
export function minutesTo(start: string, end: string): number {
  const at = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const ends = at(end) || 1440;
  if (ends <= at(start)) throw new Error("A lesson must end after it starts");
  return ends - at(start);
}

/** A lesson of `minutes`: "10:00" with 120 as "10:00 to 12:00" (or with another separator, such as a dash). Falls back to the raw text. */
export function timeRange(start: string, minutes: number, sep = " to "): string {
  const end = endTime(start, minutes);
  return end === null ? start : `${start}${sep}${end}`;
}

/** A lesson length in plain words: 120 as "2 hours", 60 as "1 hour", 90 as "90 minutes". */
export function lengthText(minutes: number): string {
  if (minutes % 60 !== 0) return `${minutes} minutes`;
  return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
}

/** The same in hours and minutes, as the Settings tab picks and says it: 75 as "1 hour 15 min". */
export function hoursText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [...(hours === 0 ? [] : [hours === 1 ? "1 hour" : `${hours} hours`]), ...(rest === 0 ? [] : [`${rest} min`])].join(" ");
}

/** The start times in plain words: ["10:00", "12:30", "14:30"] as "10:00, 12:30 or 14:30". */
export function startsText(starts: string[]): string {
  return starts.length <= 1 ? (starts[0] ?? "") : `${starts.slice(0, -1).join(", ")} or ${starts[starts.length - 1]}`;
}

/** The currencies written with a symbol in front; every other code goes after the amount. */
const SYMBOL: Record<string, string> = { USD: "$", EUR: "\u20ac", GBP: "\u00a3" };

/** The symbol written in front of an amount ("$" for USD), or null when the code goes after it. */
export function currencySymbol(currency: string): string | null {
  return SYMBOL[currency] ?? null;
}

/** An amount in settings.md's currency: "$110", "\u20ac110", "\u00a3110", "330 GEL"; not whole, two decimals ("$110.50"). */
export function money(amount: number, currency: string): string {
  const cents = Math.round(amount * 100) / 100;
  const n = Number.isInteger(cents) ? String(cents) : cents.toFixed(2);
  const symbol = currencySymbol(currency);
  return symbol === null ? `${n} ${currency}` : `${symbol}${n}`;
}

export const LEVEL_LABEL: Record<Level, string> = { "first-time": "First time", beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced" };

/** Up to two initials from a name ("Anna Smith" is "AS"); "#" when the name has no letters (a number). */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\s]/gu, "").split(/\s+/).filter(Boolean);
  // Georgian letters stay as written: their capitals (Mtavruli) are not used in names.
  const up = (c: string) => (/[\u10D0-\u10FF]/.test(c) ? c : c.toUpperCase());
  const out = words.slice(0, 2).map((w) => up([...w][0])).join("");
  return out === "" ? "#" : out;
}
