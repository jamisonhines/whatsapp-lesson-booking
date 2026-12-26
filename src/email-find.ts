// The client's email address found in their own chat messages, and the WhatsApp
// draft that goes with a calendar invite. Pure: no files, no Google.
// OPENS, WORD, WRITTEN, MEANT and writtenIn are copied from Calls
// (bb-plugin-calls, src/channels.ts), where they read a contact line.
import type { ChatMessage } from "./chat";

/** Only the shape of an address: any provider. */
export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What may stand right before an address, besides a space: it opens, separates or marks it (*, a backtick, the long and the short dash). */
const OPENS = "\\s(<\\[\"\\u201c\\u201d,;:/|=*`\\u2014\\u2013";
/** One whole word with an @ in it. After the @ it also ends at what closes. */
const WORD = new RegExp(`@*[^${OPENS}@]+@[^${OPENS})>\\]?!]*`, "g");
/** The word is an address only when nothing is left over but quotes around it, an 's and the sentence's full stop. An apostrophe inside the name is part of it. */
const WRITTEN = /^['\u2018]*([\w.+-]+(?:'[\w.+-]+)*@[\w-]+(?:\.[\w-]+)+)\.*(?:['\u2018]s)?[.'\u2018]*$/;
/** Not an address we can read, but meant as one: a name before the @ and a dot inside what follows. Not "@ana.b" or "ana@home". */
const MEANT = /^['\u2018]*[^'\u2018].*@.*\.[^.'\u2018]/;
/** Chat only: a name and an @ with nothing after it, an address broken off by a space. */
const BROKEN = /[^'\u2018]@$/;

/** The addresses in one message, in order; null for one that can't be read whole. Never a part of one: tom&jerry@ex.com is not jerry@ex.com. */
function writtenIn(text: string): (string | null)[] {
  const words = text.replace(/\u2019/g, "'").match(WORD) ?? [];
  return words.flatMap((w) => WRITTEN.exec(w)?.[1] ?? (MEANT.test(w) || BROKEN.test(w) ? [null] : []));
}

/** Addresses in the client's own messages (never fromMe), lower-cased, first-seen order, no repeats. `unreadable`: something meant as an address that can't be read whole. */
export function emailsInChat(messages: ChatMessage[]): { found: string[]; unreadable: boolean } {
  const all = messages.flatMap((m) => (m.fromMe === false && m.text !== null ? writtenIn(m.text) : []));
  const found = [...new Set(all.flatMap((a) => (a === null ? [] : [a.toLowerCase()])))];
  return { found, unreadable: all.includes(null) };
}

/** The message that asks them to tap Yes; `when` names each lesson. Written by code, never AI. */
export function inviteDraft(firstName: string, email: string, when: string[]): string {
  const many = when.length > 1;
  const list = many ? `${when.slice(0, -1).join("; ")} and ${when[when.length - 1]}` : when[0];
  return `Hi ${firstName}! I just sent a calendar invite to ${email}. Tap Yes in it to confirm your ${many ? "lessons" : "lesson"} on ${list}. Until you do, I can't promise the ${many ? "times" : "time"}.`;
}
