import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import type { Runner, RunOut } from "../src/repair-gate.ts";
import { cleanThere, exportSender, homeThere, INSTALL_LINE, installHere, installThere, NO_OLD_TREE, packSender, readInstallReport, restoreHere, restoreThere, terminalId, type InstallDeps } from "../src/repair-install.ts";

const ROOT = mkdtempSync(join(tmpdir(), "lessons-repair-install-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const ID = "rabcdefghijkl";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const HOME = "/home/air";
const CODE = "Library/Application Support/lessons-sender/code";
const GOOD = "app kept, code updated, config kept, launch agent unchanged";
const GRANTS = "the sender app was rebuilt, so macOS dropped its grants";
const sha256 = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const ok = (stdout = ""): RunOut => ({ code: 0, stdout, stderr: "", timedOut: false });

const ARCHIVE: Record<string, string> = {
  "sender-app/install.py": "install",
  "sender-app/launcher/run_sender.py": "launcher",
  "sender-app/sender/sender.py": "sender",
  "sender-app/board/reader.py": "reader",
};
const HASHES = { "sender/sender.py": sha256("sender"), "board/reader.py": sha256("reader") };

/** A runner that plays git archive and tar over ARCHIVE, and answers the install with `report`. */
function fakeRun(calls: { cmd: string; args: string[]; cwd: string; env?: Record<string, string> }[], report = GOOD, home = ROOT): Runner {
  return async (cmd, args, o) => {
    calls.push({ cmd, args, cwd: o.cwd, env: o.env });
    if (cmd === "git") {
      const out = args.find((a) => a.startsWith("--output="));
      writeFileSync(out!.slice("--output=".length), "TAR");
      return ok();
    }
    if (cmd === "/usr/bin/tar" && args[0] === "-tf") return ok(["sender-app/", "sender-app/sender/", ...Object.keys(ARCHIVE)].join("\n") + "\n");
    if (cmd === "/usr/bin/tar") {
      const dest = args[args.indexOf("-C") + 1];
      for (const [path, text] of Object.entries(ARCHIVE)) {
        mkdirSync(join(dest, path, ".."), { recursive: true });
        writeFileSync(join(dest, path), text);
      }
      return ok();
    }
    if (cmd === "/usr/bin/python3") {
      await o.before?.(4242);
      // What install.py does with the code: the export's two folders, whole.
      for (const f of ["sender", "board"]) {
        rmSync(join(home, CODE, f), { recursive: true, force: true });
        if (existsSync(join(o.cwd, f))) cpSync(join(o.cwd, f), join(home, CODE, f), { recursive: true });
      }
      return ok(`${report}\n`);
    }
    if (cmd === "/bin/launchctl") return ok();
    throw new Error(`unexpected ${cmd}`);
  };
}

type Term = { hostId: string; command: string; id: string; cwd: string };
type Answer = { exitCode: number | null; output: string };
const PACK = { base64: Buffer.from("GZ").toString("base64"), sha256: sha256("GZ"), files: Object.keys(ARCHIVE), hashes: HASHES };
const HASH_OUT = Object.entries(HASHES).map(([f, h]) => `${h}  ${f}`).join("\r\n") + "\r\n";

function harness(over: (command: string) => Answer | undefined = () => undefined, report = GOOD) {
  const runs: { cmd: string; args: string[]; cwd: string; env?: Record<string, string> }[] = [];
  const terms: Term[] = [];
  const writes: { hostId: string; path: string; content: string }[] = [];
  const tmp = mkdtempSync(join(ROOT, "tmp-"));
  const home = mkdtempSync(join(ROOT, "home-"));
  const started: number[] = [];
  const deps: InstallDeps = {
    run: fakeRun(runs, report, home),
    started: async (pid) => void started.push(pid),
    home,
    terminal: async (hostId, command, o) => {
      terms.push({ hostId, command, id: o.id, cwd: o.cwd });
      const a = over(command);
      if (a) return a;
      if (command.startsWith("base64 ")) return { exitCode: 0, output: `${PACK.sha256}  .lessons-repair/${ID}.tgz\r\n` };
      if (command.includes("install.py")) return { exitCode: 0, output: `${report}\r\n` };
      if (command.startsWith('cd "Library')) return { exitCode: 0, output: HASH_OUT };
      return { exitCode: 0, output: "" };
    },
    writeFile: async (hostId, path, content) => {
      writes.push({ hostId, path, content });
      return { sha256: sha256(content) };
    },
    serverHost: "host_pro",
    tmp,
  };
  return { deps, runs, terms, writes, tmp, home, started };
}

const VERIFY = `base64 -D -i .lessons-repair/${ID}.tgz.b64 -o .lessons-repair/${ID}.tgz && shasum -a 256 .lessons-repair/${ID}.tgz`;
const KEEP = `test -d lessons-sender-src.prev-repair-${ID} || { rsync -a --delete lessons-sender-src/ lessons-sender-src.prev-repair-${ID}.part/ && mv lessons-sender-src.prev-repair-${ID}.part lessons-sender-src.prev-repair-${ID}; }`;
const UNPACK = `.lessons-repair/${ID}-4`;
const EXTRACT = `mkdir ${UNPACK} && tar -xzf .lessons-repair/${ID}.tgz -C ${UNPACK} --strip-components 1 && rsync -a -c --delete ${UNPACK}/ lessons-sender-src/`;
const INSTALL = `cd lessons-sender-src && ${INSTALL_LINE}`;
const CHECK = `cd "Library/Application Support/lessons-sender/code" && find sender board -name __pycache__ -prune -o ! -type d -print0 | xargs -0 shasum -a 256`;
const RESTART = "/bin/launchctl kickstart -k gui/$(id -u)/ge.jamisonhines.lessons-sender";
const UNCHANGED = "app kept, code unchanged, config kept, launch agent unchanged";
const there = { hostId: "host_air", id: ID, home: HOME, pack: PACK, n: 4 };

/** bb's own rule for a terminal id: no l, o, 0 or 1. It refuses any other with HTTP 400, and the step never runs. */
const BB_TERMINAL = /^term_[23456789abcdefghijkmnpqrstuvwxyz]{10}$/;

describe("terminalId", () => {
  it("every id is one bb takes", () => {
    for (const step of ["verify", "put-back-check", "reload"]) for (let n = 0; n < 200; n++) expect(terminalId(ID, step, n)).toMatch(BB_TERMINAL);
  });
  it("terminalId is stable and the right shape", () => {
    const a = terminalId(ID, "verify", 3);
    expect(a).toMatch(BB_TERMINAL);
    expect(terminalId(ID, "verify", 3)).toBe(a);
    expect(terminalId(ID, "keep", 3)).not.toBe(a);
    expect(terminalId(ID, "verify", 4)).not.toBe(a);
  });
});

describe("readInstallReport", () => {
  it("a kept app and config is ok", () => {
    expect(readInstallReport(`${GOOD}\nlaunchctl kickstart -k gui/501/x\n`)).toEqual({ ok: true, why: null });
    expect(readInstallReport("app kept, code unchanged, config kept, launch agent changed\r\n").ok).toBe(true);
  });
  it("a rebuilt app gives the grants words", () => {
    for (const app of ["replaced", "installed"]) expect(readInstallReport(`app ${app}, code updated, config kept, launch agent unchanged\n`)).toEqual({ ok: false, why: GRANTS });
  });
  it("a FAILED line, another config word, a refusal or nothing is not ok", () => {
    const failed = { ok: false, why: "install failed on the Mac" };
    expect(readInstallReport(`${GOOD}\nlaunchctl bootstrap\nFAILED: launchctl bootstrap\n`)).toEqual(failed);
    expect(readInstallReport("app kept, code updated, config written, launch agent unchanged")).toEqual(failed);
    expect(readInstallReport("refused: give at least one --allow <jid> (the test chat)")).toEqual(failed);
    expect(readInstallReport("")).toEqual(failed);
    expect(readInstallReport(`noise\n${GOOD}`)).toEqual(failed);
  });
});

describe("installThere", () => {
  it("installThere runs its steps in order and checks the tar and the code", async () => {
    const h = harness();
    expect(await installThere(h.deps, there)).toBeNull();
    expect(h.writes).toEqual([{ hostId: "host_air", path: `${HOME}/.lessons-repair/${ID}.tgz.b64`, content: PACK.base64 }]);
    expect(h.terms.map((t) => t.command)).toEqual([VERIFY, KEEP, EXTRACT, INSTALL, CHECK]);
    expect(h.terms.every((t) => t.hostId === "host_air" && t.cwd === HOME)).toBe(true);
    expect(h.terms.map((t) => t.id)).toEqual(["verify", "keep", "extract", "install", "hashes"].map((s) => terminalId(ID, s, 4)));
    expect(h.runs).toEqual([]);
  });

  it("a sha mismatch stops before cp", async () => {
    const h = harness((c) => (c === VERIFY ? { exitCode: 0, output: `${"0".repeat(64)}  x\n` } : undefined));
    expect(await installThere(h.deps, there)).toBe("verify failed on the Mac");
    expect(h.terms.map((t) => t.command)).toEqual([VERIFY]);
  });

  it("a code hash mismatch gives hashes failed on the Mac", async () => {
    const h = harness((c) => (c === CHECK ? { exitCode: 0, output: `${HASHES["sender/sender.py"]}  sender/sender.py\n${"0".repeat(64)}  board/reader.py\n` } : undefined));
    expect(await installThere(h.deps, there)).toBe("hashes failed on the Mac");
  });

  it("any step failing stops there", async () => {
    for (const [command, step, ran] of [[KEEP, "keep", 2], [EXTRACT, "extract", 3], [INSTALL, "install", 4], [CHECK, "hashes", 5]] as const) {
      for (const exitCode of [1, null]) {
        const h = harness((c) => (c === command ? { exitCode, output: c === INSTALL ? GOOD : HASH_OUT } : undefined));
        expect(await installThere(h.deps, there)).toBe(`${step} failed on the Mac`);
        expect(h.terms).toHaveLength(ran);
      }
    }
  });

  it("a runner that throws is that step failing", async () => {
    const h = harness();
    h.deps.writeFile = async () => {
      throw new Error("offline");
    };
    expect(await installThere(h.deps, there)).toBe("write failed on the Mac");
    expect(h.terms).toEqual([]);
    const t = harness();
    t.deps.terminal = async () => {
      throw new Error("offline");
    };
    expect(await installThere(t.deps, there)).toBe("verify failed on the Mac");
  });

  it("a rebuilt app gives the grants words", async () => {
    const h = harness(undefined, "app replaced, code updated, config kept, launch agent unchanged");
    expect(await installThere(h.deps, there)).toBe(GRANTS);
  });

  it("the old tree is kept once", async () => {
    const h = harness();
    await installThere(h.deps, there);
    const keep = h.terms.map((t) => t.command).filter((c) => c.includes(".prev-repair-"));
    expect(keep).toEqual([KEEP]);
    expect(h.terms.some((t) => /(^|\s)(rm|cp)(\s|$)/.test(t.command))).toBe(false);
  });

  it("an extra or a missing installed file fails like a wrong hash", async () => {
    for (const output of [`${HASH_OUT}${sha256("x")}  sender/left_over.py\n`, `${HASHES["sender/sender.py"]}  sender/sender.py\n`, `${HASH_OUT}shasum: trouble\n`, ""]) {
      const h = harness((c) => (c === CHECK ? { exitCode: 0, output } : undefined));
      expect(await installThere(h.deps, there)).toBe("hashes failed on the Mac");
    }
  });

  it("code the report calls unchanged is restarted before it is checked", async () => {
    const h = harness(undefined, UNCHANGED);
    expect(await installThere(h.deps, there)).toBeNull();
    expect(h.terms.map((t) => t.command)).toEqual([VERIFY, KEEP, EXTRACT, INSTALL, RESTART, CHECK]);
    expect(h.terms[4].id).toBe(terminalId(ID, "restart", 4));
    const f = harness((c) => (c === RESTART ? { exitCode: 1, output: "" } : undefined), UNCHANGED);
    expect(await installThere(f.deps, there)).toBe("restart failed on the Mac");
    expect(f.terms).toHaveLength(5);
  });

  it("the restart uses install.py's own label", () => {
    const label = /^LABEL = "([^"]+)"$/m.exec(readFileSync(join(import.meta.dirname, "..", "sender-app", "install.py"), "utf8"))![1];
    expect(RESTART.endsWith(`/${label}`)).toBe(true);
  });
});

describe("restoreThere", () => {
  const PREV = `lessons-sender-src.prev-repair-${ID}`;
  const a = { hostId: "host_air", id: ID, home: HOME, n: 9 };

  it("restoreThere puts the old tree back and installs it", async () => {
    const h = harness();
    expect(await restoreThere(h.deps, a)).toBeNull();
    const compare = ["sender", "board"].map((f) => `diff -r -x __pycache__ ${PREV}/${f} "Library/Application Support/lessons-sender/code/${f}"`).join(" && ");
    expect(h.terms.map((t) => t.command)).toEqual([`test -d ${PREV}`, `rsync -a -c --delete ${PREV}/ lessons-sender-src/`, INSTALL, compare]);
    expect(h.terms.every((t) => t.cwd === HOME)).toBe(true);
    const ids = h.terms.map((t) => t.id);
    expect(new Set(ids).size).toBe(4);
    const trial = harness();
    await installThere(trial.deps, { ...there, n: 9 });
    expect(trial.terms.some((t) => ids.includes(t.id))).toBe(false);
  });

  it("no old tree: the words", async () => {
    const h = harness((c) => (c.startsWith("test -d") ? { exitCode: 1, output: "" } : undefined));
    expect(NO_OLD_TREE).toBe("The old sender is not there to put back.");
    expect(await restoreThere(h.deps, a)).toBe(NO_OLD_TREE);
    expect(h.terms).toHaveLength(1);
  });

  it("a Mac that does not answer is not called a missing tree", async () => {
    const h = harness((c) => (c.startsWith("test -d") ? { exitCode: null, output: "" } : undefined));
    expect(await restoreThere(h.deps, a)).toBe("check failed on the Mac");
  });

  it("a failed copy stops before the install; a failed install says so", async () => {
    const h = harness((c) => (c.startsWith("rsync") ? { exitCode: 23, output: "" } : undefined));
    expect(await restoreThere(h.deps, a)).toBe("restore failed on the Mac");
    expect(h.terms).toHaveLength(2);
    const i = harness((c) => (c === INSTALL ? { exitCode: 2, output: "refused: x" } : undefined));
    expect(await restoreThere(i.deps, a)).toBe("install failed on the Mac");
  });

  it("installed code that differs from the old tree is a failed restore", async () => {
    const h = harness((c) => (c.startsWith("diff ") ? { exitCode: 1, output: "Only in x: y.py" } : undefined));
    expect(await restoreThere(h.deps, a)).toBe("hashes failed on the Mac");
  });

  it("a retried restore restarts a sender whose code is already back", async () => {
    const h = harness(undefined, UNCHANGED);
    expect(await restoreThere(h.deps, a)).toBeNull();
    expect(h.terms.map((t) => t.command).slice(2, 4)).toEqual([INSTALL, RESTART]);
    expect(h.terms[3].id).toBe(terminalId(ID, "put-back-restart", 9));
    const f = harness((c) => (c === RESTART ? { exitCode: null, output: "" } : undefined), UNCHANGED);
    expect(await restoreThere(f.deps, a)).toBe("restart failed on the Mac");
  });
});

describe("installHere and restoreHere", () => {
  it("installHere installs from an export of the exact commit, never from the working copy", async () => {
    const h = harness();
    expect(await installHere(h.deps, { from: "/repo/worktree", sha: SHA, id: ID })).toBeNull();
    const [archive, tar, install] = h.runs;
    expect(archive.cmd).toBe("git");
    expect(archive.args.filter((x) => !x.startsWith("--output="))).toEqual(["-C", "/repo/worktree", "archive", "--format=tar", SHA, "--", "sender-app", ":(exclude)sender-app/tests"]);
    expect(archive.env).toMatchObject({ GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_KEY_1: "core.hooksPath" });
    expect(tar.args[tar.args.indexOf("-C") + 1]).toBe(join(h.tmp, `lessons-repair-${ID}`));
    expect(`${install.cmd} ${install.args.join(" ")}`).toBe(INSTALL_LINE);
    expect(install.args).not.toContain("--spare");
    expect(install.cwd).toBe(join(h.tmp, `lessons-repair-${ID}`, "sender-app"));
    expect(h.terms).toEqual([]);
    expect(readdirSync(h.tmp)).toEqual([]);
  });

  it("ends by comparing the installed code with the export: contents and file set, __pycache__ aside (I1)", async () => {
    const after = async (change: (code: string) => void, report = GOOD) => {
      const h = harness(undefined, report);
      const inner = h.deps.run;
      h.deps.run = async (cmd, args, o) => {
        const r = await inner(cmd, args, o);
        if (cmd === "/usr/bin/python3") change(join(h.home, CODE));
        return r;
      };
      return [await installHere(h.deps, { from: "/repo", sha: SHA, id: ID }), await restoreHere(h.deps, { repo: "/repo", sha: SHA, id: ID })];
    };
    const bad = ["hashes failed on the Mac", "hashes failed on the Mac"];
    expect(await after((c) => writeFileSync(join(c, "sender/sender.py"), "another"))).toEqual(bad);
    expect(await after((c) => writeFileSync(join(c, "sender/left_over.py"), "x"))).toEqual(bad);
    expect(await after((c) => rmSync(join(c, "board/reader.py")))).toEqual(bad);
    expect(await after((c) => rmSync(join(c, "board"), { recursive: true }))).toEqual(bad);
    expect(await after((c) => writeFileSync(join(c, "sender/sender.py"), "another"), UNCHANGED)).toEqual(bad);
    expect(
      await after((c) => {
        mkdirSync(join(c, "sender/__pycache__"), { recursive: true });
        writeFileSync(join(c, "sender/__pycache__/sender.pyc"), "x");
      }),
    ).toEqual([null, null]);
  });

  it("the install's process group is told before it runs; without that it does not run (I1)", async () => {
    const h = harness();
    expect(await installHere(h.deps, { from: "/repo", sha: SHA, id: ID })).toBeNull();
    expect(h.started).toEqual([4242]);
    h.deps.started = async () => {
      throw new Error("not written");
    };
    expect(await installHere(h.deps, { from: "/repo", sha: SHA, id: ID })).toBe("install failed on the Mac");
  });

  it("an export left behind is not reused", async () => {
    const h = harness();
    const stale = join(h.tmp, `lessons-repair-${ID}`, "sender-app", "sender", "stale.py");
    mkdirSync(join(stale, ".."), { recursive: true });
    writeFileSync(stale, "old");
    const inner = h.deps.run;
    let seen = true;
    h.deps.run = async (cmd, args, o) => {
      if (cmd === "/usr/bin/python3") seen = existsSync(stale);
      return inner(cmd, args, o);
    };
    await installHere(h.deps, { from: "/repo", sha: SHA, id: ID });
    expect(seen).toBe(false);
  });

  it("restoreHere installs main's commit from the repo", async () => {
    const h = harness();
    expect(await restoreHere(h.deps, { repo: "/repo", sha: SHA, id: ID })).toBeNull();
    expect(h.runs[0].args.slice(0, 2)).toEqual(["-C", "/repo"]);
    expect(h.runs[0].args).toContain(SHA);
  });

  it("restarts the server Mac's sender when the report calls the code unchanged", async () => {
    const h = harness(undefined, UNCHANGED);
    expect(await installHere(h.deps, { from: "/repo", sha: SHA, id: ID })).toBeNull();
    const last = h.runs[h.runs.length - 1];
    expect([last.cmd, last.args]).toEqual(["/bin/launchctl", ["kickstart", "-k", `gui/${process.getuid!()}/ge.jamisonhines.lessons-sender`]]);
    const u = harness();
    await installHere(u.deps, { from: "/repo", sha: SHA, id: ID });
    expect(u.runs.some((r) => r.cmd === "/bin/launchctl")).toBe(false);
    const f = harness(undefined, UNCHANGED);
    const inner = f.deps.run;
    f.deps.run = async (cmd, args, o) => (cmd === "/bin/launchctl" ? { code: 1, stdout: "", stderr: "", timedOut: false } : inner(cmd, args, o));
    expect(await installHere(f.deps, { from: "/repo", sha: SHA, id: ID })).toBe("restart failed on the Mac");
  });

  it("a clean-up that fails does not replace the answer", async () => {
    const h = harness();
    const inner = h.deps.run;
    const locked = join(h.tmp, `lessons-repair-${ID}`, "locked");
    h.deps.run = async (cmd, args, o) => {
      if (cmd === "/usr/bin/python3") {
        mkdirSync(locked);
        writeFileSync(join(locked, "f"), "x");
        chmodSync(locked, 0o500); // the folder's file can't be removed
      }
      return inner(cmd, args, o);
    };
    try {
      expect(await installHere(h.deps, { from: "/repo", sha: SHA, id: ID })).toBeNull();
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it("says what failed", async () => {
    const h = harness(undefined, "app installed, code installed, config written, launch agent written");
    expect(await installHere(h.deps, { from: "/repo", sha: SHA, id: ID })).toBe(GRANTS);
    const e = harness();
    e.deps.run = async () => ({ code: 128, stdout: "", stderr: "bad object", timedOut: false });
    expect(await installHere(e.deps, { from: "/repo", sha: SHA, id: ID })).toBe("export failed on the Mac");
    const x = harness();
    const inner = x.deps.run;
    x.deps.run = async (cmd, args, o) => (cmd === "/usr/bin/python3" ? { code: 2, stdout: GOOD, stderr: "", timedOut: false } : inner(cmd, args, o));
    expect(await installHere(x.deps, { from: "/repo", sha: SHA, id: ID })).toBe("install failed on the Mac");
  });
});

describe("homeThere", () => {
  it("asks the Mac for its home, with a new terminal id each time", async () => {
    const h = harness(() => ({ exitCode: 0, output: `${HOME}\r\n` }));
    expect(await homeThere(h.deps, "host_air", ID)).toBe(HOME);
    await homeThere(h.deps, "host_air", ID);
    expect(h.terms[0]).toMatchObject({ hostId: "host_air", command: 'printf %s "$HOME"', cwd: "/" });
    expect(h.terms[0].id).toMatch(BB_TERMINAL);
    expect(h.terms[1].id).not.toBe(h.terms[0].id);
  });

  it("throws on an answer that is not a home", async () => {
    for (const answer of [{ exitCode: 1, output: HOME }, { exitCode: 0, output: "" }, { exitCode: 0, output: "/home/a b" }, { exitCode: 0, output: "/home/../etc" }]) {
      await expect(homeThere(harness(() => answer).deps, "host_air", ID)).rejects.toThrow("home failed on the Mac");
    }
  });
});

describe("refusals", () => {
  it("a bad repair id or sha throws before any command", async () => {
    const h = harness();
    for (const id of ["r1", "../x", "-rf", `${ID};id`, `${ID}\n`]) {
      await expect(installHere(h.deps, { from: "/repo", sha: SHA, id })).rejects.toThrow();
      await expect(installThere(h.deps, { ...there, id })).rejects.toThrow();
      await expect(restoreThere(h.deps, { hostId: "host_air", id, home: HOME, n: 1 })).rejects.toThrow();
      await expect(homeThere(h.deps, "host_air", id)).rejects.toThrow();
    }
    for (const sha of ["main", "-x", SHA.slice(1), SHA.toUpperCase(), `${SHA}..HEAD`]) {
      await expect(installHere(h.deps, { from: "/repo", sha, id: ID })).rejects.toThrow();
      await expect(restoreHere(h.deps, { repo: "/repo", sha, id: ID })).rejects.toThrow();
      await expect(packSender(h.deps, "/repo", sha)).rejects.toThrow();
      await expect(exportSender(h.deps, "/repo", sha, join(h.tmp, "d"))).rejects.toThrow();
    }
    for (const from of ["-x", "repo", "/a/../b"]) await expect(packSender(h.deps, from, SHA)).rejects.toThrow();
    expect([h.runs, h.terms, h.writes]).toEqual([[], [], []]);
  });

  it("a bad home, host, number, file name or hash throws before any command", async () => {
    const h = harness();
    for (const home of ["home/air", "/home/../x", "/home/a b", "/home/-x", "/home/$(id)"]) await expect(installThere(h.deps, { ...there, home })).rejects.toThrow();
    await expect(installThere(h.deps, { ...there, hostId: "-x" })).rejects.toThrow();
    await expect(installThere(h.deps, { ...there, n: 1.5 })).rejects.toThrow();
    for (const file of ["sender/a b.py", "sender/$(id).py", "sender/../../x", "sender/-rf", "-x", "/sender/x.py", "other/x.py", "sender/x.py\nid"]) {
      await expect(installThere(h.deps, { ...there, pack: { ...PACK, hashes: { [file]: sha256("x") } } })).rejects.toThrow();
    }
    await expect(installThere(h.deps, { ...there, pack: { ...PACK, hashes: {} } })).rejects.toThrow();
    await expect(installThere(h.deps, { ...there, pack: { ...PACK, sha256: "x" } })).rejects.toThrow();
    expect([h.runs, h.terms, h.writes]).toEqual([[], [], []]);
  });

  it("the server's own Mac is never installed or restored through a terminal", async () => {
    const h = harness();
    await expect(installThere(h.deps, { ...there, hostId: "host_pro" })).rejects.toThrow();
    await expect(restoreThere(h.deps, { hostId: "host_pro", id: ID, home: HOME, n: 1 })).rejects.toThrow();
    expect([h.runs, h.terms, h.writes]).toEqual([[], [], []]);
  });

  it("an archive with an odd name is refused", async () => {
    for (const name of ["sender-app/sender/a b.py", "sender-app/sender/-x.py", "sender-app/../x"]) {
      const h = harness();
      const inner = h.deps.run;
      h.deps.run = async (cmd, args, o) => (args[0] === "-tf" ? ok(`${name}\n`) : inner(cmd, args, o));
      await expect(packSender(h.deps, "/repo", SHA)).rejects.toThrow();
    }
  });
});

describe("packSender over a real commit", () => {
  // Only git and tar run here, both inside ROOT.
  const real: Runner = async (cmd, args, o) => {
    if (cmd !== "git" && cmd !== "/usr/bin/tar") throw new Error(`not run in a test: ${cmd}`);
    const r = spawnSync(cmd, args, { cwd: o.cwd, env: o.env ?? process.env, encoding: "utf8", timeout: o.timeoutMs });
    return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: false };
  };

  it("lists and hashes what tar -xzf --strip-components 1 puts down, from the commit only", async () => {
    const repo = join(ROOT, "repo");
    const files: Record<string, string> = { ...ARCHIVE, "sender-app/tests/test_x.py": "test", "other.txt": "no" };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(repo, path, ".."), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "one");
    const sha = git("rev-parse", "HEAD").trim();
    writeFileSync(join(repo, "sender-app/sender/sender.py"), "working copy");

    const deps: InstallDeps = { ...harness().deps, run: real, tmp: mkdtempSync(join(ROOT, "tmp-")) };
    const pack = await packSender(deps, repo, sha);
    const gz = Buffer.from(pack.base64, "base64");
    expect(pack.sha256).toBe(sha256(gz));
    expect(gunzipSync(gz).length).toBeGreaterThan(0);
    expect([...pack.files].sort()).toEqual(Object.keys(ARCHIVE).sort());
    expect(pack.hashes).toEqual(HASHES);

    const out = mkdtempSync(join(ROOT, "there-"));
    writeFileSync(join(out, "x.tgz"), gz);
    mkdirSync(join(out, "src"));
    execFileSync("/usr/bin/tar", ["-xzf", join(out, "x.tgz"), "-C", join(out, "src"), "--strip-components", "1"]);
    for (const [path, hash] of Object.entries(pack.hashes)) expect(sha256(readFileSync(join(out, "src", path)))).toBe(hash);
    expect(existsSync(join(out, "src", "tests"))).toBe(false);
    expect(existsSync(join(out, "src", "install.py"))).toBe(true);

    const dest = join(ROOT, "export");
    await exportSender(deps, repo, sha, dest);
    expect(readFileSync(join(dest, "sender-app/sender/sender.py"), "utf8")).toBe("sender");
    expect(readdirSync(deps.tmp)).toEqual([]);
  });
});

describe("the other Mac's commands over fake trees", () => {
  // The pinned commands run for real in a temp home. The install and the restart never run: a fake stands in for
  // the install (install.py builds a fresh code folder from sender/ and board/).
  const RUNS = /^(rm -rf lessons-sender-src\.prev-repair-r|base64 -D |test -d |mkdir \.lessons-repair\/|rsync -a |cd "Library|diff -r )/;
  const CODE = "Library/Application Support/lessons-sender/code";
  const put = (root: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    }
  };
  const tree = (root: string) =>
    Object.fromEntries(
      (readdirSync(root, { recursive: true, withFileTypes: true }))
        .filter((e) => !e.isDirectory())
        .map((e) => join(e.parentPath, e.name))
        .sort()
        .map((p) => [p.slice(root.length + 1), readFileSync(p, "utf8")]),
    );
  const install = (home: string) => {
    rmSync(join(home, CODE), { recursive: true, force: true });
    mkdirSync(join(home, CODE), { recursive: true });
    for (const folder of ["sender", "board"]) cpSync(join(home, "lessons-sender-src", folder), join(home, CODE, folder), { recursive: true });
  };
  const OLD = { "install.py": "install", "sender/sender.py": "old sender", "sender/gone.py": "deleted by the repair", "board/reader.py": "reader" };

  async function fakeMac(after: (home: string) => void = () => {}) {
    const home = mkdtempSync(join(ROOT, "home-"));
    put(join(home, "lessons-sender-src"), OLD);
    install(home);
    const tar = mkdtempSync(join(ROOT, "pack-"));
    put(tar, ARCHIVE);
    execFileSync("/usr/bin/tar", ["-czf", join(tar, "p.tgz"), "-C", tar, "sender-app"]);
    const gz = readFileSync(join(tar, "p.tgz"));
    const pack = { ...PACK, base64: gz.toString("base64"), sha256: sha256(gz) };
    const deps: InstallDeps = {
      ...harness().deps,
      terminal: async (_hostId, command) => {
        if (command === INSTALL) {
          install(home);
          after(home);
          return { exitCode: 0, output: GOOD };
        }
        if (!RUNS.test(command) || /install\.py|launchctl/.test(command)) throw new Error(`not run in a test: ${command}`);
        const r = spawnSync("/bin/sh", ["-c", command], { cwd: home, env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
        return { exitCode: r.status, output: `${r.stdout}${r.stderr}` };
      },
      writeFile: async (_hostId, path, content) => {
        put(home, { [path.slice(HOME.length + 1)]: content });
        return { sha256: sha256(content) };
      },
    };
    return { home, deps, pack };
  }

  it("the tried tree is exactly the commit's, a cut-short copy is redone, and the restore gives the old tree back", async () => {
    const m = await fakeMac();
    const src = join(m.home, "lessons-sender-src");
    const prev = `${src}.prev-repair-${ID}`;
    put(`${prev}.part`, { "sender/half.py": "from a copy cut short" });
    expect(await installThere(m.deps, { ...there, pack: m.pack })).toBeNull();
    expect(tree(src)).toEqual(Object.fromEntries(Object.entries(ARCHIVE).map(([p, t]) => [p.slice("sender-app/".length), t])));
    expect(tree(prev)).toEqual(OLD);
    expect(existsSync(`${prev}.part`)).toBe(false);
    expect(await restoreThere(m.deps, { hostId: "host_air", id: ID, home: HOME, n: 5 })).toBeNull();
    expect(tree(src)).toEqual(OLD);
    expect(tree(join(m.home, CODE))["sender/sender.py"]).toBe("old sender");
  });

  it("the clean-up removes only this repair's trees and packs, and nothing for an id that is not one", async () => {
    const m = await fakeMac();
    expect(await installThere(m.deps, { ...there, pack: m.pack })).toBeNull();
    const [src, other] = [join(m.home, "lessons-sender-src"), "rbbbbbbbbbbbb"];
    put(`${src}.prev-repair-${ID}.part`, { "x.py": "half" });
    put(`${src}.prev-repair-${other}`, { "x.py": "another repair's" });
    put(join(m.home, ".lessons-repair"), { [`${other}.tgz`]: "another repair's" });
    const now = tree(src);
    expect(await cleanThere(m.deps, { hostId: "host_air", id: ID, home: HOME, n: 6 })).toBeNull();
    expect(readdirSync(m.home).sort()).toEqual([".lessons-repair", "Library", "lessons-sender-src", `lessons-sender-src.prev-repair-${other}`]);
    expect(readdirSync(join(m.home, ".lessons-repair"))).toEqual([`${other}.tgz`]);
    expect(tree(src)).toEqual(now);
    // Again, with nothing left: fine.
    expect(await cleanThere(m.deps, { hostId: "host_air", id: ID, home: HOME, n: 7 })).toBeNull();
    const h = harness((c) => (c.startsWith("rm ") ? { exitCode: null, output: "" } : undefined));
    expect(await cleanThere(h.deps, { hostId: "host_air", id: ID, home: HOME, n: 1 })).toBe("clean failed on the Mac");
    for (const bad of ["", "*", "r*", `${ID}*`, "../x", `${ID} /`]) await expect(cleanThere(h.deps, { hostId: "host_air", id: bad, home: HOME, n: 1 })).rejects.toThrow("not a repair id");
    await expect(cleanThere(h.deps, { hostId: "host_pro", id: ID, home: HOME, n: 1 })).rejects.toThrow("the server's own Mac");
    expect(h.terms).toHaveLength(1);
  });

  it("a leftover module in the installed code fails the check; __pycache__ does not", async () => {
    const extra = await fakeMac((home) => put(join(home, CODE), { "sender/left_over.py": "x" }));
    expect(await installThere(extra.deps, { ...there, pack: extra.pack })).toBe("hashes failed on the Mac");
    expect(await restoreThere(extra.deps, { hostId: "host_air", id: ID, home: HOME, n: 5 })).toBe("hashes failed on the Mac");
    const cached = await fakeMac((home) => put(join(home, CODE), { "sender/__pycache__/sender.pyc": "x" }));
    expect(await installThere(cached.deps, { ...there, pack: cached.pack })).toBeNull();
    expect(await restoreThere(cached.deps, { hostId: "host_air", id: ID, home: HOME, n: 5 })).toBeNull();
  });
});
