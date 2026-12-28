// Auto drafts' own records, in the plugin's data folder (never the lessons folder): per chat, the
// newest message time the watcher has handled, so a reload never drafts twice.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Handled } from "./watch";

/** The auto drafts folder inside the plugin's own data folder; writeHandled makes it, private (700). */
export const autoDir = (ownData: string): string => join(ownData, "auto");

const handledPath = (dir: string) => join(dir, "handled.json");

/** Per chat key, what was last handled. No file yet is none; a file that can't be read throws (the watcher waits). */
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
  return map as Record<string, Handled>;
}

/** Replaces the whole file at once: a write cut off half way leaves the old file. */
export async function writeHandled(dir: string, map: Record<string, Handled>): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = `${handledPath(dir)}.tmp`;
  await writeFile(tmp, JSON.stringify(map, null, 2), { mode: 0o600 });
  await rename(tmp, handledPath(dir));
}
