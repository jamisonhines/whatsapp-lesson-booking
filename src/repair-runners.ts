// The real runners behind the gate and the installer: local commands (src/repair-run.ts), one command at a time in a
// bb terminal on another Mac, a file written there, and the second review. The server's tests mock this one file.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { runClaude } from "./draft";
import type { GateDeps, Runner } from "./repair-gate.ts";
import type { InstallDeps } from "./repair-install.ts";
import { groupEnded, groupOf, localRunner, repairTemp, type Group } from "./repair-run.ts";

/** A bb terminal as bb has it now. `missing`: bb knows no such terminal. `unknown`: bb did not answer, or its Mac is away. */
export type TerminalNow = { state: "running" | "ended" | "missing" | "unknown"; exitCode: number | null };
/** Following one terminal by its id: what it is at, and stopping it. `start` leaves its command running in bb, also
 * when this server stops: the plugin's own reload. How it ended is for `show`. It throws when bb refused it or did not
 * answer. */
export type Terminals = {
  start: (hostId: string, command: string, o: { id: string; cwd: string }) => Promise<void>;
  show: (id: string) => Promise<TerminalNow>;
  stop: (id: string) => Promise<void>;
};
/** The process group of an install on this Mac: what it is, and ending it (or proving it over) after a restart. */
export type LocalGroups = { of: (pid: number) => Promise<Group>; ended: (g: Group) => Promise<boolean> };
export type RepairRunners = { gate: GateDeps; install: InstallDeps; terminals: Terminals; local: LocalGroups };

const REVIEW_MS = 180_000;
const BB_MS = 30_000;
/** How long `start` waits for bb to take the command; the command itself goes on. */
const START_WAIT = "5s";
/** A stopped terminal is looked at this often, this many times, before its command counts as not proved ended. */
const END_LOOK_MS = 1_000;
const END_LOOKS = 20;

const bbCommand = () => process.env.BB_CLI || "bb";
const object = (text: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const exitOf = (v: Record<string, unknown>) => (v.closeReason === "process-exit" && typeof v.exitCode === "number" ? v.exitCode : null);

/** bb itself said nothing: its CLI was stopped, or its connection to bb was cut or never made. What bb refused begins
 * with "HTTP", or is the CLI's own word about the command, and is an answer. */
const noAnswer = (v: Record<string, unknown> | null) =>
  v === null || /^(?!HTTP ).*(fetch failed|cannot connect|did not answer|timed out)/i.test(String((v.error as { message?: unknown } | undefined)?.message ?? ""));

/** What bb said when it ran no command, on one line, for the log only. */
const bbWords = (r: { stdout: string; stderr: string; timedOut: boolean }): string => {
  const said = (object(r.stdout)?.error as { message?: unknown } | undefined)?.message;
  const words = String(said ?? (r.stderr || r.stdout)).replace(/\s+/g, " ").trim().slice(0, 300);
  return words || (r.timedOut ? "no answer in time" : "no words");
};

/** bb's terminals through its CLI; `run` starts it with no shell. `wait` is a fake in tests. `log` gets bb's own words
 * when it ran no command: the caller only learns that the step failed. */
export function bbTerminals(run: Runner, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), log: (line: string) => void = () => undefined): Terminals & { terminal: InstallDeps["terminal"] } {
  const bb = (args: string[], timeoutMs = BB_MS) => run(bbCommand(), args, { cwd: homedir(), timeoutMs });

  const show = async (id: string): Promise<TerminalNow> => {
    const v = object((await bb(["terminal", "show", id, "--json"])).stdout);
    if (v?.status === "exited") return { state: "ended", exitCode: exitOf(v) };
    if (v?.status === "running" || v?.status === "starting") return { state: "running", exitCode: null };
    if ((v?.error as { code?: unknown } | undefined)?.code === "terminal_not_found") return { state: "missing", exitCode: null };
    return { state: "unknown", exitCode: null };
  };
  // Only what bb says is running. A terminal whose Mac is away would be written off by bb alone: its command goes on
  // there, and nobody would know (A4). It stays "unknown", and so do its record and the hold.
  const stop = async (id: string) => {
    if ((await show(id)).state !== "running") return;
    await bb(["terminal", "close", id, "--json"]);
  };

  return {
    show,
    stop,
    start: async (hostId, command, o) => {
      const r = await bb(["terminal", "run", "--machine", hostId, "--cwd", o.cwd, "--id", o.id, "--timeout", START_WAIT, "--json", "--", "/bin/sh", "-c", command]);
      if (typeof object(r.stdout)?.status === "string") return;
      log(`terminal ${o.id} on ${hostId} did not start: ${bbWords(r)}`);
      throw new Error("bb did not start the terminal");
    },
    terminal: async (hostId, command, o) => {
      // The Mac's login shell may print something of its own first: only what comes after this line is the command's.
      const mark = `repair-${randomUUID()}`;
      const args = ["terminal", "run", "--machine", hostId, "--cwd", o.cwd, "--id", o.id, "--timeout", `${Math.ceil(o.timeoutMs / 1000)}s`, "--json", "--", "/bin/sh", "-c", `echo ${mark}; ${command}`];
      const r = await bb(args, o.timeoutMs + BB_MS);
      const v = object(r.stdout);
      if (typeof v?.status !== "string") log(`terminal ${o.id} on ${hostId} ran nothing: ${bbWords(r)}`);
      const lines = (typeof v?.output === "string" ? v.output : "").replaceAll("\r", "").split("\n");
      const at = lines.lastIndexOf(mark);
      const output = at === -1 ? "" : lines.slice(at + 1).join("\n");
      if (v?.observation === "exited") {
        const exitCode = exitOf(v);
        // An answer without its first line was cut short: the caller may not read it as whole.
        return { exitCode: at === -1 ? null : exitCode, output };
      }
      // Still running, or bb gave no answer: stop it, and wait until it has ended.
      await stop(o.id);
      for (let i = 0; i < END_LOOKS && !["ended", "missing"].includes((await show(o.id)).state); i++) await wait(END_LOOK_MS);
      if (noAnswer(v)) throw new Error("bb did not answer");
      return { exitCode: null, output };
    },
  };
}

/** `a` is read for each review, so a changed setting counts at once. Everything running is killed when the plugin stops. */
export function realRunners(bb: BbPluginApi, a: () => Promise<{ claudePath: string; reviewModel: string }>): RepairRunners {
  const { run, stop } = localRunner();
  const reviews = new AbortController();
  bb.onDispose(() => {
    stop();
    reviews.abort();
  });
  const { terminal, ...terminals } = bbTerminals(run, undefined, (line) => bb.log.warn(line));
  // This bb's own: the server empties the gate's folder at start, and a test run or a second bb on this Mac may not
  // empty the one a check is using.
  const temp = repairTemp(bb.server.experimental_dataDir);
  return {
    gate: {
      run,
      review: async (prompt) => {
        const { claudePath, reviewModel } = await a();
        return runClaude(claudePath, reviewModel, prompt, { timeoutMs: REVIEW_MS, signal: reviews.signal });
      },
      tmp: join(temp, "gate"),
      home: homedir(),
    },
    install: {
      run,
      terminal,
      writeFile: async (hostId, path, base64) => {
        // "utf8": bb writes the text as it is. With "base64" bb would decode it, and the Mac's own `base64 -D` would fail.
        const r = await bb.sdk.files.write({ hostId, path, content: base64, contentEncoding: "utf8", createParents: true, mode: 0o600 });
        if (r.outcome !== "written") throw new Error("the file was not written");
        return { sha256: r.sha256 };
      },
      // The server's own Mac is not known until bb is asked: src/repair-server.ts fills it in before each use.
      serverHost: "",
      // And the record of an install's process group: with none, no install runs on this Mac.
      started: async () => {
        throw new Error("no record of the install");
      },
      home: homedir(),
      tmp: join(temp, "install"),
    },
    terminals,
    local: { of: (pid) => groupOf(run, pid), ended: (g) => groupEnded(run, g) },
  };
}
