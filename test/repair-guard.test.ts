// The repair thread's guard (repair-workspace/guard.py, rendered for one copy by src/repair-folder.ts), run the way
// Claude Code runs it. Branch C (REPAIR_TESTS "gate"): the thread runs no test command at all.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  ALLOWED,
  CORE_FUNCTIONS,
  INSTRUCTION_FILES,
  MODULE_EXTENSIONS,
  pathProblem,
  PLAIN_PATH,
  PROTECTED_FILES,
  REFUSED,
  SENDER_DIR,
  TEST_SETUP_FILES,
  TEST_SETUP_NAMES,
  TEST_SETUP_PATTERNS,
  VITEST_SETUP_FILES,
} from "../src/repair-gate";
import { repairFolderFiles } from "../src/repair-folder";

/** /usr/bin/python3 as the hook runs it, else python3 on the PATH; null skips the tests. */
const PYTHON = ((): string | null => {
  for (const p of ["/usr/bin/python3", "python3"]) {
    try {
      execFileSync(p, ["-I", "-c", "pass"], { stdio: "ignore" });
      return p;
    } catch {
      // not this one
    }
  }
  return null;
})();

const REPO = join(__dirname, "..");
const TMP = mkdtempSync(join(tmpdir(), "lessons-repair-guard-"));
const ROOT = join(TMP, "copy");
const OUTSIDE = join(TMP, "outside");
const EXISTING = ["src/x.ts", "sender-app/sender/sender.py", "sender-app/sender/ax.py", "test/health.test.ts", "README.md"];
for (const f of EXISTING) {
  mkdirSync(dirname(join(ROOT, f)), { recursive: true });
  writeFileSync(join(ROOT, f), "x\n");
}
mkdirSync(join(TMP, "repo", "node_modules"), { recursive: true });
mkdirSync(OUTSIDE, { recursive: true });
writeFileSync(join(OUTSIDE, "secret"), "x\n");
symlinkSync(join(TMP, "repo", "node_modules"), join(ROOT, "node_modules"));
symlinkSync(join(ROOT, "src", "sends.ts"), join(ROOT, "test", "link-to-sends.ts"));
symlinkSync(join(ROOT, "src", "caf\u00e9.ts"), join(ROOT, "test", "link-to-odd.ts"));
symlinkSync(join(ROOT, "src", "x.ts"), join(ROOT, "test", "odd-l\u0131nk.ts"));
symlinkSync(OUTSIDE, join(ROOT, "test", "link-out"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const GUARDS = { plugin: join(TMP, "plugin.guard.py"), watchdog: join(TMP, "watchdog.guard.py") };
for (const kind of ["plugin", "watchdog"] as const) writeFileSync(GUARDS[kind], repairFolderFiles({ repo: REPO, worktree: ROOT, guard: GUARDS[kind], kind }).guard);

type Kind = keyof typeof GUARDS;
const run = (input: string, kind: Kind = "plugin") => execFileSync(PYTHON!, ["-I", GUARDS[kind]], { input }).toString();
const answer = (tool: string, input: Record<string, unknown>, kind: Kind = "plugin") => JSON.parse(run(JSON.stringify({ tool_name: tool, tool_input: input }), kind)).hookSpecificOutput;
const decide = (tool: string, input: Record<string, unknown>, kind: Kind = "plugin"): string => answer(tool, input, kind).permissionDecision;
const bash = (command: string, kind: Kind = "plugin") => decide("Bash", { command }, kind);
const at = (rel: string) => join(ROOT, rel);

/** One Python process, the guard run fresh for each input line (its own stdin, stdout and exit): a process each took
 * the long lists past vitest's 5 s. */
const MANY = [
  "import contextlib, io, json, sys",
  "code = compile(open(sys.argv[1]).read(), sys.argv[1], 'exec')",
  "asked, out = sys.stdin.read().splitlines(), []",
  "for line in asked:",
  "    sys.stdin, got = io.StringIO(line), io.StringIO()",
  "    try:",
  "        with contextlib.redirect_stdout(got): exec(code, {'__name__': '__main__'})",
  "    except SystemExit: pass",
  "    out.append(json.loads(got.getvalue()))",
  "print(json.dumps(out))",
].join("\n");
const decideAll = (asked: [tool: string, input: Record<string, unknown>][], kind: Kind = "plugin"): string[] => {
  const input = asked.map(([tool, tool_input]) => JSON.stringify({ tool_name: tool, tool_input })).join("\n");
  const out = JSON.parse(execFileSync(PYTHON!, ["-I", "-c", MANY, GUARDS[kind]], { input }).toString()) as { hookSpecificOutput: { permissionDecision: string } }[];
  expect(out).toHaveLength(asked.length);
  return out.map((o) => o.hookSpecificOutput.permissionDecision);
};
/** Every one of these is refused. */
const allDenied = (asked: [tool: string, input: Record<string, unknown>][]) => {
  const got = decideAll(asked);
  expect(asked.filter((_, i) => got[i] !== "deny")).toEqual([]);
};

/** Every spelling of a path with one letter pair swapped for a look-alike the Macs' disks fold to it. */
const lookAlikes = (path: string): string[] =>
  [["s", "\u017f"], ["fi", "\ufb01"], ["st", "\ufb06"]].flatMap(([plain, odd]) =>
    [...path].flatMap((_, i) => (path.startsWith(plain, i) ? [path.slice(0, i) + odd + path.slice(i + plain.length)] : [])),
  );
const LOOK_ALIKES = ["src/sends.ts", "src/job-files.ts", "sender-app/sender/contents.py", "test/helpers/clear-storage.ts"].flatMap(lookAlikes);

/** A path inside each entry of PROTECTED_FILES: the file itself, or one file under a folder or the prefix. */
const insideEntry = (e: string) => (e.endsWith("/") ? `${e}x.py` : e === "src/repair" ? "src/repair.ts" : e);

describe.skipIf(PYTHON === null)("the repair guard", { timeout: 60_000 }, () => {
  test("reads inside the copy only", () => {
    expect(decide("Read", { file_path: at("src/x.ts") })).toBe("allow");
    expect(decide("Read", { file_path: "src/x.ts" })).toBe("allow");
    expect(decide("Read", { file_path: "/etc/passwd" })).toBe("deny");
    expect(decide("Read", { file_path: `${ROOT}/node_modules/../../outside/secret` })).toBe("deny");
    expect(decide("Read", { file_path: at("node_modules/x/index.js") })).toBe("deny");
    expect(decide("Read", { file_path: at("test/link-out/secret") })).toBe("deny");
    expect(decide("Read", { file_path: "~/.ssh/config" })).toBe("deny");
    expect(decide("Read", {})).toBe("deny");
    expect(decide("Grep", { pattern: "x" })).toBe("allow");
    expect(decide("Grep", { pattern: "x", path: at("src") })).toBe("allow");
    expect(decide("Grep", { pattern: "x", path: "/etc" })).toBe("deny");
    expect(decide("Grep", { pattern: "x", glob: "../**" })).toBe("deny");
    expect(decide("Glob", { pattern: "**/*.ts" })).toBe("allow");
    expect(decide("Glob", { pattern: "*", path: "/" })).toBe("deny");
    expect(decide("Glob", { pattern: "/etc/*" })).toBe("deny");
    expect(decide("Glob", { pattern: "../*" })).toBe("deny");
  });

  test("the repair can't edit the protected core", () => {
    allDenied(PROTECTED_FILES.flatMap((e) => ["Edit", "Write", "MultiEdit"].map((tool): [string, Record<string, unknown>] => [tool, { file_path: at(insideEntry(e)) }])));
    expect(decide("Edit", { file_path: at("sender-app/sender/ax.py") })).toBe("allow");
    expect(decide("Edit", { file_path: at("sender-app/sender/sender.py") })).toBe("allow");
    expect(decide("Write", { file_path: at(".claude/settings.json") })).toBe("deny");
    expect(decide("Write", { file_path: at("repair-workspace/guard.py") })).toBe("deny");
    expect(decide("Edit", { file_path: at("package.json") })).toBe("deny");
    const why = answer("Edit", { file_path: at("src/sends.ts") }).permissionDecisionReason;
    expect(why).toBe("The repair cannot do that: src/sends.ts is not a file the repair may change. See the commands in your brief.");
  });

  test("protected names are refused in any letter case, and through a symlink", () => {
    for (const f of ["SRC/sends.ts", "src/Sends.ts", "sender-app/sender/Job.py", "sender-app/sender/Sender.py", "Host.ts", "sender-app/Launcher/x.py", "src/Repair-gate.ts"]) expect(decide("Edit", { file_path: at(f) }), f).toBe("deny");
    expect(decide("Edit", { file_path: at("test/link-to-sends.ts") })).toBe("deny");
    expect(decide("Write", { file_path: at("test/link-out/x.ts") })).toBe("deny");
    expect(decide("Write", { file_path: `${ROOT}/src/../src/sends.ts` })).toBe("deny");
    expect(decide("Write", { file_path: `${ROOT}/src/..` })).toBe("deny");
  });

  test("look-alike Unicode spellings of protected files are refused, by Edit, Write, MultiEdit and git add", () => {
    for (const f of ["src/\u017fends.ts", "src/job-\ufb01les.ts", "sender-app/sender/content\u017f.py", "test/helpers/clear-\ufb06orage.ts"]) expect(LOOK_ALIKES).toContain(f);
    allDenied(
      LOOK_ALIKES.flatMap((f): [string, Record<string, unknown>][] => [
        ...["Edit", "Write", "MultiEdit"].map((tool): [string, Record<string, unknown>] => [tool, { file_path: at(f) }]),
        ["Bash", { command: `git add ${f}` }],
        ["Bash", { command: `git add '${f}'` }],
      ]),
    );
  });

  test("only plain ASCII names may be changed, as named and as resolved", () => {
    for (const f of ["src/caf\u00e9.ts", "src/a b.ts", "src/a+b.ts", "src/a@b.ts", "ui/x\u200b.tsx"]) expect(decide("Write", { file_path: at(f) }), JSON.stringify(f)).toBe("deny");
    // A plain name whose target is not plain, and the other way round.
    expect(decide("Edit", { file_path: at("test/link-to-odd.ts") })).toBe("deny");
    expect(decide("Edit", { file_path: at("test/odd-l\u0131nk.ts") })).toBe("deny");
    expect(decide("Write", { file_path: at("src/A-b_c.d1.ts") })).toBe("allow");
  });

  test("the gate's other path rules: .git at any depth, test setup, instruction files, the sender package", () => {
    for (const f of [
      ".git",
      "src/.git/config",
      "test/x/.GIT/hooks/pre-commit",
      "src/node_modules/x.ts",
      "test/conftest.py",
      "sender-app/tests/__init__.py",
      "test/helpers/clear-storage.ts",
      "src/vite.config.ts",
      "test/vitest.workspace.ts",
      "src/tsconfig.base.json",
      "sender-app/setup.cfg",
      "sender-app/pyproject.toml",
      "src/.npmrc",
      "src/CLAUDE.md",
      "test/agents.md",
      "src/.gitattributes",
      "sender-app/sender/sub/x.py",
      "sender-app/sender/x.txt",
      "sender-app/sender/agent.v2.py",
      "sender-app/sender/Fence.py",
      "sender-app/sender/sender.v2.py",
      "src/sends.tsx",
      "src/sends/index.ts",
      "src/job-files.json",
      "Src/x.ts",
      "notes.txt",
      "CLAUDE.local.md",
    ])
      expect(decide("Write", { file_path: at(f) }), f).toBe("deny");
    for (const f of ["sender-app/sender/new_box.py", "sender-app/tests/test_new.py", "test/new.test.ts", "src/new.ts", "ui/x.tsx", "sender-app/board/x.py", "sender-app/README.md", "PLUGIN_OVERVIEW.md"]) expect(decide("Write", { file_path: at(f) }), f).toBe("allow");
  });

  test("a new src/repair-x.ts can't be written", () => {
    for (const f of ["src/repair-x.ts", "src/repair/x.ts", "src/repairs.ts"]) expect(decide("Write", { file_path: at(f) }), f).toBe("deny");
    expect(bash("git add src/repair-x.ts")).toBe("deny");
  });

  test("gate: no test command at all", () => {
    for (const c of [
      "npx vitest run",
      "npx vitest run test/health.test.ts",
      "npx vitest run -t 'search box'",
      "npx vitest",
      "npx tsc -p .",
      "npx tsc",
      "npx some-package",
      "python3 x.py",
      "/usr/bin/python3 -B -m unittest discover -s tests",
      "cd sender-app && /usr/bin/python3 -B -m unittest discover -s tests",
      "cd sender-app && /usr/bin/python3 -B -m unittest tests.test_sender_search",
      "repair-workspace/test.sh vitest",
      "node test/x.js",
      "npm test",
      "sh -c 'npx vitest run'",
      "cd .. && ls",
      "ls",
      "cat src/x.ts",
    ])
      expect(bash(c), c).toBe("deny");
    expect(answer("Bash", { command: "npx vitest run" }).permissionDecisionReason).toBe("The repair cannot do that: no such command for the repair. See the commands in your brief.");
  });

  test("git reading and committing", () => {
    for (const c of [
      "git status",
      "git diff",
      "git diff main",
      "git diff --cached",
      "git diff --stat main",
      "git log --oneline -5",
      "git log -n 3 --format='%h %s'",
      "git log -p -U5 -- src/x.ts",
      "git show",
      "git show HEAD",
      "git show abc1234",
      "git add sender-app/sender/ax.py sender-app/tests/test_new.py",
      "git commit -m 'fix(repair r2a3b4c5d6e7f): read the new search box'",
    ])
      expect(bash(c), c).toBe("allow");
    for (const c of [
      "git add -A",
      "git add --all",
      "git add .",
      "git add -f src/x.ts",
      "git add --force src/x.ts",
      "git add -u",
      "git add src",
      "git add 'src/*.ts'",
      "git add :/src/x.ts",
      "git add",
      "git add .claude/settings.json",
      "git add sender-app/sender/job.py",
      "git add package.json",
      "git add ../x",
      "git commit --amend -m 'x'",
      "git commit -m 'x' --no-verify",
      "git commit -a -m 'x'",
      "git commit --author 'x <x@x>' -m 'x'",
      "git commit -m ''",
      "git commit",
      "git -C /tmp status",
      "git -c core.pager=x log",
      "git --git-dir=/tmp/x log",
      "git --work-tree=/tmp status",
      "git diff --output=/tmp/x",
      "git diff --output /tmp/x",
      "git diff --ext-diff",
      "git diff --textconv",
      "git diff --exec-path=/tmp",
      "git log -n",
      "git push",
      "git checkout main",
      "git config core.hooksPath x",
      "git reset --hard main",
      "git stash",
      "git rm src/x.ts",
      "git",
    ])
      expect(bash(c), c).toBe("deny");
  });

  test("git can't read outside the copy", () => {
    for (const c of [
      "git diff --no-index /etc/passwd /dev/null",
      "git diff main -- /etc/hosts",
      "git show HEAD:../outside",
      "git log -- ../x",
      "git diff ../x",
      "git diff main...HEAD",
      "git show HEAD:/etc/passwd",
      "git log -- node_modules/x",
      "git diff -- test/link-out/secret",
      "git diff -- '~/x'",
    ])
      expect(bash(c), c).toBe("deny");
    for (const c of ["git diff main..HEAD -- src/x.ts", "git show HEAD~1:src/x.ts", "git diff HEAD~2..HEAD", "git show main:sender-app/sender/sender.py"]) expect(bash(c), c).toBe("allow");
  });

  test("the bb words", () => {
    for (const c of [
      "bb lessons health",
      "bb lessons health --json",
      "bb lessons --json health",
      "bb lessons repair",
      "bb lessons repair look air",
      "bb lessons repair try air",
      "bb lessons repair try pro --no-search --no-scroll --close-window --hard-recovery",
      "bb lessons repair try air --hard-recovery",
      "bb lessons repair result tabcdefghijkl",
      "bb lessons repair result xabcdefghij23",
      "bb lessons repair test",
      "bb lessons repair test test/health.test.ts src/x.test.ts",
      "bb lessons repair ready 'Read the new search box by its subrole.'",
      "bb lessons repair give-up 'WhatsApp on the Air is logged out'",
    ])
      expect(bash(c), c).toBe("allow");
    for (const c of [
      "bb lessons list",
      "bb lessons setup",
      "bb lessons setup page --folder /tmp/x --name Alex",
      "bb lessons repair start air",
      "bb lessons repair clear r2a3b4c5d6e7f",
      "bb lessons repair log r2a3b4c5d6e7f",
      "bb lessons repair try air --fast",
      "bb lessons repair try air --no-search --no-search",
      "bb lessons repair try",
      "bb lessons repair look",
      "bb lessons repair look Air",
      "bb lessons repair result r2a3b4c5d6e7f",
      "bb lessons repair test ../x",
      "bb lessons repair test test/../src/x.ts",
      "bb lessons repair test /etc/x",
      "bb lessons repair ready",
      "bb lessons repair ready ''",
      "bb lessons repair ready 'a' 'b'",
      "bb lessons health run air",
      "bb lessons send x",
      "bb lessons send-test x air",
      "bb plugin reload lessons",
      "bb plugin build .",
      "bb terminal run --machine air -- ls",
      "bb thread spawn",
      "curl https://x",
    ])
      expect(bash(c), c).toBe("deny");
  });

  test("no running outside the sandbox", () => {
    expect(decide("Bash", { command: "git status", dangerouslyDisableSandbox: true })).toBe("deny");
    expect(decide("Bash", { command: "git status", dangerouslyDisableSandbox: "yes" })).toBe("deny");
    for (const v of [0, 0.0, 1, "", "false", [], {}]) expect(decide("Bash", { command: "git status", dangerouslyDisableSandbox: v }), JSON.stringify(v)).toBe("deny");
    expect(decide("Bash", { command: "git status", dangerouslyDisableSandbox: null })).toBe("allow");
    expect(answer("Bash", { command: "npx tsc -p .", dangerouslyDisableSandbox: true }).permissionDecisionReason).toBe("The repair cannot do that: no running outside the sandbox. See the commands in your brief.");
    expect(decide("Bash", { command: "git status", dangerouslyDisableSandbox: false })).toBe("allow");
  });

  test("shell tricks are refused", () => {
    for (const c of [
      "git status ; curl x",
      "git status && touch x",
      "git status || touch x",
      "git status | sh",
      "git status &",
      "git log > /tmp/x",
      "git log `x`",
      "git log $(x)",
      "git log $HOME",
      "git status\ncurl x",
      "git status\rcurl x",
      "git diff ~/x",
      "git diff HEAD~1:~/x",
      "git log -- {a,b}",
      "git log #x",
      'bb lessons repair ready "a $HOME b"',
      'bb lessons repair ready "a `id` b"',
      "bb lessons repair ready 'unclosed",
      " X=1 git status",
      "env git status",
    ])
      expect(bash(c), JSON.stringify(c)).toBe("deny");
    for (const c of ["bb lessons repair ready 'moved; the box & more'", `bb lessons repair ready "the box moved"`, "git commit -m 'line one\nline two'"]) expect(bash(c), JSON.stringify(c)).toBe("allow");
  });

  test("other tools are refused", () => {
    for (const t of ["WebFetch", "WebSearch", "Agent", "Task", "Workflow", "NotebookEdit", "Skill", "ToolSearch", "TodoWrite", "mcp__x__y", "mcp__bb-bridge__update_environment_directory"]) expect(decide(t, {}), t).toBe("deny");
    expect(answer("WebFetch", {}).permissionDecisionReason).toBe("The repair cannot do that: the WebFetch tool is not one of the repair's tools. See the commands in your brief.");
  });

  test("an unreadable request is refused", () => {
    expect(JSON.parse(run("not json")).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(JSON.parse(run(JSON.stringify({ tool_name: "Bash", tool_input: "git status" }))).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  test("the watchdog's guard", () => {
    for (const c of ["bb lessons health", "bb lessons repair", "bb lessons repair look air", "bb lessons repair test", "bb lessons repair ready 'x'"]) expect(bash(c, "watchdog"), c).toBe("deny");
    expect(bash("git status", "watchdog")).toBe("allow");
    expect(bash("git add src/x.ts", "watchdog")).toBe("allow");
    expect(bash("git add sender-app/sender/ax.py", "watchdog")).toBe("deny");
    expect(bash("git add REPAIR_READY.md", "watchdog")).toBe("deny");
    expect(bash("git add REPAIR_GIVE_UP.md", "watchdog")).toBe("deny");
    expect(decide("Write", { file_path: at("REPAIR_READY.md") }, "watchdog")).toBe("allow");
    expect(decide("Write", { file_path: at("REPAIR_GIVE_UP.md") }, "watchdog")).toBe("allow");
    expect(decide("Write", { file_path: at("src/REPAIR_READY.md") }, "watchdog")).toBe("deny");
    expect(decide("Write", { file_path: at("repair_ready.md") }, "watchdog")).toBe("deny");
    expect(decide("Edit", { file_path: at("sender-app/sender/ax.py") }, "watchdog")).toBe("deny");
    expect(decide("Write", { file_path: at("sender-app/tests/test_x.py") }, "watchdog")).toBe("deny");
    expect(decide("Write", { file_path: at("README.md") }, "watchdog")).toBe("deny");
    expect(decide("Edit", { file_path: at("src/x.ts") }, "watchdog")).toBe("allow");
    expect(decide("Write", { file_path: at("REPAIR_READY.md") })).toBe("deny");
    expect(decide("Write", { file_path: at("REPAIR_GIVE_UP.md") })).toBe("deny");
  });

  test("the guard's lists equal the gate's", () => {
    const script = [
      "import json, runpy, sys",
      "g = runpy.run_path(sys.argv[1], run_name='guard')",
      "print(json.dumps({k: g[k] for k in ('ROOT', 'KIND', 'PROTECTED', 'REFUSED', 'INSTRUCTION_FILES', 'ALLOWED', 'CORE_FILE', 'SENDER_DIR', 'MODULE_EXTENSIONS', 'VITEST_SETUP_FILES', 'TEST_SETUP_NAMES', 'TEST_SETUP_FILES', 'TEST_SETUP_PATTERNS', 'PLAIN_PATH')}))",
    ].join("\n");
    const g = JSON.parse(execFileSync(PYTHON!, ["-I", "-c", script, GUARDS.plugin]).toString());
    expect(g.ROOT).toBe(realpathSync(ROOT));
    expect(g.KIND).toBe("plugin");
    expect(g.PROTECTED).toEqual([...PROTECTED_FILES]);
    expect(g.PROTECTED).toContain("src/repair");
    expect(g.REFUSED).toEqual([...REFUSED]);
    expect(g.INSTRUCTION_FILES).toEqual([...INSTRUCTION_FILES]);
    expect(g.ALLOWED).toEqual({ plugin: [...ALLOWED.plugin], watchdog: [...ALLOWED.watchdog] });
    expect(g.CORE_FILE).toBe(CORE_FUNCTIONS.file);
    expect(g.SENDER_DIR).toBe(SENDER_DIR);
    expect(g.MODULE_EXTENSIONS).toEqual([...MODULE_EXTENSIONS]);
    expect(g.VITEST_SETUP_FILES).toEqual([...VITEST_SETUP_FILES]);
    expect(g.TEST_SETUP_NAMES).toEqual([...TEST_SETUP_NAMES]);
    expect(g.TEST_SETUP_FILES).toEqual([...TEST_SETUP_FILES]);
    expect(g.TEST_SETUP_PATTERNS).toEqual(TEST_SETUP_PATTERNS.map((r) => r.source));
    expect(g.PLAIN_PATH).toBe(PLAIN_PATH.source);
    expect(PLAIN_PATH.flags).toBe("");
    expect(TEST_SETUP_PATTERNS.every((r) => r.flags === "")).toBe(true);
  });

  test("the guard refuses what the gate's pathProblem refuses, path by path", () => {
    const corpus = [
      ...EXISTING,
      ...PROTECTED_FILES.map(insideEntry),
      ...REFUSED.map((e) => (e.endsWith("/") ? `${e}x.ts` : e)),
      ...REFUSED.map((e) => (e.endsWith("/") ? `src/${e}x.ts` : `test/${e}`)),
      ...INSTRUCTION_FILES.map((f) => `src/${f.toLowerCase()}`),
      ...VITEST_SETUP_FILES,
      ...TEST_SETUP_NAMES.map((n) => `src/${n}`),
      ...TEST_SETUP_FILES,
      "src/vitest.config.mts",
      "test/vite.config.js",
      "src/tsconfig.json",
      "sender-app/tests/__init__.py",
      "sender-app/tests/test_x.py",
      "sender-app/sender/new.py",
      "sender-app/sender/job.v2.py",
      "sender-app/sender/sender.v2.py",
      "sender-app/sender/.py",
      "sender-app/sender/x/y.py",
      "sender-app/board/x.py",
      "sender-app/README.md",
      "sender-app/other.py",
      "src/sends.js",
      "src/send-contract/index.tsx",
      "src/repair-new.ts",
      "src/new.ts",
      "ui/x.tsx",
      "components/x.tsx",
      "lib/x.ts",
      "hooks/x.ts",
      "app.tsx",
      "server.ts",
      "PLUGIN_OVERVIEW.md",
      "docs/x.md",
      "Src/x.ts",
      "TEST/x.ts",
      "src/caf\u00e9.ts",
      "src/a b.ts",
      ...LOOK_ALIKES,
    ];
    for (const kind of ["plugin", "watchdog"] as const)
      for (const rel of corpus) {
        const exists = EXISTING.includes(rel);
        // The watchdog's finish files are the one difference: the guard lets it write them, the gate never takes them.
        const finish = kind === "watchdog" && (rel === "REPAIR_READY.md" || rel === "REPAIR_GIVE_UP.md");
        const gate = finish || pathProblem([{ status: exists ? "M" : "A", path: rel, from: null }], kind) === null;
        expect(decide(exists ? "Edit" : "Write", { file_path: at(rel) }, kind), `${kind} ${rel}`).toBe(gate ? "allow" : "deny");
      }
  }, 60_000);
});
