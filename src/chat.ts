// The WhatsApp chat as the Messages tab shows it: the host contract that the
// server and each Mac's host entry share, how a raw database row becomes a
// message, and which Mac's copy of the chat to show. Pure: no files.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { createId, createIn, createResultOut, macState, repairEvidence, repairLookIn, sendId, sendIn, sendResult } from "./send-contract";

/** Seconds between 1970-01-01 and 2001-01-01 (WhatsApp stores Apple time). */
export const APPLE_EPOCH = 978307200;

/** How many messages one read returns at most, newest first in the database. */
/** What the page, the AI draft and `bb lessons chat` say when no Mac is set to read WhatsApp from. */
export const WHATSAPP_OFF = "WhatsApp reading is off. To show chats here, add your Mac in the plugin settings (see the README).";

export const READ_LIMIT = 60;

/** A full number with country code, digits only, no leading 0: what wa.me and WhatsApp's JIDs use. */
export const phoneDigits = z.string().regex(/^[1-9]\d{6,14}$/, "Not a phone number with country code");

/** WhatsApp's group id: digits, optionally digits-digits, then @g.us. */
export const GROUP_JID = /^\d{5,30}(-\d{1,20})?@g\.us$/;

export const MESSAGE_KINDS = ["text", "image", "video", "audio", "contact", "location", "document", "gif", "deleted", "sticker", "other"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

const message = z
  .object({
    id: z.number().int(),
    fromMe: z.boolean(),
    at: z.string(),
    kind: z.enum(MESSAGE_KINDS),
    text: z.string().nullable(),
    /** Group messages only: who wrote it (null when the instructor did). Absent on private chats. */
    author: z.string().max(120).nullable().optional(),
  })
  .strict();
export type ChatMessage = z.infer<typeof message>;

const readOut = z
  .object({
    /** The chats that belong to this number (a phone chat, an @lid chat, or both). */
    chats: z.array(z.object({ jid: z.string(), name: z.string().nullable() }).strict()),
    /** Oldest first. */
    messages: z.array(message),
    /** Every visible message in those chats, not just the ones returned. */
    total: z.number().int(),
    newestAt: z.string().nullable(),
    /** The chat holding the newest shown message (the one a send goes to); null with no messages. */
    newestJid: z.string().nullable(),
    readAt: z.string(),
  })
  .strict();
export type ChatRead = z.infer<typeof readOut>;

const groupOut = readOut
  .extend({
    /** The group's current members, without the instructor and without people who left. */
    members: z.array(z.object({ jid: z.string(), name: z.string().max(120).nullable() }).strict()),
  })
  .strict();
export type GroupRead = z.infer<typeof groupOut>;

const sharedOut = z
  .object({
    /** Newest last message first. */
    groups: z
      .array(
        z
          .object({
            jid: z.string(),
            name: z.string().max(120).nullable(),
            /** Up to 6 member names, the instructor left out. */
            members: z.array(z.string().max(120)).max(6),
            memberCount: z.number().int(),
            lastAt: z.string().nullable(),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
export type SharedGroups = z.infer<typeof sharedOut>;

/**
 * The newest visible message of each asked chat: keyed by phone digits (a person) or group id; `at: null` when there is none.
 * `partial`: LID.sqlite could not be read, so a person's @lid chat may be missing; never news for the watcher.
 */
const newestOut = z
  .object({
    // `mineAt`: the instructor's own newest message, which the chat's newest may have passed already.
    chats: z.array(z.object({ key: z.string().max(60), at: z.string().nullable(), fromMe: z.boolean().nullable(), mineAt: z.string().nullable().optional() }).strict()).max(300),
    readAt: z.string(),
    partial: z.boolean(),
  })
  .strict();
export type NewestRead = z.infer<typeof newestOut>;

/** The study reads only chats where the instructor wrote at least this many text messages. */
export const MIN_MINE = 5;
/** The most chats one study reads: those with the most of the instructor's messages. */
export const MAX_CHATS = 200;
/** Each text a study sample holds is cut to this many characters. */
export const SAMPLE_CHARS = 300;
/** The most names one study chat carries (a large group's members): more would fail the read's check. */
export const NAMES_MAX = 500;

const sampleText = z.string().max(SAMPLE_CHARS * 2);
const studyOut = z
  .object({
    /** Most of the instructor's messages first. */
    chats: z
      .array(
        z
          .object({
            kind: z.enum(["person", "group"]),
            /** A person's number, digits only; null for a group, or a person known only by an @lid id. */
            phone: z.string().max(20).nullable(),
            jid: z.string().max(60),
            /** A group's title; null for a person. */
            title: z.string().max(120).nullable(),
            /** People's names: a person's contact and push names, a group's members' names. */
            names: z.array(z.string().max(120)).max(NAMES_MAX),
            /** Text messages by the instructor, and by everyone else. */
            mine: z.number().int(),
            theirs: z.number().int(),
            firstAt: z.string().nullable(),
            lastAt: z.string().nullable(),
            /** The instructor's newest text messages, each with the text message just before it. */
            samples: z.array(z.object({ before: sampleText.nullable(), mine: sampleText }).strict()).max(20),
          })
          .strict(),
      )
      .max(MAX_CHATS),
    /** The oldest and newest text message of the chats read; null with none. */
    from: z.string().nullable(),
    to: z.string().nullable(),
    /** Chats left out by the skip list. */
    skipped: z.number().int(),
    /** Chats found (before the MAX_CHATS cap): how much history this Mac holds. */
    total: z.number().int(),
  })
  .strict();
export type StudyRead = z.infer<typeof studyOut>;

/** The most people one Mac's listPeople returns; past it the newest are kept. */
export const PEOPLE_MAX = 5000;
/** One person this Mac's WhatsApp has a private chat with. Never message text. */
export const personRow = z
  .object({
    phone: phoneDigits,
    name: z.string().max(120).nullable(),
    nameKind: z.enum(["saved", "push", "number"]),
    lastAt: z.string().max(40).nullable(),
  })
  .strict();
export const peopleOut = z
  .object({
    /** Newest last message first, no date last. */
    people: z.array(personRow).max(PEOPLE_MAX),
    /** People past PEOPLE_MAX, left out. */
    dropped: z.number().int().min(0),
    /** Private chats with no number found anywhere, left out. */
    noNumber: z.number().int().min(0),
  })
  .strict();
export type PersonRow = z.infer<typeof personRow>;
export type PeopleRead = z.infer<typeof peopleOut>;

/** The most chats one search names; past it the newest are kept. */
export const SEARCH_MAX = 50;
/** The most words in one search, and how many days back it may look. */
export const SEARCH_WORDS_MAX = 30;
export const SEARCH_DAYS_MAX = 365;
/** Scripts that write without spaces, where two letters can be a word. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
export const writtenWithoutSpaces = (word: string): boolean => NO_SPACES.test(word);
/**
 * One word (or a few) to look for. A star at the end: any word that starts like this. At least 3
 * letters, so a search can't name nearly every chat.
 */
export const searchWord = z
  .string()
  .max(40)
  .refine((w) => !/\p{Cc}/u.test(w) && !/\*./u.test(w) && (w.normalize("NFC").match(/[\p{L}\p{M}]/gu) ?? []).length >= (writtenWithoutSpaces(w) ? 2 : 3), "Each word needs at least 3 letters; a * only at its end");
/** One person whose private chat holds the words. Never message text, and never which word. */
export const searchRow = personRow.extend({
  /** How many messages hold one of the words; lastAt is the newest of these. */
  hits: z.number().int().min(1),
});
export const searchOut = z
  .object({
    /** Newest hit first. */
    people: z.array(searchRow).max(SEARCH_MAX),
    /** People past SEARCH_MAX, left out. */
    dropped: z.number().int().min(0),
    /** Private chats with the words but no number found anywhere, left out. */
    noNumber: z.number().int().min(0),
  })
  .strict();
export type SearchRow = z.infer<typeof searchRow>;
export type SearchRead = z.infer<typeof searchOut>;

export const hostContract = defineRpcContract({
  readChat: {
    input: z.object({ phone: phoneDigits, limit: z.number().int().min(1).max(200) }).strict(),
    output: readOut,
    // Read-only: safe for bb to send twice if a reply is lost.
    experimental_retryable: true,
  },
  readGroup: {
    input: z.object({ jid: z.string().regex(GROUP_JID, "Not a WhatsApp group id"), limit: z.number().int().min(1).max(200) }).strict(),
    output: groupOut,
    experimental_retryable: true,
  },
  /** The groups this Mac's WhatsApp shares with any of these numbers. */
  sharedGroups: {
    input: z.object({ phones: z.array(phoneDigits).min(1).max(20) }).strict(),
    output: sharedOut,
    experimental_retryable: true,
  },
  lookupName: {
    input: z.object({ phone: phoneDigits }).strict(),
    output: z.object({ name: z.string().max(120).nullable() }).strict(),
    experimental_retryable: true,
  },
  readPhoto: {
    input: z.object({ phone: phoneDigits }).strict(),
    output: z.object({ photo: z.string().max(300_000).nullable() }).strict(),
    experimental_retryable: true,
  },
  /** The newest message of every watched chat, in one go. Read-only. */
  newest: {
    input: z.object({ phones: z.array(phoneDigits).max(200), groups: z.array(z.string().regex(GROUP_JID, "Not a WhatsApp group id")).max(100) }).strict(),
    output: newestOut,
    experimental_retryable: true,
  },
  /** The one-time study: the instructor's own messages across every chat, read-only. */
  studyRead: {
    input: z.object({ skip: z.array(z.string().max(120)).max(200), perChat: z.number().int().min(1).max(20) }).strict(),
    output: studyOut,
    experimental_retryable: true,
  },
  /** Every private chat on this Mac: number, name, last message time. Read-only. */
  listPeople: {
    input: z.object({}).strict(),
    output: peopleOut,
    experimental_retryable: true,
  },
  /** The private chats with one of these words in the last `days`: number, name, newest hit, how many. Read-only. */
  searchChats: {
    input: z.object({ words: z.array(searchWord).min(1).max(SEARCH_WORDS_MAX), days: z.number().int().min(1).max(SEARCH_DAYS_MAX) }).strict(),
    output: searchOut,
    experimental_retryable: true,
  },
  /** What this Mac says about itself before a send. Read-only. */
  status: {
    input: z.object({}).strict(),
    output: macState,
    experimental_retryable: true,
  },
  /** Hands one job to Lessons Sender. NEVER retryable: a lost reply must not become a second send. */
  send: {
    input: sendIn,
    output: z.object({ handed: z.literal(true) }).strict(),
  },
  /** Hands one create job (make a WhatsApp group) to Lessons Sender. NEVER retryable: a lost reply must not become a second group. */
  create: {
    input: createIn,
    output: z.object({ handed: z.literal(true) }).strict(),
  },
  /** The sender's result for one create id; no file yet is "pending". Read-only. */
  createResult: {
    input: z.object({ create_id: createId }).strict(),
    output: createResultOut,
    experimental_retryable: true,
  },
  /** The sender's result for one send id; no file yet is "pending". Read-only. */
  sendResult: {
    input: z.object({ send_id: sendId, measure: z.literal(true).optional() }).strict(),
    output: sendResult,
    experimental_retryable: true,
  },
  /** The evidence a repair may read from this Mac. Read-only. */
  repairLook: {
    input: repairLookIn,
    output: repairEvidence,
    experimental_retryable: true,
  },
});

// ZMESSAGETYPE values, from an earlier WhatsApp board's reader (0 and 1 proven on a real database).
const KIND_BY_TYPE: Record<number, MessageKind> = {
  0: "text",
  1: "image",
  2: "video",
  3: "audio",
  4: "contact",
  5: "location",
  7: "text",
  8: "document",
  11: "gif",
  14: "deleted",
  15: "sticker",
};
/** WhatsApp's own rows (group events, encryption and call notices): never shown. */
export const HIDDEN_TYPES = [6, 10] as const;
const SYSTEM_LOOKING = /^\s*[[{]|@(?:s\.whatsapp\.net|g\.us|lid|broadcast|newsletter)\b/;

export const KIND_LABEL: Record<Exclude<MessageKind, "text">, string> = {
  image: "Photo",
  video: "Video",
  audio: "Voice message",
  contact: "Contact",
  location: "Location",
  document: "Document",
  gif: "GIF",
  deleted: "Message deleted",
  sticker: "Sticker",
  other: "Message",
};

const MAX_TEXT = 4000;

export type RawMessageRow = { id: number; fromMe: number | null; type: number | null; text: string | null; at: number | null; chat?: number | null };

/** One database row as a message, or null when it is a row WhatsApp never shows the client. */
export function toMessage(row: RawMessageRow): ChatMessage | null {
  const type = row.type ?? 0;
  if ((HIDDEN_TYPES as readonly number[]).includes(type)) return null;
  const known = KIND_BY_TYPE[type];
  // An unknown type that looks like system data (JSON, a JID) is WhatsApp's, not the client's.
  if (known === undefined && typeof row.text === "string" && SYSTEM_LOOKING.test(row.text)) return null;
  const kind: MessageKind = known ?? "other";
  const text = kind === "other" || row.text === null || row.text === "" ? null : row.text.slice(0, MAX_TEXT);
  // A text row with no text is an empty shell (an edit or a reaction holder): nothing to show.
  if (kind === "text" && text === null) return null;
  return { id: row.id, fromMe: row.fromMe === 1, at: appleToIso(row.at), kind, text };
}

export function appleToIso(seconds: number | null): string {
  return new Date(((seconds ?? 0) + APPLE_EPOCH) * 1000).toISOString();
}

/** What one Mac said: its read, or why it could not read. */
export type MacRead = { hostId: string; mac: string; read: ChatRead | null; error: string | null };

/**
 * The Mac whose copy to show: of the Macs that found the chat, the one with
 * the newest message (one Mac's WhatsApp may not have synced yet); on a tie,
 * the one holding more messages; then the first Mac in the settings list.
 */
export function pickRead(reads: MacRead[]): MacRead | null {
  let best: MacRead | null = null;
  for (const r of reads) {
    if (r.read === null || r.read.chats.length === 0) continue;
    if (best === null || best.read === null) {
      best = r;
      continue;
    }
    const a = r.read.newestAt ?? "";
    const b = best.read.newestAt ?? "";
    if (a > b || (a === b && r.read.total > best.read.total)) best = r;
  }
  return best;
}

/**
 * A read that found no chat: none at all, or only chat rows with no visible message (Open in
 * WhatsApp, a dry run or a refused new chat can leave an empty row). A person's chats only.
 */
export function noChat(read: ChatRead): boolean {
  return read.chats.length === 0 || (read.total === 0 && read.newestJid === null);
}

/**
 * A person no Mac found a chat with (every read noChat): a new chat to the number's phone jid only
 * when every listed Mac read it and found none; a Mac whose read failed may hold the chat, so
 * then the Macs that couldn't be read. null when a Mac found the chat (today's path) or no Mac is
 * listed.
 */
export function newChatOf(reads: MacRead[], phone: string): { kind: "new"; jid: string } | { kind: "unread"; macs: string[] } | null {
  if (reads.length === 0 || reads.some((r) => r.read !== null && !noChat(r.read))) return null;
  const failed = reads.filter((r) => r.read === null);
  if (failed.length > 0) return { kind: "unread", macs: failed.map((r) => r.mac) };
  return { kind: "new", jid: `${phone}@s.whatsapp.net` };
}

/** "host_x=MacBook Air,host_y=MacBook Pro" into a list, in order. Bad parts are skipped. */
export function parseMacs(setting: string): { hostId: string; mac: string }[] {
  return setting
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const at = part.indexOf("=");
      const hostId = (at < 0 ? part : part.slice(0, at)).trim();
      const mac = (at < 0 ? hostId : part.slice(at + 1)).trim();
      return { hostId, mac: mac === "" ? hostId : mac };
    })
    .filter((m) => /^host_[A-Za-z0-9]+$/.test(m.hostId));
}

/**
 * The Mac a test command names: its whole label, else one whole word of it ("air" for
 * "MacBook Air"), whatever the case. Throws in plain words when none or several match.
 */
export function macByName(macs: { hostId: string; mac: string }[], name: string): { hostId: string; mac: string } {
  const want = name.toLowerCase();
  const exact = macs.filter((m) => m.mac.toLowerCase() === want);
  const found = exact.length > 0 ? exact : macs.filter((m) => m.mac.toLowerCase().split(/[^\p{L}\p{N}'’]+/u).includes(want));
  const labels = (list: { mac: string }[]) => list.map((m) => m.mac).join(", ");
  if (found.length === 0) throw new Error(`No Mac called "${name}" in "Macs to read WhatsApp from". Your Macs: ${labels(macs)}.`);
  if (found.length > 1) throw new Error(`"${name}" matches more than one Mac: ${labels(found)}. Use the full name.`);
  return found[0];
}

/** How much of a tagged message is kept with the draft. */
export const REPLY_MAX = 200;

/** The chat message a draft answers, saved with the booking (`reply_to`): who wrote it, when, and its first 200 characters. */
export type ReplyTo = { from_me: boolean; at: string; kind: MessageKind; text: string | null; chat?: string };

/** The tag for one chat message. */
export function replyToFrom(m: ChatMessage): ReplyTo {
  return { from_me: m.fromMe, at: m.at, kind: m.kind, text: m.text === null || m.text === "" ? null : m.text.slice(0, REPLY_MAX) };
}

/** What the tag shows: the text, or "[Photo]" style plus any caption. */
export function replyLabel(r: ReplyTo): string {
  if (r.kind === "text") return r.text ?? `[${KIND_LABEL.other}]`;
  return `[${KIND_LABEL[r.kind]}]${r.text ? ` ${r.text}` : ""}`;
}

/**
 * A stored or patched `reply_to`: null stays null; a good tag comes back
 * with its text cut to 200 characters; anything else is "bad".
 */
export function readReplyTo(value: unknown): ReplyTo | null | "bad" {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) return "bad";
  const r = value as Record<string, unknown>;
  if (Object.keys(r).some((k) => !["from_me", "at", "kind", "text", "chat"].includes(k))) return "bad";
  if (typeof r.from_me !== "boolean") return "bad";
  // A time zone is required, as the sender's job.parse requires one: a zoneless tag is unreadable here, not a later bad_reply stop.
  if (typeof r.at !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(r.at) || Number.isNaN(new Date(r.at).getTime())) return "bad";
  if (!(MESSAGE_KINDS as readonly unknown[]).includes(r.kind)) return "bad";
  if (r.text !== null && r.text !== undefined && typeof r.text !== "string") return "bad";
  const text = typeof r.text === "string" && r.text !== "" ? r.text.slice(0, REPLY_MAX) : null;
  if (r.chat !== undefined && (typeof r.chat !== "string" || !/^[gc]\d{1,4}$/.test(r.chat))) return "bad";
  return { from_me: r.from_me, at: r.at, kind: r.kind as MessageKind, text, ...(typeof r.chat === "string" ? { chat: r.chat } : {}) };
}
