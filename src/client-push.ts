// One phone notification when a client writes: which chats are told now, and what is kept so that a
// chat is told once until it is opened. No WhatsApp and no sending here (server.ts does both).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { DueChat, Newest, WatchedChat } from "./auto/watch";
import type { Booking } from "./booking";
import { writeAtomic } from "./store";
import { utcToWall } from "./tz";
import { whatsappDigits } from "./whatsapp";

/** No notification from the first to the second, in settings.md's time zone; what is still not opened then is told in the morning. */
export const NIGHT = { from: "22:00", to: "08:00" } as const;
/** A message older than this is never told. */
export const PUSH_MAX_AGE_MS = 24 * 60 * 60_000;
const KEEP_TOLD_MS = 30 * 24 * 60 * 60_000;

const times = z.record(z.string(), z.string().refine((s) => !Number.isNaN(Date.parse(s))));
const stateShape = z.object({
  /** When this was first on: older messages are not news. */
  since: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  /** Per chat (a WatchedChat's key), its newest message when it was last opened or answered. */
  seen: times,
  /** Per chat, the message that was told. There until the chat is opened or answered. */
  told: times,
});
export type PushState = z.infer<typeof stateShape>;

export const freshPushState = (now: Date): PushState => ({ since: now.toISOString(), seen: {}, told: {} });

const fileOf = (ownData: string) => join(ownData, "client-pushes.json");
/** Null when there is none yet, or it does not hold what it should: then it starts again from now. */
export async function readPushState(ownData: string): Promise<PushState | null> {
  let text: string;
  try {
    text = await readFile(fileOf(ownData), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
  try {
    return stateShape.parse(JSON.parse(text));
  } catch {
    return null;
  }
}
export const writePushState = (ownData: string, s: PushState): Promise<void> => writeAtomic(fileOf(ownData), JSON.stringify(s, null, 2));

export function isNight(now: Date, timeZone: string): boolean {
  const { time } = utcToWall(now.toISOString(), timeZone);
  return time >= NIGHT.from || time < NIGHT.to;
}

const without = (map: Record<string, string>, key: string) => Object.fromEntries(Object.entries(map).filter(([k]) => k !== key));
const later = (a: string | undefined, b: string) => a === undefined || Date.parse(b) > Date.parse(a);

/** The chat was opened (or answered) with `newest` as its newest message. The same state when nothing changes. */
export function opened(s: PushState, key: string, newest: string | null): PushState {
  const told = s.told[key];
  // What was told counts as seen, also when the read was a little behind.
  const at = newest !== null && (told === undefined || later(told, newest)) ? newest : told;
  if (at === undefined || (told === undefined && !later(s.seen[key], at))) return s;
  return { ...s, seen: later(s.seen[key], at) ? { ...s.seen, [key]: at } : s.seen, told: without(s.told, key) };
}

/** Whether the chat was opened or answered with the message of `at`, or later, already in it. */
export const wasSeen = (s: PushState, key: string, at: string): boolean => !later(s.seen[key], at);

/** It was told (`at`), or, with null, the notification did not get through and is tried again. */
export const told = (s: PushState, key: string, at: string | null): PushState => ({ ...s, told: at === null ? without(s.told, key) : { ...s.told, [key]: at } });

/** The chats to tell now, and the state with his own answers counted as opening a chat and old entries gone. */
export function duePushes(s: PushState, watched: WatchedChat[], newest: Map<string, Newest>, now: Date): { due: DueChat[]; state: PushState } {
  const age = (at: string) => now.getTime() - Date.parse(at);
  let state = s;
  const due: DueChat[] = [];
  for (const w of watched) {
    const n = newest.get(w.key);
    if (n === undefined || n.at === null || n.fromMe === null) continue;
    // His newest message, also when the client has written since: both may come between two looks, or at night.
    const mine = n.fromMe ? n.at : (n.mineAt ?? null);
    const before = state.told[w.key];
    if (mine !== null && (before === undefined ? age(mine) <= PUSH_MAX_AGE_MS : later(before, mine))) state = opened(state, w.key, mine);
    if (!n.fromMe && state.told[w.key] === undefined && age(n.at) <= PUSH_MAX_AGE_MS && later(state.since, n.at) && later(state.seen[w.key], n.at)) due.push({ ...w, at: n.at });
  }
  const keep = (map: Record<string, string>, ms: number) => {
    const left = Object.entries(map).filter(([, at]) => age(at) <= ms);
    return left.length === Object.keys(map).length ? map : Object.fromEntries(left);
  };
  const seen = keep(state.seen, PUSH_MAX_AGE_MS);
  const toldLeft = keep(state.told, KEEP_TOLD_MS);
  return { due, state: seen === state.seen && toldLeft === state.told ? state : { ...state, seen, told: toldLeft } };
}

/** The watched chat's key for one chat of a booking; null when it has none. */
export function keyOfChat(b: Booking, chat: string): string | null {
  const group = b.groups.find((g) => g.id === chat);
  if (group !== undefined) return `g:${group.jid}`;
  // The lead's number is the booking's, as in watchedChats.
  const digits = whatsappDigits(chat === b.guests[0]?.id ? b.whatsapp : ([...b.guests, ...b.past_guests].find((g) => g.id === chat)?.whatsapp ?? null));
  return digits === null ? null : `p:${digits}`;
}

/** Who wrote, and nothing of what: it goes through bb's and the phone maker's push services. */
export function pushTitle(w: WatchedChat, b: Booking): string {
  const group = w.kind === "group" ? b.groups.find((g) => g.id === w.tab)?.name : undefined;
  if (w.kind === "group") return group ? `New message in ${group}` : `New message in ${b.client}'s group`;
  return `${b.guests.find((g) => g.id === w.tab)?.name || b.client} wrote`;
}
