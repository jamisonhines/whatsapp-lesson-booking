// Create rows (make-groups): one JSON file per create id in the plugin's data folder. Made once
// (exclusive create) before the Mac is called, then moved only forward:
// handing -> handed | unknown | failed; handed -> made | failed | unknown | dry;
// unknown -> checked (the instructor looked in WhatsApp), or a result that lands late.
// Nothing here presses anything.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type CreateState = "handing" | "handed" | "made" | "failed" | "unknown" | "checked" | "dry";
export type CreateRow = {
  create_id: string;
  booking: string;
  /** The group's name as asked for. */
  name: string;
  /** The booking's people in it (their g ids), the instructor aside. */
  guests: string[];
  mac: string;
  hostId: string;
  dry: boolean;
  state: CreateState;
  code: string | null;
  group_jid: string | null;
  /** A WhatsApp window or alert was left open on the Mac (nothing is pressed after Create). */
  left_open: boolean;
  createdAt: string;
  handedAt?: string;
  finishedAt?: string;
};

const MOVES: Record<CreateState, CreateState[]> = {
  handing: ["handed", "unknown", "failed"],
  handed: ["made", "failed", "unknown", "dry"],
  // The instructor's check settles a maybe-made row; so does a result that lands late.
  unknown: ["checked", "made", "failed", "dry"],
  made: [],
  failed: [],
  checked: [],
  dry: [],
};

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const ID = /^g[a-z2-7]{20}$/;

export function newCreateId(): string {
  return `g${Array.from(randomBytes(20), (b) => B32[b & 31]).join("")}`;
}

const rowPath = (dir: string, id: string) => {
  if (!ID.test(id)) throw new Error("Not a create id");
  return join(dir, `${id}.json`);
};

export async function createRow(dir: string, row: CreateRow): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const fh = await open(rowPath(dir, row.create_id), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await fh.writeFile(JSON.stringify(row), "utf8");
  } finally {
    await fh.close();
  }
}

export async function readRow(dir: string, id: string): Promise<CreateRow> {
  return JSON.parse(await readFile(rowPath(dir, id), "utf8")) as CreateRow;
}

export async function updateRow(dir: string, id: string, patch: Partial<Pick<CreateRow, "state" | "code" | "group_jid" | "left_open" | "handedAt" | "finishedAt">>): Promise<CreateRow> {
  const cur = await readRow(dir, id);
  if (patch.state !== undefined && patch.state !== cur.state && !MOVES[cur.state].includes(patch.state)) {
    throw new Error(`A create can't go from ${cur.state} to ${patch.state}.`);
  }
  const next = { ...cur, ...patch };
  const tmp = `${rowPath(dir, id)}.tmp`;
  await writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
  await rename(tmp, rowPath(dir, id));
  return next;
}

/** Every row, oldest first. */
export async function listRows(dir: string): Promise<CreateRow[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: CreateRow[] = [];
  for (const n of names) {
    if (!/^g[a-z2-7]{20}\.json$/.test(n)) continue;
    try {
      out.push(JSON.parse(await readFile(join(dir, n), "utf8")) as CreateRow);
    } catch {
      // a half-written row is skipped; its writer finishes it
    }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The booking's maybe-made row: a real create whose result is not known. A dry run never presses Create. */
export function lockedRow(rows: CreateRow[], booking: string): CreateRow | null {
  return rows.find((r) => r.booking === booking && !r.dry && r.state === "unknown") ?? null;
}
