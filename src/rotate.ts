// Night rotation of Agent threads: at about 03:00 local time, a thread whose
// context has grown past the threshold (about 100k tokens) is saved to its
// client's Agent log and archived, so the next question starts fresh and
// cheap. A thread archived or deleted by hand is saved and let go.
import { readFile } from "node:fs/promises";
import { appendThread, readLog, turnsFrom, turnState } from "./dispatch";
import { todayIn } from "./format";
import { writeAtomic } from "./store";
import type { ThreadApi, ThreadEvent } from "./threads";

/** `timeZone`: settings.md's, the clock each saved turn is dated by. */
export async function rotateIfBig(api: ThreadApi, logPath: string, threshold: number, timeZone: string, now: number = Date.now()): Promise<"kept" | "rotated" | "gone"> {
  const md = await readFile(logPath, "utf8");
  const { thread } = readLog(md);
  if (thread === null) return "kept";
  const info = await api.info(thread);
  let events: ThreadEvent[] = [];
  try {
    events = await api.events(thread);
  } catch {
    // a deleted thread may have nothing left to read
  }
  if (info === null || info.archived) {
    await writeAtomic(logPath, appendThread(md, thread, turnsFrom(events), timeZone));
    return "gone";
  }
  if (turnState(events, info.status, now).running) return "kept";
  if ((await api.contextTokens(thread)) < threshold) return "kept";
  await writeAtomic(logPath, appendThread(md, thread, turnsFrom(events), timeZone));
  await api.archive(thread);
  return "rotated";
}

/** 03:00 to 03:59 in `timeZone`. */
export function isRotationHour(now: Date, timeZone: string): boolean {
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now);
  return hour === "03";
}

/** The date in `timeZone` to rotate for now, or null when it is not the hour or that date already ran. */
export function rotationDue(now: Date, lastDate: string | null, timeZone: string): string | null {
  if (!isRotationHour(now, timeZone)) return null;
  const today = todayIn(timeZone, now);
  return today === lastDate ? null : today;
}
