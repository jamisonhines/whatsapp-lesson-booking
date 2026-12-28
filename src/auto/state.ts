// Auto drafts' own records, in the plugin's data folder (never the lessons folder): per chat, the
// newest message time the watcher has handled, so a reload never drafts twice; and one record per run.
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LessonStatus, Sport } from "../booking";
import type { LessonPoint } from "./answer";
import type { Handled } from "./watch";

/** The auto drafts folder inside the plugin's own data folder; writeHandled makes it, private (700). */
export const autoDir = (ownData: string): string => join(ownData, "auto");

const handledPath = (dir: string) => join(dir, "handled.json");

/** Replaces a whole file at once: a write cut off half way leaves the old file. Private (600). */
export async function writeWhole(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  await rename(tmp, path);
}

/**
 * Per chat key, what was last handled. No file yet is none; a file that can't be read throws (the
 * watcher waits). An entry whose `at` is not a time is dropped: it could never be compared.
 */
export async function readHandled(dir: string): Promise<Record<string, Handled>> {
  let text: string;
  try {
    text = await readFile(handledPath(dir), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw cause;
  }
  const map: unknown = JSON.parse(text);
  if (typeof map !== "object" || map === null || Array.isArray(map)) throw new Error("handled.json is not a list of chats.");
  const out: Record<string, Handled> = {};
  for (const [key, entry] of Object.entries(map as Record<string, unknown>)) {
    const at = (entry as { at?: unknown } | null)?.at;
    if (typeof at === "string" && !Number.isNaN(Date.parse(at))) out[key] = entry as Handled;
  }
  return out;
}

/** Replaces the whole file at once: a write cut off half way leaves the old file. */
export async function writeHandled(dir: string, map: Record<string, Handled>): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeWhole(handledPath(dir), JSON.stringify(map, null, 2));
}

/** At most this many auto runs a day (settings.md's day); the watcher pauses until the next day. */
export const MAX_AUTO_RUNS_PER_DAY = 60;

/**
 * One auto run: what it was for, how it ended, and exactly what it changed, so the changes can be
 * taken back when its draft is not used. `files` holds draftHash of each settings file's text as the
 * drafter saw it (null when it had none); `lines` one "Auto added: Jan 14, 10:00, Offered" per change.
 */
export type RunRecord = {
  id: string;
  bookingId: string;
  chatKey: string;
  tab: string;
  messageAt: string;
  at: string;
  outcome: "drafted" | "no-reply" | "skipped" | "failed";
  reason: string | null;
  added: { lessonId: string; date: string | null; start: string | null; status: LessonStatus; sport: Sport; guests: string[] }[];
  set: { lessonId: string; before: LessonPoint; after: LessonPoint }[];
  draftHash: string | null;
  leftForYou: string | null;
  lines: string[];
  kind: string;
  files: Record<"voice" | "teaching" | "learned", string | null>;
  undone: "cleared" | "replaced" | "answered-elsewhere" | null;
};

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const RUN_ID = /^r[a-z2-7]{20}$/;

export function newRunId(): string {
  return `r${Array.from(randomBytes(20), (b) => B32[b & 31]).join("")}`;
}

const runsDir = (dir: string) => join(dir, "runs");
const runPath = (dir: string, id: string) => {
  if (!RUN_ID.test(id)) throw new Error("Not a run id");
  return join(runsDir(dir), `${id}.json`);
};

/** Saves a run's record, replacing an earlier copy of the same run. */
export async function writeRun(dir: string, r: RunRecord): Promise<void> {
  const path = runPath(dir, r.id);
  await mkdir(runsDir(dir), { recursive: true, mode: 0o700 });
  await writeWhole(path, JSON.stringify(r, null, 2));
}

/** A run's record; null when there is none. */
export async function readRun(dir: string, id: string): Promise<RunRecord | null> {
  try {
    return JSON.parse(await readFile(runPath(dir, id), "utf8")) as RunRecord;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
}

/** Every record whose file changed at or after `since` (ms), or all of them. One that can't be read is skipped. */
async function records(dir: string, since?: number): Promise<RunRecord[]> {
  let names: string[];
  try {
    names = await readdir(runsDir(dir));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }
  const out: RunRecord[] = [];
  for (const name of names) {
    if (!/^r[a-z2-7]{20}\.json$/.test(name)) continue;
    const path = join(runsDir(dir), name);
    try {
      // A record is written when its run ends, so its file is never older than its run.
      if (since !== undefined && (await stat(path)).mtimeMs < since) continue;
      out.push(JSON.parse(await readFile(path, "utf8")) as RunRecord);
    } catch {
      // half written or gone: its writer finishes it
    }
  }
  return out;
}

/** Deletes the records of runs that started before `cutoff` (ms). */
export async function pruneRuns(dir: string, cutoff: number): Promise<void> {
  for (const r of await records(dir)) if (Date.parse(r.at) < cutoff) await rm(runPath(dir, r.id), { force: true });
}

/** Every run record there is. */
export const allRuns = (dir: string): Promise<RunRecord[]> => records(dir);

/** The booking's newest run (by `at`), of those `which` keeps; null when it has none. */
export async function latestRun(dir: string, bookingId: string, which: (r: RunRecord) => boolean = () => true): Promise<RunRecord | null> {
  const mine = (await records(dir)).filter((r) => r.bookingId === bookingId && !Number.isNaN(Date.parse(r.at)) && which(r));
  return mine.reduce<RunRecord | null>((a, r) => (a === null || Date.parse(r.at) > Date.parse(a.at) ? r : a), null);
}

/** How many runs started at or after `iso`. */
export async function runsSince(dir: string, iso: string): Promise<number> {
  const since = Date.parse(iso);
  return (await records(dir, since)).filter((r) => Date.parse(r.at) >= since).length;
}
