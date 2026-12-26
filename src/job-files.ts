// Hands one job to Lessons Sender as a file, and reads its result. The job is
// exactly {send_id, chat_jid, text, created_at, dry}, plus `reply`, `new_chat` and
// `probe` only when given (sender-app/sender/job.py).
// Written to a temp name the sender ignores, then renamed, so the sender never
// reads half a file. A send id is used once: a second job with it is refused.
import { constants } from "node:fs";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { senderFolderOf } from "./mac-status";
import { CREATE_ID, RESULT_STATES, SEND_ID, createResult, type CreateJob, type CreateResultOut, type Job, type SendResult } from "./send-contract";

export const USED = "This send id was already used.";
/** A send call that reaches the Mac this long after the server issued it is refused (either way, for clock drift). */
export const ISSUED_WINDOW_MS = 30_000;

export function issuedTooLongAgo(issuedAt: string, now: number): boolean {
  const t = Date.parse(issuedAt);
  return !Number.isFinite(t) || Math.abs(now - t) > ISSUED_WINDOW_MS;
}

export const senderFolder = senderFolderOf;

function checkId(id: string): void {
  if (!SEND_ID.test(id)) throw new Error("Not a send id");
}

const exists = (p: string) => stat(p).then(() => true, () => false);

/** created_at as the sender wants it: ISO with a zone, whole seconds. */
export function jobTime(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

/**
 * Writes one job file for the sender: refuses a used id (a used/<id> marker made with O_EXCL, so of
 * two writers with the same id only one gets past), then a temp name, fsync, and a rename.
 */
async function handJob(home: string, id: string, fileName: string, body: string): Promise<void> {
  const sup = senderFolder(home);
  const jobs = join(sup, "jobs");
  await mkdir(jobs, { recursive: true, mode: 0o700 });
  const final = join(jobs, fileName);
  const marker = join(sup, "used", id);
  if ((await exists(final)) || (await exists(join(sup, "results", `${id}.json`))) || (await exists(marker))) throw new Error(USED);
  await mkdir(join(sup, "used"), { recursive: true, mode: 0o700 });
  try {
    await (await open(marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)).close();
  } catch {
    throw new Error(USED);
  }
  const tmp = join(jobs, `.tmp-${id}.json`);
  const fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await fh.writeFile(body, "utf8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  // A plain rename: the sender refuses a file with two names (st_nlink != 1), so no link step.
  // The used-id marker above already makes sure the final name is new.
  try {
    await rename(tmp, final);
  } catch (cause) {
    await unlink(tmp).catch(() => undefined);
    throw cause;
  }
}

export async function writeJob(home: string, job: Job, now: Date): Promise<void> {
  checkId(job.send_id);
  const body = JSON.stringify({
    send_id: job.send_id,
    chat_jid: job.chat_jid,
    text: job.text,
    created_at: jobTime(now),
    dry: job.dry,
    ...(job.reply === undefined ? {} : { reply: job.reply }),
    ...(job.new_chat === undefined ? {} : { new_chat: job.new_chat }),
    ...(job.probe === undefined ? {} : { probe: job.probe }),
  });
  await handJob(home, job.send_id, `job-${job.send_id}.json`, body);
}

/** A create job before it gets its file time. */
export type NewCreateJob = Omit<CreateJob, "created_at">;

function checkCreateId(id: string): void {
  if (!CREATE_ID.test(id)) throw new Error("Not a create id");
}

/** Hands one create job to the sender: jobs/create-<id>.json, exactly {create_id, name, members, created_at} plus dry when given. */
export async function writeCreateJob(home: string, job: NewCreateJob, now: Date): Promise<void> {
  checkCreateId(job.create_id);
  const body = JSON.stringify({
    create_id: job.create_id,
    name: job.name,
    members: job.members,
    created_at: jobTime(now),
    ...(job.dry === undefined ? {} : { dry: job.dry }),
  });
  await handJob(home, job.create_id, `create-${job.create_id}.json`, body);
}

/** The sender's result for one create. No file yet is pending; anything unreadable is unknown (Maybe made). */
export async function readCreateResult(home: string, id: string): Promise<CreateResultOut> {
  checkCreateId(id);
  const unreadable: CreateResultOut = { create_id: id, state: "unknown", code: "result_unreadable", pressed: 0, group_jid: null, left_open: false, finished: "" };
  let text: string;
  try {
    text = await readFile(join(senderFolder(home), "results", `${id}.json`), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { state: "pending" };
    return unreadable;
  }
  try {
    const r = createResult.safeParse(JSON.parse(text));
    return r.success && r.data.create_id === id ? r.data : unreadable;
  } catch {
    return unreadable;
  }
}

export async function readResult(home: string, sendId: string): Promise<SendResult> {
  checkId(sendId);
  let text: string;
  try {
    text = await readFile(join(senderFolder(home), "results", `${sendId}.json`), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { state: "pending", code: null, pressed: null };
    return { state: "unknown", code: "result_unreadable", pressed: null };
  }
  try {
    const r = JSON.parse(text) as { state?: unknown; code?: unknown; pressed?: unknown; probe?: unknown };
    const state = (RESULT_STATES as readonly unknown[]).includes(r.state) && r.state !== "pending" ? (r.state as SendResult["state"]) : null;
    if (state === null) return { state: "unknown", code: "result_unreadable", pressed: null };
    const out: SendResult = { state, code: typeof r.code === "string" ? r.code.slice(0, 80) : null, pressed: typeof r.pressed === "boolean" ? r.pressed : null };
    // A reply probe's block (a dry run only): words, codes and counts, never client text.
    const probe = r.probe;
    if (state === "dry" && typeof probe === "object" && probe !== null && !Array.isArray(probe)) out.probe = probe as Record<string, unknown>;
    return out;
  } catch {
    return { state: "unknown", code: "result_unreadable", pressed: null };
  }
}

