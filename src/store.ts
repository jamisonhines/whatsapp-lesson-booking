// File access over <lessonsPath>/bookings, and instructor-chats/ beside it (see
// instructor-chat.ts). Every id from outside is checked
// before a path is built, and every write is a temp file plus rename.
import { randomUUID } from "node:crypto";
import { link, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  CHANGED_MEANWHILE,
  PATCH_KEYS,
  SPORTS,
  appendNote,
  frontmatterError,
  isSafeId,
  lessonsFingerprint,
  newBookingText,
  parseBooking,
  patchBookingText,
  CHAT_KEY,
  GROUP_JID,
  type Booking,
  type BookingPatch,
  type Sport,
} from "./booking";
import { NAME_MAX, WHATSAPP_MAX, checkPart, partHash, type Part } from "./lessons";
import type { Rules } from "./rules";
import { readReplyTo } from "./chat";
import { CHAT_NOT_ON_BOOKING, DRAFT_CHAT_WENT, bookingChats, currentChat, draftChatGone } from "./chats";
import { otherClientMention } from "./crosscheck";
import { NO_CARD, checkChatPatch, instructorChatId, instructorChatText, instructorOf, isInstructorChat } from "./instructor-chat";
import { parseInstructors, type Instructor } from "./instructors";
import { draftHash, type DraftSource } from "./draft-by";
import { slugify } from "./slug";
import { todayIn } from "./format";

export { isSafeId } from "./booking";
// Pure, so it lives in format.ts, where the page can use it too.
export { todayIn };

function isoNow(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function bookingPath(dir: string, id: string): string {
  if (!isSafeId(id)) throw new Error("Bad booking id");
  return isInstructorChat(id) ? join(dir, "..", "instructor-chats", `${id}.md`) : join(dir, `${id}.md`);
}

export async function writeAtomic(path: string, content: string): Promise<void> {
  const tmp = `${path}.tmp-${randomUUID().slice(0, 8)}`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, path);
}

/** The saved text, or null when there is no such file. */
async function savedText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
}

/** The cards in instructors.md, beside bookings/. */
const readCardFile = async (dir: string) => parseInstructors((await savedText(join(dir, "..", "instructors.md"))) ?? "");
const readCards = async (dir: string): Promise<Instructor[]> => (await readCardFile(dir)).book.instructors;

/** One file's text. An instructor's chat needs no file yet, but always their card: its name and number are in the text. */
async function readText(dir: string, id: string): Promise<string> {
  const source = await savedText(bookingPath(dir, id));
  const instructor = instructorOf(id);
  if (instructor === null) {
    if (source === null) throw new Error(`No booking called ${id}`);
    return source;
  }
  const { book, problems } = await readCardFile(dir);
  const card = book.instructors.find((i) => i.id === instructor);
  // A file with a problem may just not show the card: that is no deleted instructor.
  if (card === undefined) throw new Error(problems[0] ?? NO_CARD);
  // A file that can't be read is left as it is: its reader and every write say so.
  if (source !== null && frontmatterError(source) !== null) return source;
  return instructorChatText(source, card, isoNow(new Date()));
}

/** Saves one file; the folder of the instructors' chats is made at the first save. */
async function writeText(dir: string, id: string, text: string): Promise<void> {
  const path = bookingPath(dir, id);
  if (isInstructorChat(id)) await mkdir(dirname(path), { recursive: true });
  await writeAtomic(path, text);
}

/** The chat of every instructor with a card, in the cards' order. One that can't be read has a problem and `unreadable`. */
export async function listInstructorChats(dir: string, rules: Rules): Promise<Booking[]> {
  const cards = (await readCards(dir)).filter((i) => isSafeId(instructorChatId(i.id)));
  return Promise.all(
    cards.map(async (card): Promise<Booking> => {
      const id = instructorChatId(card.id);
      let why: string | null;
      try {
        const text = await readText(dir, id);
        why = frontmatterError(text);
        if (why === null) return parseBooking(id, text, rules);
      } catch (cause) {
        why = cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
      }
      const b = parseBooking(id, instructorChatText(null, card, isoNow(new Date())), rules);
      b.problems = [`${id}.md can't be read (${why}). Nothing can be saved here until the file is fixed (ask Claude to fix it).`];
      b.unreadable = true;
      return b;
    }),
  );
}

/** Every booking in the folder; `rules` (settings.md's price table) prices them. */
export async function listBookings(dir: string, rules: Rules): Promise<Booking[]> {
  const rows = await readAll(dir, rules);
  for (const b of rows) b.otherClientWarning = otherClientMention(b, rows);
  return rows;
}

async function readAll(dir: string, rules: Rules): Promise<Booking[]> {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".md") && !n.startsWith(".") && n !== "CONTEXT.md").sort();
  return Promise.all(
    names.map(async (name): Promise<Booking> => {
      const id = name.slice(0, -3);
      try {
        const b = parseBooking(id, await readFile(join(dir, name), "utf8"), rules);
        if (!isInstructorChat(id)) return b;
        // Its id opens an instructor's chat, so nothing could be saved in this file.
        return { ...b, problems: [`${name} has the name of an instructor's chat. Rename the file, with no two dashes in a row (ask Claude to do it).`], unreadable: true };
      } catch (cause) {
        const b = parseBooking(id, "", rules);
        b.problems = [`Can't read ${name}: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`];
        b.unreadable = true;
        return b;
      }
    }),
  );
}

export async function readBooking(dir: string, id: string, rules: Rules): Promise<Booking> {
  const b = parseBooking(id, await readText(dir, id), rules);
  if (b.draft !== null) b.otherClientWarning = otherClientMention(b, await readAll(dir, rules));
  return b;
}

const OLD_KEYS = ["people", "lessons", "status", "dates_wanted"];
export const LEGACY_WRITE = "This booking is in the old format. Run bb lessons migrate first.";
export { CHANGED_MEANWHILE } from "./booking";

/** Throws a plain-words error when the patch names an unknown field or a bad value. Guests and slots are checked whole in patchBooking. */
export function validatePatch(patch: Record<string, unknown>): BookingPatch {
  const keys = Object.keys(patch);
  if (keys.length === 0) throw new Error("Nothing to change");
  for (const key of keys) {
    if (!(PATCH_KEYS as readonly string[]).includes(key)) {
      const moved = OLD_KEYS.includes(key)
        ? " People, lessons and status now come from each lesson: use bb lessons lesson add|set|delete and bb lessons guest add|set|remove|on|off."
        : "";
      throw new Error(`Can't change "${key}". Fields: ${PATCH_KEYS.join(", ")}.${moved}`);
    }
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case "guests":
        if (!Array.isArray(value)) throw new Error("The people must be a list");
        break;
      case "slots":
        if (!Array.isArray(value)) throw new Error("The lessons must be a list");
        break;
      case "client":
        if (typeof value !== "string" || value.trim() === "" || value.trim().length > NAME_MAX) throw new Error(`The client name must be text of 1 to ${NAME_MAX} characters`);
        out[key] = value.trim();
        continue;
      case "sport":
        if (!(SPORTS as readonly unknown[]).includes(value)) throw new Error("Sport must be ski or snowboard");
        break;
      case "draft":
        if (value !== null && (typeof value !== "string" || value.length > 4000)) throw new Error("Draft must be text of at most 4000 characters, or empty");
        break;
      case "reply_to": {
        const reply = readReplyTo(value);
        if (reply === "bad") throw new Error("The reply tag must say who wrote the message (from_me), when (at), its kind and its text, or be empty");
        out[key] = reply;
        continue;
      }
      case "groups":
        if (!Array.isArray(value)) throw new Error("The linked groups must be a list");
        for (const g of value) {
          const r = (typeof g === "object" && g !== null ? g : {}) as Record<string, unknown>;
          if (typeof r.id !== "string" || !/^c\d{1,4}$/.test(r.id) || typeof r.jid !== "string" || !GROUP_JID.test(r.jid) || typeof r.name !== "string" || r.name.trim() === "") {
            throw new Error("Each linked group needs an id like c1, a WhatsApp group id (digits@g.us) and a name");
          }
        }
        break;
      case "past_guests":
        if (!Array.isArray(value)) throw new Error("The people taken off must be a list");
        for (const g of value) {
          const r = (typeof g === "object" && g !== null ? g : {}) as Record<string, unknown>;
          if (typeof r.id !== "string" || !/^g\d{1,4}$/.test(r.id) || typeof r.name !== "string" || r.name.trim() === "") throw new Error("Each person taken off needs an id like g2 and a name");
          if (r.whatsapp !== null && r.whatsapp !== undefined && typeof r.whatsapp !== "string") throw new Error("A person's WhatsApp number must be text or empty");
        }
        out[key] = (value as Record<string, unknown>[]).map((g) => ({ id: g.id, name: g.name, whatsapp: typeof g.whatsapp === "string" ? g.whatsapp : null }));
        continue;
      case "chat":
      case "draft_chat":
        if (value !== null && (typeof value !== "string" || !CHAT_KEY.test(value))) throw new Error(`${key} must be a person or group id like g2 or c1, or empty`);
        break;
      case "email":
      case "whatsapp":
        if (value !== null && (typeof value !== "string" || value.length > WHATSAPP_MAX)) throw new Error(`${key} must be short text, or empty`);
        out[key] = value === null || value.trim() === "" ? null : value.trim();
        continue;
    }
    out[key] = value;
  }
  return out as BookingPatch;
}

const COMPARED = ["client", "whatsapp", "sport", "guests", "slots", "draft", "draft_by", "draft_for", "reply_to", "groups", "chat", "draft_chat", "past_guests", "email", "sample", "created", "notes"] as const;

/**
 * Check a changed file before it replaces the old one: it must still read,
 * and every field the change didn't name must read exactly as before.
 * Exported so a test can feed it a file that changed a field it should not have.
 */
export function checked(id: string, before: string, after: string, changed: string[], rules: Rules): Booking {
  const broken = frontmatterError(before);
  if (broken !== null) throw new Error(`${id}.md can't be read (${broken}). Ask Claude to fix the file first.`);
  const old = parseBooking(id, before, rules);
  const next = parseBooking(id, after, rules);
  const brokenAfter = frontmatterError(after);
  if (brokenAfter !== null) throw new Error(`${old.client}: this change would break the file (${brokenAfter}). Ask Claude to fix the file first.`);
  for (const key of COMPARED) {
    if (changed.includes(key)) continue;
    if (JSON.stringify(old[key]) !== JSON.stringify(next[key])) {
      throw new Error(`${old.client}: this change would also alter ${key}. Ask Claude to fix the file first.`);
    }
  }
  return next;
}

/** The file's text, refusing one that can't be read or is still in the old format. */
async function writableSource(dir: string, id: string, rules: Rules): Promise<{ source: string; current: Booking }> {
  const source = await readText(dir, id);
  const broken = frontmatterError(source);
  if (broken !== null) throw new Error(`${id}.md can't be read (${broken}). Ask Claude to fix the file first.`);
  const current = parseBooking(id, source, rules);
  if (current.legacy) throw new Error(LEGACY_WRITE);
  return { source, current };
}

/**
 * The one write path for fields. Guests, slots, client and whatsapp are
 * checked as one whole (the client is always the first person). With
 * `baseHash`, a change to guests or slots is refused when the people or
 * lessons changed since the page read them. With `baseDraft` (the draft the
 * page's box started from), a draft save is refused when the draft changed
 * since, so a newer draft (AI draft, the Agent) is never overwritten unseen.
 * A saved draft records the lessons it was written for. With `keepUpdated`
 * (picking a chat, a group's new name from WhatsApp), `updated` stays as it
 * was, so the change never reorders the bookings list. A saved draft records
 * `by` (who made it; the instructor when not said) with the text's hash.
 */
export async function patchBooking(
  dir: string,
  id: string,
  patch: BookingPatch,
  opts: { baseHash?: string; baseDraft?: string | null; now?: Date; keepUpdated?: boolean; by?: DraftSource; /** The change says nothing new to the client: a draft written for the lessons as they were stays current. */ draftStays?: boolean },
  rules: Rules,
): Promise<Booking> {
  checkChatPatch(id, patch);
  const valid = validatePatch(patch as Record<string, unknown>);
  const { source, current } = await writableSource(dir, id, rules);
  if ("draft" in valid && opts.baseDraft !== undefined && current.draft !== opts.baseDraft) throw new Error(CHANGED_MEANWHILE);
  const touchesPart = valid.guests !== undefined || valid.slots !== undefined || valid.past_guests !== undefined;
  if (touchesPart && opts.baseHash !== undefined && partHash(current) !== opts.baseHash) throw new Error(CHANGED_MEANWHILE);
  // A write of the people or lessons would save the reader's repaired copy: refuse while the file has a problem there.
  if ((touchesPart || valid.client !== undefined || valid.whatsapp !== undefined) && current.partProblems.length > 0) {
    throw new Error(`${current.partProblems[0]} Lessons and people can't be changed until that is fixed in the file (ask Claude to fix it).`);
  }

  const fields: Record<string, unknown> = { ...valid };
  if (touchesPart || valid.client !== undefined || valid.whatsapp !== undefined) {
    let guests: unknown = valid.guests ?? current.guests;
    let client = current.client;
    let whatsapp = current.whatsapp;
    if (valid.guests !== undefined) {
      // The lead may change (make lead moves someone to the top), but never leaves the booking by being left out.
      const was = current.guests[0]?.id;
      const ids = (Array.isArray(valid.guests) ? valid.guests : []).map((g) => (g as { id?: unknown }).id);
      if (was !== undefined && !ids.includes(was)) {
        throw new Error("The lead can't be left out. Make someone else lead first.");
      }
      const first = (Array.isArray(valid.guests) ? valid.guests[0] : undefined) as { name?: unknown; whatsapp?: unknown } | undefined;
      if (typeof first?.name === "string") client = first.name.trim();
      if (first !== undefined) whatsapp = typeof first.whatsapp === "string" ? first.whatsapp.trim() || null : null;
    }
    if (valid.client !== undefined) client = valid.client;
    if (valid.whatsapp !== undefined) whatsapp = valid.whatsapp;
    if (valid.guests === undefined && Array.isArray(guests) && guests.length > 0) {
      guests = [{ ...(guests[0] as object), name: client, whatsapp }, ...guests.slice(1)];
    }
    const past = valid.past_guests ?? current.past_guests;
    for (const g of current.past_guests) if (!past.some((x) => x.id === g.id)) throw new Error("A person taken off the booking can't be forgotten: their id is never used again");
    const part: Part = checkPart({ guests, slots: valid.slots ?? current.slots, client, whatsapp, past_guests: past }, current.slots, rules);
    // Ids are never used again: a person leaves the people only by going to the people taken off.
    for (const g of current.guests) {
      if (!part.guests.some((x) => x.id === g.id) && !part.past_guests.some((x) => x.id === g.id)) {
        throw new Error(`${g.name} can't just be left out of the people. Take them off the booking instead, so their id is never used again.`);
      }
    }
    Object.assign(fields, { guests: part.guests, client: part.client, whatsapp: part.whatsapp });
    if (valid.past_guests !== undefined) fields.past_guests = part.past_guests;
    if (valid.slots !== undefined) fields.slots = part.slots;
  }
  if ("draft" in valid && !("draft_chat" in valid)) {
    // A saved draft always names its chat: the open one when the writer did not say. A cleared draft names none.
    const chat = valid.draft === null ? null : (currentChat({ ...current, chat: valid.chat ?? current.chat })?.key ?? null);
    if (chat !== current.draft_chat) fields.draft_chat = chat;
  }
  const stamp = opts.keepUpdated === true ? {} : { updated: isoNow(opts.now ?? new Date()) };
  let next = patchBookingText(source, { ...fields, ...stamp });
  if ("draft" in valid) {
    // A saved draft records the lessons as they are once this patch is in, and who made it.
    // Both come from the file as it reads back: a blank draft is none, and the hash must match what is read later.
    const saved = parseBooking(id, next, rules);
    const made = {
      draft_for: saved.draft === null ? null : lessonsFingerprint(saved, rules.currency),
      draft_by: saved.draft === null ? null : { by: opts.by ?? "you", hash: draftHash(saved.draft) },
    };
    next = patchBookingText(next, made);
    Object.assign(fields, made);
  }
  if (opts.draftStays === true && current.draft_for !== null && current.draft_for === lessonsFingerprint(current, rules.currency)) {
    fields.draft_for = lessonsFingerprint(parseBooking(id, next, rules), rules.currency);
    next = patchBookingText(next, { draft_for: fields.draft_for });
  }
  const booking = checked(id, source, next, [...Object.keys(fields), ...Object.keys(stamp)], rules);
  draftChatStaysPut(current, booking, fields);
  await writeText(dir, id, next);
  return booking;
}

/**
 * Where a draft goes is never guessed. A draft chat a write names must be one of the booking's
 * tabs once the write is in. The one exception is the lead's pin: when the lead changes, a draft
 * that meant the old lead is pinned to them even if they have no number (no tab). A draft whose
 * chat is gone stays without one until it is saved in a chat: no other write may hand its key
 * to a new person or group.
 */
function draftChatStaysPut(current: Booking, next: Booking, fields: Record<string, unknown>): void {
  const key = fields.draft_chat;
  if (typeof key === "string") {
    const oldLead = current.guests[0]?.id;
    const leadPin = current.draft_chat === null && key === oldLead && next.guests[0]?.id !== oldLead && next.guests.some((g) => g.id === key);
    if (!leadPin && !bookingChats(next).some((t) => t.key === key)) throw new Error(CHAT_NOT_ON_BOOKING);
  }
  if (!("draft_chat" in fields) && current.draft !== null && draftChatGone(current) && !draftChatGone(next)) {
    throw new Error(`The draft is for a chat that isn't on this booking (${current.draft_chat}), and this change would give that id to a new chat. Save the draft in a chat, or clear it, first.`);
  }
}

/** writeDraftIfUnchanged's refusal when the draft changed since the run read it. */
export const DRAFT_CHANGED = "The draft was changed while Redraft was writing, so the new one was not saved. Press Redraft again if you want a fresh one.";

/** The chat a Redraft writes for, as it was when the run started: a tab, or the lead when there is no tab to open. */
export type DraftTarget = { key: string; jid: string | null; phone: string | null };

/**
 * Writes a draft made from an earlier read of the booking (Redraft takes about
 * half a minute). Refuses when the draft itself changed in the meantime, so a
 * draft saved by hand or by an agent is never overwritten. `draftFor` is the
 * lessons fingerprint the prompt was built from, so if the lessons changed
 * during the run, the page shows its stale-draft warning. `draftChat` is the chat
 * the reply was written for: when it is no longer on the booking (unlinked, its id now
 * another group's, the person's number changed, the lead changed), nothing is written.
 */
export async function writeDraftIfUnchanged(
  dir: string,
  id: string,
  draft: string,
  expected: { draft: string | null; draftFor: string; draftChat: DraftTarget },
  now: Date,
  rules: Rules,
  by: DraftSource,
): Promise<Booking> {
  const valid = validatePatch({ draft });
  const { source, current } = await writableSource(dir, id, rules);
  const want = expected.draftChat;
  const tab = bookingChats(current).find((t) => t.key === want.key);
  // A real tab must be the same chat; the lead with no tab (no number, or a sample) must still be the lead.
  const still = want.jid === null && want.phone === null ? current.guests[0]?.id === want.key : tab !== undefined && tab.jid === want.jid && tab.phone === want.phone;
  if (!still) throw new Error(DRAFT_CHAT_WENT);
  if (current.draft !== expected.draft) {
    throw new Error(DRAFT_CHANGED);
  }
  let next = patchBookingText(source, { ...valid, draft_for: expected.draftFor, draft_chat: want.key, updated: isoNow(now) });
  const saved = parseBooking(id, next, rules).draft;
  next = patchBookingText(next, { draft_by: saved === null ? null : { by, hash: draftHash(saved) } });
  const booking = checked(id, source, next, ["draft", "draft_by", "draft_for", "draft_chat", "updated"], rules);
  await writeText(dir, id, next);
  return booking;
}

export async function addBookingNote(dir: string, id: string, note: string, date: string, now: Date, rules: Rules): Promise<Booking> {
  const { source } = await writableSource(dir, id, rules);
  const withNote = appendNote(source, note, date);
  const next = patchBookingText(withNote, { updated: isoNow(now) });
  const booking = checked(id, source, next, ["notes", "updated"], rules);
  await writeText(dir, id, next);
  return booking;
}

/**
 * Reads only a file's shape (people, lessons, draft, chats, notes) for the checks a write makes.
 * Its numbers price nothing anyone sees: the one write path that uses it returns no booking.
 */
const SHAPE_ONLY: Rules = { currency: "XXX", lessonMinutes: 5, starts: [], tiers: [{ fromLessons: 1, byPeople: [0] }], maxPeople: 1 };

/**
 * After a send went: the draft is cleared when it is still the text sent, with the tagged message
 * when the send replied to it (a newer draft stays, only the tag goes), then the dated note. Takes
 * no rules: a send that finishes while settings.md's prices have a problem still clears its draft,
 * so the same draft can't be sent twice. A cleared draft needs no lessons fingerprint.
 */
export async function afterSendWrite(dir: string, id: string, sent: { text: string; replied: boolean }, note: string, date: string, now: Date): Promise<void> {
  try {
    await patchBooking(dir, id, (sent.replied ? { draft: null, reply_to: null } : { draft: null }) as BookingPatch, { baseDraft: sent.text, now }, SHAPE_ONLY);
  } catch {
    if (sent.replied) await patchBooking(dir, id, { reply_to: null } as BookingPatch, { now }, SHAPE_ONLY).catch(() => undefined);
  }
  await addBookingNote(dir, id, note, date, now, SHAPE_ONLY);
}

export function slug(name: string): string {
  return slugify(name, "client");
}


export async function createBooking(
  dir: string,
  input: { client: string; sport?: Sport; whatsapp?: string },
  now: Date,
  rules: Rules,
  /** settings.md's time zone: the month in the id is that month there. */
  timeZone: string,
): Promise<Booking> {
  const client = input.client.trim();
  if (client === "") throw new Error("Give the client a name");
  if (client.length > NAME_MAX) throw new Error(`The client name must be at most ${NAME_MAX} characters`);
  if (input.sport !== undefined && !(SPORTS as readonly unknown[]).includes(input.sport)) throw new Error("Sport must be ski or snowboard");
  const whatsapp = input.whatsapp?.trim() || null;
  if (whatsapp !== null && whatsapp.length > NAME_MAX) throw new Error(`whatsapp must be short text, at most ${NAME_MAX} characters`);
  return createBookingFile(dir, client, newBookingText({ client, sport: input.sport ?? null, whatsapp, now: isoNow(now) }), now, rules, timeZone);
}

/** Saves a new booking's whole text under an id made from the client's name and the month. */
export async function createBookingFile(dir: string, client: string, text: string, now: Date, rules: Rules, timeZone: string): Promise<Booking> {
  const base = `${slug(client)}-${todayIn(timeZone, now).slice(0, 7)}`;
  // Write a temp file, then link it into place: atomic, and it never replaces an existing booking.
  // A taken id (same slug, same month) moves on to -2, -3 and so on.
  const tmp = join(dir, `${base}.md.tmp-${randomUUID().slice(0, 8)}`);
  await writeFile(tmp, text, "utf8");
  try {
    for (let n = 1; n <= MAX_SAME_ID; n += 1) {
      const id = n === 1 ? base : `${base}-${n}`;
      try {
        await link(tmp, bookingPath(dir, id));
        return parseBooking(id, text, rules);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      }
    }
    throw new Error(`There are already ${MAX_SAME_ID} bookings called ${base}`);
  } finally {
    await unlink(tmp);
  }
}

const MAX_SAME_ID = 99;
