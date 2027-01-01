// Auto drafts, the watcher's pure part: which booking chats are watched, the newest message of
// each across every Mac, and which chat is due for a draft now. No files, no WhatsApp, no AI.
import type { Booking } from "../booking";
import { GROUP_JID, type NewestRead } from "../chat";
import { draftSource, mayAutoReplace } from "../draft-by";
import { whatsappDigits } from "../whatsapp";

/** A booking paid in full stops being watched this many days after its last lesson. */
export const PAID_CUTOFF_DAYS = 14;
/** A chat seen for the first time whose newest message is older than this is marked, never drafted for. */
export const SEED_HOURS = 48;
/** How often the server looks. */
export const TICK_MS = 60_000;
/** How long typing on the page holds a booking back from auto drafts (the page renews it while it goes on). */
export const HOLD_MS = 3 * 60_000;

/** One watched chat: `key` is `p:<digits>` for a person, `g:<jid>` for a group; `tab` the booking's chat key (g1, c1). */
export type WatchedChat = { key: string; bookingId: string; tab: string; kind: "person" | "group"; phone: string | null; jid: string | null };
/** The newest message of one chat across every Mac; `at: null` when no Mac has one. `mineAt`: the instructor's own newest. */
export type Newest = { at: string | null; fromMe: boolean | null; mineAt?: string | null };
/** What the watcher last did for a chat, up to the message time `at`. */
export type Handled = { at: string; outcome: "drafted" | "no-reply" | "skipped" | "failed" | "old"; bookingId: string; runId: string | null; reason: string | null };
export type DueChat = WatchedChat & { at: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The date `days` before `date` (yyyy-mm-dd). */
const daysBefore = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);

/** Paid in full and its last lesson more than PAID_CUTOFF_DAYS before today. */
export function longPaid(b: Booking, today: string): boolean {
  if (b.status !== "paid") return false;
  const dates = b.slots.map((l) => l.date).filter((d): d is string => d !== null);
  if (dates.length === 0) return false;
  return dates.reduce((a, d) => (d > a ? d : a)) < daysBefore(today, PAID_CUTOFF_DAYS);
}

/** True when booking `a` is newer than `b`: the later `created`, then the later id. */
const newer = (a: Booking, b: Booking) => {
  const ca = a.created ?? "";
  const cb = b.created ?? "";
  return ca !== cb ? ca > cb : a.id > b.id;
};

/**
 * The chats to watch: the current people with a number and the linked groups of every booking that is
 * not a sample, not cancelled and not paid long ago. A chat on several bookings goes to the newest booking.
 */
export function watchedChats(bookings: Booking[], today: string): WatchedChat[] {
  const owner = new Map<string, { chat: WatchedChat; booking: Booking }>();
  const put = (chat: WatchedChat, booking: Booking) => {
    const was = owner.get(chat.key);
    if (was === undefined || newer(booking, was.booking)) owner.set(chat.key, { chat, booking });
  };
  for (const b of bookings) {
    if (b.sample || b.status === "cancelled" || longPaid(b, today)) continue;
    const lead = b.guests[0];
    for (const g of b.guests) {
      // The lead's number is the booking's, as a send uses it.
      const digits = whatsappDigits(g.id === lead?.id ? b.whatsapp : g.whatsapp);
      if (digits === null) continue;
      const key = `p:${digits}`;
      if (owner.get(key)?.booking === b) continue; // two people with one number: the first
      put({ key, bookingId: b.id, tab: g.id, kind: "person", phone: digits, jid: null }, b);
    }
    for (const g of b.groups) put({ key: `g:${g.jid}`, bookingId: b.id, tab: g.id, kind: "group", phone: null, jid: g.jid }, b);
  }
  return [...owner.values()].map((o) => o.chat);
}

/**
 * Every Mac's answer as one map by chat key, read in settings order: the newer message wins, a tie keeps
 * the earlier Mac. A partial answer (LID.sqlite not read, so an @lid chat may be missing) is left out.
 */
export function mergeNewest(reads: (NewestRead | null)[]): Map<string, Newest> {
  const out = new Map<string, Newest>();
  for (const read of reads) {
    if (read === null || read.partial) continue;
    for (const c of read.chats) {
      const key = GROUP_JID.test(c.key) ? `g:${c.key}` : `p:${c.key}`;
      const was = out.get(key);
      const mineAt = [was?.mineAt, c.mineAt].reduce<string | null>((a, at) => (at != null && (a === null || Date.parse(at) > Date.parse(a)) ? at : a), null);
      const top = was === undefined || (c.at !== null && (was.at === null || Date.parse(c.at) > Date.parse(was.at))) ? c : was;
      out.set(key, { at: top.at, fromMe: top.fromMe, ...(mineAt === null ? {} : { mineAt }) });
    }
  }
  return out;
}

/** Why a draft may not be replaced, by who made it. */
export const DRAFT_WHY = { you: "draft is yours", ai: "draft by AI draft", agent: "draft by the Agent" } as const;

/**
 * Which chats are due for a draft now, which are seen for the first time with only old messages (to be
 * marked, never drafted for), and a reason for every watched chat. At most one chat per booking (its
 * most recent); oldest first.
 */
export function dueChats(input: {
  watched: WatchedChat[];
  newest: Map<string, Newest>;
  handled: Record<string, Handled>;
  bookings: Map<string, Booking>;
  now: Date;
  quietMinutes: number;
  busy: Set<string>;
}): { due: DueChat[]; old: DueChat[]; why: Record<string, string> } {
  const { watched, newest, handled, bookings, now, quietMinutes, busy } = input;
  const why: Record<string, string> = {};
  const old: DueChat[] = [];
  const ready: DueChat[] = [];
  for (const w of watched) {
    const n = newest.get(w.key);
    const b = bookings.get(w.bookingId);
    if (n === undefined || n.at === null || b === undefined) {
      why[w.key] = "no messages";
      continue;
    }
    const at = n.at;
    const age = now.getTime() - Date.parse(at);
    const mark = Object.hasOwn(handled, w.key) ? handled[w.key] : undefined;
    // An answer no newer than the marker (a Mac behind the other) is never news.
    if (mark !== undefined && Date.parse(at) <= Date.parse(mark.at)) why[w.key] = "already handled";
    else if (mark === undefined && age > SEED_HOURS * 60 * 60 * 1000) {
      why[w.key] = "older than 48 hours";
      old.push({ ...w, at });
    } else if (n.fromMe !== false) why[w.key] = "last message is yours";
    else if (age < quietMinutes * 60 * 1000) why[w.key] = `waiting (quiet ${quietMinutes} min)`;
    else if (!mayAutoReplace(b)) why[w.key] = DRAFT_WHY[draftSource(b) as keyof typeof DRAFT_WHY];
    else if (busy.has(b.id)) why[w.key] = "busy";
    else ready.push({ ...w, at });
  }
  // One draft per booking: its most recent chat.
  const pick = new Map<string, DueChat>();
  for (const c of ready) {
    const was = pick.get(c.bookingId);
    if (was === undefined || Date.parse(c.at) > Date.parse(was.at)) pick.set(c.bookingId, c);
  }
  for (const c of ready) why[c.key] = pick.get(c.bookingId) === c ? "due" : "another chat on this booking is newer";
  const oldestFirst = (a: DueChat, b: DueChat) => Date.parse(a.at) - Date.parse(b.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return { due: [...pick.values()].sort(oldestFirst), old: old.sort(oldestFirst), why };
}
