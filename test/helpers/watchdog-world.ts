// What the watchdog's tests share: a fake `bb` and a fake `claude` (shell scripts that log their calls and answer from
// files), a small repo that git runs in for real, and one
// run of the watchdog in this process, which can be cut off at any call. Not a test itself.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach } from "vitest";
import type { Runner, RunOut } from "../../src/repair-gate";
import { newRepair, type RepairState } from "../../src/repair-rules";
import { localRunner } from "../../src/repair-run";
import { watchdog } from "../../src/repair-watchdog";

export const HERE = join(__dirname, "..", "..");
export const THREAD = "thr_watch1";
export const HOST = "host_pro1";
const GIT_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
export const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env: { ...process.env, ...GIT_ENV }, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

/** `$F` holds the answers: list.json, reload.json (the list after a reload), code-<words> (an exit code), log. */
const BB = `#!/bin/sh
F='{{F}}'
echo "$*" 2>/dev/null >> "$F/log"
case "$*" in
  "--version") echo "bb 0.52.0" ;;
  "plugin list --json") cat "$F/list.json" ;;
  "plugin logs lessons"*) cat "$F/plugin-log" ;;
  "plugin reload lessons") [ -f "$F/slow" ] && { touch "$F/at-reload"; sleep 30; }; [ -f "$F/reload.json" ] && cp "$F/reload.json" "$F/list.json"; exit "$(cat "$F/code-reload" 2>/dev/null || echo 0)" ;;
  "plugin build .") exit "$(cat "$F/code-build" 2>/dev/null || echo 0)" ;;
  "thread spawn"*) while [ $# -gt 0 ]; do [ "$1" = "--prompt-file" ] && cp "$2" "$F/brief"; shift; done; echo '{"id":"${THREAD}"}' ;;
  "thread list"*) cat "$F/threads.json" 2>/dev/null || echo '[]' ;;
  "thread archive"*) echo '{"ok":true}'; exit "$(cat "$F/code-archive" 2>/dev/null || echo 0)" ;;
  "push-notifications thread"*) exit "$(cat "$F/code-mute" 2>/dev/null || echo 0)" ;;
  "push-notifications send"*) exit "$(cat "$F/code-send" 2>/dev/null || echo 0)" ;;
  *) echo '{"ok":true}' ;;
esac
`;
const CLAUDE = `#!/bin/sh
F='{{F}}'
printf '%s\\n' "$@" > "$F/claude-args"
cat > "$F/claude-in"
cat "$F/claude-out"
`;
/** vitest and tsc of the small repo, for the one test that runs the gate as it is. */
const VITEST = `#!/bin/sh
for a in "$@"; do case "$a" in --outputFile=*) out="\${a#--outputFile=}" ;; esac; done
printf '{"numTotalTests":1,"success":true,"testResults":[{"name":"%s/test/x.test.ts","status":"passed","assertionResults":[{"ancestorTitles":[],"title":"works","status":"passed"}]}]}' "$PWD" > "$out"
`;

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "lessons-watchdog-")));
const cleanUp = () => rmSync(ROOT, { recursive: true, force: true });
const TEMPLATE = join(ROOT, "template");
function template(): void {
  mkdirSync(TEMPLATE);
  cpSync(join(HERE, "repair-workspace"), join(TEMPLATE, "repair-workspace"), { recursive: true });
  const files: Record<string, string> = {
    "src/x.ts": "export const x = 1;\n",
    "test/x.test.ts": "// a test\n",
    "sender-app/sender/ax.py": "A = 1\n",
    "sender-app/tests/test_x.py": "# a test\n",
    "sender-app/tests/test_a.py": "import unittest\n\n\nclass A(unittest.TestCase):\n    def test_a(self):\n        pass\n",
    ".gitignore": "node_modules/\ndist/\n__pycache__/\n",
  };
  const bin: Record<string, string> = { vitest: VITEST, tsc: "#!/bin/sh\nexit 0\n" };
  for (const [f, text] of [...Object.entries(files), ...Object.entries(bin).map(([f, t]) => [`node_modules/.bin/${f}`, t])]) {
    mkdirSync(dirname(join(TEMPLATE, f)), { recursive: true });
    writeFileSync(join(TEMPLATE, f), text, { mode: f.startsWith("node_modules") ? 0o755 : 0o644 });
  }
  git(TEMPLATE, "init", "-q", "-b", "main");
  git(TEMPLATE, "add", ".");
  git(TEMPLATE, "commit", "-qm", "start");
}

export type World = ReturnType<typeof world>;
/** A fresh one: the plugin is down since half an hour, repair is on. */
export function world() {
  if (!existsSync(TEMPLATE)) template();
  const dir = realpathSync(mkdtempSync(join(ROOT, "t-")));
  const [repo, ownData, home, bin, fake] = [join(dir, "bb-plugin-lessons"), join(dir, "bb/plugins/lessons/data"), join(dir, "home"), join(dir, "bin"), join(dir, "fake")];
  const repairs = join(ownData, "repairs");
  for (const d of [repairs, home, bin, fake, join(dir, "tmp"), join(dir, "room")]) mkdirSync(d, { recursive: true });
  cpSync(TEMPLATE, repo, { recursive: true });
  for (const [name, text] of [["bb", BB], ["claude", CLAUDE]]) {
    writeFileSync(join(bin, name), text.replaceAll("{{F}}", fake));
    chmodSync(join(bin, name), 0o755);
  }
  const put = (name: string, v: unknown) => writeFileSync(join(repairs, name), JSON.stringify(v));
  const answer = (name: string, text: string) => writeFileSync(join(fake, name), text);
  const plugin = (status: string, o: { enabled?: boolean; detail?: string | null; rootDir?: string } = {}) =>
    JSON.stringify({ plugins: [{ id: "calls", enabled: true, status: "running", statusDetail: null, rootDir: "/x" }, { id: "lessons", enabled: o.enabled ?? true, status, statusDetail: o.detail ?? null, rootDir: o.rootDir ?? repo }] });
  const now = Date.now();
  const settings = join(dir, "room", "settings.md");
  /** settings.md's `repair.on`, as he writes it. */
  const turn = (on: boolean) => writeFileSync(settings, `---\nrepair:\n  on: ${on}\n  repo: ${repo}\n---\n\n# Settings\n`);
  turn(true);
  const config = {
    on: true, repo, ownData, project: "prj_1", model: "opus", claudePath: "claude", reviewModel: "sonnet", serverHost: HOST, scan: null as string | null, perDay: 3, tell: "push", timeZone: "Asia/Dubai", tests: "gate", settings: settings as string | null,
    writtenAt: new Date(now - 3_600_000).toISOString(),
  };
  put("watchdog-config.json", config);
  put("watchdog.json", { schema: 1, active: null, downSince: new Date(now - 30 * 60_000).toISOString() });
  put("private-words.json", { words: ["Zebulon", "Quist"], digits: ["5010559"] });
  answer("list.json", plugin("error", { detail: "Cannot find name 'x'" }));
  answer("reload.json", plugin("running"));
  answer("plugin-log", "10:00 failed to load: Cannot find name 'x'\n10:01 a chat with Zebulon Quist\n10:02 id 1798634929017\n");
  answer("claude-out", "ANSWER: NO\nREASONS: It only changes how the plugin starts.\n");
  const json = (name: string) => (existsSync(join(repairs, name)) ? JSON.parse(readFileSync(join(repairs, name), "utf8")) : null);
  const text = (name: string) => (existsSync(join(fake, name)) ? readFileSync(join(fake, name), "utf8") : "");
  return {
    dir, repo, ownData, home, bin, fake, repairs, config, settings, turn, put, answer, plugin, json, text,
    drop: (name: string) => rmSync(join(fake, name), { force: true }),
    log: () => text("log").split("\n").filter((l) => l !== ""),
    env: { ...process.env, ...GIT_ENV, HOME: home, TMPDIR: join(dir, "tmp"), PATH: `${bin}:${process.env.PATH}`, BB_CLI: join(bin, "bb"), BB_CLI_DIR: bin, LESSONS_REPO: repo, LESSONS_DATA: ownData } as Record<string, string>,
    states: (): RepairState[] => readdirSync(repairs).filter((f) => /^r[a-z2-7]{12}\.json$/.test(f)).map((f) => json(f) as RepairState).sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
    main: (...args: string[]) => git(repo, ...args),
    subjects: () => git(repo, "log", "--format=%s", "main").split("\n"),
  };
}

/** The AI's work in the copy: a commit, and its finish file. */
export function fixed(s: RepairState, a: { file?: string; finish?: string | null; text?: string } = {}): string {
  const file = a.file ?? "src/x.ts";
  writeFileSync(join(s.worktree, file), a.text ?? `${readFileSync(join(s.worktree, file), "utf8")}export const y = 2;\n`);
  git(s.worktree, "add", file);
  git(s.worktree, "commit", "-qm", `fix(repair ${s.id}): start with the new name`);
  if (a.finish !== null) writeFileSync(join(s.worktree, a.finish ?? "REPAIR_READY.md"), "The plugin asked bb for a name it no longer has. It asks for the new one.\n");
  return git(s.worktree, "rev-parse", "HEAD");
}

// ---- One run in this process ----
export const MIN = 60_000;
export const SANDBOX = "/usr/bin/sandbox-exec";
/** sandbox-exec cannot start inside another sandbox, as when the gate itself runs these tests. */
export const canSandbox = existsSync(SANDBOX) && spawnSync(SANDBOX, ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

/** The test's own world, the watchdog's clock, the tests that fail on the branch, and whether main builds. */
export const t = {} as { w: World; clock: number; failing: string[]; mainBuilds: boolean };
/** A new world, also in the middle of a test. */
export function fresh(): World {
  t.w = world();
  Object.assign(process.env, t.w.env);
  [t.clock, t.failing, t.mainBuilds] = [Date.now(), [], true];
  return t.w;
}
const savedEnv = { ...process.env };
beforeEach(() => void fresh());
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});
afterAll(cleanUp);

const ok: RunOut = { code: 0, stdout: "", stderr: "", timedOut: false };
/** The sandboxed tests of a copy: all pass, but for `failing` on the branch (main's own run comes first, and is cached). */
function sandboxed(args: string[]): RunOut {
  const report = args.find((a) => a.startsWith("--outputFile="))?.slice("--outputFile=".length);
  if (args.slice(-3).join(" ") === "plugin build ." && !t.mainBuilds && args.some((a) => /^WORKTREE=.*\/lessons-main-/.test(a))) return { ...ok, code: 1, stderr: "does not build" };
  if (report === undefined) return args.includes("unittest") ? { ...ok, stderr: "Ran 1 test in 0.1s\n\nOK\n" } : ok;
  const copy = args.find((a) => a.startsWith("WORKTREE="))!.slice("WORKTREE=".length);
  const bad = copy.includes("lessons-branch-") ? t.failing : [];
  const tests = [{ ancestorTitles: [], title: "works", status: "passed" }, ...bad.map((title) => ({ ancestorTitles: [], title, status: "failed" }))];
  writeFileSync(report, JSON.stringify({ numTotalTests: tests.length, success: bad.length === 0, testResults: [{ name: join(copy, "test/x.test.ts"), status: bad.length === 0 ? "passed" : "failed", assertionResults: tests }] }));
  return bad.length === 0 ? ok : { ...ok, code: 1 };
}
type Hooks = { before?: (words: string, stop: () => void) => void; after?: (words: string, stop: () => void) => void; limitMs?: number };
/** One run in this process. A hook sees each command; what it stops ends there, with nothing written any more. */
export async function run(h: Hooks = {}): Promise<string> {
  const local = localRunner();
  const spy: Runner = async (cmd, args, o) => {
    const words = `${cmd.split("/").at(-1)} ${args.join(" ")}`;
    if (cmd === "git" && args.some((a) => ["push", "reset", "fetch", "pull", "stash"].includes(a))) throw new Error(`never: ${words}`);
    h.before?.(words, dog.stop);
    // macOS looks at a script made a moment ago for some 20 ms each time it starts, unless its shell is started with it.
    const fake = cmd === process.env.BB_CLI ? "bb" : cmd === "claude" ? cmd : null;
    const r = cmd === SANDBOX ? sandboxed(args) : fake !== null ? await local.run("/bin/dash", [join(t.w.bin, fake), ...args], o) : await local.run(cmd, args, o);
    h.after?.(words, dog.stop);
    return r;
  };
  const dog = watchdog({ repo: t.w.repo, ownData: t.w.ownData, home: t.w.home, now: () => new Date(t.clock), run: spy, kill: local.stop, limitMs: h.limitMs });
  return dog.go();
}
export const only = () => t.w.states()[0];
export const iso = (ms: number) => new Date(t.clock + ms).toISOString();
export const sent = () => t.w.log().filter((l) => l.startsWith("push-notifications send"));
export const acts = () => t.w.log().filter((l) => /^plugin (build|reload)/.test(l));
export const down = () => t.w.answer("list.json", t.w.plugin("error", { detail: "still broken" }));
export const up = () => t.w.answer("list.json", t.w.plugin("running"));
/** Its thread at work, half an hour later. */
export async function working(): Promise<RepairState> {
  await run();
  t.clock += 30 * MIN;
  return only();
}

/** A repair of the server's own, with its fix on main from `building` on. */
export function serverRepair(step: RepairState["step"], over: Partial<RepairState> = {}, file = "src/x.ts"): RepairState {
  const id = "rsssssssssssa";
  const base = t.w.main("rev-parse", "main");
  const worktree = join(t.w.home, "Copies", "bb-plugin-lessons", `repair-${id}`);
  t.w.main("worktree", "add", "-q", "-b", `repair/${id}`, worktree, "main");
  const made = newRepair({ id, kind: "plugin", rehearsal: false, failure: { hostId: "host_air1", mac: "MacBook Air", label: "Air", code: "chat_not_found", step: "open_chat", detail: null, at: iso(-40 * MIN), versions: { whatsapp: null, macos: null, bb: null } }, worktree, branch: `repair/${id}`, base, macs: [], now: new Date(t.clock - 40 * MIN) });
  const commit = fixed(made, { file, finish: null });
  const merged = !["starting", "working", "checking", "merging"].includes(step);
  if (merged) t.w.main("merge", "-q", "--ff-only", commit);
  const sender = file.startsWith("sender-app/");
  const s: RepairState = {
    ...made, step, stepAt: iso(-20 * MIN), threadId: "thr_old", ready: { text: "The box is found by its place.", commit, at: iso(-21 * MIN) }, reviewed: { [commit]: iso(-21 * MIN) }, changes: { sender, plugin: !sender, page: false, tests: [] },
    ...(merged ? { merged: { from: base, to: commit, commits: [commit] }, mergedAt: iso(-20 * MIN) } : {}), ...over,
  };
  t.w.put(`${id}.json`, s);
  return s;
}
export const reloadAt = (minutesAgo: number) => ({ reload: { terminalId: "term_old", at: iso(-minutesAgo * MIN) } });
