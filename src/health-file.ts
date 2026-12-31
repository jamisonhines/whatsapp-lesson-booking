// health.json in the plugin's own data folder: the daily check's whole record (src/health.ts),
// replaced whole on each write, private (600).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeWhole } from "./auto/state";
import { freshHealth, parseHealth, type HealthState } from "./health";

export const healthPath = (ownData: string) => join(ownData, "health.json");

/** No file yet, or one that can't be used, is a fresh record; any other read error throws. */
export async function readHealthFile(ownData: string): Promise<HealthState> {
  let text: string;
  try {
    text = await readFile(healthPath(ownData), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return freshHealth();
    throw cause;
  }
  return parseHealth(text);
}

export async function writeHealthFile(ownData: string, s: HealthState): Promise<void> {
  await writeWhole(healthPath(ownData), JSON.stringify(s, null, 2));
}
