// The Agent folder: the locked-down folder every Agent thread runs in. Its four
// files come from the plugin's own dispatch-workspace/ templates, with the
// lessons folder ({{ROOM}}) and the Agent folder ({{WORKSPACE}}) filled in.
// The folder is made on first use and never written over.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pluginPart } from "./plugin-folder";

/** The template files, as paths inside the Agent folder. guard.py is written last: it marks the folder as made. */
export const AGENT_FILES = [".claude/settings.json", "CLAUDE.md", "README.md", ".claude/guard.py"] as const;
const GUARD = ".claude/guard.py";

/** The Agent folder: the setting, or `~/.lessons-agent` on this machine when it is empty. */
export function agentWorkspace(setting: string): string {
  const s = setting.trim();
  return s === "" ? join(homedir(), ".lessons-agent") : s;
}

/** The plugin's dispatch-workspace/ folder. */
function templateDir(): string {
  const d = pluginPart("dispatch-workspace", GUARD);
  if (d === null) throw new Error("The Agent folder templates (dispatch-workspace/) are missing from the Lessons plugin's folder.");
  return d;
}

/** A path that goes into Python, JSON and a shell command as it is: full, and with nothing that needs escaping there. */
export function checkPath(what: string, path: string): void {
  if (!isAbsolute(path)) throw new Error(`The ${what} must be a full path, one that starts with / (it is "${path}").`);
  if (/["'\\`]|[\u0000-\u001f\u007f]/.test(path)) throw new Error(`The ${what} path can't have quotes, backslashes or line breaks in it: move the folder or rename it.`);
}

/** The four files, filled in for this lessons folder and Agent folder. Reads the templates; writes nothing. */
export function agentFolderFiles(room: string, workspace: string): Record<string, string> {
  checkPath("lessons folder", room);
  checkPath("Agent folder", workspace);
  const dir = templateDir();
  const out: Record<string, string> = {};
  for (const name of AGENT_FILES) out[name] = readFileSync(join(dir, name), "utf8").replaceAll("{{ROOM}}", room).replaceAll("{{WORKSPACE}}", workspace);
  return out;
}

/** The hook command the plugin's settings.json runs; the only one taken as the lock-down. */
export const hookCommand = (workspace: string) => `/usr/bin/python3 -I '${workspace}/.claude/guard.py'`;

const missingWords = (workspace: string) => `The Agent's lock-down is missing in ${workspace} (.claude/settings.json and .claude/guard.py), so no thread was started.`;
const foreignWords = (workspace: string) => `The Agent folder ${workspace} has a .claude/settings.json that does not run the Lessons lock-down from this folder. Pick another, empty Agent folder in the plugin settings.`;

/** True when settings.json runs this folder's guard.py before every tool call, exactly as the plugin writes it. */
function runsOurHook(text: string, workspace: string): boolean {
  try {
    const entries = (JSON.parse(text) as { hooks?: { PreToolUse?: unknown } })?.hooks?.PreToolUse;
    if (!Array.isArray(entries)) return false;
    const want = hookCommand(workspace);
    return entries.some((e: { matcher?: unknown; hooks?: unknown }) => e?.matcher === "*" && Array.isArray(e.hooks) && e.hooks.some((h: { type?: unknown; command?: unknown }) => h?.type === "command" && h.command === want));
  } catch {
    return false;
  }
}

/**
 * Why no Agent thread may start in this folder, or null when its lock-down is in place:
 * a guard.py that is not empty, and a settings.json that runs it from this folder.
 */
export function lockdownProblem(workspace: string): string | null {
  const guard = join(workspace, GUARD);
  const settings = join(workspace, ".claude", "settings.json");
  if (!existsSync(guard) || statSync(guard).size === 0 || !existsSync(settings)) return missingWords(workspace);
  return runsOurHook(readFileSync(settings, "utf8"), workspace) ? null : foreignWords(workspace);
}

/** Whether a command was run from the Agent folder: only Agent threads work there, and their lock-down keeps them in it. */
export const inAgentFolder = (cwd: string | undefined, workspace: string): boolean => cwd !== undefined && !relative(real(workspace), real(cwd)).startsWith("..");
const real = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));

const otherRoom = (workspace: string) => `The Agent folder ${workspace} is set up for another lessons folder. Pick another Agent folder in the plugin settings.`;
/** Whether the guard there is for this lessons folder. */
const guardsRoom = (guard: string, roomPath: string): boolean => /^ROOM = "(.*)"$/m.exec(guard)?.[1] === roomPath;

/** What ensureAgentFolder would say, with nothing made: "there", "not made" yet, or why no Agent thread could start. */
export function agentFolderStands(room: string, workspace: string): "there" | "not made" | { problem: string } {
  try {
    const roomPath = resolve(room);
    const guard = join(workspace, GUARD);
    if (existsSync(guard)) {
      if (!guardsRoom(readFileSync(guard, "utf8"), roomPath)) return { problem: otherRoom(workspace) };
      const problem = lockdownProblem(workspace);
      return problem === null ? "there" : { problem };
    }
    const settings = join(workspace, ".claude", "settings.json");
    if (existsSync(settings) && !runsOurHook(readFileSync(settings, "utf8"), workspace)) return { problem: foreignWords(workspace) };
    agentFolderFiles(roomPath, workspace);
    return "not made";
  } catch (cause) {
    return { problem: cause instanceof Error ? cause.message : String(cause) };
  }
}

/**
 * Makes the Agent folder when its guard.py is missing, writing only the files
 * that are not there. When the guard is there, it must be for this lessons
 * folder: a guard for another one (or one with no ROOM line) is refused.
 * Nothing is ever written over: a settings.json that does not run the plugin's
 * hook from this folder is refused instead, made or there.
 */
export async function ensureAgentFolder(room: string, workspace: string): Promise<"made" | "there"> {
  const roomPath = resolve(room);
  const guard = join(workspace, GUARD);
  const fail = () => {
    const why = lockdownProblem(workspace);
    if (why !== null) throw new Error(why);
  };
  if (existsSync(guard)) {
    if (!guardsRoom(await readFile(guard, "utf8"), roomPath)) throw new Error(otherRoom(workspace));
    fail();
    return "there";
  }
  // Someone else's Claude settings (a project's, or ~/.claude's) would leave the guard unrun.
  const settings = join(workspace, ".claude", "settings.json");
  if (existsSync(settings) && !runsOurHook(await readFile(settings, "utf8"), workspace)) throw new Error(foreignWords(workspace));
  const files = agentFolderFiles(roomPath, workspace);
  for (const name of AGENT_FILES) {
    const path = join(workspace, name);
    await mkdir(dirname(path), { recursive: true });
    try {
      await writeFile(path, files[name], { flag: "wx" });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    }
  }
  fail();
  return "made";
}
