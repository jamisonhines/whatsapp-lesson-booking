// Where the chats stand, for `bb lessons list --chats`: for each chat on a booking or with an
// instructor, whose message is the newest and when, and whether a draft waits there. Never a
// message's text. A chat that was not or can't be read gets a line too, with why: nothing is
// left out without a word. Pure: no files, no WhatsApp.
import { longPaid, watchedChats, type Newest, type WatchedChat } from "./auto/watch";
import type { Booking } from "./booking";
import { phoneDigits } from "./chat";
import { GONE_CHAT_NAME, bookingChats } from "./chats";
import { dateTimeIn } from "./draft";
import { isInstructorChat } from "./instructor-chat";
import { whatsappDigits } from "./whatsapp";

/** `them` and `you`: whose message is the newest. The words for the rest are in WORDS. */
type Last = "them" | "you" | "none" | "not read" | "no chat" | "no number" | "bad number" | "bad file";
export type Standing = { id: string; chat: string; name: string; kind: "private" | "group" | "instructor"; last: Last; at: string | null; draft: "not sent" | "maybe sent" | null };

const WORDS: Record<Exclude<Last, "them" | "you">, string> = {
  none: "no messages",
  "not read": "not read",
  "no chat": "no chat to read",
  "no number": "no WhatsApp number",
  "bad number": "not read: the number needs a country code",
  "bad file": "not read: its file can't be read",
};

/** The digits a Mac can look up; null for no number, and for one that is no full number. */
const readable = (number: string | null): string | null => {
  const digits = whatsappDigits(number);
  return digits !== null && phoneDigits.safeParse(digits).success ? digits : null;
};
const draftChat = (b: Booking): string | null => (b.draft === null ? null : (b.draft_chat ?? b.guests[0]?.id ?? null));

/** The chats to ask about: the watched ones, on bookings and with instructors, and each chat a draft waits in. */
export function chatsToRead(bookings: Booking[], instructors: Booking[], today: string): WatchedChat[] {
  // Apart: a number on a card and on a booking is a chat of both.
  const out = [...watchedChats(bookings, today), ...watchedChats(instructors, today)].filter((w) => w.phone === null || readable(`+${w.phone}`) !== null);
  for (const b of [...bookings, ...instructors]) {
    const key = draftChat(b);
    if (key === null || b.sample || b.status === "cancelled" || out.some((w) => w.bookingId === b.id && w.tab === key)) continue;
    const tab = bookingChats(b).find((t) => t.key === key);
    if (tab === undefined || (tab.phone !== null && readable(`+${tab.phone}`) === null)) continue;
    out.push({ key: tab.jid === null ? `p:${tab.phone}` : `g:${tab.jid}`, bookingId: b.id, tab: key, kind: tab.kind === "group" ? "group" : "person", phone: tab.phone, jid: tab.jid });
  }
  return out;
}

const lastOf = (n: Newest | undefined): Pick<Standing, "last" | "at"> =>
  n === undefined ? { last: "not read", at: null } : n.at === null ? { last: "none", at: null } : { last: n.fromMe === false ? "them" : "you", at: n.at };

/**
 * One row per chat in `reads` (chatsToRead), then one for what could not be asked about: a broken file, a
 * number that is no full number, nobody with a number, a draft for a chat that is gone. `newest` holds
 * only chats a Mac gave a full answer for: one missing from it was not read. `maybeSent`: the bookings
 * with a send nobody has checked. Theirs first, then what was not read, then the user's, then the
 * rest; the newest on top.
 */
export function chatStanding(books: Booking[], reads: WatchedChat[], newest: Map<string, Newest>, today: string, maybeSent: Set<string>): Standing[] {
  const byId = new Map(books.map((b) => [b.id, b]));
  const row = (b: Booking, chat: string, last: Last, at: string | null = null): Standing => {
    const group = b.groups.find((g) => g.id === chat);
    const name = group?.name ?? [...b.guests, ...b.past_guests].find((g) => g.id === chat)?.name ?? (chat === "-" ? b.client : GONE_CHAT_NAME);
    return { id: b.id, chat, name, kind: group !== undefined ? "group" : isInstructorChat(b.id) ? "instructor" : "private", last, at, draft: draftChat(b) !== chat ? null : maybeSent.has(b.id) ? "maybe sent" : "not sent" };
  };
  const rows = reads.flatMap((w) => {
    const b = byId.get(w.bookingId);
    const { last, at } = lastOf(newest.get(w.key));
    return b === undefined ? [] : [row(b, w.tab, last, at)];
  });
  for (const b of books) {
    if (b.sample || b.status === "cancelled") continue;
    if (b.unreadable) {
      rows.push(row(b, "-", "bad file"));
      continue;
    }
    const mine = () => rows.filter((r) => r.id === b.id);
    if (!longPaid(b, today)) {
      const lead = b.guests[0]?.id;
      for (const g of b.guests) {
        const number = g.id === lead ? b.whatsapp : g.whatsapp;
        if (number !== null && readable(number) === null) rows.push(row(b, g.id, "bad number"));
      }
      // With a tab but no row, its chat is on a newer booking, which has the line.
      if (mine().length === 0 && bookingChats(b).length === 0) rows.push(row(b, lead ?? "-", "no number"));
    }
    const chat = draftChat(b);
    if (chat !== null && !mine().some((r) => r.chat === chat)) rows.push(row(b, chat, "no chat"));
  }
  const rank = (r: Standing) => (r.last === "them" ? 0 : r.last === "not read" || r.last === "bad number" || r.last === "bad file" ? 1 : r.last === "you" ? 2 : 3);
  return rows.sort((a, b) => rank(a) - rank(b) || (a.at !== null && b.at !== null ? Date.parse(b.at) - Date.parse(a.at) : 0));
}

/** The rows as lines, times in `timeZone`. */
export function standingText(rows: Standing[], timeZone: string): string {
  if (rows.length === 0) return "No chats on any booking.";
  return rows
    .map((r) => {
      const last = r.last === "them" || r.last === "you" ? `newest message: ${r.last === "them" ? "theirs" : "yours"}, ${dateTimeIn(r.at ?? "", timeZone)}` : WORDS[r.last];
      const draft = r.draft === null ? [] : [r.draft === "not sent" ? "draft not sent" : "draft maybe sent: check WhatsApp"];
      // A group's name is anyone's text: kept on its own line.
      return [r.id, r.chat, `${r.name.replace(/\s+/g, " ")} (${r.kind})`, last, ...draft].join("  ");
    })
    .join("\n");
}
