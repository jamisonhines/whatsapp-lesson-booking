// A booking's list of chats: its groups, then its people. Pure: no files.
import type { Booking, BookingPatch } from "./booking";
import { whatsappDigits } from "./whatsapp";

export type ChatTab = { key: string; kind: "group" | "person" | "past"; name: string; phone: string | null; jid: string | null };

/** A write naming a draft chat that is not one of the booking's tabs is refused with this. */
export const CHAT_NOT_ON_BOOKING = "That chat isn't on this booking.";
/** Redraft's write is refused with this when its chat went away (or changed) while it wrote. */
export const DRAFT_CHAT_WENT = "The chat this draft was for is no longer on this booking. Nothing was saved.";
/** Said where the chat of a draft whose chat is gone would be named. */
export const GONE_CHAT_NAME = "a chat no longer on this booking";

/**
 * True when the saved draft names a chat that is not on the booking (a hand edit, an old race).
 * Such a draft belongs to no tab: it is shown as waiting elsewhere and never sent, to the lead or anyone.
 */
export function draftChatGone(b: Booking): boolean {
  const key = b.draft_chat;
  return key !== null && ![...b.guests, ...b.past_guests, ...b.groups].some((x) => x.id === key);
}

/** group_unlink refuses with this when the saved draft is for that group (force unlinks and deletes it). */
export const GROUP_HAS_DRAFT = "There is a draft for this group";

const groupNumber = (id: string): number => Number(/^c(\d+)$/.exec(id)?.[1] ?? 0);

/** Groups (newest first), then people with a usable number, then past people with one. One tab per number. */
export function bookingChats(b: Booking): ChatTab[] {
  if (b.sample) return [];
  const tabs: ChatTab[] = [...b.groups]
    .sort((x, y) => groupNumber(y.id) - groupNumber(x.id))
    .map((g) => ({ key: g.id, kind: "group", name: g.name, phone: null, jid: g.jid }));
  const seen = new Set<string>();
  const people = [
    ...b.guests.map((g) => ({ g, kind: "person" as const })),
    ...b.past_guests.map((g) => ({ g, kind: "past" as const })),
  ];
  for (const { g, kind } of people) {
    const digits = whatsappDigits(g.whatsapp);
    if (digits === null || seen.has(digits)) continue;
    seen.add(digits);
    tabs.push({ key: g.id, kind, name: g.name, phone: digits, jid: null });
  }
  return tabs;
}

/** The tab for b.chat; else the lead's tab; else the first tab; else null. */
export function currentChat(b: Booking): ChatTab | null {
  const tabs = bookingChats(b);
  const lead = b.guests[0];
  return (
    tabs.find((t) => t.key === b.chat) ??
    (lead ? tabs.find((t) => t.key === lead.id) : undefined) ??
    tabs[0] ??
    null
  );
}

/** The group name, or the person's name. */
export function chatName(tab: ChatTab): string {
  return tab.name;
}

/** The next free group id: one past the highest c number ever in groups. */
export function nextGroupId(b: Booking): string {
  return `c${Math.max(0, ...b.groups.map((g) => groupNumber(g.id))) + 1}`;
}

/**
 * Before the lead changes: null chat fields mean "the lead's chat", so each one in use is
 * pinned to the chat it means now (the open chat, the draft's, the tagged message's).
 * Without this, a draft written to the old lead would become the new lead's draft.
 */
export function leadPins(b: Booking): BookingPatch {
  const lead = b.guests[0];
  if (lead === undefined) return {};
  const pins: BookingPatch = {};
  if (b.chat === null) pins.chat = currentChat(b)?.key ?? lead.id;
  if (b.draft !== null && b.draft_chat === null) pins.draft_chat = lead.id;
  if (b.reply_to !== null && b.reply_to.chat === undefined) pins.reply_to = { ...b.reply_to, chat: lead.id };
  return pins;
}
