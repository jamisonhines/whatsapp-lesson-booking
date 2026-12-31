// The repairs folder in the plugin's own data folder: one state file and one log per repair, the
// pushes already told, the failures already seen and refused, and check 3's private words. Every file 600.
import { readdirSync, readFileSync } from "node:fs";
import { appendFile, chmod, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { ended, KEEP_STATE_DAYS, parseRepair, REPAIR_ID, type Failure, type RepairState } from "./repair-rules.ts";
import { writeWhole } from "./repair-write.ts";

export const repairsDir = (ownData: string) => join(ownData, "repairs");
export type Refused = { hostId: string; label: string; key: string; reason: "cap" | "twice" | "taken-back"; failure: Failure; at: string };
/** hostId -> failed.at handled; the refusals Notices shows (F21, F22). */
export type Seen = { seen: Record<string, string>; refused: Refused[] };

const DAY_MS = 86_400_000;
const STATE_FILE = /^(r[a-z2-7]{12})\.json$/;

function idPath(ownData: string, id: string, ext: "json" | "md"): string {
  if (!REPAIR_ID.test(id)) throw new Error(`not a repair id: ${id}`);
  return join(repairsDir(ownData), `${id}.${ext}`);
}

/** A file's text, or null when there is none or it can't be read. */
async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

function readJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const stringMap = (v: unknown): Record<string, string> => (isRecord(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string")) : {});

/** Whole-file replace, 600 (chmod too: a file written before keeps its mode otherwise). */
async function writePrivate(ownData: string, name: string, text: string): Promise<void> {
  await mkdir(repairsDir(ownData), { recursive: true, mode: 0o700 });
  const path = join(repairsDir(ownData), name);
  await writeWhole(path, text);
  await chmod(path, 0o600);
}

export async function readRepair(ownData: string, id: string): Promise<RepairState | null> {
  if (!REPAIR_ID.test(id)) return null;
  const s = parseRepair(await readText(idPath(ownData, id, "json")));
  return s !== null && s.id === id ? s : null;
}

export async function writeRepair(ownData: string, s: RepairState): Promise<void> {
  idPath(ownData, s.id, "json");
  await writePrivate(ownData, `${s.id}.json`, JSON.stringify(s, null, 2));
}

/** Every readable repair, read at once: for the holds, which a send asks for in the middle of its own steps. */
export function repairsNow(ownData: string): RepairState[] {
  let names: string[];
  try {
    names = readdirSync(repairsDir(ownData));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (!STATE_FILE.test(name)) return [];
    try {
      const s = parseRepair(readFileSync(join(repairsDir(ownData), name), "utf8"));
      return s === null ? [] : [s];
    } catch {
      return [];
    }
  });
}

/** Every readable repair, oldest first. An ended one older than KEEP_STATE_DAYS is deleted. */
export async function listRepairs(ownData: string, now: Date = new Date()): Promise<RepairState[]> {
  let names: string[];
  try {
    names = await readdir(repairsDir(ownData));
  } catch {
    return [];
  }
  const out: RepairState[] = [];
  for (const name of names) {
    const id = STATE_FILE.exec(name)?.[1];
    if (id === undefined) continue;
    const s = await readRepair(ownData, id);
    if (s === null) continue;
    const since = Date.parse(s.ending?.at ?? s.stepAt);
    // A Mac still owed its old sender, a take-back and a repair stopped halfway are never forgotten (I4).
    const owed = s.macs.some((m) => m.changing != null) || s.step === "taking-back" || s.step === "stuck" || s.trials.some((t) => t.state === "installing" || t.state === "running" || t.state === "restoring");
    if (!owed && ended(s, now.getTime()) && now.getTime() - since > KEEP_STATE_DAYS * DAY_MS) {
      await rm(idPath(ownData, id, "json"), { force: true });
      continue;
    }
    out.push(s);
  }
  return out.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** repairs/<id>.md, or null when there is none. A word that is no repair id names no file. */
export async function readRecord(ownData: string, id: string): Promise<string | null> {
  return REPAIR_ID.test(id) ? readText(idPath(ownData, id, "md")) : null;
}

/** repairs/<id>.md, 600. */
export async function appendLog(ownData: string, id: string, md: string): Promise<void> {
  const path = idPath(ownData, id, "md");
  await mkdir(repairsDir(ownData), { recursive: true, mode: 0o700 });
  await appendFile(path, md, { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function readTold(ownData: string): Promise<Record<string, string>> {
  return stringMap(readJson(await readText(join(repairsDir(ownData), "told.json"))));
}

export async function writeTold(ownData: string, told: Record<string, string>): Promise<void> {
  await writePrivate(ownData, "told.json", JSON.stringify(told, null, 2));
}

/** A terminal command on another Mac that is not proved ended yet. Written before the command starts, so a restart
 * still knows it. */
export type OpenTerminal = { hostId: string; id: string; at: string };

export async function readTerminals(ownData: string): Promise<OpenTerminal[]> {
  const v = readJson(await readText(join(repairsDir(ownData), "terminals.json")));
  return Array.isArray(v) ? v.filter((t): t is OpenTerminal => isRecord(t) && typeof t.hostId === "string" && typeof t.id === "string" && typeof t.at === "string") : [];
}

export async function writeTerminals(ownData: string, open: OpenTerminal[]): Promise<void> {
  await writePrivate(ownData, "terminals.json", JSON.stringify(open, null, 2));
}

/** The process group of an install.py on the server's own Mac that is not proved ended yet (its number and start
 * time). Written before install.py runs. */
export type LocalInstall = { pid: number; start: string; at: string };

export async function readLocalInstall(ownData: string): Promise<LocalInstall | null> {
  const v = readJson(await readText(join(repairsDir(ownData), "local-install.json")));
  return isRecord(v) && typeof v.pid === "number" && v.pid > 1 && typeof v.start === "string" && typeof v.at === "string" ? { pid: v.pid, start: v.start, at: v.at } : null;
}

export async function writeLocalInstall(ownData: string, g: LocalInstall | null): Promise<void> {
  await writePrivate(ownData, "local-install.json", JSON.stringify(g, null, 2));
}

/** A missing file, a broken one or the old shape (hostId -> at) reads as nothing seen. */
export async function readSeen(ownData: string): Promise<Seen> {
  const v = readJson(await readText(join(repairsDir(ownData), "seen.json")));
  if (!isRecord(v) || !isRecord(v.seen) || !Array.isArray(v.refused)) return { seen: {}, refused: [] };
  return { seen: stringMap(v.seen), refused: v.refused.filter((r): r is Refused => isRecord(r) && typeof r.hostId === "string" && typeof r.key === "string" && typeof r.at === "string") };
}

export async function writeSeen(ownData: string, seen: Seen): Promise<void> {
  await writePrivate(ownData, "seen.json", JSON.stringify(seen, null, 2));
}

export async function readPrivateWords(ownData: string): Promise<{ words: string[]; digits: string[] } | null> {
  const v = readJson(await readText(join(repairsDir(ownData), "private-words.json")));
  return isRecord(v) && strings(v.words) && strings(v.digits) ? { words: v.words, digits: v.digits } : null;
}

/** repairs/private-words.json, 600 (F16). */
export async function writePrivateWords(ownData: string, w: { words: string[]; digits: string[] }): Promise<void> {
  await writePrivate(ownData, "private-words.json", JSON.stringify({ words: w.words, digits: w.digits }, null, 2));
}

/** What the plugin last said about itself, for the watchdog, which runs when it no longer can (repairs/watchdog-config.json). */
export type WatchdogConfig = {
  on: boolean;
  repo: string | null;
  ownData: string;
  project: string;
  model: string;
  claudePath: string;
  reviewModel: string;
  serverHost: string;
  scan: string | null;
  perDay: number;
  tell: "push" | "notices";
  timeZone: string;
  tests: string;
  /** settings.md, where he turns repair off while the plugin can't say so. */
  settings: string | null;
  writtenAt: string;
};

/** Null when there is none, or it is not whole. */
export async function readWatchdogConfig(ownData: string): Promise<WatchdogConfig | null> {
  const v = readJson(await readText(join(repairsDir(ownData), "watchdog-config.json")));
  if (!isRecord(v)) return null;
  const text = (x: unknown) => typeof x === "string";
  const ok =
    typeof v.on === "boolean" &&
    typeof v.perDay === "number" &&
    (v.tell === "push" || v.tell === "notices") &&
    [v.ownData, v.project, v.model, v.claudePath, v.reviewModel, v.serverHost, v.timeZone, v.tests, v.writtenAt].every(text) &&
    [v.repo, v.scan, v.settings].every((x) => x === null || text(x));
  return ok ? (v as WatchdogConfig) : null;
}

export async function writeWatchdogConfig(ownData: string, c: WatchdogConfig): Promise<void> {
  await writePrivate(ownData, "watchdog-config.json", JSON.stringify(c, null, 2));
}

/** The watchdog's own notes. `active`: its repair that has not ended. `downSince`: when it first found the plugin down,
 * in a row of runs that all did. */
export type WatchdogState = { schema: 1; active: string | null; downSince: string | null };

export async function readWatchdog(ownData: string): Promise<WatchdogState> {
  const v = readJson(await readText(join(repairsDir(ownData), "watchdog.json")));
  if (!isRecord(v) || v.schema !== 1) return { schema: 1, active: null, downSince: null };
  const down = typeof v.downSince === "string" && !Number.isNaN(Date.parse(v.downSince)) ? v.downSince : null;
  return { schema: 1, active: typeof v.active === "string" ? v.active : null, downSince: down };
}

export async function writeWatchdog(ownData: string, s: WatchdogState): Promise<void> {
  await writePrivate(ownData, "watchdog.json", JSON.stringify(s, null, 2));
}
