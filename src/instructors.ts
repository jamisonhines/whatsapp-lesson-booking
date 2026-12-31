// The instructors file: who lessons are handed to or come from, and the
// commission percent. YAML frontmatter plus a short body. Pure: no file access.
import { PERCENT_ERROR, frontmatter, isInstructorId, isPercent, tidyName } from "./booking";
import { parseAllDocuments, stringify } from "yaml";
import { EMAIL_SHAPE } from "./email-find";
import { NAME_MAX } from "./lessons";
import { slugify } from "./slug";
import { waLink } from "./wa-link";
import { whatsappDigits } from "./whatsapp";

export type Instructor = {
  id: string;
  name: string;
  percent: number | null;
  sample: boolean;
  whatsapp: string | null;
  /** Their Google address, in small letters: who the shared times are shared with. */
  google: string | null;
  /** The id of the calendar their times come from; null: the one of their Google address. */
  their_calendar: string | null;
  /** What the file has for these two where it can't be used, so saving something else doesn't lose it. */
  unread?: { google?: unknown; their_calendar?: unknown };
};
/** Deleted: the name their lessons still show, and an id nobody else gets. */
export type PastInstructor = { id: string; name: string };
/** `percent` null on an instructor means the default. `past`: left out while nobody is. */
export type InstructorBook = { default_percent: number; instructors: Instructor[]; past?: PastInstructor[] };

const DEFAULT_PERCENT = 20;
const NUMBER_ERROR = "The WhatsApp number has no country code. Add the country code (for example +44).";
export const SHORT_NUMBER_ERROR = "That isn't a full WhatsApp number. Add the country code and the whole number (for example +44 7700 900123).";
/** Why a typed number can't be saved, or null when WhatsApp can open it. */
export function numberError(whatsapp: string): string | null {
  if (whatsappDigits(whatsapp) === null) return NUMBER_ERROR;
  return waLink(whatsapp) === null ? SHORT_NUMBER_ERROR : null;
}
const sameNumber = (name: string, other: string) => `${name} has the same WhatsApp number as ${other}.`;

const ADDRESS_MAX = 120;
/** A Google address as it is kept, or null when it isn't one. */
function addressOf(value: unknown): string | null {
  const a = typeof value === "string" ? value.trim().toLowerCase() : "";
  return a.length <= ADDRESS_MAX && EMAIL_SHAPE.test(a) ? a : null;
}
/** A calendar's id as Google writes it, or null when it isn't one. */
function calendarIdOf(value: unknown): string | null {
  const c = typeof value === "string" ? value.trim() : "";
  return c.length <= 500 && /^[^\s@]+@[^\s@]+$/.test(c) ? c : null;
}
const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

const BODY = "# Instructors\n\nChange this with `bb lessons instructor`.\n";

/**
 * Never throws: a bad value is left out or replaced, with a plain line in `problems`, and nothing is written over
 * the file while there is one. `numberProblems` are shown too but block nothing: a number is kept as written.
 * They also hold what is wrong with a Google address or calendar, which then reads as none.
 */
export function parseInstructors(md: string): { book: InstructorBook; problems: string[]; numberProblems: string[] } {
  const book: InstructorBook = { default_percent: DEFAULT_PERCENT, instructors: [] };
  const problems: string[] = [];
  const numberProblems: string[] = [];
  if (md.trim() === "") return { book, problems, numberProblems };
  let raw: Record<string, unknown>;
  try {
    raw = frontmatter(md);
  } catch (cause) {
    problems.push(`The instructors file can't be read (${(cause as Error).message.split("\n")[0]}). Ask Claude to fix the file.`);
    return { book, problems, numberProblems };
  }
  if (raw.default_percent !== undefined && raw.default_percent !== null) {
    if (isPercent(raw.default_percent)) book.default_percent = raw.default_percent;
    else problems.push(`${PERCENT_ERROR}. The default "${String(raw.default_percent)}" is read as ${DEFAULT_PERCENT}.`);
  }
  const list = raw.instructors ?? [];
  if (!Array.isArray(list)) problems.push("The instructors must be a list. Ask Claude to fix the file.");
  // The frontmatter as typed: an unquoted number would otherwise lose its + or leading 0.
  const typed = parseAllDocuments(md)[0];
  for (const [index, item] of (Array.isArray(list) ? list : []).entries()) {
    const r = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const name = typeof r.name === "string" ? tidyName(r.name) : "";
    if (!isInstructorId(r.id) || name === "") {
      problems.push("An instructor can't be read (it needs an id like giorgi and a name), so they are left out.");
      continue;
    }
    if (book.instructors.some((x) => x.id === r.id)) {
      problems.push(`Two instructors have the same id ${r.id}. Only the first is shown.`);
      continue;
    }
    let percent: number | null = null;
    if (r.percent !== undefined && r.percent !== null) {
      if (isPercent(r.percent)) percent = r.percent;
      else problems.push(`${PERCENT_ERROR}. ${name}'s "${String(r.percent)}" is read as the default.`);
    }
    const value = typeof r.whatsapp === "number" ? (typed?.getIn(["instructors", index, "whatsapp"], true) as { source?: string } | undefined)?.source : r.whatsapp;
    const whatsapp = (typeof value === "string" ? value.trim() : "") || null;
    if (whatsapp !== null) {
      const digits = whatsappDigits(whatsapp);
      const other = digits === null ? undefined : book.instructors.find((x) => whatsappDigits(x.whatsapp) === digits);
      if (digits === null) numberProblems.push(`${name}'s WhatsApp number has no country code. Add the country code (for example +44).`);
      else if (other !== undefined) numberProblems.push(sameNumber(name, other.name));
    }
    const google = addressOf(r.google);
    const their_calendar = calendarIdOf(r.their_calendar);
    const unread: Instructor["unread"] = {};
    if (google === null && !isBlank(r.google)) {
      unread.google = r.google;
      numberProblems.push(`${name}'s Google address isn't an email address, so it isn't used.`);
    }
    if (their_calendar === null && !isBlank(r.their_calendar)) {
      unread.their_calendar = r.their_calendar;
      numberProblems.push(`${name}'s their_calendar isn't a calendar's id, so it isn't used.`);
    }
    const twin = google === null ? undefined : book.instructors.find((x) => x.google === google);
    if (twin !== undefined) numberProblems.push(`${name} has the same Google address as ${twin.name}.`);
    book.instructors.push({ id: r.id, name, percent, sample: r.sample === true, whatsapp, google, their_calendar, ...(Object.keys(unread).length === 0 ? {} : { unread }) });
  }
  const past: PastInstructor[] = [];
  const gone = raw.past_instructors ?? [];
  if (!Array.isArray(gone)) problems.push("The past instructors must be a list. Ask Claude to fix the file.");
  for (const item of Array.isArray(gone) ? gone : []) {
    const r = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const name = typeof r.name === "string" ? tidyName(r.name) : "";
    if (!isInstructorId(r.id) || name === "") problems.push("A past instructor can't be read (it needs an id like giorgi and a name), so they are left out.");
    // One put back by hand is an instructor again.
    else if (!book.instructors.some((i) => i.id === r.id) && !past.some((i) => i.id === r.id)) past.push({ id: r.id, name });
  }
  if (past.length > 0) book.past = past;
  return { book, problems, numberProblems };
}

export function formatInstructors(book: InstructorBook): string {
  const written = (i: Instructor, key: "google" | "their_calendar") => {
    const value = i[key] ?? i.unread?.[key];
    return value === undefined ? {} : { [key]: value };
  };
  const instructors = book.instructors.map((i) => ({
    id: i.id,
    name: i.name,
    ...(i.percent === null ? {} : { percent: i.percent }),
    ...(i.sample ? { sample: true } : {}),
    ...(i.whatsapp === null ? {} : { whatsapp: i.whatsapp }),
    ...written(i, "google"),
    ...written(i, "their_calendar"),
  }));
  return `---\n${stringify({ default_percent: book.default_percent, instructors, ...(book.past?.length ? { past_instructors: book.past } : {}) })}---\n\n${BODY}`;
}

function checkName(name: string): string {
  const t = tidyName(name);
  if (t === "") throw new Error("Give the instructor a name");
  if (t.length > NAME_MAX) throw new Error(`A name must be at most ${NAME_MAX} characters`);
  return t;
}

function checkPercent(n: number): number {
  if (!isPercent(n)) throw new Error(PERCENT_ERROR);
  return n;
}

/** A typed number as it is saved: + and the digits; blank is none. Another instructor's is refused. */
function checkNumber(book: InstructorBook, whatsapp: string | null, name: string, id: string | null): string | null {
  if (whatsapp === null || whatsapp.trim() === "") return null;
  const error = numberError(whatsapp);
  if (error !== null) throw new Error(error);
  const digits = whatsappDigits(whatsapp);
  const other = book.instructors.find((i) => i.id !== id && whatsappDigits(i.whatsapp) === digits);
  if (other !== undefined) throw new Error(sameNumber(name, other.name));
  return `+${digits}`;
}

/** A typed Google address as it is saved; blank is none. Another instructor's is refused. */
export function checkGoogle(book: InstructorBook, google: string | null, id: string): string | null {
  if (isBlank(google)) return null;
  const address = addressOf(google);
  if (address === null) throw new Error("That isn't an email address.");
  // Sent again as it is, it is no change: the file may have it on two people.
  if (book.instructors.some((i) => i.id === id && i.google === address)) return address;
  const other = book.instructors.find((i) => i.id !== id && i.google === address);
  if (other !== undefined) throw new Error(`${other.name} already has that address.`);
  return address;
}

function checkCalendar(value: string | null): string | null {
  if (isBlank(value)) return null;
  const id = calendarIdOf(value);
  if (id === null) throw new Error("That isn't one of your Google calendars.");
  return id;
}

/** `percent`: their own rate; none, or the usual one, means they follow the usual. */
export function addInstructor(book: InstructorBook, name: string, percent: number | null = null, whatsapp: string | null = null): { book: InstructorBook; id: string } {
  const clean = checkName(name);
  const own = percent === null || checkPercent(percent) === book.default_percent ? null : percent;
  const number = checkNumber(book, whatsapp, clean, null);
  const base = slugify(clean, "instructor");
  let id = base;
  const taken = (x: string) => book.instructors.some((i) => i.id === x) || book.past?.some((i) => i.id === x);
  for (let n = 2; taken(id); n += 1) id = `${base}-${n}`;
  return { book: { ...book, instructors: [...book.instructors, { id, name: clean, percent: own, sample: false, whatsapp: number, google: null, their_calendar: null }] }, id };
}

export type InstructorChange = { name?: string; percent?: number | null; whatsapp?: string | null; google?: string | null; their_calendar?: string | null };

export function setInstructor(book: InstructorBook, id: string, change: InstructorChange): InstructorBook {
  const current = book.instructors.find((i) => i.id === id);
  if (current === undefined) throw new Error(`No instructor ${id}`);
  const next: Partial<Instructor> = {};
  if (change.name !== undefined) next.name = checkName(change.name);
  if (change.percent !== undefined) next.percent = change.percent === null ? null : checkPercent(change.percent);
  if (change.whatsapp !== undefined) next.whatsapp = checkNumber(book, change.whatsapp, next.name ?? current.name, id);
  const unread = { ...current.unread };
  if (change.google !== undefined) {
    next.google = checkGoogle(book, change.google, id);
    delete unread.google;
  }
  if (change.their_calendar !== undefined) {
    next.their_calendar = checkCalendar(change.their_calendar);
    delete unread.their_calendar;
  }
  if (current.unread !== undefined) next.unread = Object.keys(unread).length === 0 ? undefined : unread;
  return { ...book, instructors: book.instructors.map((i) => (i.id === id ? { ...i, ...next } : i)) };
}

/** Takes an instructor out. Their name and id always stay as past ones: a page still open may yet save a lesson with them. */
export function removeInstructor(book: InstructorBook, id: string): InstructorBook {
  const gone = book.instructors.find((i) => i.id === id);
  if (gone === undefined) throw new Error(`No instructor ${id}`);
  return { ...book, instructors: book.instructors.filter((i) => i.id !== id), past: [...(book.past ?? []), { id, name: gone.name }] };
}

export function setDefaultPercent(book: InstructorBook, n: number): InstructorBook {
  return { ...book, default_percent: checkPercent(n) };
}

/** The instructor's own percent, else the default. */
export function percentFor(book: InstructorBook, id: string): number {
  return book.instructors.find((i) => i.id === id)?.percent ?? book.default_percent;
}

/** The name the book gives an instructor, also a deleted one; an id the book doesn't know shows as itself. */
export function instructorName(book: InstructorBook | undefined, id: string): string {
  return (book?.instructors.find((i) => i.id === id) ?? book?.past?.find((i) => i.id === id))?.name ?? id;
}
