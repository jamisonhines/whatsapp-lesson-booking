// The repair through the plugin: a failed daily check starts one hidden, muted, locked-down thread.
import { SEND_REPLY_TEXT_ONLY } from "../src/send-words";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fileLock, lockPath } from "../src/repair-lock";
import type { RepairRunners } from "../src/repair-runners";
import { fakes, AIR, PRO, THREAD, git, w, settingsMd, own, repairsFolder, start, restart, sleep, until, tick, ticksUntil, states, only, json, seen, sdk, spawns, pushes, cli, ai, health, rows, view, macHealth, broken, writeHealth, placeSend, working, failure, old, putOld, changeNumber } from "./helpers/repair-world";

describe("what starts a repair", { timeout: 60_000 }, () => {
  test("a newly failed Mac with a repairable failure starts one repair", async () => {
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    let stepAtCopy: string | null = null;
    const { run } = (fakes.runners as RepairRunners).gate;
    (fakes.runners as RepairRunners).gate.run = async (cmd, args, o) => {
      if (args.includes("add") && args.includes("worktree") && args.includes("-b")) stepAtCopy = only().step;
      return run(cmd, args, o);
    };
    await ticksUntil(() => only()?.step === "working", "the thread");
    const s = only();
    expect(stepAtCopy).toBe("starting");
    expect(s.worktree).toBe(join(w.dir, "home", "Copies", "bb-plugin-lessons", `repair-${s.id}`));
    expect(w.ran).toContain(`git -c core.quotePath=true -C ${w.repo} worktree add -b repair/${s.id} ${s.worktree} main`);
    expect(existsSync(join(repairsFolder(), `${s.id}.guard.py`))).toBe(true);
    expect(spawns()).toHaveLength(1);
    expect(spawns()[0]).toMatchObject({ projectId: "prj_1", visibility: "hidden", permissionMode: "auto", model: "opus", title: "Lessons repair Air 2026-12-30", environment: { type: "host", hostId: PRO, workspace: { type: "unmanaged", path: s.worktree } } });
    const prompt = spawns()[0].prompt as string;
    expect(prompt).toContain("- Detail: tries=2");
    expect(prompt).not.toContain("CLAUDE.local.md,");
    expect(readFileSync(join(repairsFolder(), `${s.id}.md`), "utf8")).toContain(prompt);
    // Muted before anything else is said to or asked of it.
    const paths = sdk().calls.filter((c) => c.path.startsWith("threads.") || c.path === "plugins.callRpc");
    const at = paths.findIndex((c) => c.path === "threads.spawn");
    expect(paths[at + 1]).toMatchObject({ path: "plugins.callRpc", args: [{ pluginId: "push-notifications", method: "threadNotifications.set", input: { threadId: THREAD, level: "muted" } }] });
    expect(s).toMatchObject({ kind: "plugin", threadId: THREAD, base: git(w.repo, "rev-parse", "main"), macs: [{ hostId: AIR, failing: true, passedBefore: false }, { hostId: PRO, failing: false, passedBefore: true }] });
    expect(seen().seen[AIR]).toBe("2026-12-30T05:30:00.000Z");
    expect(statSync(join(repairsFolder(), "private-words.json")).mode & 0o777).toBe(0o600);
    expect(json("private-words.json")).toEqual({ words: ["Zebulon", "Quist"], digits: ["5010559"] });
    // The same failure is handled once.
    await tick();
    await tick();
    expect(spawns()).toHaveLength(1);
    expect(states()).toHaveLength(1);
    expect(pushes()).toEqual([]);
  });

  test("a failure that comes while a repair runs is looked at again later", async () => {
    await working();
    writeHealth(broken(AIR), broken(PRO, "no_result", "relaunch"));
    await tick();
    await tick();
    expect(states()).toHaveLength(1);
    expect(seen().seen[PRO]).toBeUndefined();
    expect((await ai("give-up", "the box is gone from the screen")).exitCode).toBe(0);
    await ticksUntil(() => states().length === 2 && states()[1].step === "working", "the Pro's repair");
    expect(states()[1].failure).toMatchObject({ hostId: PRO, code: "no_result" });
  });

  test("both Macs failing the same way share one repair", async () => {
    await working();
    writeHealth(broken(AIR), broken(PRO));
    await ticksUntil(() => only().also.length === 1, "the Pro in the same repair");
    expect(only().also[0].hostId).toBe(PRO);
    expect(only().macs.every((m) => m.failing)).toBe(true);
    await until(() => seen().seen[PRO] !== undefined);
    await tick();
    expect(spawns()).toHaveLength(1);
    // The Air's own failure, found again by a later check, is the one being repaired.
    writeHealth(broken(AIR, "chat_not_found", "open_chat", "2026-12-30T06:03:00.000Z"), broken(PRO));
    await ticksUntil(() => seen().seen[AIR] === "2026-12-30T06:03:00.000Z", "the later run marked seen");
    expect(only().also).toHaveLength(1);
  });

  test("a person failure starts no repair and pushes once", async () => {
    writeHealth(broken(AIR, "no_accessibility", null), macHealth(PRO));
    await start();
    await ticksUntil(() => pushes().length === 1, "the push");
    await tick();
    await tick();
    expect(pushes()).toEqual([{ title: "Lessons: the Air needs you", body: "Turn Lessons Sender back on in System Settings, Privacy and Security, Accessibility. Sending from the Air waits until then." }]);
    expect(spawns()).toEqual([]);
    expect(states()).toEqual([]);
    expect((await view()).lines.filter((l) => l.warn && l.text.startsWith("The Air needs you:"))).toHaveLength(1);
    // A pass forgets it, so the next time it is told again.
    writeHealth({ ...macHealth(AIR), passAt: new Date().toISOString() }, macHealth(PRO));
    await ticksUntil(() => Object.keys(json("told.json") ?? {}).length === 0, "the forgotten key");
  });

  test("a check refused because of the test booking starts no repair, and the push says what to do", async () => {
    const m = broken(AIR, "refused", null);
    writeHealth({ ...m, failed: { ...m.failed!, detail: SEND_REPLY_TEXT_ONLY } }, macHealth(PRO));
    await start();
    await ticksUntil(() => pushes().length === 1, "the push");
    await tick();
    await tick();
    expect(pushes()).toEqual([{ title: "Lessons: the Air needs you", body: "Take the reply tag off the test booking's chat. The Air can't be checked until then." }]);
    expect([spawns(), states()]).toEqual([[], []]);
    expect((await view()).lines.map((l) => l.text)).toContain("The Air needs you: take the reply tag off the test booking's chat.");
  });

  test("with no test number the check goes on, no repair starts, and one settings line says why", async () => {
    const why = 'repair needs your test number: add number: "+..." under health_check (see the README).';
    changeNumber("");
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    for (let i = 0; i < 3; i++) await tick();
    expect([spawns(), states(), pushes()]).toEqual([[], [], []]);
    const out = (await cli([])).stdout!;
    expect(out.split("\n").filter((l) => l.includes("test number"))).toEqual([`settings.md: ${why}`]);
    // The check's own line, and the repair's.
    const plain = { text: "No test number is set, so the check goes to the booking's client, whoever that is.", warn: false };
    expect((await view()).lines.filter((l) => l.text.includes("test number"))).toEqual([plain, { text: `Repair is off: settings.md: ${why}`, warn: false }]);
    expect(await cli(["start", "air"])).toMatchObject({ exitCode: 1, stderr: "Repair is off in settings.md." });
    // With repair off only the check says it.
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: false"));
    changeNumber("");
    expect((await cli([])).stdout).not.toContain("test number");
    expect((await view()).lines.filter((l) => l.text.includes("test number"))).toEqual([plain]);
  });

  test("a push that reaches no channel is not counted as told; with no push plugin nothing breaks", async () => {
    let channels: string[] = [];
    w.rpc = () => ({ ok: true, channels });
    writeHealth(broken(AIR, "no_accessibility", null), macHealth(PRO));
    await start();
    await ticksUntil(() => pushes().length >= 2, "a second try");
    expect(json("told.json")).toBeNull();
    channels = ["web"];
    await ticksUntil(() => json("told.json") !== null, "told");
    w.rpc = () => {
      throw Object.assign(new Error("no such plugin"), { code: "plugin_not_found" });
    };
    writeHealth(broken(AIR, "no_accessibility", null), broken(PRO, "no_accessibility", null));
    await tick();
    await tick();
    expect(Object.keys(json("told.json"))).toHaveLength(1);
  });

  test("tell notices: no push, and the refusal still shows; the third repair of the day is refused and pushed once", async () => {
    const today = (id: string, step: string) => old(id, { startedAt: "2026-12-30T04:00:00.000Z", failure: { ...failure(), step }, ending: { kind: "not-fixed", why: "cleared by hand", at: "2026-12-30T04:30:00.000Z" } });
    putOld(today("raaaaaaaaaaaa", "a"), today("rbbbbbbbbbbbb", "b"));
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: true\nper_day: 2\ntell: notices"));
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => seen().refused.length === 1, "the refusal");
    expect(seen()).toMatchObject({ seen: { [AIR]: "2026-12-30T05:30:00.000Z" }, refused: [{ reason: "cap" }] });
    await tick();
    expect(pushes()).toEqual([]);
    expect((await view()).lines).toContainEqual({ text: "Repair: no more repairs today (2 a day). The Air still fails (chat did not open).", warn: true });
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: true\nper_day: 2"));
    await ticksUntil(() => pushes().length === 1, "the push");
    await tick();
    expect(pushes()).toHaveLength(1);
    expect(pushes()[0].title).toBe("Lessons: no more repairs today");
    expect(spawns()).toEqual([]);
  });

  test("the same failure twice in 3 days, or a fix taken back, waits for a person", async () => {
    putOld(old("raaaaaaaaaaaa", {}), old("rbbbbbbbbbbbb", {}));
    writeHealth(broken(AIR), broken(PRO));
    putOld(old("rcccccccccccc", { failure: failure(PRO), ending: { kind: "taken-back", why: "x", at: "2026-12-29T20:00:00.000Z" } }));
    await start();
    await ticksUntil(() => seen().refused.length === 2, "both refusals");
    expect(seen().refused.map((r) => r.reason)).toEqual(["twice", "taken-back"]);
    await ticksUntil(() => pushes().length === 2, "both pushes");
    expect(pushes().map((p) => p.title)).toEqual(["Lessons: the same failure keeps coming back", "Lessons: a fix was taken back"]);
    expect(spawns()).toEqual([]);
  });

  test("repair off or health_check off: nothing", async () => {
    writeHealth(broken(AIR), macHealth(PRO));
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: false"));
    await start();
    await tick();
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: true", false));
    await tick();
    writeFileSync(join(w.root, "settings.md"), settingsMd(null));
    await tick();
    // A real send that fails marks nothing either (I3).
    placeSend({ state: "handed" });
    w.macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false };
    await restart();
    await until(() => rows()[0].state === "failed", "the send's end");
    // Looked at before the next minute: a check that started would have taken the mark away again.
    await sleep(300);
    expect(health().macs[AIR].dueSoon).toBeNull();
    w.macs[AIR].result = { state: "dry", code: "dry_stop", pressed: false };
    expect(await cli(["start", "air"])).toMatchObject({ exitCode: 1, stderr: "Repair is off in settings.md." });
    expect([states(), spawns(), pushes(), seen().seen]).toEqual([[], [], [], {}]);
  });

  test("no thread without the lock-down", async () => {
    git(w.repo, "rm", "-rq", "repair-workspace");
    git(w.repo, "commit", "-qm", "gone");
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => only()?.step === "not-fixed" && pushes().length === 1, "the failed start");
    expect(only().ending?.why).toContain("The repair's lock-down is missing");
    expect(pushes()[0]).toMatchObject({ title: "Lessons: the Air's sender is broken" });
    await tick();
    await tick();
    expect([spawns().length, states().length, pushes().length]).toEqual([0, 1, 1]);
  });

  test("a lock-down that is not as it should be, starts no thread (I7)", async () => {
    fakes.afterFolder = (worktree) => {
      const path = join(worktree, ".claude", "settings.json");
      writeFileSync(path, readFileSync(path, "utf8").replace('"matcher": "*"', '"matcher": "Bash"'));
    };
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => only()?.step === "not-fixed", "the refused start");
    expect(only().ending?.why).toContain("The repair's lock-down is missing");
    expect(spawns()).toEqual([]);
  });

  test("a thread that was started just before a restart is stopped and archived", async () => {
    const at = "2026-12-30T05:50:00.000Z";
    const s = old("raaaaaaaaaaaa", { step: "starting", startedAt: at, stepAt: at, ending: null, threadId: null });
    putOld(s);
    w.threadList = () => [{ id: "thr_other", environmentPath: join(w.dir, "elsewhere"), archivedAt: null }, { id: "thr_orphan", environmentPath: s.worktree, archivedAt: null }];
    writeHealth(macHealth(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => w.threadCalls.length > 0, "the thread's end");
    expect(only()).toMatchObject({ step: "not-fixed", ending: { why: "bb restarted" } });
    await tick();
    expect(w.threadCalls).toEqual(["stop thr_orphan", "archive thr_orphan"]);
    expect(sdk().callsTo("threads.list")[0][0]).toMatchObject({ includeHidden: true });
  });

  test("a source that is not this repo, and no primaryHostId, refuse the start", async () => {
    w.source = "path:/elsewhere";
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => only()?.step === "not-fixed", "the refused start");
    expect(only().ending?.why).toBe("repair repo is not the folder bb loads the plugin from.");
    w.source = "git:https://example.com/x";
    expect((await cli(["start", "air"])).stderr).toBe("repair repo is not the folder bb loads the plugin from.");
    w.source = `path:${w.repo}`;
    w.primary = null;
    expect((await cli(["start", "air"])).stderr).toBe("bb's server Mac is not known (primaryHostId), so no thread was started.");
    // By hand, a setting that is wrong makes no record.
    expect(states()).toHaveLength(1);
    expect(spawns()).toEqual([]);
  });

  test("a failed mute archives the thread; a missing push plugin does not stop the start", async () => {
    w.rpc = (method) => {
      if (method === "threadNotifications.set") throw Object.assign(new Error("no"), { code: "forbidden" });
      return { ok: true, channels: ["web"] };
    };
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => only()?.step === "not-fixed", "the failed start");
    expect(only().ending?.why).toBe("The repair thread could not be muted.");
    await until(() => w.threadCalls.length === 2, "the thread's end");
    expect(w.threadCalls).toEqual([`stop ${THREAD}`, `archive ${THREAD}`]);
    w.rpc = () => {
      throw Object.assign(new Error("off"), { code: "plugin_not_running" });
    };
    expect((await cli(["start", "air"])).stdout).toMatch(/^Repair r[a-z2-7]{12} started for the Air\. Thread thr_repair1\.$/);
    expect(states().map((s) => s.step).sort()).toEqual(["not-fixed", "working"]);
  });

  test("by hand: start needs a failed last run, and is refused from the repair's thread", async () => {
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    expect((await cli(["start"])).stderr).toBe('Say which Mac, for example "bb lessons repair start air"');
    expect((await cli(["start", "pro"])).stderr).toBe("Nothing to repair: the Pro's last check did not fail.");
    expect((await cli(["start", "imac"])).stderr).toContain('No Mac called "imac"');
    expect((await cli(["start", "air"])).stdout).toMatch(/^Repair r[a-z2-7]{12} started for the Air\. Thread thr_repair1\.$/);
    expect((await cli(["start", "air"])).stderr).toBe(`A repair is already running (repair ${only().id}).`);
    expect((await ai("start", "air")).stderr).toBe("bb lessons repair start can't be run by the repair itself.");
  });

  test("two starts at once make one repair", async () => {
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    const out = await Promise.all([cli(["start", "air"]), cli(["start", "air"]), tick()]);
    expect([out[0].exitCode, out[1].exitCode].sort()).toEqual([0, 1]);
    expect(spawns()).toHaveLength(1);
  });

  test("clear lets repairs start again; clear is refused from the repair's thread", async () => {
    putOld(old("raaaaaaaaaaaa", { step: "stuck", threadId: "thr_stuck", failure: { ...failure(), step: "other" }, ending: { kind: "stuck", why: "the take-back did not apply", at: "2026-12-29T06:00:00.000Z" } }));
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await tick();
    await tick();
    expect([spawns(), seen().seen]).toEqual([[], {}]);
    expect((await cli(["clear", "raaaaaaaaaaaa"], "thr_stuck")).stderr).toBe("bb lessons repair clear can't be run by the repair itself.");
    expect((await cli(["clear", "raaaaaaaaaaaa"])).stdout).toBe("Repair raaaaaaaaaaaa cleared.");
    expect(states()[0]).toMatchObject({ step: "not-fixed", ending: { kind: "not-fixed", why: "cleared by hand" } });
    expect((await cli(["clear", "raaaaaaaaaaaa"])).stderr).toBe("Repair raaaaaaaaaaaa is not stopped halfway.");
    await ticksUntil(() => states().length === 2 && states()[1].step === "working", "the next repair");
    // Told once, while it was stopped; clearing it by hand tells nobody.
    expect(pushes().map((p) => p.title)).toEqual(["Lessons: a repair stopped halfway"]);
  });

  test("git's notes of old copies are tidied at a start only when a repair is on record (A11)", async () => {
    writeHealth(macHealth(AIR), macHealth(PRO));
    await start();
    await tick();
    const prunes = () => w.ran.filter((r) => r.includes("worktree prune")).length;
    expect(prunes()).toBe(0);
    putOld(old("raaaaaaaaaaaa", {}));
    await restart();
    await until(() => prunes() === 1, "the tidying");
  });

  test("a repair knows since when its Mac is broken: the first failed run after its last pass (A8)", async () => {
    const air = broken(AIR);
    writeHealth(air, macHealth(PRO));
    const run = (at: string, outcome: "pass" | "failed") => ({ ...air.failed!, at, outcome });
    writeFileSync(join(own(), "health.json"), JSON.stringify({ ...health(), runs: [run("2026-12-20T05:00:00.000Z", "failed"), run("2026-12-26T05:00:00.000Z", "pass"), run("2026-12-27T05:00:00.000Z", "failed"), air.failed] }));
    await start();
    await ticksUntil(() => only()?.step === "working", "the start");
    expect(only().brokenSince).toBe("2026-12-27T05:00:00.000Z");
  });

  test("automatic starts wait while a planted rehearsal fault is on main", async () => {
    const commit = (message: string) => git(w.repo, "commit", "-q", "--allow-empty", "-m", message);
    commit("rehearsal: plant a search box fault");
    commit("docs: something else");
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await tick(200);
    await tick(200);
    expect([states(), seen().seen]).toEqual([[], {}]);
    // It says so, quietly (A12), and only while repairs would start.
    const line = { text: "Repair: a planted test fault is on main, so no repair starts by itself.", warn: false };
    expect((await view()).lines).toContainEqual(line);
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: false"));
    expect((await view()).lines).not.toContainEqual(line);
    writeFileSync(join(w.root, "settings.md"), settingsMd());
    expect((await cli(["start", "pro", "--rehearsal"])).exitCode).toBe(0);
    expect(only()).toMatchObject({ rehearsal: true, failure: { hostId: PRO, code: "rehearsal", step: "rehearsal" } });
    // A trial puts main's sender back, and main holds the planted fault: the other Mac never gets it.
    expect((await ai("try", "air")).stderr).toBe("This repair is a rehearsal: it is tried on the Pro only.");
    await ai("give-up", "only a rehearsal");
    commit(`fix(repair ${only().id}): the search box again`);
    await ticksUntil(() => states().length === 2, "the automatic start");
    expect(states()[1]).toMatchObject({ rehearsal: false, failure: { hostId: AIR } });
  });

  test("a fix that was taken back does not count: the planted fault is still on main (R14)", async () => {
    const commit = (message: string) => git(w.repo, "commit", "-q", "--allow-empty", "-m", message);
    const head = () => git(w.repo, "rev-parse", "HEAD");
    commit("rehearsal: plant a search box fault");
    commit("fix(repair rgggggggggggg): the search box again");
    const fixed = head();
    commit(`Revert "fix(repair rgggggggggggg): the search box again"\n\nThis reverts commit ${fixed}.`);
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    for (let i = 0; i < 3; i++) await tick(100);
    expect(states()).toEqual([]);
    // The take-back itself taken back: the fix stands again.
    commit(`Reapply "fix(repair rgggggggggggg): the search box again"\n\nThis reverts commit ${head()}.`);
    await ticksUntil(() => states().length === 1, "the automatic start");
  });

  test("the planted fault itself taken back: repairs start again", async () => {
    const commit = (message: string) => git(w.repo, "commit", "-q", "--allow-empty", "-m", message);
    commit("rehearsal: plant a search box fault");
    commit(`Revert "rehearsal: plant a search box fault"\n\nThis reverts commit ${git(w.repo, "rev-parse", "HEAD")}.`);
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => states().length === 1, "the automatic start");
  });

  test("a start cut off by a restart ends, and a watchdog repair is never driven by the server", async () => {
    const at = "2026-12-30T05:50:00.000Z";
    const dog = old("rdddddddddddd", { kind: "watchdog", step: "working", startedAt: at, stepAt: at, ending: null, threadId: "thr_dog", failure: { ...failure(), code: "plugin_down", step: null } });
    putOld(dog, old("raaaaaaaaaaaa", { step: "starting", startedAt: at, stepAt: at, ending: null, threadId: null }));
    writeHealth(broken(AIR, "no_result", "wake"), macHealth(PRO));
    await start();
    await until(() => states().some((s) => s.id === "raaaaaaaaaaaa" && s.step === "not-fixed"));
    for (let i = 0; i < 3; i++) await tick();
    expect(json("rdddddddddddd.json")).toEqual(dog);
    // It counts as the one that is running.
    expect((await cli(["start", "air"])).stderr).toBe("A repair is already running (repair rdddddddddddd).");
    expect(spawns()).toEqual([]);
    expect((await cli(["try", "air"], "thr_dog")).stderr).toBe("Only the repair's own thread can do that.");
  });
});

describe("what the watchdog is given", { timeout: 60_000 }, () => {
  test("the server writes the config every tick with on, the claude path and the review model", async () => {
    // A command found on this server's PATH goes in with its full path: the automation's PATH is shorter.
    const bin = join(w.dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    process.env.PATH = `${bin}:${process.env.PATH}`;
    writeHealth(macHealth(AIR), macHealth(PRO));
    await start();
    await ticksUntil(() => json("watchdog-config.json") !== null, "the config");
    const first = json("watchdog-config.json");
    expect(first).toEqual({
      on: true, repo: w.repo, ownData: own(), project: "prj_1", model: "opus", claudePath: join(bin, "claude"), reviewModel: "opus", serverHost: PRO,
      scan: null, perDay: 3, tell: "push", timeZone: "Asia/Dubai", tests: "gate", settings: join(w.root, "settings.md"), writtenAt: first.writtenAt,
    });
    expect(statSync(join(repairsFolder(), "watchdog-config.json")).mode & 0o777).toBe(0o600);
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: false"));
    await tick();
    expect(json("watchdog-config.json")).toMatchObject({ on: false, claudePath: join(bin, "claude") });
    expect(json("watchdog-config.json").writtenAt > first.writtenAt).toBe(true);
    // The daily check off is off too: no repair starts without it.
    writeFileSync(join(w.root, "settings.md"), settingsMd("on: true", false));
    await tick();
    expect(json("watchdog-config.json").on).toBe(false);
  });

  test("no repair starts while the watchdog is at work; it starts once that is done", async () => {
    writeHealth(broken(AIR), macHealth(PRO));
    const watchdog = fileLock(lockPath(own(), "drive"));
    expect(watchdog.enter()).toBe(true);
    await start();
    for (let i = 0; i < 3; i++) await tick();
    expect(states()).toEqual([]);
    expect(seen().seen[AIR]).toBeUndefined();
    expect(await cli(["start", "air"])).toMatchObject({ exitCode: 1, stderr: "The watchdog is repairing the plugin. Try again in a few minutes." });
    watchdog.leave();
    await ticksUntil(() => only()?.step === "working", "the thread");
    // And the server keeps no lock while it waits.
    expect(watchdog.enter()).toBe(true);
    watchdog.leave();
  });
});
