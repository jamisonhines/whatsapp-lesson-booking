// Lesson requests between instructors, the server's side: one small file per request, and the page's
// calls. Every call puts words in a chat's box or changes a booking after a tap; nothing here sends.
// Reading a chat (seen) only moves where a request stands. The messages themselves: request.ts.
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writeWhole } from "./auto/state";
import { appendNote, isInstructorId, isPercent, newBookingText, patchBookingText, PERCENT_ERROR, type Booking, type Guest, type Lesson, type Level } from "./booking";
import type { ChatMessage } from "./chat";
import { endTime, lessonLength, todayIn } from "./format";
import { lengthOf } from "./request-view";
import { NO_CARD, NO_CARD_NUMBER, instructorChatId } from "./instructor-chat";
import type { Instructor, InstructorBook } from "./instructors";
import { addGuest, checkPart, MAX_GUESTS, NAME_MAX, setHandoff, updateGuest, type Part } from "./lessons";
import { MAX_LESSONS } from "./price";
import {
  NONE, cutOf, follow, isCode, newCode, personNames, readMessage, saidIn, sameTerms, termsOf, totalOf, writeAnswer, writeDetails, writeOff, writeRequest,
  type Details, type RequestState, type Said, type Terms,
} from "./request";
import type { Rules } from "./rules";
import type { PlaceSettings } from "./settings";
import { createBookingFile, patchBooking, readBooking } from "./store";
import { whatsappDigits } from "./whatsapp";

type Way = "out" | "in";
type Kind = Said["kind"];
type Row = {
  way: Way;
  instructor: string;
  code: string;
  /** Mine when I asked; the one kept for it when I was asked, null until I accept. */
  booking: string | null;
  /** The booking's lessons, in the order of `terms`. */
  lessons: string[];
  terms: Terms;
  state: RequestState;
  at: string;
  /** Put in the chat's box and not seen in the chat yet. */
  wrote: { kind: Kind; text: string; at: string } | null;
  /** Mine: the lessons were handed over by it. */
  handed: boolean;
  /** Mine: the lessons that got the agreed price as their own; it goes again when they come back. */
  priced: string[];
  /** Theirs: the names and number are on the booking. */
  added: boolean;
  createdAt: string;
};
/** For the page. `wrote` without its words: they can hold a client's number. */
export type RequestView = Omit<Row, "wrote"> & { key: string; wrote: Kind | null };

const instructor = z.string().min(1).max(120).refine(isInstructorId);
const code = z.string().refine(isCode);
const KEY = /^(out|in)--([a-z0-9][a-z0-9-]*)--([A-Z0-9]{5})$/;
const key = z.string().max(140).regex(KEY);
const done = z.object({ ok: z.literal(true) });
const byKey = { input: z.object({ key }).strict(), output: done };
export const requestsContract = {
  /** Writes a request for these lessons in that instructor's box. */
  request_ask: {
    input: z.object({ id: z.string().min(1).max(120), lessons: z.array(z.string().regex(/^l\d{1,4}$/)).min(1).max(MAX_LESSONS), instructor, percent: z.number() }).strict(),
    output: done,
  },
  /** Yes keeps the lessons as a booking. The lessons and money come from the chat, never from the page. */
  request_answer: { input: z.object({ instructor, code, yes: z.boolean() }).strict(), output: done },
  /** The name and number: from here on the lessons are handed over. */
  request_details: byKey,
  request_off: byKey,
  /** They answered another way, such as a call. */
  request_said: { input: z.object({ key, yes: z.boolean() }).strict(), output: done },
  /** Puts the names and number of their message on the booking. */
  request_add: { input: z.object({ instructor, code }).strict(), output: done },
  /** Cancels the lessons kept for a request. */
  request_drop: byKey,
  /** Puts the last message in the box again. */
  request_again: byKey,
  /** Looks in every instructor's chat for a request he hasn't opened yet. The page asks when it opens. */
  request_look: { input: z.null(), output: done },
  /** Looks in the chats for answers to one booking's requests. */
  request_check: { input: z.object({ id: z.string().min(1).max(120) }).strict(), output: done },
};

export type RequestsDeps = {
  ownData: string;
  dir: () => Promise<string>;
  rules: () => Promise<Rules>;
  place: () => Promise<PlaceSettings>;
  book: () => Promise<InstructorBook>;
  whatsappOff: () => Promise<boolean>;
  /** The private chat with an instructor. */
  readChat: (chat: Booking) => Promise<{ state: string; note: string | null; messages: ChatMessage[] }>;
  /** A message in this chat on its way now, or maybe sent. */
  sending: (chatId: string) => Promise<"now" | "maybe" | null>;
  oneAtATime: <T>(queue: string, work: () => Promise<T>) => Promise<T>;
  changePart: (dir: string, id: string, op: (p: Part, b: Booking, rules: Rules) => Part) => Promise<Booking>;
  /** A dated line under the booking's notes. */
  note: (id: string, text: string) => Promise<unknown>;
  changed: () => void;
  /** The plugin is stopping. */
  stopped: () => boolean;
};

export const BOX_TAKEN = "There is an unsent message in their chat. Send it or clear it first.";
export const CHANGED_SINCE = "The lessons changed since you asked. Call it off and ask again.";
export const WORDS_CHANGED = "The words of this message were changed, so it can't be used. Ask them to send it again.";
export const NOT_IN_CHAT = "That message isn't among the newest ones in this chat. Ask them to send it again.";
export const GOING_OUT = "A message to them is on its way right now. Wait until it is sent, then try again.";
export const SAID_NO = "You said no to this one. Tap I can after all first.";
const GONE = "This request is no longer here.";
const COMING = ["requested", "offered", "booked"];
/** WhatsApp's times are whole seconds, and another Mac's clock may be a little behind. */
const CLOCK_MS = 60_000;
/** How long one look through every chat is good for. */
export const LOOK_MS = 2 * 60_000;

const keyOf = (r: Pick<Row, "way" | "instructor" | "code">) => `${r.way}--${r.instructor}--${r.code}`;
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const hasNumber = (whatsapp: string | null) => /^[1-9]\d{6,14}$/.test(whatsappDigits(whatsapp) ?? "");
/** What the last message of this kind that isn't mine says. */
const theirLast = <K extends "request" | "details">(messages: ChatMessage[], kind: K, code: string) =>
  messages.flatMap((m) => {
    const said = m.fromMe ? null : readMessage(m.text);
    return said !== null && said.kind === kind && said.code === code ? [said as Extract<Said, { kind: K }>] : [];
  }).at(-1) ?? null;

export function requestsServer(deps: RequestsDeps) {
  const folder = join(deps.ownData, "requests");
  const pathOf = (r: Pick<Row, "way" | "instructor" | "code">) => join(folder, `${keyOf(r)}.json`);
  /** One call at a time. A booking's own queue may be waited for from in here, never the other way round. */
  const queue = <T>(work: () => Promise<T>) => deps.oneAtATime("requests.queue", work);
  const now = () => new Date().toISOString();
  const OK = { ok: true as const };

  // ---- The files ----

  async function rows(): Promise<Row[]> {
    const names = await readdir(folder).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === "ENOENT") return [] as string[];
      throw cause;
    });
    const out: Row[] = [];
    for (const name of names) {
      if (!name.endsWith(".json") || !KEY.test(name.slice(0, -5))) continue;
      try {
        const row = JSON.parse(await readFile(join(folder, name), "utf8")) as Row;
        if (`${keyOf(row)}.json` === name && Array.isArray(row.lessons) && Array.isArray(row.terms?.lessons)) out.push(row);
      } catch {
        // One that can't be read is left out; its messages are still in the chat.
      }
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  const find = async (k: string) => (await rows()).find((r) => keyOf(r) === k) ?? null;
  async function need(k: string, way?: Way): Promise<Row> {
    const row = await find(k);
    if (row === null || (way !== undefined && row.way !== way)) throw new Error(GONE);
    return row;
  }
  async function save(row: Row): Promise<void> {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeWhole(pathOf(row), JSON.stringify(row));
  }
  const drop = (row: Row) => unlink(pathOf(row)).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== "ENOENT") throw cause;
  });

  // ---- The chat ----

  async function card(id: string): Promise<Instructor> {
    const found = (await deps.book()).instructors.find((i) => i.id === id);
    if (found === undefined) throw new Error(NO_CARD);
    return found;
  }
  const chatOf = async (id: string) => readBooking(await deps.dir(), instructorChatId(id), await deps.rules());

  /** The box is free when it is empty, or holds our own message about the same request. */
  const boxFree = (chat: Booking, code: string) => {
    if (chat.draft !== null && readMessage(chat.draft)?.code !== code) throw new Error(BOX_TAKEN);
  };
  const needBox = async (id: string, code: string) => boxFree(await chatOf(id), code);
  async function putInBox(id: string, code: string, text: string | null): Promise<void> {
    const chatId = instructorChatId(id);
    await deps.oneAtATime(chatId, async () => {
      const chat = await chatOf(id);
      if (text === null) {
        if (chat.draft === null || readMessage(chat.draft)?.code !== code) return;
        await patchBooking(await deps.dir(), chatId, { draft: null }, { baseDraft: chat.draft }, await deps.rules());
        return;
      }
      boxFree(chat, code);
      // A message tagged for a reply was about something else.
      await patchBooking(await deps.dir(), chatId, { draft: text, draft_chat: "g1", chat: "g1", reply_to: null }, { baseDraft: chat.draft }, await deps.rules());
    });
  }

  /** The newest messages; null when they can't be read now. Read before the queue: it can take 15 seconds. */
  async function look(id: string): Promise<ChatMessage[] | null> {
    if (await deps.whatsappOff()) return null;
    const view = await deps.readChat(await chatOf(id)).catch(() => null);
    return view?.state === "ok" ? view.messages : view?.state === "not-found" ? [] : null;
  }
  async function mustLook(id: string): Promise<ChatMessage[]> {
    const view = await deps.readChat(await chatOf(id));
    if (view.state !== "ok") throw new Error(view.note ?? NOT_IN_CHAT);
    return view.messages;
  }

  /** The row after these messages; the same object when nothing changed. */
  function moved(row: Row, messages: ChatMessage[] | null): Row {
    if (messages === null) return row;
    const events = saidIn(messages, row.way, row.code, row.terms);
    const { state, at } = follow(row, events);
    const { wrote } = row;
    const went = wrote !== null && events.some((e) => e.kind === wrote.kind && e.at > row.at && Date.parse(e.at) >= Date.parse(wrote.at) - CLOCK_MS);
    return state === row.state && at === row.at && !went ? row : { ...row, state, at, wrote: went ? null : wrote };
  }
  /** Saves the row with a message for the box, then puts it there. With no reading of WhatsApp it counts at once. */
  async function say(row: Row, kind: Kind, text: string): Promise<void> {
    const at = now();
    const off = await deps.whatsappOff();
    await save(off ? { ...row, ...follow(row, [{ kind, at }]), wrote: null } : { ...row, wrote: { kind, text, at } });
    await putInBox(row.instructor, row.code, text);
  }
  /** A message that wouldn't read back is never put in a box. */
  function readable(text: string): string {
    const said = readMessage(text);
    if ((said?.kind === "request" && said.terms !== null) || (said?.kind === "details" && said.details !== null)) return text;
    throw new Error("This can't be written as a message. Check the names, prices and meeting points for odd characters.");
  }

  // ---- My lessons ----

  /** With the instructor of this request, and not settled. */
  const outTo = (l: Lesson, row: Row) => l.handoff?.way === "out" && l.handoff.instructor === row.instructor && l.handoff.settled === undefined;

  function termsNow(b: Booking, ids: string[], code: string, percent: number, rules: Rules): { terms: Terms; lessons: Lesson[] } {
    const lessons = ids.map((id) => {
      const l = b.slots.find((s) => s.id === id);
      if (l === undefined || !COMING.includes(l.status)) throw new Error("Only a lesson that is still to come can be passed on.");
      return l;
    });
    lessons.sort((x, y) => `${x.date} ${x.start}`.localeCompare(`${y.date} ${y.start}`));
    const terms: Terms = {
      code,
      currency: rules.currency,
      percent,
      lessons: lessons.map((l) => {
        if (l.date === null || l.start === null) throw new Error("Give the lesson a day and a time first.");
        if (l.guests.length === 0) throw new Error("Nobody is on this lesson yet.");
        return {
          date: l.date, start: l.start, end: endTime(l.start, lessonLength(l, rules.lessonMinutes))!, sport: l.sport, people: l.guests.length,
          levels: l.guests.map((g) => b.guests.find((x) => x.id === g)?.level ?? null),
          price: b.money.lessons.find((m) => m.id === l.id)!.price,
        };
      }),
    };
    return { terms, lessons };
  }
  /** `but`: handed to the one this request asks, for the same cut, is fine (Done was tapped after their yes). */
  function notHanded(lessons: Lesson[], but?: Row): void {
    const same = (l: Lesson) => but !== undefined && outTo(l, but) && l.handoff!.percent === but.terms.percent;
    if (lessons.some((l) => l.handoff !== undefined && !same(l))) throw new Error("This lesson is already shared with an instructor.");
  }
  function sound(b: Booking): void {
    if (b.sample) throw new Error("Sample booking: it can't be passed on.");
    if (b.unreadable || b.legacy || b.partProblems.length > 0) throw new Error(`${b.partProblems[0] ?? b.problems[0]} Fix that in the file first (ask Claude to fix it).`);
  }

  const ask = (input: { id: string; lessons: string[]; instructor: string; percent: number }) =>
    queue(async () => {
      const rules = await deps.rules();
      const b = await readBooking(await deps.dir(), input.id, rules);
      sound(b);
      if (!isPercent(input.percent)) throw new Error(PERCENT_ERROR);
      const who = await card(input.instructor);
      if (who.sample) throw new Error("Sample instructor: nobody can be asked.");
      if (!hasNumber(who.whatsapp)) throw new Error(NO_CARD_NUMBER);
      const all = await rows();
      let code = newCode();
      while (all.some((r) => r.code === code)) code = newCode();
      const { terms, lessons } = termsNow(b, [...new Set(input.lessons)], code, input.percent, rules);
      notHanded(lessons);
      const today = todayIn((await deps.place()).timeZone);
      if (terms.lessons.some((l) => l.date < today)) throw new Error("That day is over.");
      const open = all.some((r) => r.way === "out" && r.booking === b.id && r.instructor === who.id && r.state !== "no" && r.state !== "off" && r.lessons.some((l) => input.lessons.includes(l)));
      if (open) throw new Error(`You already asked ${who.name} about this. Call that off first.`);
      const text = readable(writeRequest(terms));
      await needBox(who.id, code);
      const row: Row = { way: "out", instructor: who.id, code, booking: b.id, lessons: lessons.map((l) => l.id), terms, ...NONE, wrote: null, handed: false, priced: [], added: false, createdAt: now() };
      try {
        await say(row, "request", text);
      } catch (cause) {
        await drop(row);
        throw cause;
      }
      deps.changed();
      return OK;
    });

  async function details(k: string) {
    const messages = await look((await need(k, "out")).instructor);
    return queue(async () => {
      const row = moved(await need(k, "out"), messages);
      await save(row);
      deps.changed();
      const who = await card(row.instructor);
      if (row.wrote?.kind === "off" || row.state === "off") throw new Error("This request was called off.");
      if (row.state === "sent" || row.handed) throw new Error("The name and number were already written.");
      if (row.state !== "yes") throw new Error(row.state === "no" ? `${who.name} said no.` : `${who.name} hasn't said yes yet.`);
      const rules = await deps.rules();
      const b = await readBooking(await deps.dir(), row.booking!, rules);
      sound(b);
      const lead = b.guests[0];
      if (!hasNumber(lead.whatsapp)) throw new Error(`${lead.name} has no WhatsApp number with a country code. Add it on the People tab first.`);
      notHanded(b.slots.filter((s) => row.lessons.includes(s.id)), row);
      let fresh: { terms: Terms; lessons: Lesson[] };
      try {
        fresh = termsNow(b, row.lessons, row.code, row.terms.percent, rules);
      } catch {
        throw new Error(CHANGED_SINCE);
      }
      if (!sameTerms(fresh.terms, row.terms)) throw new Error(CHANGED_SINCE);
      const names = personNames(b.guests);
      const text = readable(
        writeDetails({
          code: row.code, currency: row.terms.currency, percent: row.terms.percent, client: names.get(lead.id)!, whatsapp: `+${whatsappDigits(lead.whatsapp)}`,
          lessons: fresh.terms.lessons.map(({ people: _, levels, ...l }, i) => ({
            ...l,
            who: fresh.lessons[i].guests.map((g, n) => ({ name: names.get(g)!, level: levels[n] })),
            meet: fresh.lessons[i].meeting_point?.trim().replace(/\s+/g, " ") || null,
          })),
        }),
      );
      await needBox(row.instructor, row.code);
      // The agreed price stays with the lesson: without its own it follows the list, which moves with the number of lessons.
      const agreed = new Map(fresh.lessons.flatMap((l, i) => (l.price === undefined && l.base === undefined && l.extra === undefined ? [[l.id, fresh.terms.lessons[i].price]] : [])));
      await deps.changePart(await deps.dir(), b.id, (p, was, r) => {
        notHanded(p.slots.filter((s) => row.lessons.includes(s.id)), row);
        // Written meanwhile in another way: what is in the message must be what is handed over.
        if (JSON.stringify([was.guests, termsNow(was, row.lessons, row.code, row.terms.percent, r)]) !== JSON.stringify([b.guests, fresh])) throw new Error(CHANGED_SINCE);
        const out = row.lessons.reduce((q, l) => setHandoff(q, l, { way: "out", instructor: row.instructor, percent: row.terms.percent }), p);
        return { ...out, slots: out.slots.map((s) => (agreed.has(s.id) ? { ...s, price: agreed.get(s.id)! } : s)) };
      });
      await say({ ...row, lessons: fresh.lessons.map((l) => l.id), handed: true, priced: [...agreed.keys()] }, "details", text);
      deps.changed();
      return OK;
    });
  }

  /** The booking of a request; null when its file is gone. */
  async function bookingOf(row: Row): Promise<Booking | null> {
    const d = await deps.dir();
    if (row.booking === null || !existsSync(join(d, `${row.booking}.md`))) return null;
    return readBooking(d, row.booking, await deps.rules());
  }
  async function takeBack(row: Row): Promise<void> {
    const mine = (s: Lesson) => row.lessons.includes(s.id) && outTo(s, row);
    const listed = (s: Lesson) => row.priced.includes(s.id) && s.price === row.terms.lessons[row.lessons.indexOf(s.id)]?.price;
    const b = await bookingOf(row);
    if (!b?.slots.some(mine)) return;
    await deps.changePart(await deps.dir(), b.id, (p) => ({
      ...p,
      slots: p.slots.map((s) => {
        if (!mine(s)) return s;
        const { handoff: _, price, ...rest } = s;
        return price === undefined || listed(s) ? rest : { ...rest, price };
      }),
    }));
  }

  async function off(k: string) {
    const messages = await look((await need(k, "out")).instructor);
    return queue(async () => {
      const row = moved(await need(k, "out"), messages);
      const going = await deps.sending(instructorChatId(row.instructor));
      if (going === "now") throw new Error(GOING_OUT);
      // They never got it: it is still in the box. Not being in the chat proves nothing, a Mac can be behind;
      // then the message is written, and a second tap takes both away.
      const chat = await chatOf(row.instructor);
      const inBox = row.wrote?.kind === "request" && readMessage(chat.draft)?.code === row.code && going === null;
      const unsent = row.state === null && (inBox || row.wrote?.kind === "off");
      const silent = unsent || row.state === "no" || row.state === "off";
      if (!silent) boxFree(chat, row.code);
      // Handed over with Done after asking: calling it off takes that back too.
      if (row.handed || !silent) await takeBack(row);
      if (silent) {
        await putInBox(row.instructor, row.code, null);
        await drop(row);
      } else await say({ ...row, handed: false, priced: [] }, "off", writeOff(row.code));
      deps.changed();
      return OK;
    });
  }

  const said = (k: string, yes: boolean) =>
    queue(async () => {
      const row = await need(k, "out");
      if (row.state === "off" || row.wrote?.kind === "off") throw new Error("This request was called off.");
      if (row.state === (yes ? "yes" : "no") && !row.handed) return OK;
      // From a page that was open before the answer came: the details may be in the box now.
      if (row.handed || (row.state !== null && row.state !== "asked")) throw new Error("This request already has an answer.");
      await save({ ...row, ...follow(row, [{ kind: yes ? "yes" : "no", at: now() }]), wrote: null });
      await putInBox(row.instructor, row.code, null);
      deps.changed();
      return OK;
    });

  // ---- Their lessons ----

  function fits(terms: Terms, people: number, rules: Rules): void {
    if (terms.lessons.length > MAX_LESSONS) throw new Error(`${MAX_LESSONS} lessons is the most per booking`);
    if (people > MAX_GUESTS) throw new Error(`${MAX_GUESTS} people is the most per booking`);
    if (terms.lessons.some((l) => l.people > rules.maxPeople)) throw new Error(`${rules.maxPeople} people is the most per lesson in your settings.`);
  }

  /** The booking their lessons are kept in, written whole. `people[0]` is the client; `on`: who is on each lesson, by place in `people`. */
  async function keep(who: Instructor, terms: Terms, people: Omit<Guest, "id">[], on: number[][], meet: (string | null)[]): Promise<Booking> {
    const rules = await deps.rules();
    fits(terms, people.length, rules);
    const { timeZone } = await deps.place();
    const at = new Date();
    const [client] = people;
    const same = terms.currency === rules.currency;
    const slots = terms.lessons.map((l, i): Lesson => ({
      id: `l${i + 1}`, date: l.date, start: l.start,
      // As long as they wrote, also when that is his usual length today.
      minutes: lengthOf(l), status: "offered", sport: l.sport, guests: on[i].map((n) => `g${n + 1}`),
      // The agreed price, also when it is the list's today: it must not follow the list later.
      ...(same ? { price: l.price } : {}),
      ...(meet[i] === null ? {} : { meeting_point: meet[i]! }),
      handoff: { way: "in", instructor: who.id, percent: terms.percent },
    }));
    const part = checkPart({ guests: people.map((p, i) => ({ id: `g${i + 1}`, ...p })), slots, client: client.name, whatsapp: client.whatsapp }, slots, rules);
    const money = `total ${totalOf(terms)} ${terms.currency}, their cut ${terms.percent}% (${cutOf(terms)} ${terms.currency})`;
    const note = `From ${who.name}, request ${terms.code}: ${count(terms.lessons.length, "lesson")}, ${money}.${same ? "" : " The prices here follow your own list."}`;
    const stamp = at.toISOString().replace(/\.\d{3}Z$/, "Z");
    const text = patchBookingText(newBookingText({ client: client.name, sport: terms.lessons[0].sport, whatsapp: client.whatsapp, now: stamp }), { guests: part.guests, slots: part.slots });
    return createBookingFile(await deps.dir(), client.name, appendNote(text, note, todayIn(timeZone, at)), at, rules, timeZone);
  }

  /** Each person's level as far as any lesson says it. */
  function blanks(who: Instructor, terms: Terms): Omit<Guest, "id">[] {
    const most = Math.max(...terms.lessons.map((l) => l.people));
    return Array.from({ length: most }, (_, i) => ({
      name: i === 0 ? `${who.name.slice(0, NAME_MAX - 9)}'s client` : `Person ${i + 1}`,
      whatsapp: null,
      level: terms.lessons.map((l) => l.levels[i] ?? null).find((x) => x !== null) ?? null,
    }));
  }
  const isBlank = (name: string) => /^Person \d+$/.test(name);

  /** Kept lessons that were cancelled stand open again. One no longer there can't come back. */
  function reopen(p: Part, row: Row): Part {
    if (row.lessons.some((l) => !p.slots.some((s) => s.id === l))) throw new Error("A lesson of this request is no longer on the booking. Ask them to send a new request.");
    return { ...p, slots: p.slots.map((s) => (row.lessons.includes(s.id) && s.status === "cancelled" ? { ...s, status: "offered" as const } : s)) };
  }
  async function cancelKept(row: Row): Promise<void> {
    const mine = (s: Lesson) => row.lessons.includes(s.id) && COMING.includes(s.status);
    const b = await bookingOf(row);
    if (b?.slots.some(mine)) await deps.changePart(await deps.dir(), b.id, (p) => ({ ...p, slots: p.slots.map((s) => (mine(s) ? { ...s, status: "cancelled" as const } : s)) }));
  }
  const newRow = (id: string, terms: Terms): Row => ({ way: "in", instructor: id, code: terms.code, booking: null, lessons: [], terms, ...NONE, wrote: null, handed: false, priced: [], added: false, createdAt: now() });

  async function answer(input: { instructor: string; code: string; yes: boolean }) {
    const messages = await mustLook(input.instructor);
    return queue(async () => {
      const who = await card(input.instructor);
      const was = await find(keyOf({ way: "in", ...input }));
      // An older one has left the newest messages: what was kept of it stands.
      const last = theirLast(messages, "request", input.code) ?? (was === null ? null : { terms: was.terms });
      if (last === null) throw new Error(NOT_IN_CHAT);
      if (last.terms === null) throw new Error(WORDS_CHANGED);
      const kept = was === null ? null : await bookingOf(was);
      if (was !== null && kept !== null && !sameTerms(was.terms, last.terms)) throw new Error("This message has other lessons or money than the one you answered. Ask them to send a new request.");
      const row = moved(kept !== null ? was! : { ...(was ?? newRow(who.id, last.terms)), terms: last.terms, booking: null, lessons: [], added: false }, messages);
      if (row.state === "off") throw new Error(`${who.name} called this off.`);
      const { terms } = row;
      if (input.yes && row.state === "sent") {
        if (row.wrote?.kind !== "no") throw new Error("The name and number are already here.");
        // The no never went: taking it back is enough.
        if (kept !== null) await deps.changePart(await deps.dir(), kept.id, (p) => reopen(p, row));
        await save({ ...row, wrote: null });
        await putInBox(who.id, row.code, null);
        deps.changed();
        return OK;
      }
      await needBox(who.id, row.code);
      let next = row;
      if (!input.yes) await cancelKept(row);
      else {
        const today = todayIn((await deps.place()).timeZone);
        if (terms.lessons.some((l) => l.date < today)) throw new Error("That day is over.");
        if (kept !== null) await deps.changePart(await deps.dir(), kept.id, (p) => reopen(p, row));
        else {
          const b = await keep(who, terms, blanks(who, terms), terms.lessons.map((l) => Array.from({ length: l.people }, (_, i) => i)), terms.lessons.map(() => null));
          next = { ...row, booking: b.id, lessons: b.slots.map((s) => s.id) };
        }
      }
      await say(next, input.yes ? "yes" : "no", writeAnswer(row.code, input.yes));
      deps.changed();
      return OK;
    });
  }

  /** Everyone in the details, the client first. */
  function everyone(d: Details): { name: string; level: Level | null }[] {
    const out = [{ name: d.client, level: null as Level | null }];
    for (const p of d.lessons.flatMap((l) => l.who)) {
      const known = out.find((x) => x.name === p.name);
      if (known === undefined) out.push({ ...p });
      else known.level ??= p.level;
    }
    return out;
  }

  /** The booking with the names, number, levels and meeting points of the details on it. */
  function filled(p: Part, row: Row, d: Details, rules: Rules): Part {
    let out = reopen(p, row);
    const ids = new Map<string, string>();
    for (const [i, person] of everyone(d).entries()) {
      const taken = new Set(ids.values());
      const free = out.guests.filter((g) => !taken.has(g.id));
      const spot = i === 0 ? out.guests[0] : (free.find((g) => g.name === person.name) ?? free.find((g) => isBlank(g.name)));
      // A placeholder's level was read off by place in the list; the details know who has which.
      const guessed = spot !== undefined && (i === 0 ? !row.added : isBlank(spot.name));
      if (spot === undefined) out = addGuest(out, { name: person.name, whatsapp: null }, rules);
      const id = spot?.id ?? out.guests.at(-1)!.id;
      ids.set(person.name, id);
      out = updateGuest(out, id, { name: person.name, ...(i === 0 ? { whatsapp: d.whatsapp } : {}), ...(person.level === null && !guessed ? {} : { level: person.level }) });
    }
    return {
      ...out,
      slots: out.slots.map((s) => {
        const l = d.lessons[row.lessons.indexOf(s.id)];
        if (l === undefined || !COMING.includes(s.status)) return s;
        return { ...s, guests: l.who.map((w) => ids.get(w.name)!), ...(l.meet === null ? {} : { meeting_point: l.meet }) };
      }),
    };
  }

  async function add(input: { instructor: string; code: string }) {
    const messages = await mustLook(input.instructor);
    return queue(async () => {
      const who = await card(input.instructor);
      const last = theirLast(messages, "details", input.code);
      if (last === null) throw new Error(NOT_IN_CHAT);
      if (last.details === null) throw new Error(WORDS_CHANGED);
      const d = last.details;
      const terms = termsOf(d);
      const was = await find(keyOf({ way: "in", ...input }));
      const kept = was === null ? null : await bookingOf(was);
      if (kept !== null && !sameTerms(was!.terms, terms)) throw new Error("These lessons or prices are not the ones you said yes to. Ask them to send a new request.");
      const row = moved(kept !== null ? was! : { ...(was ?? newRow(who.id, terms)), terms, booking: null, lessons: [], added: false }, messages);
      if (row.state === "off") throw new Error(`${who.name} called this off.`);
      if (row.wrote?.kind === "no" || (row.state === "no" && row.wrote?.kind !== "yes")) throw new Error(SAID_NO);
      const people = everyone(d);
      fits(terms, people.length, await deps.rules());
      let next = row;
      if (kept !== null) {
        await deps.changePart(await deps.dir(), kept.id, (p, _b, rules) => filled(p, row, d, rules));
        await deps.note(kept.id, `${who.name} sent the name and number (request ${row.code}).`);
      } else {
        const on = d.lessons.map((l) => l.who.map((w) => people.findIndex((x) => x.name === w.name)));
        const b = await keep(who, terms, people.map((x, i) => ({ name: x.name, whatsapp: i === 0 ? d.whatsapp : null, level: x.level })), on, d.lessons.map((l) => l.meet));
        next = { ...row, booking: b.id, lessons: b.slots.map((s) => s.id) };
      }
      await save({ ...next, added: true });
      deps.changed();
      return OK;
    });
  }

  const dropKept = (k: string) =>
    queue(async () => {
      const row = await need(k, "in");
      await cancelKept(row);
      await save({ ...row, added: false });
      deps.changed();
      return OK;
    });

  const again = (k: string) =>
    queue(async () => {
      const row = await need(k);
      if (row.wrote === null) throw new Error("That message was already sent.");
      await putInBox(row.instructor, row.code, row.wrote.text);
      deps.changed();
      return OK;
    });

  /** Their requests in these messages that no row is about yet: still open, and with a day that is not over. */
  async function unkept(id: string, messages: ChatMessage[], known: Set<string>): Promise<Row[]> {
    const codes = new Set(messages.flatMap((m) => {
      const said = m.fromMe ? null : readMessage(m.text);
      return said?.kind === "request" && !known.has(said.code) ? [said.code] : [];
    }));
    if (codes.size === 0) return [];
    const who = (await deps.book()).instructors.find((i) => i.id === id);
    if (who === undefined || who.sample) return [];
    const today = todayIn((await deps.place()).timeZone);
    return [...codes].flatMap((c) => {
      const terms = theirLast(messages, "request", c)!.terms;
      if (terms === null || terms.lessons.every((l) => l.date < today)) return [];
      const row = moved(newRow(id, terms), messages);
      return row.state === "asked" ? [row] : [];
    });
  }

  /** A private chat was read: where its requests stand may have changed, and a new one of theirs is kept. Changes no booking. */
  async function seen(id: string, messages: ChatMessage[]): Promise<void> {
    if (!messages.some((m) => readMessage(m.text) !== null)) return;
    await queue(async () => {
      const mine = (await rows()).filter((r) => r.instructor === id);
      const next = mine.flatMap((row) => {
        // With no booking yet, what they asked last is what counts, as in answer.
        const terms = row.way === "in" && row.booking === null ? (theirLast(messages, "request", row.code)?.terms ?? row.terms) : row.terms;
        const out = moved(sameTerms(terms, row.terms) ? row : { ...row, terms }, messages);
        return out === row ? [] : [out];
      });
      next.push(...(await unkept(id, messages, new Set(mine.map((r) => r.code)))));
      for (const row of next) await save(row);
      if (next.length > 0) deps.changed();
    });
  }

  let looked = -Infinity;
  /** One chat after the other: a Mac can take 15 seconds for one, and nobody waits for this. */
  async function lookAll() {
    if (Date.now() - looked < LOOK_MS) return OK;
    looked = Date.now();
    const book = await deps.book().catch(() => null);
    for (const i of book?.instructors ?? []) {
      if (deps.stopped()) break;
      if (i.sample || !hasNumber(i.whatsapp)) continue;
      const messages = await look(i.id).catch(() => null);
      if (messages !== null) await seen(i.id, messages).catch(() => undefined);
    }
    return OK;
  }

  async function check(booking: string) {
    const open = (await rows()).filter((r) => r.way === "out" && r.booking === booking && r.state !== "off");
    await Promise.all(
      [...new Set(open.map((r) => r.instructor))].map(async (id) => {
        const messages = await look(id).catch(() => null);
        if (messages !== null) await seen(id, messages);
      }),
    );
    return OK;
  }

  return {
    handlers: {
      request_ask: ask,
      request_answer: answer,
      request_details: ({ key: k }: { key: string }) => details(k),
      request_off: ({ key: k }: { key: string }) => off(k),
      request_said: ({ key: k, yes }: { key: string; yes: boolean }) => said(k, yes),
      request_add: add,
      request_drop: ({ key: k }: { key: string }) => dropKept(k),
      request_again: ({ key: k }: { key: string }) => again(k),
      request_look: lookAll,
      request_check: ({ id }: { id: string }) => check(id),
    },
    seen,
    list: async (): Promise<RequestView[]> => (await rows()).map(({ wrote, ...r }) => ({ ...r, key: keyOf(r), wrote: wrote?.kind ?? null })),
    /** The instructor was deleted. */
    forget: (id: string) => queue(async () => {
      for (const row of await rows()) if (row.instructor === id) await drop(row);
    }),
  };
}
