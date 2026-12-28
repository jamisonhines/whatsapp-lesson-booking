// Every draft that was saved, kept 120 days in the plugin's own data folder (never the lessons
// folder), one private file each, with what became of it. The nightly learning run reads it.
// Callers run these one at a time.
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { draftHash, type DraftSource } from "../draft-by";
import { pruneRuns, writeWhole, type RunRecord } from "./state";

export type ArchiveEntry = {
  id: string;
  bookingId: string;
  /** The booking's tab the draft was for. */
  chat: string;
  chatJid: string | null;
  /** convId: tells conversations apart without naming them. */
  conv: string;
  at: string;
  source: DraftSource;
  text: string;
  /** personKind's words; empty when not known. */
  kind: string;
  runId: string | null;
  files: RunRecord["files"] | null;
  outcome: null | { kind: "sent"; text: string; at: string; via: "page" | "chat" } | { kind: "not-used"; at: string; why: "cleared" | "replaced" | "no-message" };
  learnedAt: string | null;
  /** False when it was saved where this chat had no draft; else it was written over the one before. */
  over?: boolean;
  /** A text the plugin wrote from a template under your name (the calendar invite): never learned from. */
  template?: true;
};

export const ARCHIVE_DAYS = 120;

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const ENTRY_ID = /^e[a-z2-7]{20}$/;

export function newEntryId(): string {
  return `e${Array.from(randomBytes(20), (b) => B32[b & 31]).join("")}`;
}

/** "c" and 8 hex of FNV-1a over "bookingId/chat". */
export function convId(bookingId: string, chat: string): string {
  return `c${draftHash(`${bookingId}/${chat}`).split(":")[1]}`;
}

const archiveDir = (dir: string) => join(dir, "archive");
const entryPath = (dir: string, id: string) => {
  if (!ENTRY_ID.test(id)) throw new Error("Not an entry id");
  return join(archiveDir(dir), `${id}.json`);
};

async function writeEntry(dir: string, e: ArchiveEntry): Promise<void> {
  const path = entryPath(dir, e.id);
  await mkdir(archiveDir(dir), { recursive: true, mode: 0o700 });
  await writeWhole(path, JSON.stringify(e, null, 2));
}

/** Every entry, oldest first. One that can't be read is skipped. */
export async function listEntries(dir: string): Promise<ArchiveEntry[]> {
  let names: string[];
  try {
    names = await readdir(archiveDir(dir));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }
  const out: ArchiveEntry[] = [];
  for (const name of names) {
    if (!/^e[a-z2-7]{20}\.json$/.test(name)) continue;
    try {
      out.push(JSON.parse(await readFile(join(archiveDir(dir), name), "utf8")) as ArchiveEntry);
    } catch {
      // half written or gone
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const openIn = async (dir: string, bookingId: string, chat: string) => (await listEntries(dir)).filter((e) => e.outcome === null && e.bookingId === bookingId && e.chat === chat);

/**
 * Adds an entry. Your own save over a draft replaces the newest open entry of yours for that chat
 * (typing on saves many times), keeping its id and what it was written over.
 */
export async function addEntry(dir: string, e: ArchiveEntry): Promise<void> {
  const mine = e.source === "you" && e.over !== false ? (await openIn(dir, e.bookingId, e.chat)).filter((x) => x.source === "you").at(-1) : undefined;
  await writeEntry(dir, mine === undefined ? e : { ...e, id: mine.id, over: mine.over });
}

/**
 * Says what became of a chat's open entries. With `text` (the draft that was sent, cleared or written
 * over) only the newest entry holding it and the ones it was written over in turn: an older one left
 * open for the nightly pairing stays open. A text on no open entry resolves nothing.
 */
export async function resolveOpen(dir: string, bookingId: string, chat: string, outcome: NonNullable<ArchiveEntry["outcome"]>, text?: string): Promise<void> {
  const open = (await openIn(dir, bookingId, chat)).reverse();
  let hit = open;
  if (text !== undefined) {
    const from = open.findIndex((e) => e.text === text);
    if (from === -1) return;
    const rest = open.slice(from);
    const first = rest.findIndex((e) => e.over === false);
    hit = first === -1 ? rest : rest.slice(0, first + 1);
  }
  for (const e of hit) await writeEntry(dir, { ...e, outcome });
}

/** Rewrites one entry with what `change` makes of it, read afresh; null from it, or an entry that is gone, writes nothing. */
export async function patchEntry(dir: string, id: string, change: (e: ArchiveEntry) => ArchiveEntry | null): Promise<void> {
  let e: ArchiveEntry;
  try {
    e = JSON.parse(await readFile(entryPath(dir, id), "utf8")) as ArchiveEntry;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
    throw cause;
  }
  const next = change(e);
  if (next !== null) await writeEntry(dir, { ...next, id: e.id });
}

/** Deletes entries and run records older than ARCHIVE_DAYS. */
export async function pruneEntries(dir: string, now: Date): Promise<void> {
  const cutoff = now.getTime() - ARCHIVE_DAYS * 86_400_000;
  for (const e of await listEntries(dir)) {
    if (Date.parse(e.at) < cutoff) await rm(entryPath(dir, e.id), { force: true });
  }
  await pruneRuns(dir, cutoff);
}
