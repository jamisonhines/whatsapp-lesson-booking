// The Agent's lock-down hook (dispatch-workspace/.claude/guard.py, filled in for a lessons folder), run the way Claude Code runs it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { agentFolderFiles } from "../src/agent-folder";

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

const TMP = mkdtempSync(join(tmpdir(), "lessons-guard-"));
const ROOM = join(TMP, "room");
const GUARD = join(TMP, "agent", ".claude", "guard.py");
mkdirSync(join(TMP, "agent", ".claude"), { recursive: true });
writeFileSync(GUARD, agentFolderFiles(ROOM, join(TMP, "agent"))[".claude/guard.py"]);
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const run = (input: string) => execFileSync(PYTHON!, ["-I", GUARD], { input }).toString();
const decide = (tool: string, input: Record<string, unknown>): string => JSON.parse(run(JSON.stringify({ tool_name: tool, tool_input: input }))).hookSpecificOutput.permissionDecision;
const bash = (command: string) => decide("Bash", { command });
const read = (file_path: string) => decide("Read", { file_path });

describe.skipIf(PYTHON === null)("guard.py", () => {
  test("allows plain bb lessons commands, drafts in single quotes included", () => {
    for (const c of ["bb lessons list", "bb lessons list --chats", "bb lessons show snowbox-co-2026-12", "bb lessons free 2027-01-10 2027-01-20", "bb lessons set x draft='Hi! $140 a lesson; see you & bye'", "bb lessons set x draft='line one\nline two'", `bb lessons note x "Agreed the 14th"`, "bb lessons off add 2027-01-15@10:00-14:00 'doctor'"]) expect(bash(c)).toBe("allow");
  });
  test("allows the instructor commands, so a new instructor can be added before teaching", () => {
    for (const c of ["bb lessons instructor list", "bb lessons instructor add 'Giorgi'", "bb lessons instructor set giorgi percent=25", "bb lessons instructor default 20", "bb lessons chat instructor--nino", "bb lessons set instructor--nino draft='Hi Nino'", "bb lessons note instructor--nino 'Wants 25%'", "bb lessons lesson teach x l1 to:giorgi --percent 25"]) expect(bash(c), c).toBe("allow");
  });
  test("refuses migrate, other programs, chaining, redirects and expansions", () => {
    for (const c of [
      "bb lessons migrate",
      "bb lessons migrate --dry-run",
      "bb lessons setup",
      "bb lessons setup page --folder /tmp/x --name Alex",
      "bb lessons --json setup page --folder /tmp/x",
      "ls ~",
      "cat ~/.ssh/config",
      "curl https://example.com",
      "bb lessons list; ls ~",
      "bb lessons list && ls",
      "bb lessons list || ls",
      "bb lessons list | sh",
      "bb lessons list\nls ~",
      "bb lessons list > /tmp/x",
      'bb lessons set x draft="$(id)"',
      'bb lessons set x draft="`id`"',
      "bb lessons set x draft=$HOME",
      "bb lessonsx list",
      "bb thread list",
      " BB_X=1 bb lessons list",
      "bb lessons set x draft='unclosed",
      "bb lessons list &",
      "bb lessons show ~/x",
    ])
      expect(bash(c), c).toBe("deny");
  });
  test("round 2d: the Agent can't run a send or a test send, however it is written", () => {
    for (const c of ["bb lessons send-test snowbox-co-2026-12 air", "bb lessons 'send-test' snowbox-co-2026-12 pro", "bb lessons send snowbox-co-2026-12", "bb lessons send_start x", "bb lessons --json send-test x air"]) expect(bash(c), c).toBe("deny");
  });

  test("I1: migrate is refused however it is quoted, and only known subcommands pass (checked after quote removal)", () => {
    for (const c of ["bb lessons 'migrate'", 'bb lessons "migrate" --dry-run', "bb lessons mi''grate", 'bb lessons m"i"grate', "bb lessons --json migrate", "bb lessons send x", "bb lessons 'send' x", "bb lessons --json 'send'"]) expect(bash(c), c).toBe("deny");
    for (const c of ["bb lessons", "bb lessons help", "bb lessons --json list", "bb lessons add 'Anna Smith' --sport ski", "bb lessons lesson add x 2027-01-14@10:00", "bb lessons guest add x 'Nino'", "bb lessons chat x --limit 10", "bb lessons link x l1", "bb lessons off list"]) expect(bash(c), c).toBe("allow");
  });
  test("I2: each shell symbol on its own is refused (no other refusal reason in the command)", () => {
    for (const sym of [";", "&", "|", "<", ">", "(", ")", "`", "$", "\\", "\n", "\r", "{", "}", "*", "?", "[", "]", "~", "#", "!"]) {
      const c = `bb lessons show x${sym}y`;
      expect(bash(c), JSON.stringify(c)).toBe("deny");
    }
    for (const sym of ["$", "`", "\\"]) {
      const c = `bb lessons note x "a${sym}b"`;
      expect(bash(c), JSON.stringify(c)).toBe("deny");
    }
  });
  test("an apostrophe written the shell way inside single quotes passes", () => {
    expect(bash(`bb lessons set x draft='I'"'"'m free at 10:00, $140'`)).toBe("allow");
  });
  test("reads only CONTEXT.md, days-off.md, settings.md and dispatch/*.md in the lessons folder", () => {
    expect(existsSync(GUARD)).toBe(true);
    expect(read(join(ROOM, "dispatch", "x.txt"))).toBe("deny");
    for (const f of ["CONTEXT.md", "days-off.md", "settings.md", join("dispatch", "anna-smith-2027-01.md")]) expect(read(join(ROOM, f)), f).toBe("allow");
    for (const f of [join(ROOM, "bookings", "x.md"), join(ROOM, "..", "secret"), join(ROOM, "dispatch", "..", "bookings", "a.md"), join(ROOM, "instructors.md"), join(TMP, "settings.md"), "/etc/hosts", ""]) expect(read(f), f).toBe("deny");
  });
  test("refuses bb lessons group, make-test included: the Agent can never make a group", () => {
    for (const c of ["bb lessons group list x", "bb lessons group make-test x air", "bb lessons --json group make-test x pro"]) expect(bash(c)).toBe("deny");
  });
  test("the Agent can't run bb lessons study", () => {
    for (const c of ["bb lessons study", "bb lessons study --dry-run", "bb lessons 'study'", "bb lessons --json study"]) expect(bash(c), c).toBe("deny");
  });
  test("the Agent can't run bb lessons auto run x", () => {
    for (const c of ["bb lessons auto run x", "bb lessons auto run x --chat c1", "bb lessons 'auto' run x", "bb lessons --json auto run x", "bb lessons auto learn", "bb lessons auto due"]) expect(bash(c), c).toBe("deny");
  });
  test("allows calendar status and calendar sync --dry-run only", () => {
    for (const c of ["bb lessons calendar status", "bb lessons calendar status --json", "bb lessons calendar sync --dry-run"]) expect(bash(c), c).toBe("allow");
    for (const c of ["bb lessons calendar sync", "bb lessons calendar", "bb lessons calendar invite x l1", "bb lessons calendar sync --dry-run --now"]) expect(bash(c), c).toBe("deny");
  });
  test("the Agent may read the daily check", () => {
    for (const c of ["bb lessons health", "bb lessons health --json", "bb lessons --json health"]) expect(bash(c), c).toBe("allow");
  });
  test("the Agent can't run a check", () => {
    for (const c of ["bb lessons health run air", "bb lessons health run pro", "bb lessons 'health' run air", "bb lessons health 'run' pro", "bb lessons --json health run air"]) expect(bash(c), c).toBe("deny");
  });
  test("the Agent may read repairs", () => {
    for (const c of ["bb lessons repair", "bb lessons repair --json", "bb lessons --json repair", "bb lessons repair log r2a3b4c5d6e7f", "bb lessons repair log r2a3b4c5d6e7f --json"]) expect(bash(c), c).toBe("allow");
  });
  test("the Agent can't start, try, ready, give up or clear", () => {
    const reason = (command: string): string => JSON.parse(run(JSON.stringify({ tool_name: "Bash", tool_input: { command } }))).hookSpecificOutput.permissionDecisionReason;
    for (const c of [
      "bb lessons repair start air",
      "bb lessons repair try air",
      "bb lessons repair ready 'x'",
      "bb lessons repair give-up 'x'",
      "bb lessons repair clear r2a3b4c5d6e7f",
      "bb lessons repair look air",
      "bb lessons repair result t2a3b4c5d6e7f",
      "bb lessons repair test",
      "bb lessons repair log",
      "bb lessons repair log r2a3b4c5d6e7f extra",
      "bb lessons repair r2a3b4c5d6e7f log",
      "bb lessons 'repair' start air",
      "bb lessons repair 'start' air",
      "bb lessons --json repair start air",
      "bb lessons repair --json start air",
    ]) {
      expect(bash(c), c).toBe("deny");
      expect(reason(c), c).toContain("bb lessons repair may only be read by the Agent (bb lessons repair, or bb lessons repair log <id>).");
    }
  });
  test("bb lessons whatsapp (find, search, read) is refused for the Agent", () => {
    const reason = (command: string): string => JSON.parse(run(JSON.stringify({ tool_name: "Bash", tool_input: { command } }))).hookSpecificOutput.permissionDecisionReason;
    for (const c of ["bb lessons whatsapp find ana", "bb lessons 'whatsapp' find ana", "bb lessons --json whatsapp find ana", "bb lessons whatsapp search lesson,ski", "bb lessons whatsapp search 'lesson*' --days 30", "bb lessons whatsapp read +999555010101", "bb lessons whatsapp"]) {
      expect(bash(c), c).toBe("deny");
      expect(reason(c), c).toContain("bb lessons whatsapp is not one of the Agent's commands.");
    }
  });
  test("refuses every other tool", () => {
    for (const t of ["Write", "Edit", "WebFetch", "WebSearch", "Glob", "Grep", "Agent", "Task", "Skill", "ToolSearch", "NotebookEdit", "mcp__claude-in-chrome__navigate", "mcp__bb-bridge__update_environment_directory"]) expect(decide(t, {}), t).toBe("deny");
  });
  test("an unreadable request is refused", () => {
    expect(JSON.parse(run("not json")).hookSpecificOutput.permissionDecision).toBe("deny");
  });
});
