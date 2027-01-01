// What the auto drafter is fed besides the booking and its chats: the three settings files (each
// capped, a missing one a problem line, never a crash), the free times with nobody's name in them,
// and the kind of person the reply is for.
import { readFile } from "node:fs/promises";
import type { Booking, LessonStatus } from "../booking";
import type { ChatTab } from "../chats";
import type { DayOff } from "../daysoff";
import { lessonLength } from "../format";
import { daySlots, pairBlocks } from "../free";
import type { Rules } from "../rules";
import { resolveFile, type AutoSettings, type OneDayRule } from "../settings";
import { whatsappDigits } from "../whatsapp";
import { activeLearned } from "./learned";

/** The most characters of each file that go to the drafter. */
export const FILE_CAP = 12_000;
/** How many days of free times, from today, the drafter sees. */
export const AUTO_WINDOW_DAYS = 45;

const DAY_MS = 86_400_000;

/** The days the drafter sees free times for: today and the next AUTO_WINDOW_DAYS - 1. */
export function autoWindow(today: string): { from: string; to: string } {
  return { from: today, to: new Date(Date.parse(`${today}T00:00:00Z`) + (AUTO_WINDOW_DAYS - 1) * DAY_MS).toISOString().slice(0, 10) };
}

export type AutoFile = { key: "voice" | "teaching" | "learned"; path: string | null; text: string; state: "ok" | "missing" | "too-big" | "unreadable" | "unset"; chars: number };

const KEYS = ["voice", "teaching", "learned"] as const;

/**
 * The three files, as settings.md names them (relative to the lessons folder `room`, or absolute).
 * Never throws: a missing or unreadable file is left out, a too big one cut at FILE_CAP, each with
 * one problem line naming the path as written. The learned file is what activeLearned keeps.
 */
export async function loadAutoFiles(
  room: string,
  files: AutoSettings["files"],
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): Promise<{ files: AutoFile[]; problems: string[] }> {
  const problems: string[] = [];
  const out: AutoFile[] = [];
  for (const key of KEYS) {
    const written = files[key];
    if (written === null) {
      out.push({ key, path: null, text: "", state: "unset", chars: 0 });
      continue;
    }
    const path = resolveFile(room, written);
    let raw: string;
    try {
      raw = await read(path);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      const missing = code === "ENOENT" || code === "ENOTDIR";
      problems.push(`${key} file ${written} ${missing ? "is missing" : "can't be read"}, so it is left out.`);
      out.push({ key, path, text: "", state: missing ? "missing" : "unreadable", chars: 0 });
      continue;
    }
    const text = key === "learned" ? activeLearned(raw) : raw;
    if (text.length > FILE_CAP) {
      problems.push(`${key} file ${written} is too big (${text.length} characters): only the first ${FILE_CAP} are used.`);
      out.push({ key, path, text: text.slice(0, FILE_CAP), state: "too-big", chars: text.length });
    } else out.push({ key, path, text, state: "ok", chars: text.length });
  }
  return { files: out, problems };
}

/**
 * One start on one day as the drafter may see it: no name, no booking id, no reason. `taken` is set
 * only on an own start that is also taken apart from that lesson (planApply needs it; never worded).
 */
export type SlotView = { date: string; start: string; view: "open" | "taken" | "asked" | "own"; ownStatus?: LessonStatus; taken?: true };

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** Least to most advanced: a start with two of this booking's lessons shows the furthest along. */
const ADVANCE: LessonStatus[] = ["requested", "offered", "booked", "done", "paid"];

/**
 * Every start from `from` to `to` for the booking `self`: open, taken (another booking's lesson, a day
 * off or busy time in `off`, or the other day of a one_day_per_week pair), asked (only another
 * client's requested or offered lesson, on no day off), or own (this booking's lesson, not cancelled).
 * The pair blocks are worked out here from every booking, so a caller can't leave them out.
 */
export function privateSlots(all: Booking[], self: Booking, off: DayOff[], from: string, to: string, rules: Rules, oneDay: OneDayRule | null): SlotView[] {
  const others = all.filter((b) => b.id !== self.id);
  const blocked = [...off, ...pairBlocks([...others, self], oneDay, from, to)];
  const length = rules.lessonMinutes;
  const mine = self.slots.filter((s) => s.status !== "cancelled" && s.date !== null && s.start !== null);
  return daySlots(others, blocked, from, to, rules).slots.map((s): SlotView => {
    const at = minutes(s.start);
    const own = mine.filter((l) => l.date === s.date && minutes(l.start!) < at + length && at < minutes(l.start!) + lessonLength(l, length));
    const view = s.state === "free" ? "open" : s.state === "asked" && s.note === undefined ? "asked" : "taken";
    if (own.length > 0) {
      const ownStatus = ADVANCE[Math.max(...own.map((l) => ADVANCE.indexOf(l.status)))];
      return { date: s.date, start: s.start, view: "own", ownStatus, ...(view === "taken" ? { taken: true as const } : {}) };
    }
    return { date: s.date, start: s.start, view };
  });
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2027-01-11" as "Mon 11 Jan". */
const dayName = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
};

const VIEW_WORDS: Record<Exclude<SlotView["view"], "own">, string> = { open: "open", taken: "taken", asked: "open, also asked for by someone else" };

/** One line per date: "Mon 11 Jan: 10:00 open, 12:00 taken". `checked` false: the calendar could not be read, so no times at all. */
export function freeTimesBlock(slots: SlotView[], checked: boolean): string {
  if (!checked) return "(Your calendar could not be checked, so no times are known. Offer no time; ask what suits them.)";
  const byDate = new Map<string, string[]>();
  for (const s of slots) {
    const words = s.view === "own" ? `this booking's lesson (${s.ownStatus})` : VIEW_WORDS[s.view];
    byDate.set(s.date, [...(byDate.get(s.date) ?? []), `${s.start} ${words}`]);
  }
  if (byDate.size === 0) return "(No times in this window.)";
  return [...byDate].map(([date, starts]) => `${dayName(date)}: ${starts.join(", ")}`).join("\n");
}

/**
 * "new client, ski, private chat" or "returning client, snowboard, group". Returning: another booking
 * (not a sample) has someone with the lead's number and was created before this one.
 */
export function personKind(b: Booking, tab: ChatTab, all: Booking[]): string {
  const lead = whatsappDigits(b.guests[0]?.whatsapp ?? b.whatsapp);
  const returning =
    lead !== null &&
    b.created !== null &&
    all.some((o) => o.id !== b.id && !o.sample && o.created !== null && o.created < b.created! && o.guests.some((g) => whatsappDigits(g.whatsapp) === lead));
  const sport = b.sports.length === 0 ? "sport not known" : b.sports.join(" and ");
  return `${returning ? "returning" : "new"} client, ${sport}, ${tab.kind === "group" ? "group" : "private chat"}`;
}
