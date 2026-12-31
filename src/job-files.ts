// Hands one job to Lessons Sender as a file, and reads its result. The job is
// exactly {send_id, chat_jid, text, created_at, dry}, plus `reply`, `new_chat`,
// `probe`, `test` and `trial` only when given (sender-app/sender/job.py).
// Written to a temp name the sender ignores, then renamed, so the sender never
// reads half a file. A send id is used once: a second job with it is refused.
import { constants } from "node:fs";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { senderFolderOf } from "./mac-status";
import { CREATE_ID, LOG_LINE_MAX, RESULT_STATES, SEND_ID, createResult, type CreateJob, type CreateResultOut, type Job, type RepairEvidence, type SendResult } from "./send-contract";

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
    ...(job.test === undefined ? {} : { test: job.test }),
    ...(job.trial === undefined ? {} : { trial: job.trial }),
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

// Keeps codes and counts: a text value passes only as one short word of letters, digits and
// _.:-, so a free-text value with spaces (a window title, say) is dropped. A one-word free-text
// value would still pass; the sender writes only codes in these fields today. What passes is kept
// in the private health.json, as a run's detail.
const CODE_WORD = /^[A-Za-z0-9_.:-]{1,60}$/;

/**
 * The first step that failed, from a result's steps. A refused Send press (dry_fence, added last)
 * comes first, so an earlier failure never hides it. restore_front only tidies up, so it never counts.
 */
function failingStep(steps: unknown): SendResult["fail"] {
  if (!Array.isArray(steps)) return undefined;
  const fence = (e: unknown) => (e as { step?: unknown } | null)?.step === "dry_fence";
  for (const entry of [...(steps as unknown[]).filter(fence), ...(steps as unknown[])]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { step, ok, code, ...rest } = entry as Record<string, unknown>;
    if (ok !== false || typeof step !== "string" || step === "restore_front" || typeof code !== "string") continue;
    const detail = Object.entries(rest)
      .filter(([, v]) => typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && CODE_WORD.test(v)))
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(" ")
      .slice(0, 300);
    return { step: step.slice(0, 40), code: code.slice(0, 80), detail: detail || null };
  }
  return undefined;
}

const MEASURE_MAX_BYTES = 64 * 1024;

/** `withMeasure` keeps the result's measure block (an object of at most 64 KB of JSON). */
export async function readResult(home: string, sendId: string, withMeasure = false): Promise<SendResult> {
  checkId(sendId);
  let text: string;
  try {
    text = await readFile(join(senderFolder(home), "results", `${sendId}.json`), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { state: "pending", code: null, pressed: null };
    return { state: "unknown", code: "result_unreadable", pressed: null };
  }
  try {
    const r = JSON.parse(text) as { state?: unknown; code?: unknown; pressed?: unknown; probe?: unknown; steps?: unknown; measure?: unknown };
    const state = (RESULT_STATES as readonly unknown[]).includes(r.state) && r.state !== "pending" ? (r.state as SendResult["state"]) : null;
    if (state === null) return { state: "unknown", code: "result_unreadable", pressed: null };
    const out: SendResult = { state, code: typeof r.code === "string" ? r.code.slice(0, 80) : null, pressed: typeof r.pressed === "boolean" ? r.pressed : null };
    // A reply probe's block (a dry run only): words, codes and counts, never client text.
    const probe = r.probe;
    if (state === "dry" && typeof probe === "object" && probe !== null && !Array.isArray(probe)) out.probe = probe as Record<string, unknown>;
    const fail = state === "dry" && out.code === "dry_stop" ? undefined : failingStep(r.steps);
    if (fail) out.fail = fail;
    const measure = r.measure;
    if (withMeasure && typeof measure === "object" && measure !== null && !Array.isArray(measure) && Buffer.byteLength(JSON.stringify(measure)) <= MEASURE_MAX_BYTES) {
      out.measure = measure as Record<string, unknown>;
    }
    return out;
  } catch {
    return { state: "unknown", code: "result_unreadable", pressed: null };
  }
}


// The log tail a repair reads is label-free, like the measure: a plain word (a name, a word of a
// message) never passes. It goes only into the repair thread's context, never into a repo file.
const LOG_STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}(?= |$)/;
const LOG_TOKEN = /^[A-Za-z0-9_.:=\/-]{1,60}$/;
const LOG_WORDS = new Set(["job", "step", "ok", "failed", "dry", "sent", "trial", "start", "done", "refused", "unknown", "result", "error", "warning"]);

/** A send's or a group make's id, exactly as the plugin makes them (src/sends.ts, src/creates.ts). */
const LOG_ID = /^[sg][a-z2-7]{20}:?$/;
const LOG_DIGITS_MAX = 4;

/**
 * One line of the sender's log ("<date> <time> <message>", no level): the date and time stay, and a
 * message token stays only if it looks like a code or a count, or is a known log word. Anything
 * else is "_", and so is a token with 5 digits or more, whatever stands between them: it could be a phone number (BM1).
 * A line with no date and time (a traceback) is scrubbed whole.
 */
export function scrubLogLine(line: string): string {
  const stamp = LOG_STAMP.exec(line)?.[0];
  const words = line.slice(stamp?.length ?? 0).split(/\s+/).filter(Boolean);
  const few = (w: string) => w.replace(/\D/g, "").length <= LOG_DIGITS_MAX;
  const keep = (w: string) => stamp !== undefined && LOG_TOKEN.test(w) && (LOG_ID.test(w) || few(w)) && (/[_=\/0-9]/.test(w) || LOG_WORDS.has(w.replace(/[:,.;]$/, "")));
  return [...(stamp === undefined ? [] : [stamp]), ...words.map((w) => (keep(w) ? w : "_"))].join(" ");
}

/** How much of the end of the log is read: more than 200 of the sender's lines. */
const LOG_TAIL_BYTES = 128 * 1024;

/** The last `lines` lines of the sender's log (launchd's StandardOutPath, sender-app/install.py), scrubbed. */
async function logTail(home: string, lines: number): Promise<string[]> {
  let text: string;
  let cut = false;
  try {
    const fh = await open(join(home, "Library", "Logs", "lessons-sender.log"), constants.O_RDONLY);
    try {
      const { size } = await fh.stat();
      const from = Math.max(0, size - LOG_TAIL_BYTES);
      const buf = Buffer.alloc(size - from);
      const { bytesRead } = await fh.read(buf, 0, buf.length, from);
      text = buf.toString("utf8", 0, bytesRead);
      cut = from > 0;
    } finally {
      await fh.close();
    }
  } catch {
    return [];
  }
  const all = text.split("\n");
  if (cut) all.shift();
  if (all.at(-1) === "") all.pop();
  return all.slice(-lines).map((l) => scrubLogLine(l).slice(0, LOG_LINE_MAX));
}

/** What a repair may read from this Mac: these sends' results with their measure, the log tail, the status time. */
export async function readRepairEvidence(home: string, sendIds: string[], logLines: number): Promise<RepairEvidence> {
  const results = await Promise.all(sendIds.map(async (id) => ({ send_id: id, result: await readResult(home, id, true) })));
  const written = await stat(join(senderFolder(home), "status.json")).then((s) => s.mtime.toISOString(), () => null);
  return { results, log: await logTail(home, logLines), status: { written } };
}
