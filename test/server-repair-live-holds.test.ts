// Going live: how long a Mac is held, how long each step may take, and what a Mac that is away does not hold up.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { RepairState } from "../src/repair";
import type { RepairRunners } from "../src/repair-runners";
import { fakes, AIR, PRO, OK, w, start, restart, macHealth, broken, writeHealth, tick, until, only, put, json, pushes, cli, placeSend, repairsFolder, view, states, working, fix, ai, old, putOld, trialOf } from "./helpers/repair-world";
import { ID, SENDER, PLUGIN, main, tree, upTo, step, airOf, proOf, airInstalls, proInstalls, builds, proofs, passes, fails, canSend, approved, begin, newServer, reloaded, mainMoves } from "./helpers/repair-live-world";

/** While set, a look at the daily check's record waits for it: a try is then between two of its steps. */
const look = vi.hoisted(() => ({ until: null as Promise<void> | null, waiting: 0 }));
vi.mock("../src/health-file", async (original) => {
  const own = await original<typeof import("../src/health-file")>();
  return {
    ...own,
    readHealthFile: async (ownData: string) => {
      if (look.until !== null) {
        look.waiting++;
        await look.until;
      }
      return own.readHealthFile(ownData);
    },
  };
});

const UPDATING_AIR = { kind: "none", reason: "Updating the sender on the MacBook Air. Try again in a minute." };
const UPDATING_PRO = { kind: "none", reason: "Updating the sender on the MacBook Pro. Try again in a minute." };
const RESTORE = `rsync -a -c --delete lessons-sender-src.prev-repair-${ID}/ lessons-sender-src/`;
const airRestores = () => w.terms.filter((t) => t.hostId === AIR && t.command === RESTORE);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const DAY = 86_400_000;
const locked = { ...OK, locked: true };
/** The Air does not answer: asleep, or away. `missing`: bb refused at once, and made no terminal. */
const airAway = (says: "unknown" | "missing" = "unknown") => {
  w.macs[AIR].status = locked;
  w.onTerminal = (t) => (t.hostId === AIR ? { exitCode: null, output: "" } : undefined);
  w.terminalState = says;
};
const airBack = () => {
  w.macs[AIR].status = { ...OK };
  w.onTerminal = () => undefined;
  w.terminalState = "ended";
};

describe("a Mac is held only while its sender is changed", { timeout: 120_000 }, () => {
  test("one that waits for its install can send; from just before its install until it is done it can't (R1)", async () => {
    w.macs[PRO].status = { ...OK, idleSeconds: 10 };
    const during: unknown[] = [];
    fakes.afterWrite = async (s) => {
      if (airOf(s).changing?.what !== "install") return;
      fakes.afterWrite = null;
      w.macs[PRO].status = locked;
      during.push(await canSend());
      w.macs[PRO].status = { ...OK, idleSeconds: 10 };
    };
    await begin({}, [SENDER]);
    w.macs[AIR].status = { ...OK, idleSeconds: 10 };
    await step("installing");
    for (let i = 0; i < 3; i++) await tick();
    expect([airInstalls(), during]).toEqual([[], []]);
    // In use, so the page asks first; not refused.
    expect((await canSend()).kind).toBe("ask");
    w.macs[AIR].status = { ...OK };
    await upTo(() => airOf().installed, "the Air's install");
    expect(during).toEqual([UPDATING_AIR]);
    await step("live");
    // The Pro still waits for its own, and can be used meanwhile.
    expect(proInstalls()).toEqual([]);
    w.macs[AIR].status = locked;
    expect((await canSend()).kind).toBe("ask");
    w.macs[AIR].status = { ...OK };
    w.macs[PRO].status = { ...OK };
    await upTo(() => proOf().proved === "pass", "the Pro's proof");
  });

  test("a send that starts just before the install's hold is seen after it, and the hold is undone (R1)", async () => {
    let path = "";
    w.macs[PRO].status = locked;
    fakes.afterWrite = async (s) => {
      if (airOf(s).changing?.what !== "install" || path !== "") return;
      w.macs[AIR].result = { state: "pending", code: null, pressed: null };
      path = placeSend({});
    };
    await begin({}, [SENDER]);
    await upTo(() => path !== "", "the hold");
    await upTo(() => airOf().changing === null, "the hold undone");
    for (let i = 0; i < 2; i++) await tick();
    expect(airInstalls()).toEqual([]);
    rmSync(path);
    w.macs[AIR].result = passes;
    await upTo(() => airOf().installed, "the install");
  });

  test("a reload holds every Mac that can send until its terminal is over, on the new server too (R1, R8)", async () => {
    const s = { macs: [{ hostId: AIR, label: "Air", failing: true, passedBefore: false, installed: false, proved: null, provingSendId: null }] };
    await begin(s, [SENDER, PLUGIN]);
    await upTo(() => w.reloads.length === 1, "the reload");
    w.macs[AIR].status = locked;
    expect(await canSend()).toEqual(UPDATING_PRO);
    // The plugin runs again, and the terminal that did it still does.
    await restart();
    w.macs[AIR].status = { ...OK };
    expect(only().step).toBe("proving");
    for (let i = 0; i < 3; i++) await tick();
    expect(await canSend()).toMatchObject({ kind: "none" });
    expect(proofs()).toEqual([]);
    w.reloadNow = { state: "ended", exitCode: 0 };
    await step("live");
    w.macs[AIR].status = locked;
    expect(await canSend()).toMatchObject({ kind: "send", hostId: PRO });
  });

  test("the other Mac not free for a day: the repair ends, its record says so once, and Notices too (R15)", async () => {
    const text = "Repair: the Pro still has the old sender, because it was not free for a day.";
    w.macs[PRO].status = locked;
    await begin({}, [SENDER]);
    await step("live");
    put({ ...only(), stepAt: ago(DAY) });
    await upTo(() => only().treesRemoved !== undefined, "the clean-up");
    await restart();
    for (let i = 0; i < 3; i++) await tick();
    expect(readFileSync(join(repairsFolder(), `${ID}.md`), "utf8").split("\n").filter((l) => l === text)).toHaveLength(1);
    expect((await view()).lines.filter((l) => l.text === text)).toEqual([{ text, warn: false }]);
    expect([only().step, proInstalls()]).toEqual(["live", []]);
  });

  test("no install starts while the reload's terminal still runs (R8)", async () => {
    w.macs[PRO].status = locked;
    await begin();
    await upTo(() => w.reloads.length === 1, "the reload");
    w.macs[PRO].status = { ...OK };
    await restart();
    for (let i = 0; i < 3; i++) await tick();
    expect(proInstalls()).toEqual([]);
    w.reloadNow = { state: "ended", exitCode: 0 };
    await upTo(() => proOf().installed, "the Pro's install");
  });
});

describe("no step waits for ever", { timeout: 120_000 }, () => {
  test("3 days after the merge without a proof the fix is taken back, wherever it waits (R2)", async () => {
    w.macs[AIR].status = locked;
    await begin({}, [SENDER]);
    await step("installing");
    put({ ...only(), mergedAt: ago(3 * DAY - 30 * 60_000) });
    for (let i = 0; i < 3; i++) await tick();
    expect(only().step).toBe("installing");
    put({ ...only(), mergedAt: ago(3 * DAY) });
    await step("taking-back");
    expect(only().takeBack?.why).toBe("it could not be proved in 3 days");
  });

  test.each<[string, string[], RepairState["step"], string]>([
    ["proving", [PLUGIN], "proving", "it could not be proved in 3 days"],
    ["building, main in use", [PLUGIN], "building", "main stayed busy for 3 days"],
    ["reloading, a send that never ends", [PLUGIN], "reloading", "it could not be proved in 3 days"],
  ])("the 3 days hold for %s too (R2)", async (_, files, at, why) => {
    const wip = join(w.repo, "wip.txt");
    if (at === "building") fakes.afterWrite = async (s) => void (s.step === "building" && writeFileSync(wip, "x"));
    if (at === "reloading") {
      placeSend({ hostId: PRO, mac: "MacBook Pro" });
      w.macs[PRO].result = { state: "pending", code: null, pressed: null };
    }
    if (at === "proving") w.macs[AIR].status = locked;
    await begin({}, files);
    if (at === "proving") await reloaded();
    await upTo(() => only().step === at && (at !== "building" || only().mergeWaitSince !== null), at);
    put({ ...only(), mergedAt: ago(3 * DAY) });
    await step("taking-back");
    expect(only().takeBack?.why).toBe(why);
  });

  test("a reload bb knows nothing of is a failed one after 15 minutes, on the server that asked for it (R3)", async () => {
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length === 1, "the reload");
    w.reloadNow = { state: "unknown", exitCode: null };
    for (let i = 0; i < 12; i++) await tick(20);
    expect(only().step).toBe("reloading");
    await step("taking-back", 6);
    expect(only().takeBack?.why).toBe("the plugin did not start after the update");
  });

  test("on the new server it is over after 15 minutes (R3)", async () => {
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length === 1, "the reload");
    w.reloadNow = { state: "unknown", exitCode: null };
    await restart();
    for (let i = 0; i < 12; i++) await tick(20);
    expect([only().step, proofs()]).toEqual(["proving", []]);
    await upTo(() => proofs().length > 0, "the proving run", 6);
  });

  test("a reload bb calls running for ever is a failed one after 30 minutes, on the server that asked for it: it takes the fix back, then stops it (S3)", async () => {
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length === 1, "the reload");
    for (let i = 0; i < 27; i++) await tick(20);
    expect(only().step).toBe("reloading");
    expect(w.ran).toContain(`stop ${w.reloads[0]}`);
    await step("taking-back", 6);
    expect(only().takeBack?.why).toBe("the plugin did not start after the update");
    await upTo(() => w.reloads.length === 2, "the take-back's reload");
    for (let i = 0; i < 27; i++) await tick(20);
    expect(only().step).toBe("taking-back");
    await step("stuck", 6);
    expect(only().ending?.why).toBe("the plugin did not start after the update");
    expect(await canSend()).toMatchObject({ kind: "send" });
  });

  test("on the new server one that runs for ever is over after 30 minutes, and the repair goes on; a take-back too (S3)", async () => {
    w.macs[AIR].result = fails;
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length === 1, "the reload");
    await restart();
    for (let i = 0; i < 27; i++) await tick(20);
    expect([only().step, proofs()]).toEqual(["proving", []]);
    expect(w.ran).toContain(`stop ${w.reloads[0]}`);
    await upTo(() => proofs().length > 0, "the proving run", 6);
    await upTo(() => w.reloads.length === 2, "the take-back's reload");
    // Restarted well after the first stop, too: the 30 minutes are counted from the reload itself.
    for (let i = 0; i < 20; i++) await tick(20);
    await restart();
    for (let i = 0; i < 6; i++) await tick(20);
    expect(only().takeBack!.reloaded).toBeUndefined();
    await upTo(() => only().ending !== null, "the end", 12);
    expect(only().ending?.kind).toBe("taken-back");
  });

  test("a command of over 15 minutes ago on a Mac that is away does not hold the reload; a new one does (R5)", async () => {
    w.terminalState = "unknown";
    await begin({}, [PLUGIN]);
    const open = (at: string) => writeFileSync(join(repairsFolder(), "terminals.json"), JSON.stringify([{ hostId: AIR, id: "term_aaaaaaaaaa", at }]));
    open(ago(0));
    await step("reloading");
    for (let i = 0; i < 4; i++) await tick();
    expect(w.reloads).toEqual([]);
    open(ago(16 * 60_000));
    await upTo(() => w.reloads.length === 1, "the reload", 3);
    // Still known: nothing starts on that Mac until it is proved ended.
    expect(json("terminals.json")).toHaveLength(1);
  });

  test("a reload still running never holds up the revert, only the build after it (R5)", async () => {
    const s = await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length === 1, "the reload");
    const built = builds().length;
    await restart();
    put({ ...only(), mergedAt: ago(3 * DAY) });
    await upTo(() => only().takeBack?.reverted != null, "the revert");
    for (let i = 0; i < 2; i++) await tick();
    expect([tree() === tree(s.base), builds().length, only().takeBack!.built]).toEqual([true, built, false]);
    w.reloadNow = { state: "ended", exitCode: 0 };
    await upTo(() => only().takeBack!.built, "the build");
  });

  test("a reload bb refuses to start is undone at once and tried once more; twice takes the fix back, then stops it", async () => {
    let refusals = 0;
    w.onReload = () => {
      if (++refusals <= 1) throw new Error("bb did not start the terminal");
    };
    await begin({}, [PLUGIN]);
    await upTo(() => refusals === 1, "the first try");
    await upTo(() => only().reload === null || w.reloads.length === 1, "the step undone", 2);
    await upTo(() => w.reloads.length === 1, "the second try", 3);
    expect(only()).toMatchObject({ step: "reloading", reload: { terminalId: w.reloads[0] } });
    w.onReload = () => {
      throw new Error("bb did not start the terminal");
    };
    w.reloadNow = { state: "ended", exitCode: 1 };
    await step("stuck");
    expect(only()).toMatchObject({ takeBack: { why: "the plugin did not start after the update", built: true, reload: null }, ending: { why: "the plugin did not start after the update" } });
    expect(await canSend()).toMatchObject({ kind: "send" });
  });

  test("two refused reloads take the fix back", async () => {
    w.onReload = () => {
      throw new Error("bb did not start the terminal");
    };
    await begin({}, [PLUGIN]);
    await upTo(() => only().takeBack !== null, "the take-back");
    expect(only().takeBack?.why).toBe("the plugin did not start after the update");
  });
});

describe("the old sender goes back", { timeout: 120_000 }, () => {
  test.each(["unknown", "missing"] as const)("a Mac that is away (its terminal: %s) holds up neither the revert, the build, the other Mac nor the reload; it is told once (R4, S1)", async (says) => {
    await begin();
    await reloaded();
    await upTo(() => proOf().installed, "the installs");
    w.macs[PRO].result = fails;
    await upTo(() => only().step === "live", "live");
    airAway(says);
    await upTo(() => w.reloads.length === 2, "the take-back's reload");
    expect(tree()).toBe(tree(only().base));
    expect(only().takeBack).toMatchObject({ built: true, restored: [PRO] });
    await newServer();
    for (let i = 0; i < 40; i++) await tick(20);
    expect([only().step, only().takeBack!.restored]).toEqual(["taking-back", [PRO]]);
    w.macs[AIR].status = { ...OK };
    w.macs[PRO].status = locked;
    expect(await canSend()).toEqual(UPDATING_AIR);
    w.macs[PRO].status = { ...OK };
    const words = () => pushes().filter((p) => p.title === "Lessons: the Air has a test sender on it");
    expect(words()).toHaveLength(1);
    airBack();
    await upTo(() => only().ending !== null, "the end");
    expect(only()).toMatchObject({ ending: { kind: "taken-back" }, takeBack: { restored: [PRO, AIR] } });
    expect(words()).toHaveLength(1);
  });

  test("it goes back while the Mac is in use, but not while a send runs there; one on the other Mac is not waited for (R4)", async () => {
    w.macs[AIR].result = fails;
    w.macs[PRO].status = locked;
    await begin({}, [SENDER]);
    const paths: string[] = [];
    fakes.afterWrite = async (s) => {
      if (s.step !== "taking-back" || paths.length > 0) return;
      w.macs[AIR].status = { ...OK, idleSeconds: 1 };
      for (const m of [AIR, PRO]) w.macs[m].result = { state: "pending", code: null, pressed: null };
      paths.push(placeSend({}), placeSend({ hostId: PRO, mac: "MacBook Pro", bookingId: "third-2026-12" }));
    };
    await step("taking-back");
    await upTo(() => only().takeBack!.built, "the revert and its build");
    for (let i = 0; i < 3; i++) await tick();
    expect(airRestores()).toEqual([]);
    rmSync(paths[0]);
    await upTo(() => only().takeBack!.restored.includes(AIR), "the restore");
    rmSync(paths[1]);
  });

  test("a failed install on a Mac that then goes away does not hold up the revert (R4)", async () => {
    w.onTerminal = (t) => {
      if (t.hostId !== AIR || !t.command.includes("install.py")) return undefined;
      airAway();
      return { exitCode: 1, output: "FAILED: x" };
    };
    const s = await begin({}, [SENDER]);
    await upTo(() => only().takeBack?.built === true, "the take-back's build");
    expect(tree()).toBe(tree(s.base));
    expect(only().takeBack).toMatchObject({ why: "install failed on the Mac", restored: [] });
    expect(airOf().changing?.what).toBe("restore");
    airBack();
    await upTo(() => only().ending !== null, "the end");
    expect(airRestores()).toHaveLength(1);
  });

  test("a fix taken off main by hand goes on no other Mac (R6)", async () => {
    w.macs[PRO].status = locked;
    const s = await begin({}, [SENDER]);
    await step("live");
    main("revert", "--no-edit", s.ready!.commit);
    const head = main("rev-parse", "main");
    w.macs[PRO].status = { ...OK };
    await step("taking-back");
    await upTo(() => only().ending !== null, "the end");
    expect(proInstalls()).toEqual([]);
    expect(only()).toMatchObject({ takeBack: { reverted: head, restored: [AIR] }, ending: { kind: "taken-back" } });
    expect(airRestores()).toHaveLength(1);
  });

  test("main's sender went on since the merge: the Mac gets the reverted commit, not the old tree kept there (R7)", async () => {
    w.macs[AIR].result = fails;
    w.macs[PRO].status = locked;
    fakes.afterWrite = async (s) => {
      if (!airOf(s).installed) return;
      fakes.afterWrite = null;
      mainMoves("sender-app/sender/reply.py", "\n# other\n");
    };
    await begin({}, [SENDER]);
    await upTo(() => only().ending !== null, "the end");
    expect(only().takeBack?.restored).toEqual([AIR]);
    expect(airRestores()).toEqual([]);
    const { reverted } = only().takeBack!;
    expect(w.ran.some((r) => r.includes(" archive ") && r.includes(reverted!))).toBe(true);
    expect(airInstalls()).toHaveLength(2);
  });

  test("an old tree that is gone: the old commit is installed from git instead", async () => {
    w.macs[AIR].result = fails;
    await begin({}, [SENDER]);
    w.onTerminal = (t) => (t.command === `test -d lessons-sender-src.prev-repair-${ID}` ? { exitCode: 1, output: "" } : undefined);
    await upTo(() => only().ending !== null, "the end");
    expect(only()).toMatchObject({ ending: { kind: "taken-back" } });
    expect(airRestores()).toEqual([]);
    expect(airInstalls()).toHaveLength(2);
    expect(w.ran.some((r) => r.includes(" archive ") && r.includes(only().takeBack!.reverted!))).toBe(true);
  });

  test("an old commit whose install fails is tried again from git: what is kept there by then is the fix", async () => {
    w.macs[AIR].result = fails;
    await begin({}, [SENDER]);
    let [there, installsThere] = [false, 0];
    w.onTerminal = (t) => {
      if (t.command === `test -d lessons-sender-src.prev-repair-${ID}`) return { exitCode: there ? 0 : 1, output: "" };
      if (t.command.includes("install.py") && ++installsThere === 2) {
        there = true;
        return { exitCode: 1, output: "FAILED: x" };
      }
      return undefined;
    };
    await upTo(() => only().ending !== null, "the end");
    expect([airRestores(), airInstalls().length]).toEqual([[], 3]);
  });

  test("`clear` while the old sender is going back: the Mac stays held until that try is over (R10)", async () => {
    await conflict();
    await newServer();
    let [go, waiting]: [() => void, boolean] = [() => undefined, false];
    const { install } = fakes.runners as RepairRunners;
    const { terminal } = install;
    install.terminal = async (hostId, command, o) => {
      if (command !== RESTORE || waiting) return terminal(hostId, command, o);
      waiting = true;
      await new Promise<void>((ok) => (go = ok));
      return { exitCode: 1, output: "" };
    };
    await step("stuck");
    await upTo(() => waiting, "the restore");
    expect((await cli(["clear", ID])).stdout).toBe(`Repair ${ID} cleared. The old sender still has to go back on the Air.`);
    expect(await canSend()).toEqual(UPDATING_AIR);
    go();
    await until(() => airOf().changing?.now === false, "the end of the hold");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
    await upTo(() => airOf().changing === null, "the next try");
  });

  /** A take-back that main refuses: another commit rewrote the fix's own lines. */
  const conflict = async () => {
    w.macs[AIR].result = fails;
    w.macs[PRO].status = locked;
    fakes.afterWrite = async (s) => {
      if (!airOf(s).installed) return;
      fakes.afterWrite = null;
      writeFileSync(join(w.repo, PLUGIN), "export const rewritten = 4;\n");
      main("commit", "-qam", "other: rewritten");
    };
    await begin();
    await upTo(() => w.reloads.length > 0, "the reload");
  };

  test("stuck still puts the old sender back on every Mac that has the fix (R10)", async () => {
    await conflict();
    await newServer();
    await step("stuck");
    expect(only().takeBack?.reverted).toBeNull();
    await upTo(() => airRestores().length === 1, "the restore");
    await upTo(() => airOf().changing === null, "the end of the hold");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
    expect((await cli(["clear", ID])).stdout).toBe(`Repair ${ID} cleared.`);
  });

  test("a Mac stays held until its restore is done or `clear`; `clear` still owes it, and says so (R10)", async () => {
    await conflict();
    await newServer();
    fakes.afterWrite = async (s) => void (s.step === "taking-back" && airAway());
    await step("stuck");
    fakes.afterWrite = null;
    for (let i = 0; i < 3; i++) await tick();
    w.macs[AIR].status = { ...OK };
    expect(await canSend()).toEqual(UPDATING_AIR);
    expect((await cli(["clear", ID])).stdout).toBe(`Repair ${ID} cleared. The old sender still has to go back on the Air.`);
    // bb can't say yet that the last try's command there is over (N1).
    expect(await canSend()).toEqual(UPDATING_AIR);
    w.terminalState = "ended";
    await upTo(() => airOf().changing?.now === false, "the end of the hold");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
    await tick();
    expect(airRestores()).toEqual([]);
    airBack();
    await upTo(() => airRestores().length === 1, "the restore");
    await upTo(() => airOf().changing === null, "its end");
    expect(only()).toMatchObject({ step: "not-fixed", ending: { why: "cleared by hand" } });
    const count = w.terms.length;
    for (let i = 0; i < 2; i++) await tick();
    expect(w.terms).toHaveLength(count);
  });

  /** Stopped halfway, with the old sender still owed to the Air. */
  const LEFT = "raaaaaaaaaaaa";
  const stopped = (over: Partial<RepairState> = {}) => {
    const at = ago(3_600_000);
    const head = main("rev-parse", "main");
    writeHealth(macHealth(AIR), macHealth(PRO));
    // Only the Air can take a send.
    w.macs[PRO].status = locked;
    putOld(old(LEFT, {
      step: "stuck", startedAt: at, merged: { from: head, to: head, commits: [head] }, takeBack: { why: "x", reverted: null, built: false, restored: [], reload: null, confirmed: false },
      macs: [{ hostId: AIR, label: "Air", failing: true, passedBefore: false, installed: true, proved: "failed", provingSendId: null, changing: { what: "restore", why: null, at } }],
      ending: { kind: "stuck", why: "x", at }, ...over,
    }));
  };
  const back = `rsync -a -c --delete lessons-sender-src.prev-repair-${LEFT}/ lessons-sender-src/`;
  const backs = () => w.terms.filter((t) => t.command === back).length;
  const CLEARED = `Repair ${LEFT} cleared. The old sender still has to go back on the Air.`;

  test("`clear` while a command of an earlier try may still run there: held until it is known to be over (N1)", async () => {
    stopped();
    writeFileSync(join(repairsFolder(), "terminals.json"), JSON.stringify([{ hostId: AIR, id: "term_aaaaaaaaaa", at: ago(20 * 60_000) }]));
    w.terminalState = "unknown";
    await start();
    expect((await cli(["clear", LEFT])).stdout).toBe(CLEARED);
    expect(await canSend()).toEqual(UPDATING_AIR);
    for (let i = 0; i < 3; i++) await tick();
    expect(await canSend()).toEqual(UPDATING_AIR);
    expect(backs()).toBe(0);
    w.terminalState = "ended";
    await upTo(() => airOf().changing === null, "the old sender back");
    expect(backs()).toBe(1);
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
  });

  test("`clear` while a try looks whether the Mac is in use: the restore that follows runs on a held Mac (N1)", async () => {
    stopped();
    await start();
    let [go, atWork]: [() => void, boolean] = [() => undefined, false];
    const { install } = fakes.runners as RepairRunners;
    const { terminal } = install;
    install.terminal = async (hostId, command, o) => {
      if (command === back) {
        atWork = true;
        await new Promise<void>((ok) => (go = ok));
      }
      return terminal(hostId, command, o);
    };
    let looked = () => undefined as void;
    look.waiting = 0;
    look.until = new Promise<void>((ok) => (looked = ok));
    try {
      await tick();
      await until(() => look.waiting > 0, "the look");
      expect((await cli(["clear", LEFT])).stdout).toBe(CLEARED);
    } finally {
      look.until = null;
      looked();
    }
    await until(() => atWork, "the restore");
    expect(await canSend()).toEqual(UPDATING_AIR);
    go();
    await until(() => airOf().changing === null, "its end");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
  });

  test("`clear` with nothing running there: the hold ends at once, although the old sender can't go back, also when a trial owes it too (N1)", async () => {
    stopped({ trials: [trialOf({ state: "restoring", restoreSince: ago(3_600_000) })] });
    w.onTerminal = (t) => (t.command === back ? { exitCode: 1, output: "" } : undefined);
    await start();
    expect((await cli(["clear", LEFT])).stdout).toBe(CLEARED);
    // No minute goes by: `clear` starts the tries itself.
    await until(() => airOf().changing?.now === false && only().trials[0].now === false, "the end of the holds");
    expect(only()).toMatchObject({ macs: [{ changing: { what: "restore", cleared: true } }], trials: [{ state: "restoring", cleared: true }] });
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
    const tries = backs();
    await upTo(() => backs() > tries, "the next try");
    await until(() => airOf().changing?.now === false && only().trials[0].now === false, "the end of the holds");
    expect(await canSend()).toMatchObject({ kind: "send", hostId: AIR });
  });

  test("the old sender a cleared repair owes a Mac that is away does not delay the next repair's reload (S1)", async () => {
    const at = "2026-12-29T05:00:00.000Z";
    const head = main("rev-parse", "main");
    putOld(old("raaaaaaaaaaaa", {
      startedAt: at, merged: { from: head, to: head, commits: [head] }, takeBack: { why: "x", reverted: null, built: false, restored: [], reload: null, confirmed: false },
      macs: [{ hostId: AIR, label: "Air", failing: true, passedBefore: false, installed: true, proved: "failed", provingSendId: null, changing: { what: "restore", why: null, at, cleared: true } }],
      ending: { kind: "not-fixed", why: "cleared by hand", at },
    }));
    airAway("missing");
    await begin({}, [PLUGIN]);
    await upTo(() => w.reloads.length === 1, "the reload");
    // It was tried, and is still owed.
    expect(w.terms.some((t) => t.hostId === AIR)).toBe(true);
    expect(only().macs[0].changing?.what).toBe("restore");
  });

  test("a server cut off between bb's refusal and dropping its record: the next one drops it after a minute, and the reload goes on (S1)", async () => {
    w.terminalState = "missing";
    const at = ago(0);
    approved({}, [PLUGIN]);
    writeFileSync(join(repairsFolder(), "terminals.json"), JSON.stringify([{ hostId: AIR, id: "term_aaaaaaaaaa", at }]));
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await upTo(() => w.reloads.length === 1, "the reload", 6);
    expect(Date.now() - Date.parse(at)).toBeGreaterThanOrEqual(60_000);
    expect(json("terminals.json")).toEqual([]);
  });

  test("a start bb gave no answer to keeps its record for a minute, `missing` or not (S1)", async () => {
    await begin({}, [SENDER]);
    airAway("missing");
    const { install } = fakes.runners as RepairRunners;
    const { terminal } = install;
    let asked = 0;
    install.terminal = async (hostId, command, o) => {
      await terminal(hostId, command, o);
      asked++;
      throw new Error("bb did not answer");
    };
    w.macs[AIR].status = { ...OK };
    await upTo(() => asked > 0, "the first command");
    await until(() => airOf().changing?.what === "restore", "the failed install");
    expect(json("terminals.json")).toHaveLength(1);
  });

  test("a trial of the next repair waits for the old sender a cleared one still owes that Mac", async () => {
    const at = "2026-12-29T05:00:00.000Z";
    const head = main("rev-parse", "main");
    const id = "raaaaaaaaaaaa";
    const check = `test -d lessons-sender-src.prev-repair-${id}`;
    const s = await working();
    putOld(old(id, {
      startedAt: at, merged: { from: head, to: head, commits: [head] }, takeBack: { why: "x", reverted: null, built: false, restored: [], reload: null, confirmed: false },
      macs: [{ hostId: AIR, label: "Air", failing: true, passedBefore: false, installed: true, proved: "failed", provingSendId: null, changing: { what: "restore", why: null, at, cleared: true } }],
      ending: { kind: "not-fixed", why: "cleared by hand", at },
    }));
    const now = (which: string) => states().find((x) => x.id === which)!;
    w.onTerminal = (t) => (t.command === check ? { exitCode: null, output: "" } : undefined);
    fix(s);
    await ai("try", "air");
    await upTo(() => now(s.id).trials[0]?.waitWhy === "another test run", "the wait");
    for (let i = 0; i < 2; i++) await tick();
    expect(airInstalls()).toEqual([]);
    w.onTerminal = () => undefined;
    await upTo(() => now(s.id).trials[0].state === "done", "the trial");
    expect(now(id).macs[0].changing).toBeNull();
    const words = w.terms.map((t) => t.command);
    expect(words.lastIndexOf(check)).toBeLessThan(words.findIndex((c) => c.includes(`prev-repair-${s.id}`)));
    expect(now(s.id).trials[0].end?.outcome).toBe("pass");
  });
});
