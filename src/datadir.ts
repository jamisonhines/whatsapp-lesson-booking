// The folder Lessons keeps its own records in. bb gives every plugin the same data folder (~/.bb), so nothing is
// written there directly: another plugin's sends folder would be the same folder.
import { chmod, copyFile, lstat, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Inside bb's data folder. */
const OWN = join("plugins", "lessons", "data");
/** What an older Lessons kept in bb's folder itself. */
const BEFORE = ["sends", "creates"];
/** There once everything from before is here: nothing is looked for in the old place again. */
const DONE = ".copied";
/** A folder nothing can be read from or written to, and that is never merely missing. */
const NOWHERE = "/dev/null";

const there = (path: string): Promise<boolean> => lstat(path).then(() => true, (e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return false; throw e; });

/** Copies each file of `from` that `to` does not have yet; no `from`, nothing to do. */
async function copyMissing(from: string, to: string): Promise<void> {
  if (!(await there(from))) return;
  const files = (await readdir(from, { withFileTypes: true })).filter((f) => f.isFile());
  await mkdir(to, { recursive: true, mode: 0o700 });
  for (const { name } of files) {
    const target = join(to, name);
    if (await there(target)) continue;
    // Whole or not at all: cut off half way, it is not yet under its own name.
    await copyFile(join(from, name), `${target}.copying`);
    await rename(`${target}.copying`, target);
  }
}

/**
 * Makes the folder and, the first time, copies the records an older Lessons left in bb's folder; the old files stay.
 * Returns the folder. If a record could not be copied, the folder returned is one where every write fails: a send or a
 * group whose lock may be missing is never started. The next start tries again.
 */
export async function openData(dataDir: string, warn: (what: string) => void): Promise<string> {
  const dir = join(dataDir, OWN);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  if (await there(join(dir, DONE))) return dir;
  let failed = false;
  for (const name of BEFORE) {
    try {
      await copyMissing(join(dataDir, name), join(dir, name));
    } catch (cause) {
      failed = true;
      warn(`${name} could not be copied to ${dir}, so nothing is sent and no group is made until it is: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  if (failed) return NOWHERE;
  await writeFile(join(dir, DONE), "");
  return dir;
}
