// Going live: a fix that passed its checks is merged, built, installed on the Macs, loaded and proved by dry runs; one
// that fails comes back off by git revert, or the repair stops as stuck. One small step at a time: each is in
// repairs/<id>.json before it starts and again when it is done, so a new server (the plugin's own reload makes one)
// goes on from the file alone. src/repair-server.ts gives it its state, its installs and its checks. Nothing here
// sends: the proving runs are the daily check's own dry runs. Main only ever moves forward.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { HealthRun, HealthState, RunEnd } from "./health";
import { RUN_GAP_MS } from "./health";
import { ended, loose, MERGE_RETRY_MS, oldSenders, oldSenderWords, OTHER_PROVE_MS, RELOAD_STALE_MS, sortFailure, toInstall, toProve, type Changing, type MacLive, type Reload, type RepairState } from "./repair";
import { appendLog, readRepair, repairsDir } from "./repair-file";
import { removeWorktree } from "./repair-gate.ts";
import { cleanThere, NO_OLD_TREE, terminalId, type InstallDeps } from "./repair-install.ts";
import { mainSteps, NOT_STARTED, openReload, type MainKit } from "./repair-main.ts";
import type { RepairServerDeps } from "./repair-server";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const RELOAD = "bb plugin build . && bb plugin reload lessons";
/** bb may not know a terminal yet that was just asked for; one still running after this long is stopped. */
const TERMINAL_MAX_MS = 15 * 60_000;
/** The same for one it does not know: later than this it never was. */
const MISSING_AFTER_MS = 60_000;
/** Times bb may refuse to start a reload. */
const RELOAD_TRIES = 2;
/** Steps taken in one go for one repair: a stop for a mistake here, never reached. */
const STEPS_MAX = 40;

/** The Macs still owed the old sender, the failing ones first. */
export function toRestore(s: RepairState): MacLive[] {
  const left = s.macs.filter((m) => m.changing?.what === "restore");
  return [...left.filter((m) => m.failing), ...left.filter((m) => !m.failing)];
}

/**
 * The Macs going live keeps for itself: one whose sender is being changed or is owed the old one, until that is done; and
 * every Mac that can send while the plugin reloads, since a send begun then would be cut off. A Mac that only waits for
 * its install is not held: its sender is the one that worked before (R1).
 */
export function heldLive(s: RepairState): string[] {
  const reload = openReload(s);
  const own = s.macs.filter((m) => m.changing != null && (!loose(m) || m.changing.now === true));
  return [...new Set([...(reload === null ? [] : [...(reload.hosts ?? []), ...s.macs.map((m) => m.hostId)]), ...own.map((m) => m.hostId)])];
}

/** One change of a Mac's sender, as src/repair-server.ts carries it out. `why`: null when it is proved done by its hashes. */
export type SenderWork = { id: string; hostId: string; label: string };
export type LiveKit = Omit<MainKit, "ownData" | "gate" | "now" | "log"> & {
  d: RepairServerDeps;
  isStop: (cause: unknown) => boolean;
  ours: () => Promise<RepairState[]>;
  nextSeq: (id: string) => Promise<number>;
  /** The commit's sender on that Mac. `begun` false: nothing was started there. */
  install: (a: SenderWork & { sha: string }, repo: string) => Promise<{ why: string | null; begun: boolean }>;
  /** The old sender back: the kept tree on another Mac, `sha`'s on this one. */
  restore: (a: SenderWork & { installed: boolean; sha: () => Promise<string | null> }) => Promise<string | null>;
  /** A command of ours may still be running on a Mac; one on another Mac that is older than any of them runs is not
   * counted (R5). */
  commandsRun: () => Promise<boolean>;
  installDeps: () => Promise<InstallDeps | null>;
  homeOf: (install: InstallDeps, hostId: string, id: string) => Promise<string>;
  macEnded: (hostId: string) => Promise<boolean>;
  /** A send, a group make or a health run, one that may still press included; null when nothing is. On one Mac, or any. */
  busyNow: (hostId?: string) => Promise<string | null>;
  /** Free text, or null when it could name a client. */
  safeText: (text: string | null) => Promise<string | null>;
  /** That Mac is held for a repair now. */
  held: (hostId: string) => boolean;
  /** Why that Mac can't be worked on this minute (busyNow too), whoever holds it. */
  notNow: (hostId: string) => Promise<string | null>;
};

export function goingLive(k: LiveKit) {
  const { d, change } = k;
  const { gate, terminals } = d.runners;
  const nowMs = () => d.now().getTime();
  const iso = () => d.now().toISOString();
  const since = (at: string) => nowMs() - Date.parse(at);
  /** Reloads this very server asked for: any other in the file was asked for by one that is gone, so the plugin has
   * started again since. */
  const mine = new Set<string>();
  /** When a clean-up last did not get through: it is tried again after a while. */
  const cleanAt = new Map<string, number>();
  const { mainReady, reverts, holds, tooLate, merge, mainFirst, takenOff, build, stuck, waitToTakeBack, mainBack, cleanDue, keepChange } = mainSteps({ ...k, ownData: d.ownData, gate, now: d.now, log: d.log });

  // ---- installing ----
  /** Another repair still has something to put right on that Mac. */
  async function othersOwe(s: RepairState, hostId: string): Promise<boolean> {
    return (await k.ours()).some((o) => trialOn(o, hostId) || (o.id !== s.id && o.macs.some((m) => m.hostId === hostId && m.changing != null)));
  }
  const trialOn = (o: RepairState, hostId: string) => o.trials.some((t) => t.hostId === hostId && ["installing", "running", "restoring"].includes(t.state));
  const mayChange = async (s: RepairState, hostId: string) => !(await othersOwe(s, hostId)) && (await k.notNow(hostId)) === null;
  const macOf = (s: RepairState, hostId: string) => s.macs.find((m) => m.hostId === hostId)!;
  const mark = (s: RepairState, hostId: string, changing: Changing | null) => change(s.id, [{ kind: "mac-changing", hostId, changing }]);

  /** Each Mac still to be changed, at its own next free moment. True when the repair went on to another step. */
  async function installs(s0: RepairState, only: (m: MacLive) => boolean = () => true): Promise<boolean> {
    let s = s0;
    // The plugin's reload would cut one off (R8).
    if (openReload(s) !== null) return false;
    for (const { hostId, label } of toInstall(s0).filter(only)) {
      const { changing } = macOf(s, hostId);
      if (changing?.what === "restore" || !(await mayChange(s, hostId))) continue;
      const repo = await k.repoFolder();
      // Someone may have taken the fix off main since (R6).
      const back = await reverts(repo, s.merged!);
      if (back === null) return false;
      if (back.length > 0) {
        await change(s.id, [changing == null ? { kind: "take-back", why: NOT_STARTED } : { kind: "install-failed", why: NOT_STARTED, hostId }]);
        return true;
      }
      // One that a restart cut off is on record, and held, already.
      const again = changing != null;
      if (!again) {
        s = await mark(s, hostId, { what: "install", why: null, at: iso() });
        // Held from here on: a send that was being started before the hold is seen now, and a later one sees the hold.
        if ((await k.busyNow()) !== null || (await othersOwe(s, hostId))) {
          s = await mark(s, hostId, null);
          continue;
        }
      }
      const { why, begun } = await k.install({ id: s.id, hostId, label, sha: s.merged!.to }, repo);
      k.alive();
      if (!begun) {
        if (!again) s = await mark(s, hostId, null);
        continue;
      }
      // A failed one takes the fix back, and the old sender is owed to that Mac.
      s = await change(s.id, [why === null ? { kind: "installed", hostId } : { kind: "install-failed", why, hostId }]);
      if (s.step === "taking-back") return true;
    }
    return s.step !== s0.step;
  }

  // ---- The old sender back ----
  const restoreSaid = new Map<string, string>();
  /** A Mac that `clear` let go of is held no longer once nothing of ours can still run there (N1). Only from this lane,
   * between two tries. */
  async function letGo(id: string, hostId: string): Promise<RepairState | null> {
    if (!(await k.macEnded(hostId))) return null;
    return change(id, (x) => (loose(macOf(x, hostId)) && macOf(x, hostId).changing!.now === true ? [{ kind: "mac-changing", hostId, changing: { ...macOf(x, hostId).changing!, now: false } }] : []));
  }
  /** One try on each Mac that is owed it, whatever else its repair waits for (R4): as soon as nothing is sent or run
   * there. A Mac in use is not waited for, and one that is away is tried again next minute. */
  async function restores(s0: RepairState): Promise<RepairState> {
    let s = s0;
    if (openReload(s) !== null) return s;
    const inUse = async (hostId: string) => (await k.busyNow(hostId)) !== null || (await k.ours()).some((o) => trialOn(o, hostId));
    for (const { hostId, label } of toRestore(s0)) {
      if (await inUse(hostId)) continue;
      if (loose(macOf(s, hostId))) {
        s = await mark(s, hostId, { ...macOf(s, hostId).changing!, now: true });
        if (await inUse(hostId)) {
          s = (await letGo(s.id, hostId)) ?? s;
          continue;
        }
      }
      const why = await putBack(s, hostId);
      k.alive();
      if (why === null) {
        s = await change(s.id, [{ kind: "tb-restored", hostId }]);
        continue;
      }
      if (restoreSaid.get(`${s.id}:${hostId}`) !== why) d.log(`Repair ${s.id}: the old sender is not back on the ${label} yet: ${why}`);
      restoreSaid.set(`${s.id}:${hostId}`, why);
      s = (await readRepair(d.ownData, s.id)) ?? s;
      // It may have been cleared meanwhile.
      if (loose(macOf(s, hostId))) s = (await letGo(s.id, hostId)) ?? s;
    }
    return s;
  }
  /** The kept old tree on another Mac, when it is still what main has after the take-back; else main's own from git. */
  async function putBack(s: RepairState, hostId: string): Promise<string | null> {
    const { label, installed, changing } = macOf(s, hostId);
    const [repo, from, reverted] = [await k.repoFolder(), s.merged!.from, s.takeBack?.reverted ?? null];
    const sha = reverted ?? from;
    // On record before it starts: an install there may keep the fix as "the old tree" (when the old one is gone).
    const fromGit = async () => {
      if (changing!.commit !== true) await change(s.id, (x) => [{ kind: "mac-changing", hostId, changing: { ...macOf(x, hostId).changing!, commit: true } }]);
      return (await k.install({ id: s.id, hostId, label, sha }, repo)).why;
    };
    if (changing!.commit === true || (reverted !== null && (await k.senderChanged(repo, from, reverted)))) return fromGit();
    const why = await k.restore({ id: s.id, hostId, label, installed, sha: async () => sha });
    return why === NO_OLD_TREE ? fromGit() : why;
  }

  // ---- reloading ----
  /** What a reload would cut off: a send, a group make, a health run, a trial, a command of ours (an install or a
   * restore). A Mac that is only owed something, or away, holds nothing up. */
  async function wouldCut(): Promise<boolean> {
    if ((await k.busyNow()) !== null || (await k.ours()).some((o) => o.trials.some((t) => t.state === "installing" || t.state === "running"))) return true;
    return k.commandsRun();
  }
  /** On disk first: the new server has nothing else to go by. */
  async function startReload(s: RepairState, repo: string, kind: "reload-started" | "tb-reload-started"): Promise<false> {
    const host = await d.sdk.primaryHostId();
    if (host === null) return false;
    const hosts = (await d.macs.checks()).map((c) => c.hostId);
    const id = terminalId(s.id, "reload", await k.nextSeq(s.id));
    mine.add(id);
    await change(s.id, [{ kind, terminalId: id, hosts }]);
    // No send starts from here on (heldLive). One that began just before is seen now, and the reload waits for it.
    if (await wouldCut()) {
      await change(s.id, [{ kind: "reload-undone" }]);
      return false;
    }
    k.alive();
    try {
      // bb goes on with it when it stops this server.
      await terminals.start(host, RELOAD, { id, cwd: repo });
    } catch (cause) {
      k.alive();
      // Started after all, or bb can't say: then the terminal is followed like any other.
      if ((await terminals.show(id)).state !== "missing") return false;
      d.log(`Repair ${s.id}: the reload did not start: ${cause instanceof Error ? cause.message : String(cause)}`);
      await change(s.id, [{ kind: "reload-undone", failed: true }]);
    }
    return false;
  }
  /** Whether a reload's terminal is over. On the server that asked for it, that means the reload failed: one that works
   * stops that server. A terminal bb knows nothing of is over after a while (R3), and one that still runs although it was
   * told to stop after twice that (S3). */
  async function reloadOver(r: Reload): Promise<boolean> {
    const { state, exitCode } = await terminals.show(r.terminalId);
    const age = since(r.at);
    if (state === "running") {
      if (age >= TERMINAL_MAX_MS) await terminals.stop(r.terminalId);
      return age >= 2 * TERMINAL_MAX_MS;
    }
    if (state === "unknown") return age >= TERMINAL_MAX_MS;
    if (!mine.has(r.terminalId)) return state === "ended" || age >= MISSING_AFTER_MS;
    // It ended well, or is not known, and this old server still runs: it did not take.
    return (state === "ended" && exitCode !== null && exitCode !== 0) || age >= RELOAD_STALE_MS;
  }
  /** Looked at each minute whatever the repair is at: all Macs are held until it is over (R8). */
  async function settleReload(s: RepairState): Promise<RepairState> {
    const r = openReload(s);
    return r !== null && (await reloadOver(r)) ? change(s.id, [{ kind: "reload-over", terminalId: r.terminalId }]) : s;
  }
  const refusedTwice = (s: RepairState) => (s.reloadFails ?? 0) >= RELOAD_TRIES;

  async function reload(s: RepairState): Promise<boolean> {
    if (s.reload !== null && !mine.has(s.reload.terminalId)) return handover(s);
    if (s.reload?.over === true || refusedTwice(s)) {
      await change(s.id, [{ kind: "take-back", why: NOT_STARTED }]);
      return true;
    }
    if (s.reload !== null || (await wouldCut())) return false;
    const repo = await k.repoFolder();
    return (await mainFirst(s, repo)) ?? startReload(s, repo, "reload-started");
  }
  /** This server is the new one. It goes on to prove the fix only when main still holds it, not taken back (F6). Git
   * only: bb is still starting the plugin. */
  async function handover(s: RepairState): Promise<boolean> {
    const repo = await k.repoFolder();
    const there = await holds(repo, s.merged!.to);
    const back = there === true ? await reverts(repo, s.merged!) : [];
    if (there === null || back === null) return false;
    if (!there || back.length > 0) return takenOff(s);
    return (await change(s.id, [{ kind: "reloaded" }])).step !== s.step;
  }

  // ---- proving ----
  /** The end of that Mac's proving run, read from the daily check's record, which follows it. "running", or "later" when
   * the Mac is not free, or the plugin could not start one: the run starts at its next free moment. */
  async function proof(s: RepairState, m: MacLive): Promise<{ sendId: string | null; end: RunEnd } | "running" | "later"> {
    const { hostId } = m;
    const before = await d.health.read();
    const running = before.macs[hostId]?.running ?? null;
    if (running?.why === "repair") {
      // Started just before a restart: its id was not saved here yet.
      if (running.sendId !== null && running.sendId !== m.provingSendId) await change(s.id, [{ kind: "proving-started", hostId, sendId: running.sendId }]);
      return "running";
    }
    const endOf = (r: HealthRun) => ({ sendId: r.sendId, end: { outcome: r.outcome, code: r.code, step: r.step, detail: r.detail } });
    const says = (r: HealthRun) => s.step === "taking-back" || saysSomething(endOf(r).end);
    // Its id, or, when a restart came before that was saved, the one run of this repair there since the merge or the take-back.
    const from = Date.parse(s.step === "taking-back" ? s.stepAt : (s.mergedAt ?? s.stepAt));
    const own = before.runs.filter((r) => (m.provingSendId === null ? r.hostId === hostId && r.why === "repair" && r.sendId !== null && Date.parse(r.at) > from : r.sendId === m.provingSendId)).filter(says).at(-1);
    if (own !== undefined) return endOf(own);
    // The run before said nothing about the fix, or was refused: the next one after a while, as the daily check does.
    const lately = before.runs.filter((r) => r.hostId === hostId && r.why === "repair").at(-1);
    if ((lately !== undefined && !saysSomething(endOf(lately).end) && since(lately.at) < RUN_GAP_MS) || (m.refused != null && since(m.refused.at) < RUN_GAP_MS)) return "later";
    if ((await othersOwe(s, hostId)) || (await k.notNow(hostId)) !== null) return "later";
    // The repair's own Mac, whatever the daily check lists by now (R11).
    const checks = await d.macs.checks();
    const mac = checks.find((c) => c.hostId === hostId)?.mac;
    if (mac === undefined) return "later";
    const versions = (await d.health.versions(checks))[hostId] ?? { whatsapp: null, macos: null, bb: null };
    k.alive();
    const { row, error } = await d.health.start({ hostId, mac, label: m.label }, "repair", versions);
    if (row !== null) {
      await change(s.id, [{ kind: "proving-started", hostId, sendId: row.send_id }]);
      return "running";
    }
    return refusedRun(s, m, before, error);
  }
  /** A run that never reached its Mac is not that Mac's own: it counts only when every try for an hour was refused (R9). */
  async function refusedRun(s: RepairState, m: MacLive, before: HealthState, error: string | null): Promise<{ sendId: null; end: RunEnd } | "later"> {
    const { hostId } = m;
    const now = (await d.health.read()).macs[hostId];
    if (now?.running != null || k.held(hostId)) return "later";
    // On the record when it got as far as a run; else the plugin said why it began none (no test booking).
    const last = now?.last ?? null;
    const recorded = last !== null && last.why === "repair" && last.sendId === null && JSON.stringify(last) !== JSON.stringify(before.macs[hostId]?.last ?? null);
    const end: RunEnd = recorded ? { outcome: last.outcome, code: last.code, step: last.step, detail: last.detail } : { outcome: "failed", code: "refused", step: null, detail: (error ?? "refused").replace(/\.+$/, "") };
    if (!saysSomething(end)) return "later";
    // A long wait for the Mac in between starts the hour again.
    const first = m.refused != null && since(m.refused.at) < 2 * RUN_GAP_MS ? m.refused.since : iso();
    if (since(first) >= HOUR_MS) return { sendId: null, end };
    await change(s.id, [{ kind: "proving-refused", hostId, since: first }]);
    return "later";
  }
  /** An interrupted run, or a job for a person, says nothing about the fix (F13). */
  const saysSomething = (end: RunEnd) => sortFailure(end) === "repairable" || end.outcome === "pass";

  async function prove(s0: RepairState): Promise<boolean> {
    let s = s0;
    // A reload still going on would cut the run off.
    if (openReload(s) !== null) return false;
    const macs = toProve(s).filter((m) => m.proved === null && (m.installed || !s.changes?.sender));
    for (const m of [...macs.filter((x) => x.failing), ...macs.filter((x) => !x.failing)]) {
      const p = await proof(s, m);
      // One at a time: what this one says may take the fix off before the next.
      if (p === "running") return false;
      if (p === "later") continue;
      const end = { ...p.end, detail: await k.safeText(p.end.detail) };
      s = await change(s.id, [{ kind: "proved", hostId: m.hostId, sendId: p.sendId, end, person: sortFailure(p.end) === "person" }]);
      if (s.step !== s0.step) return true;
    }
    return false;
  }

  // ---- taking back ----
  async function takeBack(s0: RepairState): Promise<boolean> {
    const repo = await k.repoFolder();
    if (await mainBack(s0, repo)) return true;
    // Main in use, or a build that fails, never keeps the old sender off a Mac; and a Mac never keeps main waiting (R4).
    const s = await restores((await readRepair(d.ownData, s0.id)) ?? s0);
    const tb = s.takeBack!;
    if (s.step !== "taking-back" || !tb.built) return false;
    if ((s.changes?.plugin || s.changes?.page) && !tb.reloaded) {
      if (tb.reload !== null) {
        if (tb.reload.over !== true) return false;
        if (mine.has(tb.reload.terminalId)) return stuck(s, NOT_STARTED);
        await change(s.id, [{ kind: "reloaded" }]);
        return true;
      }
      if (refusedTwice(s)) return stuck(s, NOT_STARTED);
      if (await wouldCut()) return false;
      return (await mainReady(repo, tb.reverted!)) ? startReload(s, repo, "tb-reload-started") : waitToTakeBack(s);
    }
    // Cleared by hand: main is right again, so the repair ends. What is owed to a Mac stays owed.
    if (tb.cleared) {
      await change(s.id, [{ kind: "taken-back" }]);
      return true;
    }
    const failing = s.macs.find((x) => x.hostId === s.failure.hostId);
    if (!tb.confirmed) {
      if (failing?.changing != null) return false;
      // Whatever it says, the fix is off; a Mac that is not free for a day is not waited for.
      if (failing !== undefined && since(s.stepAt) < OTHER_PROVE_MS && typeof (await proof(s, failing)) === "string") return false;
      await change(s.id, [{ kind: "tb-confirmed" }]);
      return true;
    }
    if (toRestore(s).length > 0) return false;
    await change(s.id, [{ kind: "taken-back" }]);
    return true;
  }

  // ---- After the end ----
  /** A Mac left half changed is put right whatever its repair came to; true when nothing is left to put right. */
  async function putRight(s0: RepairState): Promise<boolean> {
    if (!s0.macs.some((m) => m.changing != null)) return true;
    if (s0.step === "live") await installs(s0, (m) => m.changing?.what === "install");
    const s = await restores((await readRepair(d.ownData, s0.id)) ?? s0);
    return !s.macs.some((m) => m.changing != null);
  }

  /** A Mac the fix never got to is in the record, once. */
  async function noteOld(s: RepairState): Promise<void> {
    const path = join(repairsDir(d.ownData), `${s.id}.md`);
    const have = existsSync(path) ? (await readFile(path, "utf8")).split("\n") : [];
    for (const text of oldSenders(s, nowMs()).map((m) => oldSenderWords(m.label))) if (!have.includes(text)) await appendLog(d.ownData, s.id, `\n${text}\n`);
  }
  async function cleanUp(s0: RepairState): Promise<void> {
    let s = s0;
    if (!cleanDue(s) || (s.copyRemoved !== undefined && s.treesRemoved !== undefined) || nowMs() - (cleanAt.get(s.id) ?? -Infinity) < MERGE_RETRY_MS) return;
    // Its thread works in that copy, and a Mac may still need its old tree.
    if ((s.threadId !== null && s.closed === undefined) || s.trials.some((t) => t.state !== "done") || s.tests.some((t) => t.state === "running")) return;
    if (s.copyRemoved === undefined) {
      await noteOld(s);
      const repo = await k.repoFolder();
      // A start that failed early made no copy, and no branch.
      if ((await k.shaOf(repo, s.branch)) !== null) await keepChange(s, repo);
      const why = await removeWorktree(gate, repo, s.worktree, s.branch);
      if (why !== null) {
        cleanAt.set(s.id, nowMs());
        d.log(`Repair ${s.id}: its copy could not be removed yet: ${why}`);
        return;
      }
      s = await change(s.id, [{ kind: "copy-removed" }]);
    }
    if (s.treesRemoved === undefined) await cleanMacs(s);
  }
  async function cleanMacs(s: RepairState): Promise<void> {
    const install = await k.installDeps();
    if (install === null) return;
    const used = new Set([...s.trials.map((t) => t.hostId), ...(s.changes?.sender && s.merged !== null ? s.macs.map((m) => m.hostId) : [])]);
    used.delete(install.serverHost);
    for (const hostId of used) {
      const free = !(await othersOwe(s, hostId)) && (await k.notNow(hostId)) === null;
      const why = free ? await cleanThere(install, { hostId, id: s.id, home: await k.homeOf(install, hostId, s.id), n: await k.nextSeq(s.id) }) : null;
      if (free && why === null) continue;
      cleanAt.set(s.id, nowMs());
      if (why !== null) d.log(`Repair ${s.id}: what its installs left on a Mac could not be removed yet: ${why}`);
      return;
    }
    await change(s.id, [{ kind: "trees-removed" }]);
  }

  // ---- One repair, as far as it goes now ----
  /** True: it is at another step, which may go on at once. */
  async function once(s0: RepairState): Promise<boolean> {
    let s = await settleReload(s0);
    // Before anything that may keep the next try waiting: main, a reload, or the Mac in use.
    for (const m of s.macs) if (loose(m) && m.changing?.now === true) s = (await letGo(s.id, m.hostId)) ?? s;
    const late = tooLate(s);
    if (late !== null) {
      await change(s.id, [{ kind: "take-back", why: late }]);
      return true;
    }
    switch (s.step) {
      case "merging":
        return merge(s);
      case "building":
        return build(s);
      case "installing":
        return installs(s);
      case "reloading":
        // Nothing is installed any more once the reload is asked for.
        return (s.reload === null && (await installs(s))) || reload(s);
      case "proving":
        return (await installs(s)) || prove(s);
      case "live":
        if (!ended(s, nowMs())) return (await installs(s)) || prove(s);
        break;
      case "taking-back":
        return takeBack(s);
      case "not-fixed":
      case "stuck":
        break;
      default:
        return false;
    }
    if (await putRight(s)) await cleanUp((await readRepair(d.ownData, s.id)) ?? s);
    return false;
  }
  async function work(): Promise<void> {
    for (const { id } of await k.ours()) {
      try {
        for (let i = 0; i < STEPS_MAX; i++) {
          k.alive();
          const s = await readRepair(d.ownData, id);
          if (s === null || !(await once(s))) break;
        }
      } catch (cause) {
        if (k.isStop(cause)) throw cause;
        d.log(`Repair ${id}: going live: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
  }
  /** Once at start: a reload that made this server is over. */
  async function takeUp(): Promise<void> {
    for (const s of await k.ours()) if (s.step === "reloading" && s.reload !== null) await handover(s);
  }

  return { work, takeUp };
}
