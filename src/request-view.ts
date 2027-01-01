// What the page says about a lesson request: where it stands, in words, and what else is on at that time.
// Pure: no files.
import type { Booking } from "./booking";
import type { ChatMessage } from "./chat";
import { endTime, lessonLength } from "./format";
import { instructorName, type InstructorBook } from "./instructors";
import { NONE, follow, readMessage, saidIn, type RequestState, type Said, type TermLesson } from "./request";
import type { RequestView } from "./requests";

type Block = { date: string; from: string | null; to: string | null; what: string };
const minutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** From and to in minutes; one that ends past midnight ends with the day. */
const span = (from: string, to: string): [number, number] => [minutes(from), minutes(to) > minutes(from) ? minutes(to) : 1440];
const meets = (a: [number, number], b: [number, number]) => a[0] < b[1] && b[0] < a[1];
/** How long they wrote it, also past midnight. */
export const lengthOf = (l: Pick<TermLesson, "start" | "end">): number => (minutes(l.end) - minutes(l.start) + 1440) % 1440 || 1440;

/** What he already has at the time of this lesson, one line each. `except`: the booking kept for this request. */
export function alsoOn(l: Pick<TermLesson, "date" | "start" | "end">, has: { rows: Booking[]; daysOff: Block[]; calendarBusy: Block[]; minutes: number }, except: string | null): string[] {
  const at = span(l.start, l.end);
  const lessons = has.rows.filter((b) => !b.sample && b.id !== except).flatMap((b) =>
    b.slots.flatMap((s) => {
      if (s.date !== l.date || s.start === null || s.status === "cancelled" || s.handoff?.way === "out") return [];
      const end = endTime(s.start, lessonLength(s, has.minutes))!;
      return meets(at, span(s.start, end)) ? [`${b.client}, ${s.start} to ${end} (${s.status})`] : [];
    }),
  );
  const blocks = [...has.daysOff, ...has.calendarBusy].flatMap((d) => {
    if (d.date !== l.date) return [];
    if (d.from === null || d.to === null) return [d.what];
    return meets(at, span(d.from, d.to)) ? [`${d.what}, ${d.from} to ${d.to}`] : [];
  });
  return [...new Set([...lessons, ...blocks])];
}

/** One lesson of a request he has not answered. `others`: the rest of that request, which the same yes or no is for. */
export type Ask = Pick<TermLesson, "date" | "start" | "end" | "sport" | "people" | "price"> & {
  key: string;
  instructor: string;
  name: string;
  code: string;
  currency: string;
  percent: number;
  others: { date: string; start: string }[];
  /** A day of the same request is over: a yes is for all of it, so it can only be declined. */
  late: boolean;
};
const when = (l: { date: string; start: string }) => `${l.date} ${l.start}`;

/** Every lesson he is asked about and has not answered, on a day that is not over, in order. */
export function toAnswer(requests: RequestView[], book: InstructorBook, today: string): Ask[] {
  return requests
    .filter((r) => r.way === "in" && r.state === "asked" && r.booking === null && r.wrote !== "no")
    .flatMap((r) =>
      r.terms.lessons.flatMap((l, i): Ask[] =>
        l.date < today ? [] : [{
          key: `${r.key} ${i}`, instructor: r.instructor, name: instructorName(book, r.instructor), code: r.code,
          date: l.date, start: l.start, end: l.end, sport: l.sport, people: l.people, price: l.price, currency: r.terms.currency, percent: r.terms.percent,
          others: r.terms.lessons.filter((_, n) => n !== i).map(({ date, start }) => ({ date, start })),
          late: r.terms.lessons.some((o) => o.date < today),
        }],
      ),
    )
    .sort((a, b) => when(a).localeCompare(when(b)));
}

/** Whether this lesson takes any of the time of a start of his, `length` minutes long. */
export const onStart = (l: Pick<TermLesson, "start" | "end">, start: string, length: number): boolean => meets(span(l.start, l.end), [minutes(start), minutes(start) + length]);

/** The word beside a lesson of his, by booking and lesson: "to Luka", "from Eka", or "asked Luka" while that is open. */
export function lessonTags(rows: Booking[], requests: RequestView[], book: InstructorBook): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const b of rows) {
    for (const s of b.slots) {
      if (s.handoff !== undefined) out.set(`${b.id}/${s.id}`, [`${s.handoff.way === "out" ? "to" : "from"} ${instructorName(book, s.handoff.instructor)}`]);
    }
  }
  const handed = new Set(out.keys());
  for (const r of requests) {
    // Not in their chat yet, or no longer open: nobody is asked.
    if (r.way !== "out" || r.handed || r.wrote === "off" || (r.state !== "asked" && r.state !== "yes")) continue;
    for (const l of r.lessons) {
      const key = `${r.booking}/${l}`;
      if (!handed.has(key)) out.set(key, [...(out.get(key) ?? []), `asked ${instructorName(book, r.instructor)}`]);
    }
  }
  return out;
}

/** Where a request of theirs stands: as kept, or as the messages in view say when nothing is kept yet. */
export const standing = (row: RequestView | null, messages: ChatMessage[], code: string): RequestState => (row === null ? follow(NONE, saidIn(messages, "in", code)).state : row.state);

/** The last message about each code, by who is asked: mine take any message, theirs only what they wrote. */
export function lastAbout(messages: ChatMessage[], mine: (code: string) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of messages) {
    const said = readMessage(m.text);
    if (said === null) continue;
    if (mine(said.code) || (!m.fromMe && said.kind !== "yes" && said.kind !== "no")) out.set(said.code, m.id);
  }
  return out;
}

/** My own request in one line. */
export function mineText(r: Pick<RequestView, "state" | "wrote" | "handed">, name: string): string {
  const unsent: Partial<Record<Said["kind"], string>> = {
    request: `The request to ${name} isn't sent yet.`,
    details: `The name and number for ${name} aren't sent yet.`,
    off: `Calling it off isn't sent to ${name} yet.`,
  };
  if (r.wrote !== null) return unsent[r.wrote] ?? "";
  if (r.state === "yes") return r.handed ? `${name} can take it and has the name and number.` : `${name} is free.`;
  if (r.state === "no") return r.handed ? `${name} can't after all.` : `${name} can't.`;
  if (r.state === "sent") return `${name} has the name and number.`;
  if (r.state === "off") return "Called off.";
  return `Asked ${name}. No answer yet.`;
}
