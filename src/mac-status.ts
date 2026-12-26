// What this Mac says about itself before a send: seconds since the last key or
// click, screen lock, screen sleep, power, WhatsApp, and Lessons Sender's own
// status and config files. Read-only. Runs inside each Mac's bb daemon (host.ts).
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { MacState } from "./send-contract";

export type Runner = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>;

/** A status file older than this means the sender isn't running (it rewrites it every 30 s). */
export const FRESH_SECONDS = 90;

const DISPLAY_ASLEEP_PY =
  "import ctypes, ctypes.util; cg = ctypes.CDLL(ctypes.util.find_library('CoreGraphics')); " +
  "cg.CGMainDisplayID.restype = ctypes.c_uint32; cg.CGDisplayIsAsleep.restype = ctypes.c_bool; " +
  "cg.CGDisplayIsAsleep.argtypes = [ctypes.c_uint32]; print(bool(cg.CGDisplayIsAsleep(cg.CGMainDisplayID())))";

export const realRunner: Runner = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      const code = error === null ? 0 : typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1;
      resolve({ code, stdout: String(stdout) });
    });
  });

export function senderFolderOf(home: string): string {
  return join(home, "Library", "Application Support", "lessons-sender");
}

async function tryRun(run: Runner, cmd: string, args: string[]): Promise<{ code: number; stdout: string } | null> {
  try {
    return await run(cmd, args);
  } catch {
    return null;
  }
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = JSON.parse(await readFile(path, "utf8"));
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function readMacState(opts: { home?: string; run?: Runner; now?: number } = {}): Promise<MacState> {
  const home = opts.home ?? homedir();
  const run = opts.run ?? realRunner;
  const now = opts.now ?? Date.now();
  const sup = senderFolderOf(home);

  const [idle, lock, display, batt, pgrep, status, config, installed] = await Promise.all([
    tryRun(run, "/usr/sbin/ioreg", ["-c", "IOHIDSystem", "-r", "-d", "1"]),
    tryRun(run, "/usr/sbin/ioreg", ["-n", "Root", "-d1"]),
    tryRun(run, "/usr/bin/python3", ["-I", "-c", DISPLAY_ASLEEP_PY]),
    tryRun(run, "/usr/bin/pmset", ["-g", "batt"]),
    tryRun(run, "/usr/bin/pgrep", ["-x", "WhatsApp"]),
    readJson(join(sup, "status.json")),
    readJson(join(sup, "config.json")),
    stat(sup).then((s) => s.isDirectory()).catch(() => false),
  ]);

  const idleMatch = idle?.code === 0 ? /"HIDIdleTime"\s*=\s*(\d+)/.exec(idle.stdout) : null;
  const displayText = display?.code === 0 ? display.stdout.trim() : "";
  const battLine = batt?.code === 0 ? batt.stdout.split("\n")[0] : "";

  const guard = status?.version_guard as { version?: unknown; proven?: unknown } | undefined;
  const createGuard = status?.create_guard as { proven?: unknown } | undefined;
  const updated = typeof status?.updated === "string" ? Date.parse(status.updated) : NaN;
  const allow = config?.allow_jids;
  const allowGroups = config?.allow_groups;

  return {
    idleSeconds: idleMatch ? Math.floor(Number(idleMatch[1]) / 1e9) : null,
    locked: lock === null || lock.code !== 0 ? null : /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(lock.stdout),
    displayAsleep: displayText === "True" ? true : displayText === "False" ? false : null,
    onPower: /'AC Power'/.test(battLine) ? true : /'Battery Power'/.test(battLine) ? false : null,
    whatsappRunning: pgrep?.code === 0,
    whatsappVersion: typeof guard?.version === "string" ? guard.version.slice(0, 40) : null,
    versionProven: guard?.proven === true,
    senderInstalled: installed,
    senderFresh: Number.isFinite(updated) && now - updated >= -FRESH_SECONDS * 1000 && now - updated <= FRESH_SECONDS * 1000,
    senderBusy: status?.busy === true,
    axTrusted: typeof status?.ax_trusted === "boolean" ? status.ax_trusted : null,
    groups: config?.groups === true,
    allowGroups: allowGroups === "all" ? "all" : Array.isArray(allowGroups) ? allowGroups.filter((j): j is string => typeof j === "string").slice(0, 200) : null,
    create: config?.create === true,
    createProven: createGuard?.proven === true,
    allowJids: allow === null ? null : Array.isArray(allow) ? allow.filter((j): j is string => typeof j === "string").slice(0, 200) : [],
  };
}
