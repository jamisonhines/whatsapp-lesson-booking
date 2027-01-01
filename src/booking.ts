// One booking file: YAML frontmatter plus a markdown body whose "## Notes"
// section holds the notes. The format (format 2) is documented in the lessons
// folder's CONTEXT.md. Everything here is pure: no file access.
//
// parseBooking never throws. A typo in a file turns into a null or default
// value and a plain-words line in `problems`, so the page can still list it.
// A format 1 file is read through upgradeV1 (in memory only) and flagged.
import { parse as parseYaml } from "yaml";
import { upgradeV1 } from "./legacy";
import { MAX_LESSONS, MAX_PRICE, bookingMoney, lessonsFingerprint } from "./price";
import type { Rules } from "./rules";
import { whatsappDigits } from "./whatsapp";
import { money, shortDate } from "./format";
import { GROUP_JID, readReplyTo, type ReplyTo } from "./chat";
import type { HeadsUpLine } from "./headsup";
import { readDraftBy, type DraftBy } from "./draft-by";

export { lessonsFingerprint } from "./price";

/** A booking's status, derived from its lessons (see bookingStatus). */
export const STATUSES = ["new", "offered", "confirmed", "done", "paid", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];
export const SPORTS = ["ski", "snowboard"] as const;
export type Sport = (typeof SPORTS)[number];

export const LESSON_STATUSES = ["requested", "offered", "booked", "done", "paid", "cancelled"] as const;
export type LessonStatus = (typeof LESSON_STATUSES)[number];
/** Riding level per person; null = not known yet. Labels: First time, Beginner, Intermediate, Advanced. */
export const LEVELS = ["first-time", "beginner", "intermediate", "advanced"] as const;
export type Level = (typeof LEVELS)[number];

/** A WhatsApp group linked to a booking: `id` is c1, c2, ... (never reused), `jid` WhatsApp's group id, `name` as last read. */
export type GroupLink = { id: string; jid: string; name: string };
/** A person taken off the booking: their tab and history stay, faded. */
export type PastGuest = { id: string; name: string; whatsapp: string | null };
/** WhatsApp's group id (kept in chat.ts, which the host contract also uses). */
export { GROUP_JID };
/** The id of a chat on a booking: a person (g2) or a group (c1). */
export const CHAT_KEY = /^[gc]\d{1,4}$/;

export type Guest = { id: string; name: string; whatsapp: string | null; level: Level | null };
/**
 * A lesson shared between instructors; a lesson without one is my own teaching, my own client.
 * `out`: I handed it out; they teach, collect the money and owe me `percent`.
 * `in`: someone sent me the client; I teach, collect and owe them `percent`.
 * `settled`: the day (yyyy-mm-dd) the cut was paid or received.
 */
export type Handoff = { way: "out" | "in"; instructor: string; percent: number; settled?: string };
/** One lesson. `date` and `start` may be null only on a requested lesson. */
export type Lesson = {
  id: string;
  date: string | null;
  start: string | null;
  /** Its own length; without one it is lesson_minutes long (read it with lessonLength in format.ts). */
  minutes?: number;
  status: LessonStatus;
  sport: Sport;
  guests: string[];
  /** Override of the whole lesson's price (the price table's otherwise). */
  price?: number;
  /** An old file's override of the first person's price: read, never written. */
  base?: number;
  /** An old file's override of each further person's price: read, never written. */
  extra?: number;
  meeting_point?: string;
  handoff?: Handoff;
};
/** `listPrice`: the price table's; `own`: the lesson has an override; `tier`: the from_lessons of the tier used. */
export type LessonMoney = { id: string; price: number; listPrice: number; own: boolean; tier: number; people: number };
export type Money = { total: number; paid: number; due: number; lessons: LessonMoney[] };

/** Auto drafts on one booking: the changes behind a ready draft, or why there is none. */
export type AutoLine = { state: "ready" | "no-reply" | "skipped"; lines: string[]; leftForYou: string | null; reason: string | null };

export type Booking = {
  id: string;
  client: string;
  whatsapp: string | null;
  /** Default sport for new lessons, and the header tag while there are no lessons. */
  sport: Sport | null;
  guests: Guest[];
  slots: Lesson[];
  /** Derived from the lessons. */
  status: Status;
  /** Derived: the sports of the lessons not cancelled, else [sport]. */
  sports: Sport[];
  /** Derived: the most people on any lesson not cancelled (at most the price table's columns), 0 if none. */
  people: number;
  /** Derived: lessons not cancelled. */
  lessons: number;
  money: Money;
  draft: string | null;
  /** Who made the draft, with the text's hash, as the file says; read it through draftSource (draft-by.ts). */
  draft_by: DraftBy | null;
  /** The lessons fingerprint at the time the draft was saved; null when unknown. */
  draft_for: string | null;
  /** Set when the lessons changed since the draft was written; says so in plain words. */
  draftWarning: string | null;
  /** The chat message the draft answers, or null. Stays until the instructor removes it. */
  reply_to: ReplyTo | null;
  /** The linked WhatsApp groups. */
  groups: GroupLink[];
  /** The chat the booking is on (a person or group id); null = the lead's private chat. */
  chat: string | null;
  /**
   * The chat the saved draft is for; null = the lead's chat (or no draft). A key the file names
   * that is not on the booking is kept as it is (see draftChatGone): such a draft has no chat.
   */
  draft_chat: string | null;
  /** People taken off the booking. */
  past_guests: PastGuest[];
  /** Set by the store when the draft names another booking's person (see crosscheck.ts); a warning, never a block. */
  otherClientWarning: string | null;
  /** In memory only, set by fillHeadsUp (headsup.ts): per lesson id, what else is on at that time or day. */
  headsUp: Record<string, HeadsUpLine[]>;
  /** In memory only, set for the page (auto/view.ts): what auto drafts did here. */
  auto?: AutoLine | null;
  email: string | null;
  sample: boolean;
  created: string | null;
  updated: string | null;
  notes: string;
  problems: string[];
  /** True for a format 1 file: read in memory only, every write refused until migrated. */
  legacy: boolean;
  /**
   * The problems in the people or lessons that a save would change (a value
   * the reader had to drop or replace). Lesson and people writes are refused
   * while there are any, so a typo is never made permanent without a word.
   */
  partProblems: string[];
  /** True when the file or the top of it can't be read at all. In memory only, never written. */
  unreadable: boolean;
};

/** Format 2: `format: 2` (or "2"), or a file that already holds a guests list. */
export function isFormat2(raw: Record<string, unknown>): boolean {
  return raw.format === 2 || raw.format === "2" || Array.isArray(raw.guests);
}

/** A name with its spaces tidied: one plain space between words. */
export const tidyName = (name: string): string => name.trim().replace(/\s+/g, " ");

export const LEGACY_PROBLEM = "Old format: run bb lessons migrate";

/** The refusal when a save is based on a copy that is no longer current. The page knows it by this text. */
export const CHANGED_MEANWHILE = "This booking changed while you were editing. Your change was not saved; the page now shows the latest.";

/** The frontmatter fields a patch may change. */
export type BookingPatch = {
  guests?: Guest[];
  slots?: Lesson[];
  client?: string;
  whatsapp?: string | null;
  sport?: Sport;
  draft?: string | null;
  email?: string | null;
  reply_to?: ReplyTo | null;
  groups?: GroupLink[];
  chat?: string | null;
  draft_chat?: string | null;
  past_guests?: PastGuest[];
};
export const PATCH_KEYS = ["guests", "slots", "client", "whatsapp", "sport", "draft", "email", "reply_to", "groups", "chat", "draft_chat", "past_guests"] as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A real calendar date written yyyy-mm-dd. */
export function isDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** A time of day written hh:mm (00:00 to 23:59). */
export function isTime(value: string): boolean {
  return TIME.test(value);
}

/** A stored price override: a whole or decimal number from 0 to MAX_PRICE. */
export function isPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_PRICE;
}

/** A lesson's own length: whole minutes, at most a day. */
export const isLength = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1440;

/** Instructor ids: lowercase letters, digits and dashes. */
export const isInstructorId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9][a-z0-9-]*$/.test(value);

/** A commission percent: 0 to 100. */
export const isPercent = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
export const PERCENT_ERROR = "Commission percent must be from 0 to 100";

/** A handoff with only its known fields, in a fixed order. Throws a plain sentence. */
export function checkHandoff(value: unknown): Handoff {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("A handoff needs a way, an instructor and a percent");
  const h = value as Record<string, unknown>;
  if (h.way !== "out" && h.way !== "in") throw new Error("A handoff is either out or in");
  if (!isInstructorId(h.instructor)) throw new Error("An instructor id looks like giorgi");
  if (!isPercent(h.percent)) throw new Error(PERCENT_ERROR);
  const out: Handoff = { way: h.way, instructor: h.instructor, percent: h.percent };
  if (h.settled !== undefined && h.settled !== null) {
    if (typeof h.settled !== "string" || !isDate(h.settled)) throw new Error("The settled date must be a real date (yyyy-mm-dd)");
    out.settled = h.settled;
  }
  return out;
}

const RANK: Record<LessonStatus, number> = { requested: 0, offered: 1, booked: 2, done: 3, paid: 4, cancelled: 5 };
const FROM_LESSON: Status[] = ["new", "offered", "confirmed", "done", "paid"];

/** No lessons: new. All cancelled: cancelled. Otherwise the least advanced lesson that is not cancelled decides. */
export function bookingStatus(slots: Lesson[]): Status {
  if (slots.length === 0) return "new";
  const active = slots.filter((s) => s.status !== "cancelled");
  if (active.length === 0) return "cancelled";
  return FROM_LESSON[Math.min(...active.map((s) => RANK[s.status]))];
}

const SAFE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isSafeId(id: string): boolean {
  return SAFE.test(id);
}

type Split = { front: string; body: string };

/** Parsing works on \n; a CRLF file is read as LF. Edits never rewrite the other lines' endings. */
const lf = (text: string): string => text.replace(/\r\n/g, "\n");

type RawLine = { text: string; eol: string };

/** Lines with their own endings ("\r\n", "\n" or "" for a last line without one). */
function rawLines(source: string): RawLine[] {
  const out: RawLine[] = [];
  for (const m of source.matchAll(/([^\n]*?)(\r\n|\n|$)/g)) {
    if (m[0] === "" && m.index === source.length) break;
    out.push({ text: m[1], eol: m[2] });
  }
  return out;
}

function split(text: string): Split {
  if (!text.startsWith("---\n")) throw new Error("No frontmatter (the file must start with ---)");
  const end = text.indexOf("\n---", 3);
  if (end === -1) throw new Error("Frontmatter is not closed with ---");
  const after = end + 4;
  if (after < text.length && text[after] !== "\n") throw new Error("Frontmatter is not closed with ---");
  return { front: text.slice(4, end + 1), body: text.slice(end) };
}

const NOTES = /^## Notes[ \t]*$/m;

function notesRange(text: string): { start: number; end: number } | null {
  const m = NOTES.exec(text);
  if (m === null) return null;
  const start = m.index + m[0].length;
  const next = text.slice(start).search(/^## /m);
  return { start, end: next === -1 ? text.length : start + next };
}

/** The frontmatter fields; throws a plain-words error when they can't be read. */
export function frontmatter(source: string): Record<string, unknown> {
  const raw: unknown = parseYaml(split(lf(source)).front) ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("The top of the file is not a list of fields");
  return raw as Record<string, unknown>;
}

/** Why the frontmatter can't be read, or null when it can. */
export function frontmatterError(source: string): string | null {
  try {
    const raw: unknown = parseYaml(split(lf(source)).front) ?? {};
    if (typeof raw !== "object" || Array.isArray(raw)) return "The top of the file is not a list of fields";
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
  }
}

function emptyBooking(id: string): Booking {
  return {
    id,
    client: id,
    whatsapp: null,
    sport: null,
    guests: [],
    slots: [],
    status: "new",
    sports: [],
    people: 0,
    lessons: 0,
    money: { total: 0, paid: 0, due: 0, lessons: [] },
    draft: null,
    draft_by: null,
    draft_for: null,
    draftWarning: null,
    reply_to: null,
    groups: [],
    chat: null,
    draft_chat: null,
    past_guests: [],
    otherClientWarning: null,
    headsUp: {},
    email: null,
    sample: false,
    created: null,
    updated: null,
    notes: "",
    problems: [],
    legacy: false,
    partProblems: [],
    unreadable: false,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "2 people", "1 person"; "people ?" when unknown. */
export function peopleText(people: number | null): string {
  return people === null ? "people ?" : plural(people, "person").replace("persons", "people");
}

/** "3 lessons", "1 lesson"; "lessons ?" when unknown. */
export function lessonsText(lessons: number | null): string {
  return lessons === null ? "lessons ?" : plural(lessons, "lesson");
}

/** "2 people, 3 lessons"; "1 person, 1 lesson"; blanks say what is missing. */
export function peopleLessons(b: { people: number | null; lessons: number | null }): string {
  return `${peopleText(b.people)}, ${lessonsText(b.lessons)}`;
}

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = typeof value === "string" ? value : typeof value === "number" ? String(value) : null;
  if (s === null) return null;
  return s.trim() === "" ? null : s;
}

const asList = (value: unknown): unknown[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
const asRecord = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** A problem in the people or lessons that a save would change: listed, and it blocks lesson and people writes. */
function partProblem(b: Booking, text: string): void {
  b.problems.push(text);
  b.partProblems.push(text);
}

/** groups, past_guests, chat and draft_chat. Bad entries are dropped with a plain-words line; an unknown chat reads as null, an unknown draft chat keeps its key. */
function readChats(raw: Record<string, unknown>, b: Booking): void {
  if (raw.groups !== undefined && raw.groups !== null) {
    for (const item of asList(raw.groups)) {
      const rec = asRecord(item);
      const id = text(rec.id);
      const jid = text(rec.jid);
      const name = text(rec.name);
      if (id === null || !/^c\d{1,4}$/.test(id) || jid === null || name === null) {
        b.problems.push("A linked group in the file can't be read (it needs an id like c1, a group id and a name), so it is left out.");
        continue;
      }
      if (!GROUP_JID.test(jid)) {
        b.problems.push(`The linked group "${name}" has an id that isn't a WhatsApp group id (${jid}), so it is left out.`);
        continue;
      }
      if (b.groups.some((g) => g.id === id)) {
        b.problems.push(`Two linked groups have the same id ${id}. Only the first is shown.`);
        continue;
      }
      b.groups.push({ id, jid, name });
    }
  }
  if (raw.past_guests !== undefined && raw.past_guests !== null) {
    for (const item of asList(raw.past_guests)) {
      const rec = asRecord(item);
      const id = text(rec.id);
      const name = text(rec.name);
      if (id === null || name === null) {
        b.problems.push("A person taken off the booking can't be read (it needs an id and a name), so they are left out.");
        continue;
      }
      if (b.guests.some((g) => g.id === id) || b.past_guests.some((g) => g.id === id)) {
        b.problems.push(`The person taken off the booking (${name}) has the id ${id}, which is already used. They are left out.`);
        continue;
      }
      b.past_guests.push({ id, name, whatsapp: text(rec.whatsapp) });
    }
  }
  const known = new Set([...b.guests.map((g) => g.id), ...b.past_guests.map((g) => g.id), ...b.groups.map((g) => g.id)]);
  const read = (key: "chat", what: string, fallback: string): string | null => {
    const value = raw[key];
    if (value === undefined || value === null) return null;
    if (typeof value === "string" && known.has(value)) return value;
    b.problems.push(`${what} (${String(value)}) isn't in the file. ${fallback}`);
    return null;
  };
  b.chat = read("chat", "The chat this booking is on", "Showing the lead's chat.");
  // What is shown may fall back to the lead; where a draft goes never does. An unknown draft
  // chat keeps its key, which matches no chat, so the draft can't be sent until it is saved in one.
  const draftChat = raw.draft_chat;
  if (draftChat === undefined || draftChat === null) b.draft_chat = null;
  else if (typeof draftChat === "string" && known.has(draftChat)) b.draft_chat = draftChat;
  else {
    b.draft_chat = String(draftChat);
    b.problems.push(`The chat the draft is for (${b.draft_chat}) isn't on this booking. The draft stays, but it can't be sent until it is saved in a chat.`);
  }
}

function readGuests(raw: Record<string, unknown>, b: Booking): void {
  if (raw.guests === undefined || raw.guests === null) {
    b.guests = [{ id: "g1", name: b.client, whatsapp: b.whatsapp, level: null }];
    partProblem(b, "There is no list of people. Showing the client as the only person.");
    return;
  }
  const items = asList(raw.guests);
  let dropped = 0;
  for (const item of items) {
    const rec = asRecord(item);
    const id = text(rec.id);
    const name = text(rec.name);
    if (id === null || name === null) {
      dropped += 1;
      continue;
    }
    if (b.guests.some((g) => g.id === id)) {
      partProblem(b, `Two people have the same id ${id}. Only the first is shown.`);
      continue;
    }
    let level: Level | null = null;
    if (rec.level !== undefined && rec.level !== null) {
      if ((LEVELS as readonly unknown[]).includes(rec.level)) level = rec.level as Level;
      else partProblem(b, `${name}'s level "${String(rec.level)}" is not one of ${LEVELS.join(", ")}. Showing it as not known yet.`);
    }
    const whatsapp = text(rec.whatsapp);
    if (whatsapp !== null && whatsappDigits(whatsapp) === null && b.guests.length > 0) {
      b.problems.push(`${name}'s WhatsApp number has no country code. Add the country code (for example +44).`);
    }
    b.guests.push({ id, name, whatsapp, level });
  }
  if (dropped > 0) partProblem(b, "Some people could not be read and are left out. A person needs an id and a name.");
  const first = b.guests[0];
  if (first === undefined) {
    b.guests = [{ id: "g1", name: b.client, whatsapp: b.whatsapp, level: null }];
    partProblem(b, "There is no list of people. Showing the client as the only person.");
  } else if (tidyName(first.name) !== tidyName(b.client) || (first.whatsapp ?? "").trim() !== (b.whatsapp ?? "").trim()) {
    partProblem(b, "The first person in the list must be the client, with the same name and number. Ask Claude to fix the file.");
  }
}

/** The part problem of a file with a lesson the reader had to drop: `slots` does not show all there is. */
export const LESSONS_LEFT_OUT = "Some lessons could not be read and are left out. A lesson needs an id.";

/** The part problem of a format 2 file whose slots line is gone: its lessons are lost, not none. */
export const LESSONS_MISSING = "The lessons are missing: the file has no slots line.";

function readSlots(raw: Record<string, unknown>, b: Booking, rules: Rules): void {
  if (raw.slots === undefined) partProblem(b, LESSONS_MISSING);
  const items = asList(raw.slots);
  const known = new Set([...b.guests.map((g) => g.id), ...b.past_guests.map((g) => g.id)]);
  let dropped = 0;
  for (const item of items) {
    const rec = asRecord(item);
    const id = text(rec.id);
    if (id === null) {
      dropped += 1;
      continue;
    }
    const at = `Lesson ${id}${typeof rec.date === "string" && isDate(rec.date) ? ` (${shortDate(rec.date)})` : ""}`;
    if (b.slots.some((s) => s.id === id)) partProblem(b, `${at}: two lessons have the same id. Ask Claude to fix the file.`);

    let status: LessonStatus = "requested";
    if ((LESSON_STATUSES as readonly unknown[]).includes(rec.status)) status = rec.status as LessonStatus;
    else partProblem(b, `${at}: status "${String(rec.status)}" is not one of ${LESSON_STATUSES.join(", ")}. Showing it as requested.`);

    let sport: Sport = b.sport ?? "ski";
    if ((SPORTS as readonly unknown[]).includes(rec.sport)) sport = rec.sport as Sport;
    else partProblem(b, `${at}: sport "${String(rec.sport)}" is not ski or snowboard. Showing it as ${sport}.`);

    let date = text(rec.date);
    if (date !== null && !isDate(date)) {
      partProblem(b, `${at}: date "${date}" is not a date (yyyy-mm-dd). Showing it as not set.`);
      date = null;
    }
    let start = text(rec.start);
    if (start !== null && !isTime(start)) {
      partProblem(b, `${at}: time "${start}" is not a time (hh:mm). Showing it as not set.`);
      start = null;
    }
    if (date === null && status !== "requested") partProblem(b, `${at}: a ${status} lesson has no date. Only a requested lesson may have no date.`);

    const named = asList(rec.guests).map(text).filter((g): g is string => g !== null);
    const guests = [...new Set(named.filter((g) => known.has(g)))];
    if (guests.length !== named.length) partProblem(b, `${at}: names an unknown guest or names someone twice. Showing only the people in the list.`);
    const most = rules.maxPeople;
    if (guests.length > most) partProblem(b, `${at}: ${guests.length} people; at most ${most} can be on a lesson, so it is priced for ${most}.`);

    const lesson: Lesson = { id, date, start, status, sport, guests };
    if (rec.minutes !== undefined && rec.minutes !== null) {
      if (isLength(rec.minutes)) lesson.minutes = rec.minutes;
      else partProblem(b, `${at}: length "${String(rec.minutes)}" is not a number of minutes from 1 to 1440. Showing your usual length.`);
    }
    for (const key of ["price", "base", "extra"] as const) {
      if (rec[key] === undefined || rec[key] === null) continue;
      if (isPrice(rec[key])) lesson[key] = rec[key];
      else partProblem(b, `${at}: ${PRICE_WORDS[key]} "${String(rec[key])}" is not a price from 0 to ${MAX_PRICE}. Using the price list.`);
    }
    const meet = text(rec.meeting_point);
    if (meet !== null) lesson.meeting_point = meet;
    if (rec.handoff !== undefined && rec.handoff !== null) {
      try {
        lesson.handoff = checkHandoff(rec.handoff);
      } catch (cause) {
        partProblem(b, `${at}: the commission can't be read. ${(cause as Error).message}. Showing it as your own lesson.`);
      }
    }
    b.slots.push(lesson);
  }
  if (dropped > 0) partProblem(b, LESSONS_LEFT_OUT);
  if (b.slots.length > MAX_LESSONS) partProblem(b, `There are ${b.slots.length} lessons; ${MAX_LESSONS} is the most per booking.`);
}

/** How a problem line names each stored price field. */
const PRICE_WORDS = { price: "price", base: "base price", extra: "extra person price" } as const;

/** Plain-words warning when the lessons no longer match what the draft was written for. */
function staleDraftWarning(b: Booking, currency: string): string | null {
  if (b.draft === null || b.draft_for === null) return null;
  if (b.draft_for === lessonsFingerprint(b, currency)) return null;
  return `This draft was written before the lessons changed. The total is now ${money(b.money.total, currency)}.`;
}

/** `rules`: the price table and the most people on a lesson, from settings.md. */
export function parseBooking(id: string, rawSource: string, rules: Rules): Booking {
  const source = lf(rawSource);
  const b = emptyBooking(id);
  const range = notesRange(source);
  b.notes = range === null ? "" : source.slice(range.start, range.end).trim();
  if (!isSafeId(id)) {
    b.problems.push("The file name must be lowercase letters, digits and dashes. Rename the file; changes from this page are switched off until then.");
  }

  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = parseYaml(split(source).front) ?? {};
    if (typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The top of the file is not a list of fields");
    raw = parsed as Record<string, unknown>;
  } catch (cause) {
    const why = cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
    b.problems.push(`The top of the file can't be read (${why}). Ask Claude to fix the file.`);
    b.unreadable = true;
    return b;
  }

  if (!isFormat2(raw)) {
    raw = upgradeV1(raw, rules).front;
    b.legacy = true;
  }
  const client = text(raw.client);
  if (client === null) b.problems.push("There is no client name. Showing the file name instead.");
  else b.client = client;

  if (raw.whatsapp !== undefined && raw.whatsapp !== null && text(raw.whatsapp) === null) {
    b.problems.push("The WhatsApp number can't be read.");
  }
  b.whatsapp = text(raw.whatsapp);
  if (b.whatsapp !== null && whatsappDigits(b.whatsapp) === null) {
    b.problems.push("The WhatsApp number has no country code. Add the country code (for example +44).");
  }
  b.email = text(raw.email);
  b.draft = text(raw.draft);
  b.draft_by = readDraftBy(raw.draft_by);
  if (raw.draft_for !== undefined && raw.draft_for !== null) {
    if (typeof raw.draft_for === "string") b.draft_for = raw.draft_for;
    else b.problems.push("The draft_for field can't be read, so the draft is shown as current.");
  }
  const reply = readReplyTo(raw.reply_to);
  if (reply === "bad") b.problems.push("The reply_to field (the message the draft answers) can't be read, so no message is tagged.");
  else b.reply_to = reply;
  b.sample = raw.sample === true;
  b.created = text(raw.created);
  b.updated = text(raw.updated);

  if (raw.sport === undefined || raw.sport === null) {
    b.problems.push("There is no sport. Pick ski or snowboard.");
  } else if ((SPORTS as readonly unknown[]).includes(raw.sport)) {
    b.sport = raw.sport as Sport;
  } else {
    b.problems.push(`Sport "${String(raw.sport)}" is not ski or snowboard. Pick one.`);
  }

  readGuests(raw, b);
  readChats(raw, b);
  readSlots(raw, b, rules);

  const active = b.slots.filter((s) => s.status !== "cancelled");
  b.status = bookingStatus(b.slots);
  const used = new Set(active.map((s) => s.sport));
  b.sports = used.size > 0 ? SPORTS.filter((s) => used.has(s)) : b.sport === null ? [] : [b.sport];
  b.people = Math.min(Math.max(0, ...active.map((s) => s.guests.length)), rules.maxPeople);
  b.lessons = active.length;
  b.money = bookingMoney(b.slots, rules);
  b.draftWarning = staleDraftWarning(b, rules.currency);
  if (b.legacy) b.problems.push(LEGACY_PROBLEM);
  return b;
}

/** Change only the named top-level keys; every other byte stays as it was, each line keeping its own ending. */
export function patchBookingText(source: string, patch: Record<string, unknown>, opts: { removeKeys?: string[] } = {}): string {
  split(lf(source)); // throws the plain-words error when the frontmatter is missing or not closed
  const all = rawLines(source);
  const close = all.findIndex((l, i) => i > 0 && l.text.startsWith("---"));
  const lines = all.slice(1, close);
  /** The last line of the value that starts at `at`: a value may continue on indented, "- " or blank lines. Trailing blank lines stay put. */
  const valueEnd = (at: number): number => {
    let last = at;
    for (let j = at + 1; j < lines.length; j += 1) {
      if (lines[j].text.trim() === "") continue;
      if (!/^(\s|- )/.test(lines[j].text)) break;
      last = j;
    }
    return last;
  };
  for (const key of opts.removeKeys ?? []) {
    if (!/^[a-z_]+$/.test(key)) throw new Error(`Bad field name ${key}`);
    const at = lines.findIndex((l) => new RegExp(`^${key}\\s*:`).test(l.text));
    if (at !== -1) lines.splice(at, valueEnd(at) - at + 1);
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (!/^[a-z_]+$/.test(key)) throw new Error(`Bad field name ${key}`);
    const text = `${key}: ${JSON.stringify(value)}`;
    const keyLine = new RegExp(`^${key}\\s*:`);
    const at = lines.findIndex((l) => keyLine.test(l.text));
    if (at === -1) {
      lines.push({ text, eol: lines.length > 0 ? lines[lines.length - 1].eol : all[close].eol || "\n" });
      continue;
    }
    lines.splice(at, valueEnd(at) - at + 1, { text, eol: lines[at].eol });
  }
  const join = (ls: RawLine[]) => ls.map((l) => l.text + l.eol).join("");
  return join([all[0], ...lines, ...all.slice(close)]);
}

/** Add a dated line under "## Notes", creating the section if it is missing. Every existing line keeps its own ending. */
export function appendNote(source: string, note: string, date: string): string {
  const entry = `- ${date}: ${note.replace(/\s*\n\s*/g, " ").trim()}`;
  const lines = rawLines(source);
  const join = (ls: RawLine[]) => ls.map((l) => l.text + l.eol).join("");
  const heading = lines.findIndex((l) => NOTES.test(l.text));
  if (heading === -1) {
    const eol = source.match(/\r?\n(?=[^\n]*$)/)?.[0] ?? source.match(/\r?\n/)?.[0] ?? "\n";
    const base = /\n$/.test(source) ? source : `${source}${eol}`;
    return `${base}${eol}## Notes${eol}${eol}${entry}${eol}`;
  }
  // The section runs to the next "## " line; the new line goes after its last non-blank line.
  let end = lines.findIndex((l, i) => i > heading && l.text.startsWith("## "));
  if (end === -1) end = lines.length;
  let last = heading;
  for (let i = heading + 1; i < end; i += 1) if (lines[i].text.trim() !== "") last = i;
  // A line with no ending can only be the file's last: it gets the ending of the line before it.
  const endingOf = (i: number): string => lines[i].eol || (i > 0 ? lines[i - 1].eol : "") || "\n";
  const eol = endingOf(last);
  lines[last].eol = eol;
  let at = last + 1;
  if (last === heading) {
    // An empty section: one blank line, then the note.
    if (at < end && lines[at].text.trim() === "") {
      lines[at].eol = endingOf(at);
      at += 1;
    } else {
      lines.splice(at, 0, { text: "", eol });
      at += 1;
      end += 1;
    }
  }
  lines.splice(at, 0, { text: entry, eol: lines[at - 1].eol });
  // Into an empty section that is followed by another: keep one blank line before that one.
  if (last === heading && at + 1 < lines.length && lines[at + 1].text.startsWith("## ")) lines.splice(at + 1, 0, { text: "", eol: lines[at].eol });
  return join(lines);
}

/** Text of a new booking file (format 2): the client is the first person, no lessons yet. */
export function newBookingText(fields: { client: string; sport: Sport | null; whatsapp: string | null; now: string }): string {
  const guests: Guest[] = [{ id: "g1", name: fields.client, whatsapp: fields.whatsapp, level: null }];
  const lines = [
    "---",
    "format: 2",
    `client: ${JSON.stringify(fields.client)}`,
    `whatsapp: ${JSON.stringify(fields.whatsapp)}`,
    `sport: ${JSON.stringify(fields.sport)}`,
    `guests: ${JSON.stringify(guests)}`,
    "slots: []",
    "draft: null",
    "email: null",
    "sample: false",
    `created: ${JSON.stringify(fields.now)}`,
    `updated: ${JSON.stringify(fields.now)}`,
    "---",
    "",
    "## Notes",
    "",
  ];
  return lines.join("\n");
}
