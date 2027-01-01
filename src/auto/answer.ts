// The auto drafter's JSON answer, and what of it may be applied. The AI has read a client's own
// words, so nothing it asks for is trusted: planApply lets through only a new requested or offered
// lesson, or a new date, start or Offered on a lesson that is still requested or offered and has no
// calendar invite (moving it would have Google email the client). Other wishes are listed for the
// instructor; a wrong time or person refuses the whole run. Pure.
import { isDate, SPORTS, type Booking, type Lesson, type LessonStatus, type Sport } from "../booking";
import { cleanReply, MAX_DRAFT } from "../draft";
import { lessonLength, shortDate, startsText } from "../format";
import { MAX_LESSONS } from "../price";
import type { Rules } from "../rules";
import type { SlotView } from "./inputs";

export type AutoAnswer = { reply: string | null; noReplyReason: string | null; changes: unknown[]; note: string | null; leftForYou: string | null };
export type LessonPoint = { date: string | null; start: string | null; status: LessonStatus };
export type ApplyPlan = {
  adds: { date: string | null; start: string | null; sport: Sport; guests: string[]; status: "requested" | "offered" }[];
  sets: { lesson: string; before: LessonPoint; after: LessonPoint }[];
  leftForYou: string[];
};

/** The most lesson changes one answer may hold. */
export const MAX_CHANGES = 10;
const NOTE_MAX = 300;
const LEFT_MAX = 500;

const UNREADABLE = "The AI's answer could not be read.";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The JSON object in the output: the whole of it, a ```json fence, or from the first { to the last }. */
export function jsonObject(output: string): Record<string, unknown> {
  const fence = /```(?:json)?[ \t]*\n([\s\S]*?)\n[ \t]*```/i.exec(output);
  const braces = /\{[\s\S]*\}/.exec(output);
  for (const text of [output, fence?.[1], braces?.[0]]) {
    if (text === undefined) continue;
    try {
      const value: unknown = JSON.parse(text);
      if (isObject(value)) return value;
    } catch {
      // Try the next way of finding it.
    }
  }
  throw new Error(UNREADABLE);
}

/** A text field that may be null or left out. */
function optionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(UNREADABLE);
  return value;
}

/** One line of at most `max` characters, or null when nothing is left. */
function oneLine(value: unknown, max: number): string | null {
  const text = optionalText(value);
  if (text === null) return null;
  return cleanReply(text).replace(/\s+/g, " ").slice(0, max).trimEnd() || null;
}

export function parseAutoAnswer(output: string): AutoAnswer {
  const raw = jsonObject(output);
  // `reply` must be there: an object without it is not an answer.
  if (raw.reply === undefined) throw new Error(UNREADABLE);
  const written = optionalText(raw.reply);
  const reply = written === null ? null : cleanReply(written);
  if (reply === "") throw new Error("The AI's reply was empty.");
  // Never cut: a cut reply could lose the time it offers.
  if (reply !== null && reply.length > MAX_DRAFT) throw new Error("The AI's reply was too long.");
  const changes = raw.lessons ?? [];
  if (!Array.isArray(changes)) throw new Error(UNREADABLE);
  return { reply, noReplyReason: oneLine(raw.no_reply_reason, NOTE_MAX), changes, note: oneLine(raw.note, NOTE_MAX), leftForYou: oneLine(raw.left_for_you, LEFT_MAX) };
}

/** Ends the whole run, in plain words. */
class Refusal extends Error {}
const refuse = (why: string): never => {
  throw new Refusal(why);
};

const given = (v: unknown) => v !== undefined && v !== null && v !== false;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** The statuses only the instructor may set, and the lessons only the instructor may change. */
const HIS: LessonStatus[] = ["booked", "done", "paid", "cancelled"];

/** What the AI wanted, from our own words only: its text is never repeated, only an id shaped like a lesson's. */
function wanted(word: unknown, lesson: unknown): string {
  const id = typeof lesson === "string" && /^l\d{1,4}$/.test(lesson) ? lesson : "a lesson";
  switch (word) {
    case "book":
    case "booked":
      return `Wanted to book ${id}`;
    case "cancel":
    case "cancelled":
      return `Wanted to cancel ${id}`;
    case "delete":
    case "remove":
      return `Wanted to remove ${id}`;
    case "done":
    case "paid":
      return `Wanted to mark ${id} ${word}`;
    default:
      return "Wanted to make a change it may not";
  }
}

/** A field that is a date or start as written, or null when left out; any other type refuses. */
function textOrNull(value: unknown, why: string): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : refuse(why);
}

export type Now = { date: string; time: string };

/**
 * What of the answer may be applied to `b`, or why none of it may. `slots` and `window` are what the
 * drafter was shown, `checked` false when the calendar could not be read, `now` the clock in
 * settings.md's time zone (utcToWall), and `invited` the ids of `b`'s lessons that have (or may
 * have) a calendar invite: a new date or start on one is only listed, never applied.
 */
export function planApply(
  answer: AutoAnswer,
  b: Booking,
  slots: SlotView[],
  window: { from: string; to: string },
  checked: boolean,
  rules: Rules,
  now: Now,
  invited: ReadonlySet<string>,
): { plan: ApplyPlan } | { refused: string } {
  const plan: ApplyPlan = { adds: [], sets: [], leftForYou: [] };
  const left = (line: string) => {
    if (!plan.leftForYou.includes(line)) plan.leftForYou.push(line);
  };
  /** Dates with a start this run already uses, and lessons it already sets. */
  const used = new Set<string>();
  const changed = new Set<string>();

  const readDate = (value: unknown) => {
    const date = textOrNull(value, "A lesson's date could not be read.");
    return date === null || isDate(date) ? date : refuse("A lesson's date could not be read.");
  };
  const readStart = (value: unknown) => {
    const why = `Lessons start at ${startsText(rules.starts)} only.`;
    const start = textOrNull(value, why);
    return start === null || rules.starts.includes(start) ? start : refuse(why);
  };

  /** A new or changed lesson's time: inside what is known, not past, and free. `self` is the lesson being set. */
  const checkTime = (date: string | null, start: string | null, status: LessonStatus, self: string | null) => {
    if (status === "offered" && (date === null || start === null)) refuse("An offered lesson needs a date and a time.");
    if (date === null) return;
    const when = start === null ? shortDate(date) : `${shortDate(date)} ${start}`;
    if (date < window.from || date < now.date) refuse(`${shortDate(date)} is in the past.`);
    if (date > window.to) refuse(`${shortDate(date)} is past the days whose free times are known.`);
    if (date === now.date && start !== null && start <= now.time) refuse(`${when} is in the past.`);
    if (!checked) refuse("Your calendar could not be checked, so no date can be set.");
    if (start === null) return;
    const slot = slots.find((s) => s.date === date && s.start === start);
    if (slot === undefined || slot.view === "taken" || slot.taken) refuse(`${when} is taken.`);
    // An own time is free only for the very lesson that holds it.
    const at = minutes(start);
    const holds = (l: Lesson) => l.status !== "cancelled" && l.date === date && l.start !== null && minutes(l.start) < at + rules.lessonMinutes && at < minutes(l.start) + lessonLength(l, rules.lessonMinutes);
    if (slot!.view === "own" && (self === null || b.slots.some((l) => l.id !== self && holds(l)))) refuse(`${when} already has a lesson on this booking.`);
    if (used.has(`${date} ${start}`)) refuse(`${when} is used twice.`);
    used.add(`${date} ${start}`);
  };

  const add = (c: Record<string, unknown>) => {
    const status = c.status === "requested" || c.status === "offered" ? c.status : refuse("A new lesson must be Requested or Offered.");
    const sport = SPORTS.find((s) => s === c.sport) ?? refuse("Sport must be ski or snowboard.");
    const date = readDate(c.date);
    const start = readStart(c.start);
    const people: unknown = c.people ?? b.guests.map((g) => g.id);
    const stranger = "A person on a new lesson is not on this booking.";
    if (!Array.isArray(people) || (c.people != null && people.length === 0)) refuse(stranger);
    const guests = [...new Set((people as unknown[]).map((p) => b.guests.find((g) => g.id === p)?.id ?? refuse(stranger)))];
    if (guests.length > rules.maxPeople) refuse(`${rules.maxPeople} people is the most per lesson.`);
    // Lessons with no date yet are never duplicates: clients ask for several before the days are settled.
    if (date !== null && b.slots.some((l) => l.status !== "cancelled" && l.date === date && l.start === start)) refuse("That lesson is already on the booking.");
    checkTime(date, start, status, null);
    plan.adds.push({ date, start, sport, guests, status });
    if (b.slots.length + plan.adds.length > MAX_LESSONS) refuse(`${MAX_LESSONS} lessons is the most per booking.`);
  };

  const set = (c: Record<string, unknown>) => {
    const lesson = b.slots.find((l) => l.id === c.lesson) ?? refuse("There is no such lesson on this booking.");
    if (HIS.includes(lesson.status)) return left(`Wanted to change ${lesson.id}, which is ${lesson.status}`);
    // The lesson's own status written back is no change.
    if (given(c.status) && c.status !== lesson.status && c.status !== "offered") refuse("A lesson can only be set to Offered.");
    if (given(c.sport) && c.sport !== lesson.sport) left(`Wanted to change the sport of ${lesson.id}`);
    const before: LessonPoint = { date: lesson.date, start: lesson.start, status: lesson.status };
    const after: LessonPoint = {
      date: readDate(c.date) ?? before.date,
      // An odd start already in the file may be echoed back.
      start: c.start === before.start ? before.start : (readStart(c.start) ?? before.start),
      status: c.status === "offered" ? "offered" : before.status,
    };
    // The sync would move the invite's event, and Google would email the client.
    if (invited.has(lesson.id) && (after.date !== before.date || after.start !== before.start)) return left(`Wanted to move ${lesson.id}, which has a calendar invite`);
    if (after.date === before.date && after.start === before.start && after.status === before.status) return;
    // Only the usual starts are known to be free or not.
    if (lesson.minutes !== undefined || (lesson.start !== null && !rules.starts.includes(lesson.start))) return left(`Wanted to change ${lesson.id}, which has its own time`);
    if (changed.has(lesson.id)) refuse(`${lesson.id} is changed twice.`);
    changed.add(lesson.id);
    checkTime(after.date, after.start, after.status, lesson.id);
    plan.sets.push({ lesson: lesson.id, before, after });
  };

  /** One change: what only the instructor may do is listed and left out, the rest is checked. */
  const change = (c: unknown) => {
    if (!isObject(c)) return refuse("A lesson change could not be read.");
    const { action, ...fields } = c;
    if (action !== "add" && action !== "set") return left(wanted(action, c.lesson));
    if (given(c.delete) || given(c.remove)) return left(wanted("remove", c.lesson));
    if (HIS.includes(c.status as LessonStatus)) return left(action === "add" ? `Wanted to add a ${c.status} lesson` : wanted(c.status, c.lesson));
    // Who the lesson is for would be a guess, so the whole add is left.
    if (action === "add" && given(c.guests)) return left("Wanted to change who is on a lesson");
    // Anything else it may not change is listed; the rest of the change still applies.
    const id = typeof c.lesson === "string" && /^l\d{1,4}$/.test(c.lesson) ? c.lesson : "a lesson";
    const allowed = action === "add" ? ["date", "start", "sport", "people", "status"] : ["lesson", "date", "start", "status", "sport"];
    for (const [key, value] of Object.entries(fields)) {
      if (!given(value) || allowed.includes(key)) continue;
      if (key === "price") left("Wanted to change a price");
      else if (key === "level") left("Wanted to change a level");
      else if (key === "people" || key === "guests") left(`Wanted to change who is on ${id}`);
      else left("Wanted to change something else");
    }
    if (action === "add") add(c);
    else set(c);
  };

  try {
    if (answer.changes.length > MAX_CHANGES) refuse(`Too many changes at once (${MAX_CHANGES} is the most).`);
    for (const c of answer.changes) change(c);
  } catch (cause) {
    if (cause instanceof Refusal) return { refused: cause.message };
    throw cause;
  }
  return { plan };
}

const STATUS_WORD = (status: LessonStatus) => status.charAt(0).toUpperCase() + status.slice(1);
const when = (date: string, start: string | null) => (start === null ? shortDate(date) : `${shortDate(date)} ${start}`);

/** The booking note for an applied plan: what was added and set, then the AI's own line. null with neither. */
export function noteText(plan: ApplyPlan, note: string | null): string | null {
  const did = [
    ...plan.adds.map((a) => `added ${a.date === null ? "a lesson with no date yet" : when(a.date, a.start)} (${STATUS_WORD(a.status)})`),
    ...plan.sets.map(({ lesson, before, after }) => {
      if (after.date !== null && (after.date !== before.date || after.start !== before.start)) return `moved ${lesson} to ${when(after.date, after.start)} (${STATUS_WORD(after.status)})`;
      return `set ${lesson}${after.date === null ? "" : ` on ${when(after.date, after.start)}`} to ${STATUS_WORD(after.status)}`;
    }),
  ];
  const parts = [...(did.length === 0 ? [] : [`${did.join("; ")}.`]), ...(note === null ? [] : [note])];
  return parts.length === 0 ? null : `Auto: ${parts.join(" ")}`;
}
