// A file replaced whole. Node-only and protected: the watchdog writes its files with it (src/repair-file.ts).
import { rename, writeFile } from "node:fs/promises";

/** Replaces a whole file at once: a write cut off half way leaves the old file. Private (600). */
export async function writeWhole(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  await rename(tmp, path);
}
