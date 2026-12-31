// An instructor's chat: the same page, draft, tag and Send as a client's, in a
// file of its own (instructor-chats/instructor--<id>.md, beside bookings/), shaped like a
// booking with no lessons. Its id is "instructor--<their id>": a booking's id
// never has two dashes in a row. The name and number always come from the
// card. Pure: no files. The page uses it too.
import { newBookingText, patchBookingText } from "./booking";
import type { Instructor } from "./instructors";

const PREFIX = "instructor--";

/** What a chat may hold; lessons, people and the rest go on a booking. */
const CHAT_KEYS: readonly string[] = ["draft", "draft_chat", "reply_to", "chat", "groups"];

export const NOT_A_BOOKING = "This is an instructor's chat. Lessons go on a booking.";
export const NO_CARD = "This instructor has no card any more, so there is no chat with them.";
export const NO_CARD_NUMBER = "No WhatsApp number with a country code for them. Add it on their Commission tab.";

export const isInstructorChat = (id: string): boolean => id.startsWith(PREFIX);
export const instructorChatId = (instructor: string): string => `${PREFIX}${instructor}`;
/** The instructor a chat's id names; null for a booking's id. */
export const instructorOf = (id: string): string | null => (isInstructorChat(id) ? id.slice(PREFIX.length) : null);

/** The file's text (`source`; null when nothing is saved yet) with the card's name and number in it. */
export function instructorChatText(source: string | null, card: Instructor, now: string): string {
  const { name, whatsapp, sample } = card;
  // A booking file with no sport reads as a problem; a chat has no lessons, so its sport means nothing.
  const text = source ?? newBookingText({ client: name, sport: "ski", whatsapp, now });
  return patchBookingText(text, { client: name, whatsapp, guests: [{ id: "g1", name, whatsapp, level: null }], sample });
}

/** Refuses a save that is not about the chat. */
export function checkChatPatch(id: string, patch: object): void {
  if (isInstructorChat(id) && Object.keys(patch).some((key) => !CHAT_KEYS.includes(key))) throw new Error(NOT_A_BOOKING);
}
