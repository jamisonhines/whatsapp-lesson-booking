// Send rows: one JSON file per send id in the plugin's data folder. Created
// once (exclusive create) before the Mac is called, then moved only forward:
// handing -> handed | unknown; handed -> sent | failed | unknown | dry;
// unknown -> checked (the instructor looked in WhatsApp). Nothing here sends.
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type SendState = "handing" | "handed" | "sent" | "failed" | "unknown" | "checked" | "dry";
export type SendRow = {
  send_id: string;
  bookingId: string;
  hostId: string;
  mac: string;
  chatJid: string;
  /** The booking's tab it went to (its key) and that tab's name when sent, for the page and the note. Older rows have neither: they went to the lead. */
  chat?: string;
  chatName?: string;
  text: string;
  textHash: string;
  dry: boolean;
  /** The job carried the booking's tag as `reply` (a WhatsApp reply). Older rows have none: not a reply. */
  reply?: boolean;
  /** A daily health check's dry run (src/health.ts). Other rows have none. */
  health?: boolean;
  /** A repair's trial (src/repair-server.ts): that repair's id. Always a dry run, never the daily check's. */
  repair?: string;
  createdAt: string;
  handedAt: string | null;
  state: SendState;
  code: string | null;
  finishedAt: string | null;
};

const MOVES: Record<SendState, SendState[]> = {
  handing: ["handed", "unknown"],
  handed: ["sent", "failed", "unknown", "dry"],
  // A result that lands late settles a maybe-sent row; the instructor's check settles it too.
  unknown: ["checked", "sent", "failed", "dry"],
  sent: [],
  failed: [],
  checked: [],
  dry: [],
};

/** Same text to the same chat within this long is refused. */
export const DUPLICATE_MS = 10 * 60 * 1000;
const B32 = "abcdefghijklmnopqrstuvwxyz234567";

export function newSendId(): string {
  return `s${Array.from(randomBytes(20), (b) => B32[b & 31]).join("")}`;
}

export const textHash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const rowPath = (dir: string, id: string) => {
  if (!/^s[a-z2-7]{20}$/.test(id)) throw new Error("Not a send id");
  return join(dir, `${id}.json`);
};

export async function createRow(dir: string, row: SendRow): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const fh = await open(rowPath(dir, row.send_id), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await fh.writeFile(JSON.stringify(row), "utf8");
  } finally {
    await fh.close();
  }
}

export async function readRow(dir: string, id: string): Promise<SendRow> {
  return JSON.parse(await readFile(rowPath(dir, id), "utf8")) as SendRow;
}

export async function updateRow(dir: string, id: string, patch: Partial<Pick<SendRow, "state" | "handedAt" | "code" | "finishedAt">>): Promise<SendRow> {
  const cur = await readRow(dir, id);
  if (patch.state !== undefined && patch.state !== cur.state && !MOVES[cur.state].includes(patch.state)) {
    throw new Error(`A send can't go from ${cur.state} to ${patch.state}.`);
  }
  const next = { ...cur, ...patch };
  const tmp = `${rowPath(dir, id)}.tmp`;
  await writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
  await rename(tmp, rowPath(dir, id));
  return next;
}

export async function listRows(dir: string): Promise<SendRow[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: SendRow[] = [];
  for (const n of names) {
    if (!/^s[a-z2-7]{20}\.json$/.test(n)) continue;
    try {
      out.push(JSON.parse(await readFile(join(dir, n), "utf8")) as SendRow);
    } catch {
      // a half-written row is skipped; its writer finishes it
    }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function lockedRow(rows: SendRow[], bookingId: string): SendRow | null {
  // A test run never presses, so it is never "maybe sent".
  return rows.find((r) => r.bookingId === bookingId && !r.dry && r.state === "unknown") ?? null;
}

export function isDuplicate(rows: SendRow[], chatJid: string, hash: string, now: number): boolean {
  return rows.some(
    (r) => !r.dry && r.chatJid === chatJid && r.textHash === hash && ["handing", "handed", "sent", "unknown", "checked"].includes(r.state) && now - Date.parse(r.createdAt) < DUPLICATE_MS,
  );
}
