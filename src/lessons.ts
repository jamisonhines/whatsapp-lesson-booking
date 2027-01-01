// Lesson and guest operations, shared by the page and `bb lessons`. Pure: each
// takes a Part (the people and lessons of one booking) and returns a new one,
// or throws an Error with a plain sentence. The store checks the result again
// before it writes (checkPart).
import { LESSON_STATUSES, LEVELS, SPORTS, checkHandoff, isDate, isLength, isPrice, isTime, tidyName, type Guest, type Handoff, type Lesson, type LessonStatus, type Level, type PastGuest, type Sport } from "./booking";
import { MAX_LESSONS, MAX_PRICE, listPrice } from "./price";
import { lessonLength, startsText } from "./format";
import type { Rules } from "./rules";

export type Part = { guests: Guest[]; slots: Lesson[]; client: string; whatsapp: string | null; past_guests: PastGuest[] };

export const NAME_MAX = 120;
export const WHATSAPP_MAX = 120;
export const MEET_MAX = 200;
export const MAX_GUESTS = 20;
const PRICE_ERROR = `Type a price from 0 to ${MAX_PRICE}`;
/** The refusal for one person too many on a lesson. */
const full = (rules: Rules) => `${rules.maxPeople} people is the most per lesson`;

/** JSON with keys in a fixed order, so equal parts give equal text. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(rec[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** A short fingerprint of the people and lessons, for the "changed while you were editing" check. */
export function partHash(p: Pick<Part, "guests" | "slots" | "past_guests">): string {
  const s = stable({ guests: p.guests, slots: p.slots, past_guests: p.past_guests });
  // cyrb53: a 53-bit string hash that runs the same in the browser and in Node.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${s.length}-${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

/** The next free id. For people, pass the ids of past people too: an id is never used twice in a file. */
const nextId = (prefix: "g" | "l", ids: string[]): string => {
  const nums = ids.map((id) => (new RegExp(`^${prefix}(\\d+)$`).exec(id) ?? [])[1]).filter((n): n is string => n !== undefined);
  return `${prefix}${Math.max(0, ...nums.map(Number)) + 1}`;
};

function findLesson(p: Part, lessonId: string): number {
  const at = p.slots.findIndex((s) => s.id === lessonId);
  if (at === -1) throw new Error(`No lesson ${lessonId}`);
  return at;
}

function findGuest(p: Part, guestId: string): number {
  const at = p.guests.findIndex((g) => g.id === guestId);
  if (at === -1) throw new Error(`No person ${guestId} on this booking`);
  return at;
}

function checkDateTime(date: string | null, start: string | null, status: LessonStatus): void {
  if (date !== null && !isDate(date)) throw new Error(`"${date}" is not a date. Write it as yyyy-mm-dd.`);
  if (start !== null && !isTime(start)) throw new Error(`"${start}" is not a time. Write it as hh:mm, 00:00 to 23:59.`);
  if (date === null && status !== "requested") throw new Error("A lesson needs a date unless it is Requested");
}

/** The starts in settings.md; another time only with the lesson's own length, so it is never a slip. One already in the file may stay as it is. */
function checkStart(l: Pick<Lesson, "start" | "minutes">, rules: Rules, before?: string | null): void {
  if (l.start !== null && l.start !== before && l.minutes === undefined && !rules.starts.includes(l.start)) {
    throw new Error(`Lessons start at ${startsText(rules.starts)} only. For another time, say when the lesson ends too`);
  }
}

function checkLength(minutes: unknown): asserts minutes is number {
  if (!isLength(minutes)) throw new Error("A lesson's length must be whole minutes, from 1 to 1440");
}

function checkStatus(status: unknown): asserts status is LessonStatus {
  if (!(LESSON_STATUSES as readonly unknown[]).includes(status)) throw new Error(`A lesson's status must be one of ${LESSON_STATUSES.join(", ")}`);
}

function checkSport(sport: unknown): asserts sport is Sport {
  if (!(SPORTS as readonly unknown[]).includes(sport)) throw new Error("Sport must be ski or snowboard");
}

function checkMeet(text: string): string {
  const t = text.trim();
  if (t.length > MEET_MAX) throw new Error(`The meeting point must be at most ${MEET_MAX} characters`);
  return t;
}

function checkName(name: string): string {
  const t = tidyName(name);
  if (t === "") throw new Error("Give the person a name");
  if (t.length > NAME_MAX) throw new Error(`A name must be at most ${NAME_MAX} characters`);
  return t;
}

function checkWhatsapp(whatsapp: string | null): string | null {
  const t = whatsapp?.trim() ?? "";
  if (t === "") return null;
  if (t.length > WHATSAPP_MAX) throw new Error(`A WhatsApp number must be at most ${WHATSAPP_MAX} characters`);
  return t;
}

function checkGuestsOn(p: Part, guests: string[], rules: Rules): string[] {
  for (const g of guests) if (!p.guests.some((x) => x.id === g)) throw new Error(`No person ${g} on this booking`);
  const unique = [...new Set(guests)];
  if (unique.length > rules.maxPeople) throw new Error(full(rules));
  return unique;
}

/** Drop a price equal to the table's for that lesson, so the lesson keeps following the table. One shared with an instructor keeps it: it may be the price the two agreed on. */
function tidyPrices(slots: Lesson[], rules: Rules): Lesson[] {
  const active = slots.filter((s) => s.status !== "cancelled").length;
  return slots.map((s) => {
    const out = { ...s };
    if (s.handoff === undefined && out.price === listPrice(rules, s.guests.length, active)) delete out.price;
    return out;
  });
}

export function addLesson(
  p: Part,
  input: { date: string | null; start: string | null; minutes?: number; status?: LessonStatus; sport: Sport; guests?: string[]; meeting_point?: string },
  rules: Rules,
): Part {
  if (p.slots.length >= MAX_LESSONS) throw new Error(`${MAX_LESSONS} lessons is the most per booking`);
  const status = input.status ?? "requested";
  checkStatus(status);
  checkSport(input.sport);
  checkDateTime(input.date, input.start, status);
  if (input.minutes !== undefined) checkLength(input.minutes);
  checkStart(input, rules);
  const guests = checkGuestsOn(p, input.guests ?? (p.guests[0] === undefined ? [] : [p.guests[0].id]), rules);
  const lesson: Lesson = { id: nextId("l", p.slots.map((s) => s.id)), date: input.date, start: input.start, ...(input.minutes === undefined ? {} : { minutes: input.minutes }), status, sport: input.sport, guests };
  const meet = input.meeting_point === undefined ? "" : checkMeet(input.meeting_point);
  if (meet !== "") lesson.meeting_point = meet;
  return { ...p, slots: [...p.slots, lesson] };
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Another lesson the same day: same people, sport, meeting point and handoff (not yet settled), at the next start in settings.md after this one ends. */
export function addLessonSameDay(p: Part, lessonId: string, rules: Rules): Part {
  const src = p.slots[findLesson(p, lessonId)];
  if (src.start === null) throw new Error("Set this lesson's time first");
  const ends = minutes(src.start) + lessonLength(src, rules.lessonMinutes);
  const start = rules.starts.find((t) => minutes(t) >= ends);
  if (start === undefined) throw new Error(`${src.start} is the last lesson of the day`);
  const status: LessonStatus = src.status === "paid" || src.status === "done" || src.status === "cancelled" ? "booked" : src.status;
  const added = addLesson(p, { date: src.date, start, status, sport: src.sport, guests: src.guests, meeting_point: src.meeting_point }, rules);
  return src.handoff === undefined ? added : setHandoff(added, added.slots[added.slots.length - 1].id, unsettled(src.handoff));
}

const unsettled = ({ settled: _, ...h }: Handoff): Handoff => h;

function withHandoff(s: Lesson, h: Handoff | null): Lesson {
  const { handoff: _, ...rest } = s;
  return h === null ? rest : { ...rest, handoff: h };
}

/** Both your own client, or the same instructor and the same way (the percent aside). */
export const sameHandler = (a: Handoff | undefined, b: Handoff | undefined): boolean => a?.way === b?.way && a?.instructor === b?.instructor;

/**
 * Sets or (with null) removes one lesson's handoff. With `allOthers`, the same
 * goes for every other lesson that is not cancelled and not already settled,
 * never copying a settled date. With "matching", only for those of them that
 * had the same handler as this lesson before the change.
 */
export function setHandoff(p: Part, lessonId: string, h: Handoff | null, allOthers: boolean | "matching" = false): Part {
  const at = findLesson(p, lessonId);
  const next = h === null ? null : checkHandoff(h);
  const others = next === null ? null : unsettled(next);
  return {
    ...p,
    slots: p.slots.map((s, i) => {
      if (i === at) return withHandoff(s, next);
      if (!allOthers || s.status === "cancelled" || s.handoff?.settled !== undefined) return s;
      return allOthers === "matching" && !sameHandler(s.handoff, p.slots[at].handoff) ? s : withHandoff(s, others);
    }),
  };
}

export function updateLesson(
  p: Part,
  lessonId: string,
  change: Partial<Pick<Lesson, "date" | "start" | "status" | "sport" | "meeting_point">> & { price?: number | null; /** Its own length; null: the usual one. Left out, a moved lesson keeps the length it has. */ minutes?: number | null },
  rules: Rules,
): Part {
  const at = findLesson(p, lessonId);
  const next: Lesson = { ...p.slots[at] };
  if (change.status !== undefined) {
    checkStatus(change.status);
    next.status = change.status;
  }
  if (change.sport !== undefined) {
    checkSport(change.sport);
    next.sport = change.sport;
  }
  if (change.date !== undefined) next.date = change.date;
  if (change.start !== undefined) next.start = change.start;
  checkDateTime(next.date, next.start, next.status);
  if (change.minutes === null) delete next.minutes;
  else if (change.minutes !== undefined) {
    checkLength(change.minutes);
    next.minutes = change.minutes;
  }
  checkStart(next, rules, p.slots[at].start);
  if (change.meeting_point !== undefined) {
    const meet = checkMeet(change.meeting_point);
    if (meet === "") delete next.meeting_point;
    else next.meeting_point = meet;
  }
  if (change.price !== undefined) {
    // A new price, or none, replaces an old file's base and extra for good.
    delete next.base;
    delete next.extra;
    if (change.price === null) delete next.price;
    else if (!isPrice(change.price)) throw new Error(PRICE_ERROR);
    else next.price = change.price;
  }
  const slots = [...p.slots];
  slots[at] = next;
  // Only the changed lesson's override is tidied; the others keep what they hold.
  slots[at] = tidyPrices(slots, rules)[at];
  return { ...p, slots };
}

/** The one lesson a change put on a date and time: new, or moved. Null when there is none, or more than one. */
export function landedLesson(before: Part, after: Part): string | null {
  const landed = after.slots.filter((s) => {
    if (s.date === null || s.start === null) return false;
    const was = before.slots.find((b) => b.id === s.id);
    return was === undefined || was.date !== s.date || was.start !== s.start || was.minutes !== s.minutes;
  });
  return landed.length === 1 ? landed[0].id : null;
}

export function deleteLesson(p: Part, lessonId: string): Part {
  const at = findLesson(p, lessonId);
  return { ...p, slots: p.slots.filter((_, i) => i !== at) };
}

/** A new person on the booking; with a lesson id, also on that lesson. */
export function addGuest(p: Part, input: { name: string; whatsapp: string | null }, rules: Rules, lessonId?: string): Part {
  if (p.guests.length >= MAX_GUESTS) throw new Error(`${MAX_GUESTS} people is the most per booking`);
  const guest: Guest = { id: nextId("g", [...p.guests.map((g) => g.id), ...p.past_guests.map((g) => g.id)]), name: checkName(input.name), whatsapp: checkWhatsapp(input.whatsapp), level: null };
  const added = { ...p, guests: [...p.guests, guest] };
  return lessonId === undefined ? added : setOnLesson(added, lessonId, guest.id, true, rules);
}

/** Changes one person. The first person is the client: their name and number are the booking's too. */
export function updateGuest(p: Part, guestId: string, change: { name?: string; whatsapp?: string | null; level?: Level | null }): Part {
  const at = findGuest(p, guestId);
  const next: Guest = { ...p.guests[at] };
  if (change.name !== undefined) next.name = checkName(change.name);
  if (change.whatsapp !== undefined) next.whatsapp = checkWhatsapp(change.whatsapp);
  if (change.level !== undefined) {
    if (change.level !== null && !(LEVELS as readonly unknown[]).includes(change.level)) throw new Error(`A level must be one of ${LEVELS.join(", ")}, or not known yet`);
    next.level = change.level;
  }
  const guests = [...p.guests];
  guests[at] = next;
  return at === 0 ? { ...p, guests, client: next.name, whatsapp: next.whatsapp } : { ...p, guests };
}

/** Makes a person the lead: first in the list, and the booking's client and number. Ids and lessons stay as they are. */
export function makeLead(p: Part, guestId: string): Part {
  const at = findGuest(p, guestId);
  if (at === 0) return p;
  const lead = p.guests[at];
  return { ...p, guests: [lead, ...p.guests.filter((_, i) => i !== at)], client: lead.name, whatsapp: lead.whatsapp };
}

/** Lessons that are still to happen. A person taken off stays on the others, so what happened keeps its people and price. */
const COMING: readonly LessonStatus[] = ["requested", "offered", "booked"];

/** Takes a person off the booking. They go to past_guests and come off coming lessons only. The lead stays until someone else leads. */
export function removeGuest(p: Part, guestId: string): Part {
  const at = findGuest(p, guestId);
  if (at === 0) throw new Error("Make someone else lead first");
  const gone = p.guests[at];
  return {
    ...p,
    guests: p.guests.filter((_, i) => i !== at),
    past_guests: [...p.past_guests, { id: gone.id, name: gone.name, whatsapp: gone.whatsapp }],
    slots: p.slots.map((s) => (COMING.includes(s.status) && s.guests.includes(guestId) ? { ...s, guests: s.guests.filter((g) => g !== guestId) } : s)),
  };
}

export function setOnLesson(p: Part, lessonId: string, guestId: string, on: boolean, rules: Rules): Part {
  const at = findLesson(p, lessonId);
  findGuest(p, guestId);
  const s = p.slots[at];
  const has = s.guests.includes(guestId);
  if (on === has) return p;
  if (on && s.guests.length >= rules.maxPeople) throw new Error(full(rules));
  const slots = [...p.slots];
  slots[at] = { ...s, guests: on ? [...s.guests, guestId] : s.guests.filter((g) => g !== guestId) };
  return { ...p, slots };
}

/** A typed price: empty or the list price means no override (null). */
export function parsePrice(text: string, list: number): number | null {
  const t = text.trim().replace(/^\$\s*/, "");
  if (t === "") return null;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(t)) throw new Error(PRICE_ERROR);
  const n = Number(t);
  if (!isPrice(n)) throw new Error(PRICE_ERROR);
  return n === list ? null : n;
}

const GUEST_ID = /^g\d{1,4}$/;
const LESSON_ID = /^l\d{1,4}$/;

/**
 * Checks a whole Part before it is written (the page sends one whole) and
 * returns it with only known fields, in a fixed order. Throws a plain sentence.
 */
/** `before`: the lessons as stored. A start may be any time: which ones fit is asked where a lesson is made or moved. */
export function checkPart(p: { guests: unknown; slots: unknown; client: string; whatsapp: string | null; past_guests?: unknown }, before: Lesson[], rules: Rules): Part {
  if (!Array.isArray(p.guests)) throw new Error("The people must be a list");
  if (!Array.isArray(p.slots)) throw new Error("The lessons must be a list");
  if (p.guests.length > MAX_GUESTS) throw new Error(`${MAX_GUESTS} people is the most per booking`);
  if (p.slots.length > MAX_LESSONS) throw new Error(`${MAX_LESSONS} lessons is the most per booking`);
  const guests: Guest[] = p.guests.map((item: unknown) => {
    const g = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof g.id !== "string" || !GUEST_ID.test(g.id)) throw new Error(`A person's id must look like g1, not ${JSON.stringify(g.id)}`);
    if (typeof g.name !== "string") throw new Error(`Give person ${g.id} a name`);
    if (g.whatsapp !== null && g.whatsapp !== undefined && typeof g.whatsapp !== "string") throw new Error(`${g.id}'s WhatsApp number must be text`);
    const level = g.level ?? null;
    if (level !== null && !(LEVELS as readonly unknown[]).includes(level)) throw new Error(`A level must be one of ${LEVELS.join(", ")}, or not known yet`);
    return { id: g.id, name: checkName(g.name), whatsapp: checkWhatsapp((g.whatsapp as string | null | undefined) ?? null), level: level as Level | null };
  });
  const gids = new Set<string>();
  for (const g of guests) {
    if (gids.has(g.id)) throw new Error(`Two people have the same id ${g.id}`);
    gids.add(g.id);
  }
  const rawPast = p.past_guests ?? [];
  if (!Array.isArray(rawPast)) throw new Error("The people taken off must be a list");
  const past: PastGuest[] = rawPast.map((item: unknown) => {
    const g = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof g.id !== "string" || !GUEST_ID.test(g.id)) throw new Error(`A person's id must look like g1, not ${JSON.stringify(g.id)}`);
    if (typeof g.name !== "string") throw new Error(`Give person ${g.id} a name`);
    if (g.whatsapp !== null && g.whatsapp !== undefined && typeof g.whatsapp !== "string") throw new Error(`${g.id}'s WhatsApp number must be text`);
    if (gids.has(g.id)) throw new Error(`Two people have the same id ${g.id}`);
    return { id: g.id, name: checkName(g.name), whatsapp: checkWhatsapp((g.whatsapp as string | null | undefined) ?? null) };
  });
  const pids = new Set<string>();
  for (const g of past) {
    if (pids.has(g.id)) throw new Error(`Two people have the same id ${g.id}`);
    pids.add(g.id);
  }
  const first = guests[0];
  if (first === undefined || first.name !== tidyName(p.client) || first.whatsapp !== (p.whatsapp?.trim() || null)) {
    throw new Error("The first person must be the client, with the same name and WhatsApp number");
  }
  const lids = new Set<string>();
  const slots: Lesson[] = p.slots.map((item: unknown) => {
    const s = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof s.id !== "string" || !LESSON_ID.test(s.id)) throw new Error(`A lesson's id must look like l1, not ${JSON.stringify(s.id)}`);
    if (lids.has(s.id)) throw new Error(`Two lessons have the same id ${s.id}`);
    lids.add(s.id);
    checkStatus(s.status);
    checkSport(s.sport);
    const date = s.date ?? null;
    const start = s.start ?? null;
    if (date !== null && typeof date !== "string") throw new Error("A lesson's date must be text (yyyy-mm-dd)");
    if (start !== null && typeof start !== "string") throw new Error("A lesson's time must be text (hh:mm)");
    checkDateTime(date, start, s.status);
    if (s.minutes !== undefined && s.minutes !== null) checkLength(s.minutes);
    if (!Array.isArray(s.guests) || s.guests.some((g) => typeof g !== "string")) throw new Error(`Lesson ${s.id}'s people must be a list of ids`);
    // A person taken off may stay on a lesson that already had them; a lesson never gains one.
    const had = before.find((b) => b.id === s.id)?.guests ?? [];
    for (const g of s.guests as string[]) if (!gids.has(g) && !(pids.has(g) && had.includes(g))) throw new Error(`No person ${g} on this booking`);
    const on = [...new Set(s.guests as string[])];
    if (on.length > rules.maxPeople) throw new Error(full(rules));
    const lesson: Lesson = { id: s.id, date, start, ...(typeof s.minutes === "number" ? { minutes: s.minutes } : {}), status: s.status, sport: s.sport, guests: on };
    // An old file's base and extra pass through as they are; only a price change removes them.
    for (const key of ["price", "base", "extra"] as const) {
      const v = s[key];
      if (v === undefined || v === null) continue;
      if (!isPrice(v)) throw new Error(PRICE_ERROR);
      lesson[key] = v;
    }
    if (s.meeting_point !== undefined && s.meeting_point !== null) {
      if (typeof s.meeting_point !== "string") throw new Error("A meeting point must be text");
      const meet = checkMeet(s.meeting_point);
      if (meet !== "") lesson.meeting_point = meet;
    }
    if (s.handoff !== undefined && s.handoff !== null) lesson.handoff = checkHandoff(s.handoff);
    return lesson;
  });
  return { guests, slots, client: first.name, whatsapp: first.whatsapp, past_guests: past };
}
