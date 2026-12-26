// The Agent folder: the plugin's dispatch-workspace/ templates, filled in and written once.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { agentFolderFiles, agentWorkspace, AGENT_FILES, ensureAgentFolder, lockdownProblem } from "../src/agent-folder";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "lessons-agent-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("agentFolderFiles", () => {
  test("the four files with both paths filled in and no placeholder left", () => {
    const files = agentFolderFiles("/tmp/x/room", "/tmp/x/agent");
    expect(Object.keys(files).sort()).toEqual([...AGENT_FILES].sort());
    expect(Object.keys(files)).toHaveLength(4);
    for (const [name, text] of Object.entries(files)) expect(text, name).not.toContain("{{");
    expect(files[".claude/guard.py"]).toContain('ROOM = "/tmp/x/room"');
    const s = JSON.parse(files[".claude/settings.json"]);
    expect(s.permissions.allow).toEqual(["Bash(bb lessons *)", "Read(//tmp/x/room/CONTEXT.md)", "Read(//tmp/x/room/days-off.md)", "Read(//tmp/x/room/settings.md)", "Read(//tmp/x/room/dispatch/*.md)"]);
    expect(s.hooks.PreToolUse[0].hooks[0].command).toBe("/usr/bin/python3 -I '/tmp/x/agent/.claude/guard.py'");
  });
  test("the Agent's instructions name no instructor, place, price or home folder", () => {
    const md = agentFolderFiles("/tmp/x/room", "/tmp/x/agent")["CLAUDE.md"];
    expect(md).toContain("settings.md");
    expect(md).not.toMatch(/\$\d|\/Users\/|\b(he|his|him)\b|\d+ ?(minutes|min|hours)\b/);
  });
  test("refuses a path that is not a full one, or that has a quote or a backslash", () => {
    for (const [room, ws] of [["room", "/tmp/a"], ["/tmp/r", "agent"], ['/tmp/r"x', "/tmp/a"], ["/tmp/r", "/tmp/a'b"], ["/tmp/r\\x", "/tmp/a"], ["/tmp/r\nx", "/tmp/a"]]) {
      expect(() => agentFolderFiles(room, ws), JSON.stringify([room, ws])).toThrow();
    }
  });
});

describe("agentWorkspace", () => {
  test("an empty setting means ~/.lessons-agent on this machine; anything else is used as it is", () => {
    expect(agentWorkspace("")).toBe(join(homedir(), ".lessons-agent"));
    expect(agentWorkspace("  ")).toBe(join(homedir(), ".lessons-agent"));
    expect(agentWorkspace("/tmp/x/agent")).toBe("/tmp/x/agent");
  });
});

describe("ensureAgentFolder", () => {
  test("makes the files the first time, and is there the second time", async () => {
    const room = join(tmp, "room");
    const ws = join(tmp, "agent");
    expect(await ensureAgentFolder(room, ws)).toBe("made");
    for (const name of AGENT_FILES) expect(existsSync(join(ws, name)), name).toBe(true);
    expect(readFileSync(join(ws, ".claude", "guard.py"), "utf8")).toContain(`ROOM = "${room}"`);
    expect(await ensureAgentFolder(room, ws)).toBe("there");
  });
  test("never overwrites a file that is already there", async () => {
    const room = join(tmp, "room");
    const ws = join(tmp, "agent");
    await ensureAgentFolder(room, ws);
    writeFileSync(join(ws, "CLAUDE.md"), "my own words");
    rmSync(join(ws, ".claude", "guard.py"));
    expect(await ensureAgentFolder(room, ws)).toBe("made");
    expect(readFileSync(join(ws, "CLAUDE.md"), "utf8")).toBe("my own words");
    expect(existsSync(join(ws, ".claude", "guard.py"))).toBe(true);
  });
  test("an Agent folder set up for another lessons folder is refused in plain words, and left as it is", async () => {
    const ws = join(tmp, "agent");
    await ensureAgentFolder(join(tmp, "room"), ws);
    const before = readFileSync(join(ws, ".claude", "guard.py"), "utf8");
    await expect(ensureAgentFolder(join(tmp, "other"), ws)).rejects.toThrow(`The Agent folder ${ws} is set up for another lessons folder. Pick another Agent folder in the plugin settings.`);
    expect(readFileSync(join(ws, ".claude", "guard.py"), "utf8")).toBe(before);
  });
  test("a guard with no ROOM line is not taken as this lessons folder's", async () => {
    const ws = join(tmp, "agent");
    await ensureAgentFolder(join(tmp, "room"), ws);
    writeFileSync(join(ws, ".claude", "guard.py"), "");
    await expect(ensureAgentFolder(join(tmp, "room"), ws)).rejects.toThrow("is set up for another lessons folder");
  });

  test("a folder that already has its own .claude/settings.json is refused, and nothing is written there", async () => {
    const ws = join(tmp, "agent");
    mkdirSync(join(ws, ".claude"), { recursive: true });
    writeFileSync(join(ws, ".claude", "settings.json"), "{}");
    await expect(ensureAgentFolder(join(tmp, "room"), ws)).rejects.toThrow(`The Agent folder ${ws} has a .claude/settings.json that does not run the Lessons lock-down from this folder. Pick another, empty Agent folder in the plugin settings.`);
    expect(existsSync(join(ws, ".claude", "guard.py"))).toBe(false);
    expect(existsSync(join(ws, "CLAUDE.md"))).toBe(false);
    expect(readFileSync(join(ws, ".claude", "settings.json"), "utf8")).toBe("{}");
  });
  test("a moved or copied Agent folder is refused: its hook still runs the old folder's guard", async () => {
    const room = join(tmp, "room");
    await ensureAgentFolder(room, join(tmp, "agent"));
    cpSync(join(tmp, "agent"), join(tmp, "moved"), { recursive: true });
    await expect(ensureAgentFolder(room, join(tmp, "moved"))).rejects.toThrow("does not run the Lessons lock-down from this folder");
  });
  test("a settings.json changed to drop the hook is refused on the next start", async () => {
    const room = join(tmp, "room");
    const ws = join(tmp, "agent");
    await ensureAgentFolder(room, ws);
    writeFileSync(join(ws, ".claude", "settings.json"), JSON.stringify({ permissions: { defaultMode: "dontAsk" } }));
    await expect(ensureAgentFolder(room, ws)).rejects.toThrow("does not run the Lessons lock-down from this folder");
  });
});

describe("lockdownProblem", () => {
  test("none for a folder the plugin made; the missing words when a file is gone or the guard is empty", async () => {
    const ws = join(tmp, "agent");
    await ensureAgentFolder(join(tmp, "room"), ws);
    expect(lockdownProblem(ws)).toBeNull();
    writeFileSync(join(ws, ".claude", "guard.py"), "");
    expect(lockdownProblem(ws)).toContain("lock-down is missing");
    rmSync(join(ws, ".claude", "guard.py"));
    expect(lockdownProblem(ws)).toContain("lock-down is missing");
  });
  test("a settings.json that is not JSON is not the lock-down", async () => {
    const ws = join(tmp, "agent");
    await ensureAgentFolder(join(tmp, "room"), ws);
    writeFileSync(join(ws, ".claude", "settings.json"), "not json");
    expect(lockdownProblem(ws)).toContain("does not run the Lessons lock-down");
  });
});

