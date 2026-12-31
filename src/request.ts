// The messages two instructors pass a lesson on with: a request, its answer, the details, and calling
// it off. Plain words anyone can read; the page reads them too. A block counts only when writing it
// again from what was read gives the same words, so a card never says something else than its message.
// Pure: no files. The page uses it too.
import { LEVELS, SPORTS, isDate, isPercent, isPrice, isTime, tidyName, type Level, type Sport } from "./booking";
import type { ChatMessage } from "./chat";
import { LEVEL_LABEL } from "./format";

/** `levels`: one per person, null while not known. `end`: the lesson lasts as long as the sender's do. */
export type TermLesson = { date: string; start: string; end: string; sport: Sport; people: number; levels: (Level | null)[]; price: number };
export type Terms = { code: string; lessons: TermLesson[]; currency: string; percent: number };
export type DetailLesson = Omit<TermLesson, "people" | "levels"> & { who: { name: string; level: Level | null }[]; meet: string | null };
export type Details = Omit<Terms, "lessons"> & { client: string; whatsapp: string; lessons: DetailLesson[] };

/** What one message says. `terms`, `details` null: its words were changed, so nothing in it can be used. */
export type Said =
  | { kind: "request"; code: string; terms: Terms | null }
  | { kind: "details"; code: string; details: Details | null }
  | { kind: "yes" | "no" | "off"; code: string };

/** A draft's limit. */
export const MESSAGE_MAX = 4000;
const TOO_LONG = `This message would be longer than ${MESSAGE_MAX} characters. Send fewer lessons at a time.`;

/** Letters and digits that don't look alike, and no vowels, so a code is never a word. */
const LETTERS = "CDFGHJKMNPQRTVWXY2346789";
const CODE = `[${LETTERS}]{5}`;
export const isCode = (value: string): boolean => new RegExp(`^${CODE}$`).test(value);
export function newCode(): string {
  return Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join("");
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Fri 15 Jan 2027" */
export function longDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const cents = (n: number): number => Math.round(n * 100) / 100;
const amount = (n: number, currency: string): string => `${Number.isInteger(cents(n)) ? cents(n) : cents(n).toFixed(2)} ${currency}`;
type Priced = { percent: number; lessons: { price: number }[] };
export const totalOf = (t: Priced): number => cents(t.lessons.reduce((sum, l) => sum + l.price, 0));
/** Rounded per lesson, as the Commission tab counts it. */
export const cutOf = (t: Priced): number => cents(t.lessons.reduce((sum, l) => sum + Math.round(l.price * t.percent) / 100, 0));

const UNKNOWN = "not known";
const levelText = (level: Level | null): string => (level === null ? UNKNOWN : LEVEL_LABEL[level].toLowerCase());
const levelFrom = (text: string): Level | null | undefined => (text === UNKNOWN ? null : LEVELS.find((l) => levelText(l) === text));

const lessonLine = (l: Omit<TermLesson, "levels">, n: number, currency: string): string =>
  `${n}. ${longDay(l.date)}, ${l.start} to ${l.end}, ${l.sport}, ${l.people} ${l.people === 1 ? "person" : "people"}, ${amount(l.price, currency)}`;
const totalLine = (t: Priced & { currency: string }): string =>
  `Total ${amount(totalOf(t), t.currency)}. My cut is ${t.percent}% (${amount(cutOf(t), t.currency)}), you keep ${amount(totalOf(t) - cutOf(t), t.currency)}.`;

const requestHead = (code: string) => `Lesson request ${code}`;
const detailsHead = (code: string) => `Lesson details ${code}`;

const fits = (text: string): string => {
  if (text.length > MESSAGE_MAX) throw new Error(TOO_LONG);
  return text;
};

/** From the header to the Total line: the part that must stay as it is. */
function requestBlock(t: Terms): string {
  const lessons = t.lessons.map((l, i) => [lessonLine(l, i + 1, t.currency), ...(l.levels.every((x) => x === null) ? [] : [`Levels: ${l.levels.map(levelText).join(", ")}`])].join("\n"));
  return [requestHead(t.code), ...lessons, totalLine(t)].join("\n\n");
}
function detailsBlock(d: Details): string {
  const lessons = d.lessons.map((l, i) =>
    [
      lessonLine({ ...l, people: l.who.length }, i + 1, d.currency),
      `On it: ${l.who.map((p) => (p.level === null ? p.name : `${p.name} (${levelText(p.level)})`)).join(", ")}`,
      ...(l.meet === null ? [] : [`Meet: ${l.meet}`]),
    ].join("\n"),
  );
  return [detailsHead(d.code), `Client: ${d.client}\nNumber: ${d.whatsapp}`, ...lessons, totalLine(d)].join("\n\n");
}

const question = (code: string) => `Are you free? Answer "yes ${code}" or "no ${code}". The name and number come once it is confirmed.`;
export const writeRequest = (t: Terms): string => fits(`${requestBlock(t)}\n\n${question(t.code)}`);
export const writeDetails = (d: Details): string => fits(detailsBlock(d));
export const writeAnswer = (code: string, yes: boolean): string => `${requestHead(code)}: ${yes ? "yes, I'm free." : "no, I can't."}`;
export const writeOff = (code: string): string => `${requestHead(code)}: called off.`;

/** What a name may not hold in a message: the commas and brackets between names, and line breaks. */
export function personNames(people: { id: string; name: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const p of people) {
    const plain = tidyName(p.name.normalize("NFC").replace(/[,()]/g, " ")) || "Person";
    let name = plain;
    for (let n = 2; used.has(name); n += 1) name = `${plain} ${n}`;
    used.add(name);
    out.set(p.id, name);
  }
  return out;
}

/** The lines with something on them, spaces evened out. */
const linesOf = (text: string): string[] => text.normalize("NFC").split(/\r?\n/).map((l) => l.trim().replace(/\s+/g, " ")).filter((l) => l !== "");

const LESSON = /^\d+\. [A-Z][a-z]{2} (\d{1,2}) ([A-Z][a-z]{2}) (\d{4}), (\d\d:\d\d) to (\d\d:\d\d), ([a-z]+), (\d{1,2}) (?:person|people), (\d+(?:\.\d\d)?) [A-Z]{3}$/;
const TOTAL = /^Total \d+(?:\.\d\d)? ([A-Z]{3})\. My cut is (\d+(?:\.\d+)?)% /;

function readLesson(line: string): Omit<TermLesson, "levels"> | null {
  const m = LESSON.exec(line);
  if (m === null) return null;
  const [, day, month, year, start, end, sport, people, price] = m;
  const date = `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  const lesson = { date, start, end, sport: sport as Sport, people: Number(people), price: Number(price) };
  return isDate(date) && isTime(start) && isTime(end) && SPORTS.includes(lesson.sport) && lesson.people > 0 && isPrice(lesson.price) ? lesson : null;
}

/** The currency and percent of the Total line, and the lines between the header and it. */
function readBlock(lines: string[], head: number): { body: string[]; currency: string; percent: number } | null {
  const end = lines.findIndex((l, i) => i > head && l.startsWith("Total "));
  const m = end === -1 ? null : TOTAL.exec(lines[end]);
  if (m === null || !isPercent(Number(m[2]))) return null;
  return { body: lines.slice(head + 1, end + 1), currency: m[1], percent: Number(m[2]) };
}

/** True when `written` is word for word the block in the message. */
const isBlock = (written: string, head: string, body: string[]): boolean => JSON.stringify(linesOf(written)) === JSON.stringify([head, ...body]);

function readTerms(lines: string[], head: number, code: string): Terms | null {
  const block = readBlock(lines, head);
  if (block === null) return null;
  const lessons: TermLesson[] = [];
  for (const line of block.body.slice(0, -1)) {
    const last = lessons.at(-1);
    if (line.startsWith("Levels: ") && last !== undefined) {
      const levels = line.slice(8).split(", ").map(levelFrom);
      if (levels.length !== last.people || levels.includes(undefined)) return null;
      last.levels = levels as (Level | null)[];
      continue;
    }
    const lesson = readLesson(line);
    if (lesson === null) return null;
    lessons.push({ ...lesson, levels: Array.from({ length: lesson.people }, () => null) });
  }
  const terms: Terms = { code, lessons, currency: block.currency, percent: block.percent };
  return lessons.length > 0 && isBlock(requestBlock(terms), lines[head], block.body) ? terms : null;
}

function readDetails(lines: string[], head: number, code: string): Details | null {
  const block = readBlock(lines, head);
  if (block === null) return null;
  const [client, number, ...rest] = block.body.slice(0, -1);
  if (!client?.startsWith("Client: ") || !number?.startsWith("Number: ")) return null;
  const lessons: DetailLesson[] = [];
  for (const line of rest) {
    const last = lessons.at(-1);
    if (line.startsWith("On it: ") && last !== undefined) {
      for (const part of line.slice(7).split(", ")) {
        const m = /^([^()]+?)(?: \(([^()]+)\))?$/.exec(part);
        const level = m?.[2] === undefined ? null : levelFrom(m[2]);
        if (m === null || level === undefined) return null;
        last.who.push({ name: m[1], level });
      }
      continue;
    }
    if (line.startsWith("Meet: ") && last !== undefined) {
      last.meet = line.slice(6);
      continue;
    }
    const lesson = readLesson(line);
    if (lesson === null) return null;
    const { people: _, ...when } = lesson;
    lessons.push({ ...when, who: [], meet: null });
  }
  const details: Details = { code, currency: block.currency, percent: block.percent, client: client.slice(8), whatsapp: number.slice(8), lessons };
  return lessons.length > 0 && isBlock(detailsBlock(details), lines[head], block.body) ? details : null;
}

const HEAD = new RegExp(`^Lesson (request|details) (${CODE})$`);
/** As the page writes it: with other words ("yes, but only the first day") a person has to read it. Called off counts with a reason behind it. */
const ANSWER = new RegExp(`^Lesson request (${CODE}): (?:(yes), I['\u2019]m free\\.?|(no), I can['\u2019]t\\.?|(called off)\\b[^?]*)$`);
/** Typed by hand: "yes K7QM2" alone on a line. */
const TYPED = new RegExp(`^(yes|no)[\\s,:]+(${CODE})[^\\p{L}\\p{N}?]*$`, "iu");

/** What a message says about a lesson request; null when it is an ordinary message. */
export function readMessage(text: string | null): Said | null {
  if (text === null) return null;
  const lines = linesOf(text);
  const heads = lines.flatMap((l, i) => (HEAD.test(l) ? [i] : []));
  if (heads.length > 0) {
    const [, kind, code] = HEAD.exec(lines[heads[0]])!;
    const one = heads.length === 1;
    return kind === "request" ? { kind, code, terms: one ? readTerms(lines, heads[0], code) : null } : { kind: "details", code, details: one ? readDetails(lines, heads[0], code) : null };
  }
  for (const [i, line] of lines.entries()) {
    const answer = ANSWER.exec(line);
    const typed = answer === null ? TYPED.exec(line) : null;
    if (answer === null && typed === null) continue;
    const [, code, yes, no] = answer ?? [null, typed![2].toUpperCase(), ...(typed![1].toLowerCase() === "yes" ? ["yes"] : [undefined, "no"])];
    // More words after a yes can be a condition.
    if (yes !== undefined) return i === lines.length - 1 ? { kind: "yes", code: code! } : null;
    return { kind: no !== undefined ? "no" : "off", code: code! };
  }
  return null;
}

/** What someone added above or below a request or the details, line by line: the card has to show it. */
export function wordsAround(text: string): string[] {
  const lines = linesOf(text);
  const head = lines.findIndex((l) => HEAD.test(l));
  const end = lines.findIndex((l, i) => i > head && l.startsWith("Total "));
  if (head === -1 || end === -1) return [];
  const asks = question(HEAD.exec(lines[head])![2]);
  return [...lines.slice(0, head), ...lines.slice(end + 1)].filter((l) => l !== asks);
}

/** The terms the details carry, to hold beside the request's. */
export const termsOf = (d: Details): Terms => ({
  code: d.code,
  currency: d.currency,
  percent: d.percent,
  lessons: d.lessons.map(({ who, meet: _, ...l }) => ({ ...l, people: who.length, levels: who.map((p) => p.level) })),
});

/** The same lessons for the same money. A level that became known meanwhile is no change. */
export function sameTerms(a: Terms, b: Terms): boolean {
  const key = (t: Terms) => JSON.stringify([t.code, t.currency, t.percent, t.lessons.map((l) => [l.date, l.start, l.end, l.sport, l.people, l.price])]);
  return key(a) === key(b);
}

/** Null: nothing about it has been seen in the chat yet. `sent`: the details went. */
export type RequestState = "asked" | "yes" | "no" | "sent" | "off" | null;
/** `at`: when the last thing counted was said; "" for nothing yet. */
export type Standing = { state: RequestState; at: string };
export const NONE: Standing = { state: null, at: "" };
type Event = { kind: Said["kind"]; at: string };

/**
 * What a private chat says about one code, oldest first. `way` out: I asked, they answer; in: the other way round.
 * Only the one who asked can ask, send details or call off, and only the one who teaches can answer.
 * With `terms` (what was asked), a request or details with other lessons or money in it is not this one.
 */
export function saidIn(messages: ChatMessage[], way: "out" | "in", code: string, terms?: Terms): Event[] {
  return messages.flatMap((m): Event[] => {
    const said = readMessage(m.text);
    if (said === null || said.code !== code) return [];
    const answers = said.kind === "yes" || said.kind === "no";
    if (m.fromMe !== (answers ? way === "in" : way === "out")) return [];
    if (said.kind === "request" && (said.terms === null || (terms !== undefined && !sameTerms(said.terms, terms)))) return [];
    if (said.kind === "details" && (said.details === null || (terms !== undefined && !sameTerms(termsOf(said.details), terms)))) return [];
    return [{ kind: said.kind, at: m.at }];
  });
}

function next(state: RequestState, kind: Event["kind"]): RequestState {
  if (state === "off") return state;
  if (kind === "request") return state === null || state === "no" ? "asked" : state;
  if (kind === "details") return "sent";
  if (kind === "yes") return state === "sent" ? state : "yes";
  return kind;
}

/** Where it stands after these; what was said before the last thing counted changes nothing, so reading twice is safe. */
export function follow(was: Standing, events: Event[]): Standing {
  return events.filter((e) => e.at > was.at).sort((a, b) => a.at.localeCompare(b.at)).reduce((s, e) => ({ state: next(s.state, e.kind), at: e.at }), was);
}
