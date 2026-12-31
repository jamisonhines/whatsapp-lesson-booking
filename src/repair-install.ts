// Installing an exact commit's sender on a Mac and putting the old one back: on the server's Mac from an export, on
// another Mac the build threads' way (one tar, checked on both sides, through a terminal there). Node-only.
// Every command is a fixed template: the only values put in are a repair id, a sha and plain file names, each
// checked first; anything else throws before a command is made.
import { createHash, randomInt } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { gzipSync } from "node:zlib";
import { safeGitEnv, type Runner, type RunOut } from "./repair-gate.ts";
import { REPAIR_ID } from "./repair-rules.ts";

export type InstallDeps = {
  run: Runner; // local commands on the server's Mac
  /** One `/bin/sh -c` command on that Mac. The runner resolves only once the command has ended or was stopped. Exit
   * null means it was stopped or could not be proved ended, and the caller starts no restore on that Mac until it
   * has. It throws when bb gave no answer: the command may still start. */
  terminal: (hostId: string, command: string, o: { id: string; cwd: string; timeoutMs: number }) => Promise<{ exitCode: number | null; output: string }>;
  /** Writes the string `base64` to `path` as text, NOT decoded (bb's files.write: contentEncoding "utf8"); the
   * Mac decodes it itself. Makes the parent folders. */
  writeFile: (hostId: string, path: string, base64: string) => Promise<{ sha256: string }>;
  serverHost: string;
  /** Told the process group of install.py on the server's own Mac before it runs; when this throws it does not run. */
  started: (pid: number) => Promise<void>;
  /** The server's own Mac's home folder. */
  home: string;
  tmp: string;
};
export type Pack = { base64: string; sha256: string; files: string[]; hashes: Record<string, string> };

/** A plain install keeps config.json as it is (install.py), so this number is never written on a set-up Mac. */
export const PLACEHOLDER_ALLOW = "10000000000@s.whatsapp.net";
export const INSTALL_LINE = `/usr/bin/python3 -I -B install.py --allow ${PLACEHOLDER_ALLOW}`;

/** The one install answer that is a person's job: Accessibility has to be turned on again on that Mac. */
export const GRANTS_DROPPED = "the sender app was rebuilt, so macOS dropped its grants";
/** restoreThere found no old tree. The tree is kept before anything on that Mac changes, so this means nothing was
 * changed there, unless `installed` was saved as true for it. */
export const NO_OLD_TREE = "The old sender is not there to put back.";
/** install.py's LABEL (a test keeps them equal). */
const LABEL = "ge.jamisonhines.lessons-sender";
/** install.py's own restart. It restarts only when the code or config changed, so a retry after a failed restart
 * reports the code unchanged while the running sender still holds the old modules. */
const RESTART_THERE = `/bin/launchctl kickstart -k gui/$(id -u)/${LABEL}`;
const CODE_DIR = "Library/Application Support/lessons-sender/code";
const failedStep = (step: string) => `${step} failed on the Mac`;

const LOCAL_MS = 2 * 60_000;
const STEP_MS = 2 * 60_000;
const INSTALL_MS = 10 * 60_000; // the install builds the app with clang

const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const NAMES = /^[A-Za-z0-9_./-]+$/;
const CODE_FOLDERS = /^(sender|board)\//;
const ARCHIVE_ROOT = "sender-app/";

function need(ok: boolean, what: string): void {
  if (!ok) throw new Error(`repair install: ${what}`);
}

/** Plain characters, relative, no empty, "." or ".." part and no part starting "-". */
const plainName = (path: string) => NAMES.test(path) && path.split("/").every((p) => p !== "" && p !== "." && p !== ".." && !p.startsWith("-"));
const needId = (id: string) => need(REPAIR_ID.test(id), "not a repair id");
const needSha = (sha: string) => need(SHA.test(sha), "not a commit");
/** A folder of this Mac, given to a program as an argument, never through a shell. */
const needFolder = (path: string) => need(isAbsolute(path) && !path.split("/").includes(".."), "not a folder");
const needHome = (home: string) => need(home.startsWith("/") && plainName(home.slice(1)), "not a home folder");
const needHost = (hostId: string) => need(hostId !== "" && !hostId.startsWith("-"), "not a Mac");
/** The server's own Mac is installed from an export (installHere), never through a terminal. */
const needOtherHost = (deps: InstallDeps, hostId: string) => {
  needHost(hostId);
  need(hostId !== deps.serverHost, "the server's own Mac");
};
const needN = (n: number) => need(Number.isSafeInteger(n) && n >= 0, "not a terminal number");

/** bb's 32 letters for a terminal id: no l, o, 0 or 1. An id with any other letter is refused (HTTP 400). */
const TERMINAL_LETTERS = "23456789abcdefghijkmnpqrstuvwxyz";
/** "term_" and 10 of those letters, from a hash of the three: bb refuses to run a used id again (F5 g). */
export function terminalId(repairId: string, step: string, n: number): string {
  const hash = createHash("sha256").update(JSON.stringify([repairId, step, n])).digest();
  return `term_${Array.from(hash.subarray(0, 10), (b) => TERMINAL_LETTERS[b & 31]).join("")}`;
}

/** A terminal's output as lines, without colour codes, carriage returns or empty lines. */
const lines = (out: string) =>
  out
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** install.py's report: only the app and the config kept, and nothing failed, is ok. */
export function readInstallReport(out: string): { ok: boolean; why: string | null } {
  const all = lines(out);
  const first = all[0] ?? "";
  if (/^app (installed|replaced),/.test(first)) return { ok: false, why: GRANTS_DROPPED };
  const kept = /^app kept, code [^,]+, config kept, launch agent [^,]+$/.test(first);
  if (kept && !all.some((l) => l.startsWith("FAILED:"))) return { ok: true, why: null };
  return { ok: false, why: failedStep("install") };
}

/** The install's answer, or null: the grants words whatever the exit, else a non-zero exit is a failure too. */
function installWhy(exitCode: number | null, output: string): string | null {
  const report = readInstallReport(output);
  if (report.why === GRANTS_DROPPED) return report.why;
  return exitCode === 0 && report.ok ? null : failedStep("install");
}

const codeUnchanged = (output: string) => /^app kept, code unchanged,/.test(lines(output)[0] ?? "");
/** A clean-up that fails never replaces the answer. */
const discard = (path: string) => rm(path, { recursive: true, force: true }).catch(() => {});

async function mustRun(deps: InstallDeps, cmd: string, args: string[], cwd: string, env?: Record<string, string>): Promise<RunOut> {
  const r = await deps.run(cmd, args, env === undefined ? { cwd, timeoutMs: LOCAL_MS } : { cwd, timeoutMs: LOCAL_MS, env });
  if (r.code !== 0 || r.timedOut) throw new Error(`repair install: ${cmd} did not finish cleanly`);
  return r;
}

/** `fn` with the tar of the commit's sender-app (tests left out) in a fresh folder under tmp, removed after. */
async function withArchive<T>(deps: InstallDeps, from: string, sha: string, fn: (tar: string, dir: string) => Promise<T>): Promise<T> {
  needFolder(from);
  needSha(sha);
  needFolder(deps.tmp);
  await mkdir(deps.tmp, { recursive: true });
  const dir = await mkdtemp(join(deps.tmp, "lessons-export-"));
  try {
    const tar = join(dir, "sender.tar");
    await mustRun(deps, "git", ["-C", from, "archive", "--format=tar", `--output=${tar}`, sha, "--", "sender-app", ":(exclude)sender-app/tests"], dir, safeGitEnv());
    return await fn(tar, dir);
  } finally {
    await discard(dir);
  }
}

const untar = (deps: InstallDeps, tar: string, dest: string) => mustRun(deps, "/usr/bin/tar", ["-x", "-f", tar, "-C", dest], dest);

export async function exportSender(deps: InstallDeps, from: string, sha: string, dest: string): Promise<void> {
  needFolder(dest);
  await withArchive(deps, from, sha, async (tar) => {
    await mkdir(dest, { recursive: true });
    await untar(deps, tar, dest);
  });
}

/** The same archive as one gzipped tar for another Mac, with the hashes its installed code must have. */
export async function packSender(deps: InstallDeps, from: string, sha: string): Promise<Pack> {
  return withArchive(deps, from, sha, async (tar, dir) => {
    const list = await mustRun(deps, "/usr/bin/tar", ["-tf", tar], dir);
    const entries = list.stdout.split("\n").filter((l) => l !== "");
    need(entries.every((e) => plainName(e.replace(/\/$/, ""))), "a file name the other Mac may not be given");
    const files = entries.filter((e) => !e.endsWith("/"));
    const out = join(dir, "files");
    await mkdir(out);
    await untar(deps, tar, out);
    const hashes: Record<string, string> = {};
    for (const file of files) {
      const rel = file.startsWith(ARCHIVE_ROOT) ? file.slice(ARCHIVE_ROOT.length) : "";
      if (!CODE_FOLDERS.test(rel)) continue;
      const path = join(out, file);
      need((await lstat(path)).isFile(), "a link in the sender's code");
      hashes[rel] = createHash("sha256").update(await readFile(path)).digest("hex");
    }
    const gz = gzipSync(await readFile(tar));
    return { base64: gz.toString("base64"), sha256: createHash("sha256").update(gz).digest("hex"), files, hashes };
  });
}

/** The hash of every file in `dir`'s sender/ and board/, `__pycache__` left out. A link, or no such folder, throws. */
async function codeHashes(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
      if (e.name === "__pycache__") continue;
      const file = `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(file);
      else {
        need(e.isFile(), "a link in the sender's code");
        out[file] = createHash("sha256").update(await readFile(join(dir, file))).digest("hex");
      }
    }
  };
  for (const folder of ["sender", "board"]) await walk(folder);
  return out;
}

/** The installed code is the export's: the same files, each with the same contents (I1). */
async function sameHere(home: string, exported: string): Promise<boolean> {
  const [want, got] = [await codeHashes(exported), await codeHashes(join(home, CODE_DIR))];
  const files = Object.keys(want);
  return files.length > 0 && files.length === Object.keys(got).length && files.every((f) => got[f] === want[f]);
}

/** The server's own Mac: an export of the commit, installed from there, never from a working copy. */
export async function installHere(deps: InstallDeps, a: { from: string; sha: string; id: string }): Promise<string | null> {
  needId(a.id);
  needSha(a.sha);
  needFolder(a.from);
  needFolder(deps.tmp);
  const dest = join(deps.tmp, `lessons-repair-${a.id}`);
  try {
    try {
      await rm(dest, { recursive: true, force: true }); // a file left from before would be installed too
      await exportSender(deps, a.from, a.sha, dest);
    } catch {
      return failedStep("export");
    }
    const [cmd, ...args] = INSTALL_LINE.split(" ");
    let restart: boolean;
    try {
      const r = await deps.run(cmd, args, { cwd: join(dest, "sender-app"), timeoutMs: INSTALL_MS, before: deps.started });
      const output = `${r.stdout}\n${r.stderr}`;
      const why = installWhy(r.timedOut ? null : r.code, output);
      if (why !== null) return why;
      restart = codeUnchanged(output);
    } catch {
      return failedStep("install");
    }
    if (restart) {
      try {
        await mustRun(deps, "/bin/launchctl", ["kickstart", "-k", `gui/${process.getuid!()}/${LABEL}`], dest);
      } catch {
        return failedStep("restart");
      }
    }
    return (await sameHere(deps.home, join(dest, "sender-app")).catch(() => false)) ? null : failedStep("hashes");
  } finally {
    await discard(dest);
  }
}

export async function restoreHere(deps: InstallDeps, a: { repo: string; sha: string; id: string }): Promise<string | null> {
  return installHere(deps, { from: a.repo, sha: a.sha, id: a.id });
}

/** One command in the other Mac's home; a terminal that does not answer is exit null. */
async function onMac(deps: InstallDeps, hostId: string, command: string, o: { id: string; cwd: string; timeoutMs: number }) {
  try {
    return await deps.terminal(hostId, command, o);
  } catch {
    return { exitCode: null, output: "" };
  }
}

/** The install in the other Mac's tree, then the restart it left out: null, or what failed. */
async function installStep(step: (name: string, command: string, timeoutMs?: number) => ReturnType<typeof onMac>): Promise<string | null> {
  const install = await step("install", `cd lessons-sender-src && ${INSTALL_LINE}`, INSTALL_MS);
  const why = installWhy(install.exitCode, install.output);
  if (why !== null || !codeUnchanged(install.output)) return why;
  return (await step("restart", RESTART_THERE)).exitCode === 0 ? null : failedStep("restart");
}

/** The installed code folder holds exactly `hashes`' files, each with its hash: no extra, none missing. */
function sameCode(output: string, hashes: Record<string, string>): boolean {
  const got = lines(output);
  const want = new Set(Object.entries(hashes).map(([file, hash]) => `${hash}  ${file}`));
  return got.length === want.size && new Set(got).size === got.length && got.every((l) => want.has(l));
}

export async function installThere(deps: InstallDeps, a: { hostId: string; id: string; home: string; pack: Pack; n: number }): Promise<string | null> {
  needId(a.id);
  needOtherHost(deps, a.hostId);
  needHome(a.home);
  needN(a.n);
  const code = Object.keys(a.pack.hashes);
  need(code.length > 0 && code.every((f) => plainName(f) && CODE_FOLDERS.test(f)), "not the sender's code files");
  need(SHA256.test(a.pack.sha256), "not a hash");

  const step = (name: string, command: string, timeoutMs = STEP_MS) => onMac(deps, a.hostId, command, { id: terminalId(a.id, name, a.n), cwd: a.home, timeoutMs });
  const tgz = `.lessons-repair/${a.id}.tgz`;
  const unpacked = `.lessons-repair/${a.id}-${a.n}`;
  const prev = `lessons-sender-src.prev-repair-${a.id}`;

  try {
    await deps.writeFile(a.hostId, `${a.home}/${tgz}.b64`, a.pack.base64);
  } catch {
    return failedStep("write");
  }
  const verify = await step("verify", `base64 -D -i ${tgz}.b64 -o ${tgz} && shasum -a 256 ${tgz}`);
  if (verify.exitCode !== 0 || !(lines(verify.output)[0] ?? "").startsWith(a.pack.sha256)) return failedStep("verify");
  // The old tree is kept once, and has its name only when the copy is whole.
  if ((await step("keep", `test -d ${prev} || { rsync -a --delete lessons-sender-src/ ${prev}.part/ && mv ${prev}.part ${prev}; }`)).exitCode !== 0) return failedStep("keep");
  // Unpacked aside and mirrored, so a file the commit no longer has goes too.
  const extract = `mkdir ${unpacked} && tar -xzf ${tgz} -C ${unpacked} --strip-components 1 && rsync -a -c --delete ${unpacked}/ lessons-sender-src/`;
  if ((await step("extract", extract)).exitCode !== 0) return failedStep("extract");
  const why = await installStep(step);
  if (why !== null) return why;
  const hashes = await step("hashes", `cd "${CODE_DIR}" && find sender board -name __pycache__ -prune -o ! -type d -print0 | xargs -0 shasum -a 256`);
  if (hashes.exitCode !== 0 || !sameCode(hashes.output, a.pack.hashes)) return failedStep("hashes");
  return null;
}

export async function restoreThere(deps: InstallDeps, a: { hostId: string; id: string; home: string; n: number }): Promise<string | null> {
  needId(a.id);
  needOtherHost(deps, a.hostId);
  needHome(a.home);
  needN(a.n);
  // "put-back-": never an id an install with the same number used.
  const step = (name: string, command: string, timeoutMs = STEP_MS) => onMac(deps, a.hostId, command, { id: terminalId(a.id, `put-back-${name}`, a.n), cwd: a.home, timeoutMs });
  const prev = `lessons-sender-src.prev-repair-${a.id}`;

  const there = await step("check", `test -d ${prev}`);
  if (there.exitCode === 1) return NO_OLD_TREE;
  if (there.exitCode !== 0) return failedStep("check");
  if ((await step("restore", `rsync -a -c --delete ${prev}/ lessons-sender-src/`)).exitCode !== 0) return failedStep("restore");
  const why = await installStep(step);
  if (why !== null) return why;
  const compare = ["sender", "board"].map((f) => `diff -r -x __pycache__ ${prev}/${f} "${CODE_DIR}/${f}"`).join(" && ");
  return (await step("hashes", compare)).exitCode === 0 ? null : failedStep("hashes");
}

/** What this repair's installs left on the other Mac, gone: the kept old tree, a copy of it cut short, its packs. Only
 * when no restore needs that tree any more. */
export async function cleanThere(deps: InstallDeps, a: { hostId: string; id: string; home: string; n: number }): Promise<string | null> {
  needId(a.id);
  needOtherHost(deps, a.hostId);
  needHome(a.home);
  needN(a.n);
  const prev = `lessons-sender-src.prev-repair-${a.id}`;
  const r = await onMac(deps, a.hostId, `rm -rf ${prev} ${prev}.part .lessons-repair/${a.id}*`, { id: terminalId(a.id, "clean", a.n), cwd: a.home, timeoutMs: STEP_MS });
  return r.exitCode === 0 ? null : failedStep("clean");
}

/** The other Mac's home folder. There is no saved number here, so the terminal id takes a random one. */
export async function homeThere(deps: InstallDeps, hostId: string, id: string): Promise<string> {
  needId(id);
  needHost(hostId);
  const r = await onMac(deps, hostId, 'printf %s "$HOME"', { id: terminalId(id, "home", randomInt(2 ** 47)), cwd: "/", timeoutMs: STEP_MS });
  const home = lines(r.output)[0] ?? "";
  if (r.exitCode !== 0 || !home.startsWith("/") || !plainName(home.slice(1))) throw new Error(failedStep("home"));
  return home;
}
