// The gate's and the installer's local command runner. Node-only, so the watchdog runs this same file. Each command
// is started with no shell in a process group of its own, and the whole group is killed when the command ends,
// however it ends: a sandboxed test can leave children behind.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Runner, RunOut } from "./repair-gate.ts";

/** The temp folder of one bb's repairs, by its data folder. The server's gate, its installer and the watchdog each have
 * one of their own in it, side by side: each empties its own at start, and a sandboxed test writes only in the gate's. */
export const repairTemp = (dataDir: string) => join(tmpdir(), `lessons-repair-${createHash("sha256").update(dataDir).digest("hex").slice(0, 12)}`);

/** A command that prints more than this is killed and has no exit code: half an answer is never read as a whole one. */
export const RUN_OUTPUT_MAX = 2 * 1024 * 1024;
/** After the command ended, how long a child that left its group may keep the output pipes open. */
const PIPE_GRACE_MS = 2_000;

/** Waits for one line, then becomes the command: same process, so the same number and start time. When this program
 * dies first, the line never comes and nothing runs. The command and its arguments are never read as shell words. */
const WAIT_GO = 'IFS= read -r go && [ "$go" = go ] && exec "$@"';

const STOPPED: RunOut = { code: null, stdout: "", stderr: "stopped", timedOut: false };

/** `run`, and `stop`: every running command is killed and none starts any more (the plugin is stopping). One asked for
 * with `finish` is let run to its end, or its time limit. */
export function localRunner(): { run: Runner; stop: () => void } {
  const running = new Set<() => void>();
  let stopped = false;

  const run: Runner = (cmd, args, o) =>
    new Promise<RunOut>((resolve) => {
      if (stopped) return resolve(STOPPED);
      const [program, words] = o.before === undefined ? [cmd, args] : ["/bin/sh", ["-c", WAIT_GO, "sh", cmd, ...args]];
      const child = spawn(program, words, { cwd: o.cwd, env: o.env ?? process.env, detached: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let size = 0;
      let timedOut = false;
      let cut = false;
      let done = false;
      /** The command ended and its group was killed: its number may be another program's by now. */
      let over = false;
      let code: number | null = null;
      let grace: ReturnType<typeof setTimeout> | null = null;

      const killGroup = () => {
        if (child.pid === undefined || over) return;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // nothing of the group is left
        }
      };
      const settle = (r: RunOut) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (grace !== null) clearTimeout(grace);
        running.delete(stopOne);
        child.stdout.destroy();
        child.stderr.destroy();
        resolve(r);
      };
      const result = (): RunOut => ({ code: timedOut || cut ? null : code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), timedOut });
      const stopOne = () => {
        cut = true;
        killGroup();
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killGroup();
      }, o.timeoutMs);
      const take = (into: Buffer[]) => (chunk: Buffer) => {
        const room = RUN_OUTPUT_MAX - size;
        size += chunk.length;
        if (room > 0) into.push(chunk.subarray(0, room));
        if (size > RUN_OUTPUT_MAX) stopOne();
      };

      if (o.finish !== true) running.add(stopOne);
      child.stdout.on("data", take(out));
      child.stderr.on("data", take(err));
      child.on("error", (cause) => settle({ code: null, stdout: "", stderr: String(cause), timedOut: false }));
      child.on("exit", (c) => {
        code = c;
        clearTimeout(timer);
        killGroup();
        over = true;
        grace = setTimeout(() => settle(result()), PIPE_GRACE_MS);
      });
      child.on("close", () => settle(result()));
      child.stdin.on("error", () => undefined);
      if (o.before === undefined) child.stdin.end(o.input ?? "");
      else if (child.pid !== undefined) {
        o.before(child.pid).then(
          () => child.stdin.end(`go\n${o.input ?? ""}`),
          () => stopOne(),
        );
      }
    });

  return {
    run,
    stop: () => {
      stopped = true;
      for (const stopOne of [...running]) stopOne();
    },
  };
}

/** A process group and when its first process started, so a number used again is not taken for it. */
export type Group = { pid: number; start: string };

const PS_MS = 10_000;
/** The start time reads the same after a restart, whatever the time zone or language then. */
const PS_ENV = { LC_ALL: "C", TZ: "UTC" };
const END_LOOK_MS = 100;
const END_LOOKS = 50;
const ps = (run: Runner, args: string[]) => run("/bin/ps", args, { cwd: "/", timeoutMs: PS_MS, env: PS_ENV });

/** The group whose first process is `pid`. */
export async function groupOf(run: Runner, pid: number): Promise<Group> {
  const start = (await ps(run, ["-p", String(pid), "-o", "lstart="])).stdout.trim();
  if (start === "") throw new Error(`process ${pid} has no start time`);
  return { pid, start };
}

/** Ends the group when it is still there, and says whether it is proved over. With its first process gone, what is
 * left can't be told from another program's: it is not killed, and not over until it is gone. */
export async function groupEnded(run: Runner, g: Group): Promise<boolean> {
  const left = async () => {
    const r = await ps(run, ["-A", "-o", "pid=,pgid=,stat=,lstart="]);
    if (r.code !== 0) return null;
    return r.stdout.split("\n").flatMap((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(l);
      return m !== null && Number(m[2]) === g.pid && !m[3].startsWith("Z") ? [{ pid: Number(m[1]), start: m[4] }] : [];
    });
  };
  const now = await left();
  if (now === null) return false;
  const first = now.find((p) => p.pid === g.pid);
  if (now.length === 0 || (first !== undefined && first.start !== g.start)) return true;
  if (first === undefined) return false;
  try {
    process.kill(-g.pid, "SIGKILL");
  } catch {
    // it ended meanwhile
  }
  for (let i = 0; i < END_LOOKS; i++) {
    if ((await left())?.length === 0) return true;
    await new Promise((r) => setTimeout(r, END_LOOK_MS));
  }
  return false;
}
