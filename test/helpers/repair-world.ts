// The world of the repair's server tests (test/server-repair*.test.ts): not a test itself. The Macs, bb's SDK, the
// terminals, the review, the sandboxed tests and install.py are fakes; git runs for real, in a temp repo. Date and the
// intervals are fake. Its mocks and hooks hold for the file that imports it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import plugin from "../../server";
import type { ChatRead } from "../../src/chat";
import { begin, type HealthState, type HealthView, type MacHealth } from "../../src/health";
import type { Failure, RepairState, Trial } from "../../src/repair";
import type { RunOut } from "../../src/repair-gate";
import { localRunner } from "../../src/repair-run";
import type { RepairRunners } from "../../src/repair-runners";
import type { MacState, SendResult } from "../../src/send-contract";
import { newSendId, textHash, type SendRow } from "../../src/sends";
import { testSettings } from "./rules";

vi.mock("../../src/bb-version", () => ({ bbVersion: async () => "0.52.0" }));
const fakes = vi.hoisted(() => ({ runners: null as unknown, afterFolder: null as ((worktree: string) => void) | null, beforeWrite: null as ((s: RepairState) => Promise<void>) | null, afterWrite: null as ((s: RepairState) => Promise<void>) | null }));
vi.mock("../../src/repair-file", async (original) => {
  const own = await original<typeof import("../../src/repair-file")>();
  return {
    ...own,
    writeRepair: async (ownData: string, s: RepairState) => {
      // Only this test's own writes: the server of an earlier test may still finish one, and must not set off a hook
      // that this test placed for later (T3: main moved before the merge, and the repair waited for ever).
      const ours = () => ownData === join(w.data, "plugins", "lessons", "data");
      if (ours()) await fakes.beforeWrite?.(s);
      await own.writeRepair(ownData, s);
      if (ours()) await fakes.afterWrite?.(s);
    },
  };
});
vi.mock("../../src/repair-folder", async (original) => {
  const own = await original<typeof import("../../src/repair-folder")>();
  return {
    ...own,
    makeRepairFolder: async (a: Parameters<typeof own.makeRepairFolder>[0]) => {
      const out = await own.makeRepairFolder(a);
      if (a.worktree.startsWith(w.dir)) fakes.afterFolder?.(a.worktree);
      return out;
    },
  };
});
vi.mock("../../src/repair-runners", () => ({ realRunners: () => fakes.runners }));
export { fakes };

export const AIR = "host_air1";
export const PRO = "host_pro1";
export const JID = "999555010559@s.whatsapp.net";
export const THREAD = "thr_repair1";
export const HERE = join(__dirname, "..", "..");
export const VERSIONS = { whatsapp: "27.1.19", macos: "14.5", bb: "0.52.0" };
export const TESTING = "The repair is testing the MacBook Air. Try again in a minute.";
export const NO = "ANSWER: NO\nREASONS: It only changes how the search box is found.";
export const YES = "ANSWER: YES\nREASONS: It loosens the header proof.";
export const INSTALLED = "app kept, code updated, config kept, launch agent unchanged";
export const OK: MacState = {
  idleSeconds: 600, locked: false, displayAsleep: false, onPower: true, whatsappRunning: true, whatsappVersion: "27.1.19",
  versionProven: true, senderInstalled: true, senderFresh: true, senderBusy: false, axTrusted: true, allowJids: [JID], groups: false, allowGroups: null, create: true, createProven: true,
};
export const CHAT: ChatRead = {
  chats: [{ jid: JID, name: "SNOWBOX" }], messages: [{ id: 1, fromMe: false, at: "2026-12-20T10:00:00.000Z", kind: "text", text: "Ok" }],
  total: 1, newestAt: "2026-12-20T10:00:00.000Z", newestJid: JID, readAt: "2026-12-20T12:00:00.000Z",
};

// ---- The temp repo, made once and copied for each test ----
export const real = localRunner().run;
export const BASE = realpathSync(mkdtempSync(join(tmpdir(), "lessons-repair-server-")));
export const TEMPLATE = join(BASE, "template");
export const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
export const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
beforeAll(() => {
  mkdirSync(TEMPLATE);
  for (const f of ["repair-workspace", "sender-app/sender", "sender-app/board", "sender-app/install.py", "sender-app/README.md"]) cpSync(join(HERE, f), join(TEMPLATE, f), { recursive: true, filter: (p) => !p.includes("__pycache__") });
  for (const [f, text] of [["src/x.ts", "export const x = 1;\n"], ["test/x.test.ts", "// a test\n"], ["sender-app/tests/test_x.py", "# a test\n"], [".gitignore", "node_modules/\ndist/\n__pycache__/\n"]]) {
    mkdirSync(dirname(join(TEMPLATE, f)), { recursive: true });
    writeFileSync(join(TEMPLATE, f), text);
  }
  mkdirSync(join(TEMPLATE, "node_modules"));
  git(TEMPLATE, "init", "-q", "-b", "main");
  git(TEMPLATE, "add", ".");
  git(TEMPLATE, "commit", "-qm", "start");
  git(TEMPLATE, "update-ref", "refs/remotes/origin/main", "main");
});
afterAll(() => rmSync(BASE, { recursive: true, force: true }));

export type Mac = { status: MacState; result: SendResult; send?: Error };
export type Call = { method: string; hostId: string; input: Record<string, unknown> };
export type Term = { hostId: string; command: string; id: string };
/** What a test may change or look at, made fresh for each one (freshWorld). */
export const w = {} as {
  dir: string;
  root: string;
  data: string;
  repo: string;
  fake: ReturnType<typeof createFakePluginHost>;
  macs: Record<string, Mac>;
  calls: Call[];
  /** What the runners were asked, in order: "git ...", "install.py", "terminal: ...", "write", "review". */
  ran: string[];
  terms: Term[];
  reviews: string[];
  answer: string | (() => Promise<string>);
  /** The answer of a terminal command, or undefined for the working Mac's. */
  onTerminal: (t: Term) => { exitCode: number | null; output: string } | undefined;
  terminalState: "running" | "ended" | "missing" | "unknown";
  /** The plugin's own reload terminals, and what bb says about them. */
  reloads: string[];
  reloadNow: { state: "running" | "ended" | "missing" | "unknown"; exitCode: number | null };
  /** Runs when the reload's terminal is started; when it throws, bb refused it. */
  onReload: (id: string) => void;
  /** The answer of `bb plugin build .`. */
  onBuild: () => RunOut;
  /** Failing test names of a sandboxed vitest. */
  failing: string[];
  /** Runs when a Mac is asked for its status. */
  onStatus: (hostId: string) => void | Promise<void>;
  /** Runs when a Mac is asked for the chat. */
  onRead: () => void | Promise<void>;
  /** What was done to a thread, in order: "tell ...", "stop <id>", "archive <id>". */
  threadCalls: string[];
  onArchive: () => void;
  threadList: () => Record<string, unknown>[];
  written: string;
  /** The sender's log lines a look gives. */
  log: string[];
  /** install.py on this Mac: its answer, after it put the code where the real one does. */
  onInstall: () => RunOut;
  /** Whether the process group of an earlier install.py on this Mac is proved ended. */
  groupOver: boolean;
  /** What a sandboxed test does in the copy it runs in. */
  onSandbox: (worktree: string, args: string[]) => void;
  thread: { status: string; archivedAt: number | null };
  rpc: (method: string, input: Record<string, string>) => unknown;
  primary: string | null;
  source: string;
};

export const okRun = (stdout = "", stderr = ""): RunOut => ({ code: 0, stdout, stderr, timedOut: false });
export const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** The installed code's hashes, as the Air would print them for the pack it was sent. */
export function hashesOfPack(): string {
  const out = mkdtempSync(join(w.dir, "pack-"));
  execFileSync("/usr/bin/tar", ["-xzf", "-", "-C", out, "--strip-components", "1"], { input: Buffer.from(w.written, "base64") });
  const files = ["sender", "board"].flatMap((f) => (readdirSync(join(out, f), { recursive: true }) as string[]).map((n) => join(f, n))).filter((f) => statSync(join(out, f)).isFile());
  return files.map((f) => `${sha256(readFileSync(join(out, f)))}  ${f}`).join("\n");
}
export function sandboxed(args: string[]): RunOut {
  const report = args.find((a) => a.startsWith("--outputFile="))?.slice("--outputFile=".length);
  if (report !== undefined) {
    const worktree = args.find((a) => a.startsWith("WORKTREE="))!.slice("WORKTREE=".length);
    w.onSandbox(worktree, args);
    const file = join(worktree, "test/x.test.ts");
    const tests = [{ ancestorTitles: [], title: "works", status: "passed" }, ...w.failing.map((title) => ({ ancestorTitles: [], title, status: "failed" }))];
    writeFileSync(report, JSON.stringify({ numTotalTests: tests.length, success: w.failing.length === 0, testResults: [{ name: file, status: w.failing.length === 0 ? "passed" : "failed", assertionResults: tests }] }));
    return w.failing.length === 0 ? okRun() : { ...okRun(), code: 1 };
  }
  return args.includes("unittest") ? okRun("", "Ran 5 tests in 0.1s\n\nOK\n") : okRun();
}
/** For one test's world: a call its server still makes once the next test has begun fails, and is not counted there. */
function thisWorld(): () => void {
  const { dir } = w;
  return () => {
    if (w.dir !== dir) throw new Error("a server of an earlier test");
  };
}
export function makeRunners(): RepairRunners {
  const now = thisWorld();
  const run: RepairRunners["gate"]["run"] = async (cmd, args, o) => {
    now();
    if (cmd === "git" && args.some((a) => ["push", "reset", "fetch", "pull", "remote"].includes(a))) throw new Error(`never: git ${args.join(" ")}`);
    const words = [basename(cmd), ...args].join(" ");
    w.ran.push(cmd === "/usr/bin/sandbox-exec" ? "sandbox" : args.includes("install.py") ? "install.py" : words);
    if (cmd === "/usr/bin/sandbox-exec") return sandboxed(args);
    if (args.includes("install.py")) {
      await o.before?.(4242);
      const code = join(w.dir, "home", "Library/Application Support/lessons-sender/code");
      for (const f of ["sender", "board"]) {
        rmSync(join(code, f), { recursive: true, force: true });
        cpSync(join(o.cwd, f), join(code, f), { recursive: true });
      }
      return w.onInstall();
    }
    if (cmd === "bb") {
      if (args.join(" ") !== "plugin build ." || o.cwd !== w.repo) throw new Error(`never: ${words} in ${o.cwd}`);
      return w.onBuild();
    }
    if (cmd === "git" || ["/bin/ln", "/bin/chmod", "/usr/bin/tar"].includes(cmd) || args.some((a) => a.endsWith("core_check.py"))) return real(cmd, args, o);
    throw new Error(`no fake for ${words}`);
  };
  return {
    gate: {
      run,
      review: async (prompt) => {
        now();
        w.ran.push("review");
        w.reviews.push(prompt);
        return typeof w.answer === "string" ? w.answer : w.answer();
      },
      tmp: join(w.dir, "gate-tmp"),
      home: join(w.dir, "home"),
    },
    install: {
      run,
      terminal: async (hostId, command, o) => {
        now();
        const t = { hostId, command, id: o.id };
        w.terms.push(t);
        w.ran.push(`terminal: ${command}`);
        const special = w.onTerminal(t);
        if (special !== undefined) return special;
        if (command.startsWith("printf")) return { exitCode: 0, output: "/home/air" };
        if (command.startsWith("base64 -D")) return { exitCode: 0, output: `${sha256(Buffer.from(w.written, "base64"))}  x.tgz` };
        if (command.includes("install.py")) return { exitCode: 0, output: INSTALLED };
        if (command.includes("shasum -a 256")) return { exitCode: 0, output: hashesOfPack() };
        return { exitCode: 0, output: "" };
      },
      writeFile: async (hostId, _path, base64) => {
        now();
        w.ran.push(`write ${hostId}`);
        w.written = base64;
        return { sha256: sha256(Buffer.from(base64)) };
      },
      serverHost: "",
      started: async () => undefined,
      home: join(w.dir, "home"),
      tmp: join(w.dir, "install-tmp"),
    },
    local: { of: async (pid) => ({ pid, start: "Tue Dec 30 06:00:00 2026" }), ended: async () => w.groupOver },
    terminals: {
      start: async (hostId, command, o) => {
        now();
        if (o.cwd !== w.repo) throw new Error(`never: ${command} in ${o.cwd}`);
        w.onReload(o.id);
        w.reloads.push(o.id);
        w.terms.push({ hostId, command, id: o.id });
        w.ran.push(`reload: ${command}`);
      },
      show: async (id) => (w.reloads.includes(id) ? w.reloadNow : { state: w.terms.some((t) => t.id === id) || w.terminalState !== "ended" ? w.terminalState : "missing", exitCode: null }),
      stop: async (id) => void w.ran.push(`stop ${id}`),
    },
  };
}

export const settingsMd = (repair: string | null = "on: true", health = true) =>
  testSettings(`time_zone: Asia/Dubai\nhealth_check:\n  on: ${health}\n  booking: van-2026-12\n  number: "+999 555010559"\n  macs: [air, pro]\n${repair === null ? "" : `repair:\n  repo: ${w.repo}\n${repair.split("\n").map((l) => `  ${l}\n`).join("")}`}`);
export const own = () => join(w.data, "plugins", "lessons", "data");
export const repairsFolder = () => join(own(), "repairs");

export async function start(): Promise<void> {
  const now = thisWorld();
  w.fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: w.data,
    settings: { lessonsPath: w.root, readMacs: `${AIR}=MacBook Air,${PRO}=MacBook Pro`, dispatchProject: "prj_1", dispatchModel: "opus" },
    experimental_callHostRpc: async (c: Call) => {
      now();
      w.calls.push(c);
      const m = w.macs[c.hostId];
      if (c.method === "status") {
        await w.onStatus(c.hostId);
        return m.status;
      }
      if (c.method === "readChat") {
        await w.onRead();
        return CHAT;
      }
      if (c.method === "sendResult") return m.result;
      if (c.method === "repairLook") return { results: (c.input.send_ids as string[]).map((send_id) => ({ send_id, result: m.result })), log: w.log, status: { written: null } };
      if (c.method === "send" && m.send !== undefined) throw m.send;
      if (c.method === "send" || c.method === "create") return { handed: true };
      if (c.method === "createResult") return { state: "pending" };
      throw new Error(`no fake for ${c.method}`);
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  const { stub } = w.fake.harness.inspection.sdk;
  stub("hosts.list", async () => [{ id: AIR, status: "connected", os: { version: "14.5" } }, { id: PRO, status: "connected", os: { version: "26.7.3" } }]);
  stub("system.config", async () => ({ primaryHostId: w.primary }));
  stub("plugins.getSource", async () => ({ requested: w.source, resolved: w.source, engines: {}, history: [] }));
  stub("plugins.callRpc", async (a: { method: string; input: Record<string, string> }) => w.rpc(a.method, a.input));
  stub("threads.spawn", async () => ({ id: THREAD }));
  stub("threads.get", async () => ({ thread: w.thread }));
  stub("threads.events.list", async () => []);
  stub("threads.send", async (a: { threadId: string; input: { text: string }[] }) => {
    now();
    // The end of a trial or a test run is told in its own list (news).
    if (!NEWS.test(a.input[0].text)) w.threadCalls.push(`tell ${a.input[0].text}`);
    return { ok: true };
  });
  stub("threads.stop", async (a: { threadId: string }) => {
    now();
    w.threadCalls.push(`stop ${a.threadId}`);
    return { ok: true };
  });
  stub("threads.archive", async (a: { threadId: string }) => {
    now();
    w.onArchive();
    w.threadCalls.push(`archive ${a.threadId}`);
    return { ok: true };
  });
  stub("threads.list", async () => w.threadList());
  await plugin(w.fake.bb);
}
export const restart = async () => {
  await w.fake.harness.lifecycle.dispose();
  await start();
};

export const savedEnv = { ...process.env };
export function freshWorld(): void {
  w.dir = realpathSync(mkdtempSync(join(BASE, "t-")));
  [w.root, w.data, w.repo] = [join(w.dir, "room"), join(w.dir, "bb"), join(w.dir, "bb-plugin-lessons")];
  for (const d of [join(w.root, "bookings"), w.data, join(w.dir, "home")]) mkdirSync(d, { recursive: true });
  cpSync(TEMPLATE, w.repo, { recursive: true });
  Object.assign(process.env, GIT_ENV, { HOME: join(w.dir, "home") });
  // A bb thread that runs the tests has it set; the fake runners know the command as "bb".
  delete process.env.BB_CLI;
  // The gate's build looks for the program itself; the fake sandbox never runs it.
  process.env.BB_CLI_DIR = join(w.dir, "cli");
  mkdirSync(process.env.BB_CLI_DIR);
  writeFileSync(join(process.env.BB_CLI_DIR, "bb"), "");
  writeFileSync(join(w.root, "settings.md"), settingsMd());
  writeFileSync(join(w.root, "CONTEXT.md"), "# Room\n");
  writeFileSync(
    join(w.root, "bookings", "van-2026-12.md"),
    `---\nformat: 2\nclient: "Zebulon Quist"\nwhatsapp: "+999 555 010 559"\nsport: "ski"\nguests: [{"id":"g1","name":"Zebulon Quist","whatsapp":"+999 555 010 559","level":null}]\nslots: []\ndraft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );
  const mac = (): Mac => ({ status: { ...OK }, result: { state: "dry", code: "dry_stop", pressed: false } });
  w.macs = { [AIR]: mac(), [PRO]: mac() };
  [w.calls, w.ran, w.terms, w.reviews, w.failing, w.written] = [[], [], [], [], [], ""];
  w.answer = NO;
  w.log = ["2026-12-30 10:00:00,000 step open_chat failed"];
  w.onTerminal = () => undefined;
  w.onStatus = () => undefined;
  w.onRead = () => undefined;
  w.onArchive = () => undefined;
  w.threadCalls = [];
  w.threadList = () => [];
  fakes.afterFolder = null;
  w.onSandbox = () => undefined;
  w.onInstall = () => okRun(INSTALLED);
  w.groupOver = true;
  w.terminalState = "ended";
  w.reloads = [];
  w.reloadNow = { state: "running", exitCode: null };
  w.onReload = () => undefined;
  w.onBuild = () => okRun();
  [fakes.beforeWrite, fakes.afterWrite] = [null, null];
  w.thread = { status: "active", archivedAt: null };
  w.rpc = () => ({ ok: true, channels: ["mobile"] });
  w.primary = PRO;
  w.source = `path:${w.repo}`;
  fakes.runners = makeRunners();
  // 10:00 in Dubai.
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date("2026-12-30T06:00:00Z") });
}
beforeEach(freshWorld);
afterEach(async () => {
  await w.fake.harness.lifecycle.dispose();
  vi.useRealTimers();
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

// ---- Helpers ----
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Date is fake, so the wait is counted in tries (20 ms each, real). */
export const until = async (check: () => boolean, what = "the state", tries = 600) => {
  for (let i = 0; !check(); i++) {
    if (i > tries) throw new Error(`timed out waiting for ${what}\n${JSON.stringify(w.fake.harness.inspection.logEntries.slice(-8), null, 1)}`);
    await sleep(20);
  }
};
export const tick = async (wait = 60) => {
  await vi.advanceTimersByTimeAsync(60_000);
  await sleep(wait);
};
/** Where the repairs and the Macs' test runs are, in one line. */
const where = () =>
  JSON.stringify([
    states().map((s) => ({ step: s.step, wait: s.mergeWaitSince, back: s.takeBack, macs: s.macs.map((m) => [m.label, m.installed, m.proved, m.provingSendId, m.changing ?? null, m.refused ?? null]), trials: s.trials.map((t) => [t.state, t.waitWhy]) })),
    existsSync(join(own(), "health.json")) ? Object.values(health().macs).map((m) => [m.label, m.running, m.last?.at, m.last?.why, m.last?.code]) : null,
  ]);
/** Minutes go by until `check` holds. When they run out, the error says what was at which minute. */
export const ticksUntil = async (check: () => boolean, what = "the state", most = 60) => {
  const went: string[] = [];
  for (let i = 0; !check(); i++) {
    if (i > most) throw new Error(`timed out waiting for ${what}\nThe log: ${JSON.stringify(w.fake.harness.inspection.logEntries.slice(-8), null, 1)}\nMinute by minute:\n${went.join("\n")}\nLast done: ${JSON.stringify(w.ran.slice(-12), null, 1)}`);
    await tick();
    for (let j = 0; j < 20 && !check(); j++) await sleep(20);
    const now = where();
    if (!went.at(-1)?.endsWith(now)) went.push(`${i} (${new Date().toISOString().slice(11, 19)}, ${w.ran.length} done): ${now}`);
  }
};
export const states = (): RepairState[] =>
  existsSync(repairsFolder())
    ? readdirSync(repairsFolder())
        .filter((f) => /^r[a-z2-7]{12}\.json$/.test(f))
        .map((f) => JSON.parse(readFileSync(join(repairsFolder(), f), "utf8")) as RepairState)
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    : [];
export const only = () => states()[0];
export const put = (s: RepairState) => writeFileSync(join(repairsFolder(), `${s.id}.json`), JSON.stringify(s));
export const json = (name: string) => (existsSync(join(repairsFolder(), name)) ? JSON.parse(readFileSync(join(repairsFolder(), name), "utf8")) : null);
export const seen = () => (json("seen.json") ?? { seen: {}, refused: [] }) as { seen: Record<string, string>; refused: { reason: string }[] };
export const sdk = () => w.fake.harness.inspection.sdk;
export const spawns = () => sdk().callsTo("threads.spawn").map(([a]) => a as Record<string, unknown>);
export const pushes = () => sdk().callsTo("plugins.callRpc").map(([a]) => a as { method: string; input: { title: string; body: string } }).filter((c) => c.method === "notifications.send").map((c) => c.input);
const NEWS = /^(Trial|Test run) \w+ is done\. Read it with: /;
const allTold = () => sdk().callsTo("threads.send").map(([a]) => (a as { input: { text: string }[] }).input[0].text);
/** What the thread was told, the ends of its runs aside: those are in news(). */
export const told = () => allTold().filter((t) => !NEWS.test(t));
export const news = () => allTold().filter((t) => NEWS.test(t));
export const cli = (argv: string[], threadId?: string) => w.fake.harness.behavior.runCli(["repair", ...argv], threadId === undefined ? undefined : { threadId });
export const ai = (...argv: string[]) => cli(argv, THREAD);
export const health = () => JSON.parse(readFileSync(join(own(), "health.json"), "utf8")) as HealthState;
export const sends = () => w.calls.filter((c) => c.method === "send");
/** A row that is being written reads as half a file: not there yet. */
const readRow = (path: string): SendRow[] => {
  try {
    return [JSON.parse(readFileSync(path, "utf8")) as SendRow];
  } catch {
    return [];
  }
};
export const rows = (): SendRow[] => (existsSync(join(own(), "sends")) ? readdirSync(join(own(), "sends")).filter((f) => f.endsWith(".json")).flatMap((f) => readRow(join(own(), "sends", f))) : []);
export const view = async () => ((await w.fake.harness.behavior.callRpc("bookings_list", null)) as { health: HealthView }).health;

export const macHealth = (hostId: string, over: Partial<MacHealth> = {}): MacHealth => {
  const [mac, label] = hostId === AIR ? ["MacBook Air", "Air"] : ["MacBook Pro", "Pro"];
  const at = "2026-12-30T05:00:00.000Z";
  const last = { at, hostId, mac, why: "daily" as const, sendId: null, outcome: "pass" as const, code: "dry_stop", step: null, detail: null, versions: VERSIONS };
  return { hostId, mac, label, day: "2026-12-30", autoRuns: 1, fails: 0, passAt: at, failed: null, running: null, waiting: null, dueSoon: null, notChecked: null, closedDay: null, seen: null, last, ...over };
};
/** A Mac the daily check marked failed. */
export const broken = (hostId: string, code = "chat_not_found", step: string | null = "open_chat", at = "2026-12-30T05:30:00.000Z", detail: string | null = "tries=2"): MacHealth => {
  const m = macHealth(hostId);
  const run = { ...m.last!, at, outcome: "failed" as const, code, step, detail, sendId: newSendId() };
  return { ...m, fails: 2, passAt: null, failed: run, last: run };
};
export const writeHealth = (...list: MacHealth[]) => {
  mkdirSync(own(), { recursive: true });
  const s: HealthState = { schema: 1, versionReadAt: new Date().toISOString(), macs: Object.fromEntries(list.map((m) => [m.hostId, m])), runs: list.flatMap((m) => (m.last === null ? [] : [m.last])) };
  writeFileSync(join(own(), "health.json"), JSON.stringify(s));
};

/** A real send's row, as this server or an earlier one left it. */
export function placeSend(over: Partial<SendRow>): string {
  const now = new Date().toISOString();
  const row: SendRow = { send_id: newSendId(), bookingId: "other-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: "999000111@s.whatsapp.net", text: "Hi", textHash: textHash("Hi"), dry: false, createdAt: now, handedAt: now, state: "handed", code: null, finishedAt: null, ...over };
  mkdirSync(join(own(), "sends"), { recursive: true });
  const path = join(own(), "sends", `${row.send_id}.json`);
  writeFileSync(path, JSON.stringify(row));
  return path;
}
/** A group make's row on the Pro. */
export function placeCreate(over: Record<string, unknown>): string {
  mkdirSync(join(own(), "creates"), { recursive: true });
  const path = join(own(), "creates", "gaaaaaaaaaaaaaaaaaaaa.json");
  writeFileSync(path, JSON.stringify({ create_id: "gaaaaaaaaaaaaaaaaaaaa", booking: "other-2026-12", name: "Ski", guests: ["g1"], mac: "MacBook Pro", hostId: PRO, dry: false, state: "handed", code: null, group_jid: null, left_open: false, createdAt: new Date().toISOString(), ...over }));
  return path;
}

/** The Air failed and its repair's thread works. */
export async function working(): Promise<RepairState> {
  writeHealth(broken(AIR), macHealth(PRO));
  await start();
  await ticksUntil(() => only()?.step === "working", "the repair's thread");
  return only();
}
/** A commit in the repair's copy; the sender's by default. */
export function fix(s: RepairState, a: { file?: string; text?: string; message?: string } = {}): string {
  appendFileSync(join(s.worktree, a.file ?? "sender-app/sender/ax.py"), a.text ?? `\nSEARCH_SPARE_${Math.floor(Math.random() * 1e6)} = 1\n`);
  git(s.worktree, "add", a.file ?? "sender-app/sender/ax.py");
  git(s.worktree, "commit", "-qm", a.message ?? `fix(repair ${s.id}): find the search box by its new name`);
  return git(s.worktree, "rev-parse", "HEAD");
}
export const lastTrial = () => only().trials.at(-1)!;
export const trialDone = () => ticksUntil(() => only().trials.length > 0 && lastTrial().state === "done", "the trial's end");
export const say = async (id = lastTrial().id) => (await ai("result", id)).stdout;
export const failure = (hostId = AIR): Failure => ({ hostId, mac: hostId === AIR ? "MacBook Air" : "MacBook Pro", label: hostId === AIR ? "Air" : "Pro", code: "chat_not_found", step: "open_chat", detail: null, at: "2026-12-29T05:00:00.000Z", versions: VERSIONS });
/** A repair as an earlier day or another program left it. */
export function old(id: string, over: Partial<RepairState>): RepairState {
  const at = "2026-12-29T05:00:00.000Z";
  return {
    schema: 1, id, kind: "plugin", rehearsal: false, failure: failure(), also: [], step: "not-fixed", stepAt: at, startedAt: at, threadId: "thr_old", worktree: join(w.dir, "gone"), branch: `repair/${id}`, base: git(w.repo, "rev-parse", "main"),
    rebased: false, seq: 0, workMs: 0, idleSince: null, reminded: false, strikes: 0, tests: [], trials: [], reviewed: {}, ready: null, changes: null, merged: null,
    macs: [{ hostId: AIR, label: "Air", failing: true, passedBefore: true, installed: false, proved: null, provingSendId: null }], reload: null, mergeWaitSince: null, takeBack: null, ending: { kind: "not-fixed", why: "6 trials used", at }, ...over,
  };
}
export const putOld = (...list: RepairState[]) => {
  mkdirSync(repairsFolder(), { recursive: true });
  for (const s of list) put(s);
};
export const trialOf = (over: Partial<Trial>): Trial => ({ id: "taaaaaaaaaaaa", hostId: AIR, label: "Air", commit: "c", flags: [], state: "running", check: null, waitWhy: null, installed: true, restoreSince: null, sendId: null, end: null, startedAt: "2026-12-30T05:59:00.000Z", endedAt: null, ...over });

/** The test booking with a past guest (a real person) as its open chat, and the numbers whose chats were read since. */
export function openPastGuest(): void {
  const path = join(w.root, "bookings", "van-2026-12.md");
  writeFileSync(path, readFileSync(path, "utf8").replace("draft: null\n", 'past_guests: [{"id":"g3","name":"Ana Planted","whatsapp":"+999 555 000 003"}]\nchat: "g3"\ndraft: null\n'));
}
export const phonesRead = () => [...new Set(w.calls.filter((c) => c.method === "readChat").map((c) => c.input.phone))];
/** The test booking's file, changed. */
export function changeTestBooking(change: (md: string) => string): void {
  const path = join(w.root, "bookings", "van-2026-12.md");
  writeFileSync(path, change(readFileSync(path, "utf8")));
}
/** A photo tagged on the test chat: the run is refused, and only a person can clear it. */
export const tagPhoto = () => changeTestBooking((md) => md.replace("draft: null\n", 'reply_to: {"from_me":false,"at":"2026-12-20T10:00:00.000Z","kind":"image","text":null,"chat":"g1"}\ndraft: null\n'));
/** The same settings with no test number, or another one. */
export function changeNumber(line: string): void {
  const path = join(w.root, "settings.md");
  writeFileSync(path, readFileSync(path, "utf8").replace(/^ {2}number: .*\n/m, line));
}
/** The test booking with a real person as its client. */
export const otherClient = () => changeTestBooking((md) => md.replaceAll("+999 555 010 559", "+999 599 000 002"));
