// What the going-live tests share (test/server-repair-live*.test.ts, test/server-repair-cut*.test.ts): not a test itself.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { RepairState } from "../../src/repair";
import type { SendResult } from "../../src/send-contract";
import { fakes, AIR, PRO, THREAD, git, w, start, restart, freshWorld, ticksUntil, only, health, sends, rows, macHealth, broken, writeHealth, failure, old, putOld, trialOf } from "./repair-world";

export const ID = "rgggggggggggg";
export const RELOAD = "bb plugin build . && bb plugin reload lessons";
// The server looks for a send's result every 3 seconds; there are many sends here, and nothing to wait for.
beforeEach(() => {
  const later = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: []) => later(fn, ms === 3000 ? 30 : ms, ...args)) as typeof setTimeout);
});
afterEach(() => vi.mocked(globalThis.setTimeout).mockRestore());
export const SENDER = "sender-app/sender/ax.py";
export const PLUGIN = "src/x.ts";
export const main = (...args: string[]) => git(w.repo, ...args);
export const subjects = () => main("log", "--format=%s", "main").split("\n");
export const tree = (ref = "main") => main("rev-parse", `${ref}^{tree}`);
export const upTo = (check: () => boolean, what?: string, most = 30) => ticksUntil(check, what, most);
export const step = (name: RepairState["step"], most?: number) => upTo(() => only().step === name, `the step ${name}`, most);
export const airOf = (s = only()) => s.macs.find((m) => m.hostId === AIR)!;
export const proOf = (s = only()) => s.macs.find((m) => m.hostId === PRO)!;
export const airInstalls = () => w.terms.filter((t) => t.command.includes("install.py") && t.hostId === AIR);
export const proInstalls = () => w.ran.filter((r) => r === "install.py");
export const builds = () => w.ran.filter((r) => r === "bb plugin build .");
export const repairRuns = () => health().runs.filter((r) => r.why === "repair");
/** Live, and no Mac left to prove. */
export const settled = (s: RepairState) => s.step === "live" && s.macs.every((m) => m.proved !== null);
/** Runs of the repair as the Macs were handed them. */
export const proofs = () => rows().filter((r) => r.health === true);
export const passes: SendResult = { state: "dry", code: "dry_stop", pressed: false };
export const fails: SendResult = { state: "failed", code: "chat_not_found", pressed: false };
/** A real Send's answer now. */
export const canSend = async () => ((await w.fake.harness.behavior.callRpc("send_check", { id: "van-2026-12" })) as { available: { kind: string; reason?: string; hostId?: string } }).available;

/** A repair whose fix passed every check: its copy and branch are there, its thread idle. */
export function approved(over: Partial<RepairState> = {}, files: string[] = [SENDER, PLUGIN]): RepairState {
  const worktree = join(w.dir, "home", "Copies", "bb-plugin-lessons", `repair-${ID}`);
  const base = main("rev-parse", "main");
  main("worktree", "add", "-q", "-b", `repair/${ID}`, worktree, "main");
  files.forEach((file, i) => {
    appendFileSync(join(worktree, file), file.endsWith(".py") ? `\nSPARE_${i} = 1\n` : `export const y${i} = 2;\n`);
    git(worktree, "add", file);
    git(worktree, "commit", "-qm", `fix(repair ${ID}): part ${i}`);
  });
  const commit = git(worktree, "rev-parse", "HEAD");
  const now = new Date().toISOString();
  const mac = (hostId: string, label: string, failing: boolean) => ({ hostId, label, failing, passedBefore: !failing, installed: false, proved: null, provingSendId: null });
  const s = old(ID, {
    step: "merging", stepAt: now, startedAt: now, ending: null, threadId: THREAD, worktree, base, failure: { ...failure(), at: "2026-12-30T05:30:00.000Z" },
    ready: { text: "WhatsApp moved its search box. The box is found by its place.", commit, at: now }, reviewed: { [commit]: now },
    changes: { sender: files.some((f) => f.startsWith("sender-app/")), plugin: files.some((f) => f.startsWith("src/")), page: false, tests: [] },
    trials: files.includes(SENDER) ? [trialOf({ commit, state: "done", installed: false, end: { outcome: "pass", code: "dry_stop", step: null, detail: null }, endedAt: now })] : [],
    macs: [mac(AIR, "Air", true), mac(PRO, "Pro", false)], ...over,
  });
  putOld(s);
  return s;
}
export async function begin(over: Partial<RepairState> = {}, files?: string[]): Promise<RepairState> {
  const s = approved(over, files);
  writeHealth(broken(AIR), macHealth(PRO));
  await start();
  return s;
}
/** bb starts the plugin again, as its reload does. */
export const newServer = async () => {
  w.reloadNow = { state: "ended", exitCode: 0 };
  await restart();
};
export const reloaded = async () => {
  await upTo(() => w.reloads.length > 0, "the reload");
  await newServer();
};

/** Another thread's commit on main. */
export const mainMoves = (file: string, text = "\n# other\n") => {
  appendFileSync(join(w.repo, file), text);
  main("add", file);
  main("commit", "-qm", `other: ${file}`);
  return main("rev-parse", "main");
};

// ---- Cut off by a crash ----
/** What had been done and not saved yet when the server died: that alone is done once more. */
export type Lost = "build" | "install" | null;
function lostAt(s: RepairState): Lost {
  const disk = only();
  if ((disk.step === "building" && s.step !== "building") || (s.takeBack?.built === true && disk.takeBack?.built !== true)) return "build";
  const done = (m: RepairState["macs"][number]) => {
    const was = disk.macs.find((x) => x.hostId === m.hostId)!;
    return (m.installed && !was.installed) || (was.changing?.what === "restore" && m.changing == null);
  };
  return s.macs.some(done) ? "install" : null;
}
/** One repair from `merging` to its end, with a new server at each reload. The server dies at its `n`th write of the
 * repair's file (0: never): just after it, or just before (what it had done is done, and not said). Nothing of that
 * server ever goes on; a new one takes over. */
export async function lifeOf(back: boolean, n: number, when: "after" | "before"): Promise<{ died: boolean; writes: number; acts: number[]; lost: Lost }> {
  if (back) w.macs[AIR].result = fails;
  // No thread: its own end is written beside the steps, and a cut there would fall in the middle of one.
  approved({ threadId: null });
  writeHealth(broken(AIR), macHealth(PRO));
  let [writes, died] = [0, false];
  let dead: () => void = () => undefined;
  const death = new Promise<void>((ok) => (dead = ok));
  // The writes with something done on main or a Mac since the one before.
  const acts: number[] = [];
  let [seenRan, seenSends] = [0, 0];
  let lost: Lost = null;
  const write = async (s: RepairState) => {
    if (!died) {
      writes++;
      if (w.ran.slice(seenRan).some((r) => /merge --ff-only| revert --no-edit |^bb plugin|^terminal|install\.py|^write|^reload/.test(r)) || sends().length > seenSends) acts.push(writes);
      [seenRan, seenSends] = [w.ran.length, sends().length];
      if (writes !== n) return;
      if (when === "before") lost = lostAt(s);
    }
    died = true;
    dead();
    await new Promise(() => undefined);
  };
  [fakes.afterWrite, fakes.beforeWrite] = when === "after" ? [write, null] : [null, write];
  await start();
  const over = () => only().ending !== null || settled(only());
  for (let answered = 0; ; ) {
    await ticksUntil(() => died || over() || w.reloads.length > answered, `the end (write ${n})`, 40);
    if (over() && !died) return { died: n !== 0 && writes >= n, writes, acts, lost };
    if (died) [fakes.afterWrite, fakes.beforeWrite] = [null, null];
    const cut = died;
    died = false;
    answered = w.reloads.length;
    // A server can die while it starts, too.
    await (cut || writes >= n ? newServer() : Promise.race([newServer(), death]));
  }
}
export const outcome = () => ({ main: subjects().length, ending: only().ending?.kind ?? only().step, changing: only().macs.map((m) => m.changing ?? null), proofs: proofs().length, real: sends().filter((c) => c.input.dry !== true).length });
export const counts = () => ({ builds: builds().length, air: airInstalls().length, pro: proInstalls().length });
/** Every cut in one life, each in a world of its own. Just before a write with nothing done since the last one is the
 * same cut as just after that one, so it is not made twice. `half`: every other cut; another file makes the rest. */
export async function everyCut(back: boolean, when: "after" | "before", check: (n: number, lost: Lost) => void, half?: "odd" | "even"): Promise<void> {
  const { writes, acts } = await lifeOf(back, 0, when);
  check(0, null);
  expect(writes).toBeGreaterThan(8);
  expect(acts.length).toBeGreaterThanOrEqual(back ? 8 : 4);
  for (const n of when === "before" ? acts : Array.from({ length: writes }, (_, i) => i + 1)) {
    if (half !== undefined && (n % 2 === 1) !== (half === "odd")) continue;
    await w.fake.harness.lifecycle.dispose();
    vi.useRealTimers();
    freshWorld();
    // A life can take a write or two less (a wait that was not needed that time): then its last cuts are past its end.
    const life = await lifeOf(back, n, when);
    expect(life.died || n > life.writes).toBe(true);
    expect(n - life.writes).toBeLessThanOrEqual(3);
    check(n, life.lost);
  }
}
