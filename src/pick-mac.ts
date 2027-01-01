// Which Mac sends (D-2026-12-20-19). Pure. The checks come in the readMacs
// order, the Air first. A Mac is available when connected, unlocked, screen on,
// WhatsApp open, its sender running, trusted, proven on this WhatsApp version,
// not busy, allowed this chat, and untouched for IDLE_SECONDS. Both available:
// the one on power, a tie the first. Only a Mac in use left: ask first. None:
// each Mac's reason.
import { isGroupJid, type MacState } from "./send-contract";

export const IDLE_SECONDS = 120;

export type MacCheck = { hostId: string; mac: string; connected: boolean; state: MacState | null; error: string | null };
export type Pick =
  | { kind: "send"; hostId: string; mac: string }
  | { kind: "ask"; hostId: string; mac: string; question: string }
  | { kind: "none"; reason: string };

/** whyNot's words when the sender is limited to certain chats and this is none of them. */
const CHAT_NOT_ALLOWED = "not allowed to send to this chat yet";

/** Why this Mac can't send this chat, in a few plain words; null when it can (in use or not). */
export function whyNot(c: MacCheck, chatJid: string | null): string | null {
  if (!c.connected) return "not connected";
  const s = c.state;
  if (s === null) return "didn't answer";
  if (s.locked !== false) return s.locked === null ? "can't tell if it's locked" : "locked";
  if (s.displayAsleep !== false) return s.displayAsleep === null ? "can't tell if the screen is on" : "screen off";
  if (!s.whatsappRunning) return "WhatsApp closed";
  if (!s.senderInstalled) return "sender not set up";
  if (!s.senderFresh) return "sender not running";
  if (s.axTrusted !== true) return "sender not allowed to control the screen";
  if (!s.versionProven) return "WhatsApp updated, needs a test run";
  if (s.senderBusy) return "busy sending";
  // A group mirrors the sender's _send: groups on, and the allowlist names it, or there is no
  // allowlist and allow_groups is "all" or names it.
  if (chatJid !== null && isGroupJid(chatJid)) {
    const ok = s.groups && (s.allowJids !== null ? s.allowJids.includes(chatJid) : s.allowGroups === "all" || (Array.isArray(s.allowGroups) && s.allowGroups.includes(chatJid)));
    if (!ok) return "not set up to send in groups yet";
  } else if (s.allowJids !== null && (chatJid === null || !s.allowJids.includes(chatJid))) return CHAT_NOT_ALLOWED;
  if (s.idleSeconds === null) return "can't tell if it's in use";
  return null;
}

/**
 * Why this Mac can't make a WhatsApp group, in a few plain words; null when it can (in use or
 * not). The send rules up to the sender itself, then the create switch and the create proof.
 * A send allowlist does not limit making a group.
 */
export function whyNotCreate(c: MacCheck): string | null {
  if (!c.connected) return "not connected";
  const s = c.state;
  if (s === null) return "didn't answer";
  if (s.locked !== false) return s.locked === null ? "can't tell if it's locked" : "locked";
  if (s.displayAsleep !== false) return s.displayAsleep === null ? "can't tell if the screen is on" : "screen off";
  if (!s.whatsappRunning) return "WhatsApp closed";
  if (!s.senderInstalled) return "sender not set up";
  if (!s.senderFresh) return "sender not running";
  if (s.axTrusted !== true) return "sender not allowed to control the screen";
  if (!s.create) return "not set up to make groups yet";
  if (!s.createProven) return "WhatsApp needs a group test run";
  if (s.senderBusy) return "busy sending";
  if (s.idleSeconds === null) return "can't tell if it's in use";
  return null;
}

/**
 * No Mac may send to this chat, and at least one only because its sender is limited to other chats.
 * The message stays the short one everywhere; `chatId` is for the commands a person sets the sender up with.
 */
export class ChatNotAllowed extends Error {
  constructor(message: string, readonly chatId: string) {
    super(message);
  }
}
/** The error for a pick of none (`reason`). */
export const noneError = (reason: string, checks: MacCheck[], chatJid: string): Error => (checks.some((c) => whyNot(c, chatJid) === CHAT_NOT_ALLOWED) ? new ChatNotAllowed(reason, chatJid) : new Error(reason));
/** The chat's id as WhatsApp keeps it, which nobody can guess, for install.py in sender-app/. */
export const allowWords = (chatId: string): string => `Chat id: ${chatId}\nTo allow it, in sender-app in the plugin's folder: /usr/bin/python3 -I -B install.py allow ${chatId}\nThat replaces the whole list: name every other chat to keep after it.`;

const inUse = (c: MacCheck) => (c.state?.idleSeconds ?? 0) < IDLE_SECONDS;

/** job "create": the Mac that makes a group (whyNotCreate; chatJid is not used). */
export function pickMac(checks: MacCheck[], chatJid: string | null, job: "send" | "create" = "send"): Pick {
  if (checks.length === 0) return { kind: "none", reason: "No Macs are set to send from." };
  const why = (c: MacCheck) => (job === "create" ? whyNotCreate(c) : whyNot(c, chatJid));
  const able = checks.filter((c) => why(c) === null);
  const free = able.filter((c) => !inUse(c));
  if (free.length > 0) {
    const onPower = free.filter((c) => c.state?.onPower === true);
    const pick = onPower.length > 0 && onPower.length < free.length ? onPower[0] : free[0];
    return { kind: "send", hostId: pick.hostId, mac: pick.mac };
  }
  if (able.length > 0) {
    const c = able[0];
    const question = job === "create" ? `Make the group from the ${c.mac}? It takes over WhatsApp for about 30 seconds.` : `Send from the ${c.mac}? It takes over WhatsApp for a few seconds.`;
    return { kind: "ask", hostId: c.hostId, mac: c.mac, question };
  }
  return { kind: "none", reason: `${checks.map((c) => `${c.mac} ${why(c)}`).join(", ")}.` };
}
