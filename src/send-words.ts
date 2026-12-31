// The sender's fixed result codes in plain words for the page, and the
// refusals the page must not pair with Open in WhatsApp. Pure.

export const SEND_BUSY = "Already sending.";
export const SEND_LOCKED = "This chat has a send that may have gone out. Check WhatsApp, then tap I checked.";
export const SEND_DUPLICATE = "The same message went to this chat less than 10 minutes ago.";
/** No Mac read this group: nothing was sent. */
export const SEND_NO_SUCH_GROUP = "Couldn't find this group on either Mac. Nothing was sent.";
/** The Mac picked to send can't read the linked group (the other Mac can): nothing was sent. */
export const groupMissingWords = (mac: string) => `The ${mac} doesn't have this group. Nothing was sent.`;
/** No Mac is set: Send and Make group refuse (the page hides them; this is for a call that comes anyway). */
export const WHATSAPP_OFF_SEND = "WhatsApp reading is off, so nothing is sent from here. Use Copy text or Open in WhatsApp, or add your Mac in the plugin settings (see the README).";
export const WHATSAPP_OFF_GROUP = "WhatsApp reading is off, so no group is made from here. Make it in WhatsApp, or add your Mac in the plugin settings (see the README).";
export const SEND_NO_SUCH_CHAT = "That chat isn't on this booking. Nothing was sent.";
export const SEND_NO_NUMBER = "No WhatsApp number with a country code on this booking.";
export const SEND_SAMPLE = "Sample booking: nothing to send to.";
/** How a test run is refused when its booking's file has a problem; the problem's own words follow. */
export const TEST_BOOKING_FILE = "Nothing was opened, because this booking's file has a problem:";
/** The daily check and a repair's runs go only to the number settings.md names (health_check number). */
export const TEST_NUMBER_OTHER = "The test booking's client doesn't have the test number in settings.md. Nothing was opened.";
/** A repair's runs need that number; the daily check runs without it. */
export const TEST_NUMBER_MISSING = "There is no test number under health_check in settings.md. Nothing was opened.";
/** Why no check or repair run can start: settings.md itself. */
export const TEST_BOOKING_MISSING = "settings.md health_check has no test booking.";
export const SETTINGS_UNREADABLE = "settings.md can't be read.";
/** A test run (send-test, the daily check, a repair's runs) opens the client's own chat only, never the open one. */
export const TEST_RUN_CLIENT_ONLY = "A test run goes only to the client's own chat, and this booking doesn't say for certain which chat that is. Nothing was opened.";
/** The tag on the sent chat is a photo, a voice note or another kind with no text: Send replies only to a text message. */
export const SEND_REPLY_TEXT_ONLY = "Send can only reply to a text message. Tap x on the tag to send it as a normal message.";
/** A tag on a chat with no messages yet: a new chat has no message to reply to, so no job carries both. */
export const SEND_NEW_CHAT_REPLY = "This chat has no messages yet, so Send can't reply to one. Tap x on the tag to send it as a normal message.";
/** No Mac found the person's chat, but a Mac's read failed: that Mac may hold it, so it can't be called new. */
export const newChatUnreadWords = (macs: string[]) => `Couldn't read WhatsApp on the ${macs.join(" or the ")}, so Send can't tell if this chat is new. Nothing was sent.`;
/** The draft names a chat that is not on the booking: it is sent from no tab, never the lead's. */
export const SEND_DRAFT_CHAT_GONE = "This draft's chat is no longer on this booking. Nothing was sent.";
/** Refusals where a manual send could double a message or reach the wrong chat: no Open in WhatsApp next to them. */
export const NO_LINK_REFUSALS = [SEND_BUSY, SEND_LOCKED, SEND_DUPLICATE, SEND_NO_SUCH_GROUP, SEND_NO_SUCH_CHAT, SEND_DRAFT_CHAT_GONE];
const DRAFT_ELSEWHERE = "This draft is for ";
/** The draft belongs to another chat than the one Send was tapped in. */
export const draftIsForWords = (chatName: string) => `${DRAFT_ELSEWHERE}${chatName}. Nothing was sent.`;
/** True for words that must never have Open in WhatsApp beside them. */
export const noLinkBeside = (words: string): boolean => NO_LINK_REFUSALS.includes(words) || words.startsWith(DRAFT_ELSEWHERE);

const WORDS: Record<string, (mac: string) => string> = {
  user_active: (m) => `someone was using the ${m}.`,
  user_input_during_send: (m) => `someone was using the ${m}.`,
  idle_unreadable: (m) => `the ${m} couldn't tell if it was in use.`,
  stale: (m) => `it waited too long on the ${m}.`,
  no_process: (m) => `WhatsApp isn't open on the ${m}.`,
  no_accessibility: (m) => `Lessons Sender isn't allowed to control the ${m}'s screen.`,
  chat_not_found: (m) => `WhatsApp on the ${m} couldn't find this chat.`,
  not_allowed: (m) => `the ${m} isn't allowed to send to this chat yet.`,
  version_unproven: (m) => `WhatsApp was updated on the ${m} and needs a test run first.`,
  version_unreadable: (m) => `WhatsApp was updated on the ${m} and needs a test run first.`,
  version_changed: (m) => `WhatsApp was updated on the ${m} and needs a test run first.`,
  rate_day: () => "the sender's limit for today or this hour is reached.",
  rate_hour: () => "the sender's limit for today or this hour is reached.",
  reply_not_found: (m) => `WhatsApp on the ${m} couldn't find the message you tagged. Tap x on the tag to send it as a normal message.`,
  reply_ambiguous: (m) => `two messages on the ${m} look like the one you tagged. Tap x on the tag to send it as a normal message, or reply on your phone.`,
  reply_not_on_screen: (m) => `the message you tagged is too far back in the chat on the ${m}. Tap x on the tag to send it as a normal message, or reply on your phone.`,
  reply_older_unsupported: (m) => `the ${m} can only reply to the newest message. Tap x on the tag to send it as a normal message, or reply on your phone.`,
  reply_failed: (m) => `the ${m} couldn't start a reply to the message you tagged. Nothing was sent.`,
  quote_lost: (m) => `the ${m} couldn't start a reply to the message you tagged. Nothing was sent.`,
  chat_not_new: (m) => `this chat has messages on the ${m} now. Reload the page and try again.`,
  quote_open: (m) => `a reply bar is open in WhatsApp on the ${m}. Close it there (the x on the quote above the typing box), then tap Send again.`,
};

/** Why nothing went, after "Not sent: ". */
export function notSentReason(code: string | null, mac: string): string {
  const words = code === null ? undefined : WORDS[code];
  if (words !== undefined) return words(mac);
  return `Lessons Sender stopped on the ${mac} before pressing Send${code === null ? "" : ` (${code})`}.`;
}

/** hh:mm in `timeZone` (settings.md's time_zone). */
export function timeIn(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

// ---- Making a WhatsApp group (make-groups) ----

export const CREATE_BUSY = "Already making a group.";
export const CREATE_LOCKED = "A group may have been made. Check WhatsApp, then tap I checked.";

const CREATE_WORDS: Record<string, (mac: string) => string> = {
  create_off: (m) => `The ${m} isn't set up to make groups yet.`,
  name_already_used: () => "You already have a WhatsApp group with that name. Pick another name.",
  number_not_found: () => "WhatsApp found no one with one of these numbers. Check the numbers on the booking.",
  member_is_own_number: () => "One of the numbers is your own.",
  own_number_unknown: (m) => `The ${m} doesn't know your own WhatsApp number yet, so nothing was made. Open WhatsApp on it and try again.`,
  stale: (m) => `It waited too long on the ${m}, so nothing was made. Try again.`,
};

/** Why no group was made (a failed create's code), in plain words. */
export function createWords(code: string | null, mac: string): string {
  const words = code === null ? undefined : CREATE_WORDS[code];
  return words !== undefined ? words(mac) : `The ${mac}'s WhatsApp didn't look as expected, so nothing was made. Try again, or make it on your phone.`;
}

/** The Make group sheet's name: the lead's first name, then "<place> lessons" (settings.md's place), or just "lessons" without one. */
export function defaultGroupName(leadName: string, place: string | null): string {
  const first = leadName.trim().split(/\s+/)[0] ?? "";
  const lessons = place === null ? "lessons" : `${place} lessons`;
  return first === "" ? lessons.charAt(0).toUpperCase() + lessons.slice(1) : `${first}, ${lessons}`;
}

/** "Anna", "Anna and Ben", "Anna, Ben and Cy". */
export function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
