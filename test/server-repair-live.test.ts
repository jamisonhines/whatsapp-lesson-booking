// Going live: merge, build, install, reload, and what is left after.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { RepairState } from "../src/repair";
import type { RepairRunners } from "../src/repair-runners";
import { fakes, AIR, PRO, THREAD, YES, OK, git, w, repairsFolder, start, tick, states, only, put, pushes, told, ai, sends, view, macHealth, broken, writeHealth, placeSend, working, fix, lastTrial, trialDone, say, failure, old, putOld, trialOf } from "./helpers/repair-world";
import { ID, RELOAD, SENDER, PLUGIN, main, subjects, tree, upTo, step, airOf, proOf, airInstalls, proInstalls, builds, settled, proofs, passes, canSend, approved, begin, newServer, reloaded, mainMoves } from "./helpers/repair-live-world";

describe("going live", { timeout: 120_000 }, () => {
  test("go live: merge, build, install on both Macs, reload, prove", async () => {
    const s = await working();
    git(s.worktree, "config", "user.name", "T");
    fix(s, { file: PLUGIN, text: "export const y = 2;\n" });
    const commit = fix(s);
    const before = tree();
    await ai("try", "air");
    await trialDone();
    [w.ran, w.terms] = [[], []];
    let atReload: RepairState | null = null;
    w.onReload = () => (atReload = only());
    await ai("ready", "WhatsApp moved its search box. The box is found by its place.");
    await upTo(() => w.reloads.length === 1, "the reload", 25);
    const order = w.ran.filter((r) => /merge --ff-only|^bb plugin|install\.py|^reload/.test(r)).map((r) => r.replace(/^git .*(merge --ff-only).* ([0-9a-f]{40})$/, "$1 $2"));
    expect(order).toEqual([`merge --ff-only ${commit}`, "bb plugin build .", expect.stringMatching(/^terminal: .*install\.py/), "install.py", `reload: ${RELOAD}`]);
    expect(main("rev-parse", "main")).toBe(commit);
    // The Pro's came from main's new commit in git, never from the copy.
    expect(w.ran.some((r) => r.startsWith("git") && r.includes("archive") && r.includes(`${w.repo} archive`) && r.includes(commit))).toBe(true);
    expect(atReload).toMatchObject({ step: "reloading", merged: { from: s.base, to: commit }, reload: { terminalId: w.reloads[0] } });
    expect(atReload!.merged!.commits).toHaveLength(2);
    expect(w.reloads[0]).toMatch(/^term_[2-9a-kmnp-z]{10}$/);
    expect(w.terms.at(-1)).toMatchObject({ hostId: PRO, command: RELOAD });
    expect(new Set(w.terms.map((t) => t.id)).size).toBe(w.terms.length);
    await newServer();
    await upTo(() => proOf().proved === "pass", "both Macs proved");
    expect(only()).toMatchObject({ step: "live", ending: null });
    // The failing Mac first. A proving run is the daily check's own, not a trial: only it proves the version.
    expect(sends().filter((c) => c.input.trial === undefined).map((c) => [c.hostId, c.input.dry])).toEqual([[AIR, true], [PRO, true]]);
    expect(proofs().map((r) => r.repair)).toEqual([undefined, undefined]);
    expect(w.reloads).toHaveLength(1);
    expect(tree()).not.toBe(before);
    // Nothing but test runs ever left.
    expect(sends().every((c) => c.input.dry === true)).toBe(true);
  });

  test("the reload waits only for the failing Mac; the other one can send until it is its turn", async () => {
    w.macs[PRO].status = { ...OK, idleSeconds: 10 };
    const holdsAt: string[] = [];
    w.onTerminal = (t) => {
      if (t.command.includes("install.py")) holdsAt.push(only().step);
      return undefined;
    };
    await begin();
    await reloaded();
    expect(holdsAt).toEqual(["installing"]);
    expect(proInstalls()).toEqual([]);
    expect([airOf().installed, proOf().installed]).toEqual([true, false]);
    await step("live");
    expect(proInstalls()).toEqual([]);
    expect(proofs().map((r) => r.hostId)).toEqual([AIR]);
    w.macs[AIR].status = { ...OK, locked: true };
    expect(await canSend()).toMatchObject({ kind: "ask" });
    w.macs[AIR].status = { ...OK };
    w.macs[PRO].status = { ...OK };
    await upTo(() => proOf().proved === "pass", "the Pro's proof");
    expect(proInstalls()).toHaveLength(1);
    w.macs[AIR].status = { ...OK, locked: true };
    expect(await canSend()).toMatchObject({ kind: "send", hostId: PRO });
  });

  test("an install waits for a send that runs, also one that may still press", async () => {
    w.macs[AIR].result = { state: "pending", code: null, pressed: null };
    const path = placeSend({ bookingId: "other-2026-12", hostId: PRO, mac: "MacBook Pro", state: "unknown", code: "no_reply" });
    w.macs[PRO].result = { state: "pending", code: null, pressed: null };
    await begin({}, [SENDER]);
    await step("installing");
    for (let i = 0; i < 3; i++) await tick();
    expect([airInstalls(), proInstalls()]).toEqual([[], []]);
    rmSync(path);
    [w.macs[AIR].result, w.macs[PRO].result] = [passes, passes];
    await upTo(() => airOf().installed && proOf().installed, "the installs");
  });

  test("never reloads while a send runs", async () => {
    const path = placeSend({ hostId: PRO, mac: "MacBook Pro" });
    w.macs[PRO].result = { state: "pending", code: null, pressed: null };
    await begin({}, [PLUGIN]);
    await step("reloading");
    for (let i = 0; i < 5; i++) await tick();
    expect([w.reloads, only().reload]).toEqual([[], null]);
    rmSync(path);
    w.macs[PRO].result = passes;
    await upTo(() => w.reloads.length === 1, "the reload", 3);
  });

  test("a send that starts just before the reload is seen after it is on disk; during a reload no send starts", async () => {
    await begin({}, [PLUGIN]);
    let path = "";
    fakes.afterWrite = async (s) => {
      if (s.reload !== null && path === "") {
        w.macs[PRO].result = { state: "pending", code: null, pressed: null };
        path = placeSend({ hostId: PRO, mac: "MacBook Pro" });
      }
    };
    await upTo(() => path !== "", "the reload's write");
    await upTo(() => only().reload === null, "the reload put off");
    await tick();
    expect(w.reloads).toEqual([]);
    rmSync(path);
    w.macs[PRO].result = passes;
    await upTo(() => w.reloads.length === 1, "the reload", 3);
    expect(await canSend()).toMatchObject({ kind: "none", reason: expect.stringMatching(/^Updating the sender on the /) });
    await newServer();
    // Held until its terminal is found over.
    expect(await canSend()).toMatchObject({ kind: "none" });
    await upTo(() => only().reload?.over === true, "the reload's end");
    await step("live");
    expect(await canSend()).toMatchObject({ kind: "send" });
  });

  test("a build thread's edit on main holds the build and the reload", async () => {
    const wip = join(w.repo, "wip.txt");
    fakes.afterWrite = async (s) => {
      if (s.step === "building" && s.mergeWaitSince === null) writeFileSync(wip, "x");
    };
    await begin({}, [PLUGIN]);
    await upTo(() => only().step === "building" && only().mergeWaitSince !== null, "the wait");
    for (let i = 0; i < 16; i++) await tick(20);
    expect(builds()).toEqual([]);
    fakes.afterWrite = async (s) => {
      if (s.step === "reloading" && s.mergeWaitSince === null && s.reload === null) writeFileSync(wip, "x");
    };
    rmSync(wip);
    await upTo(() => only().step === "reloading" && only().mergeWaitSince !== null, "the wait before the reload", 20);
    expect(builds()).toHaveLength(1);
    for (let i = 0; i < 16; i++) await tick(20);
    expect(w.reloads).toEqual([]);
    expect((await view()).lines.at(-1)!.text).toBe("Putting the Air's fix live: waiting for other work on the plugin to finish.");
    fakes.afterWrite = null;
    rmSync(wip);
    await upTo(() => w.reloads.length === 1, "the reload", 20);
    expect(builds()).toHaveLength(1);
  });

  test("main with uncommitted work waits, and tells once after 6 hours", async () => {
    const wip = join(w.repo, "wip.txt");
    writeFileSync(wip, "x");
    await begin({}, [PLUGIN]);
    await upTo(() => only().mergeWaitSince !== null, "the wait");
    const looks = () => w.ran.filter((r) => r.includes("status --porcelain --untracked-files=normal")).length;
    const first = looks();
    for (let i = 0; i < 30; i++) await tick(40);
    // Every 15 minutes.
    expect(looks() - first).toBeGreaterThanOrEqual(1);
    expect(looks() - first).toBeLessThanOrEqual(2);
    expect([only().step, pushes()]).toEqual(["merging", []]);
    put({ ...only(), mergeWaitSince: new Date(Date.now() - 6 * 3_600_000).toISOString() });
    for (let i = 0; i < 3; i++) await tick();
    expect(pushes()).toEqual([{ title: "Lessons: a fix is waiting", body: `A fix for the Air has waited 6 hours to go live because other work on the plugin is not finished. Repair ${ID}.` }]);
    rmSync(wip);
    await upTo(() => only().merged !== null, "the merge", 16);
  });

  test("main busy for 3 days ends it as not fixed; main is untouched", async () => {
    writeFileSync(join(w.repo, "wip.txt"), "x");
    const head = main("rev-parse", "main");
    await begin({ mergeWaitSince: "2026-12-27T05:59:00.000Z" }, [PLUGIN]);
    await step("not-fixed");
    expect(only().ending).toMatchObject({ kind: "not-fixed", why: "main stayed busy for 3 days" });
    expect(main("rev-parse", "main")).toBe(head);
  });

  test("main moved: rebase once and check again", async () => {
    const s = approved({}, [SENDER]);
    const base = mainMoves("test/x.test.ts", "// more\n");
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await upTo(() => only().merged !== null, "the merge");
    const now = only();
    expect(w.reviews).toHaveLength(1);
    expect(now).toMatchObject({ rebased: true, base, strikes: 0, merged: { from: base } });
    expect(now.merged!.to).not.toBe(s.ready!.commit);
    expect(now.reviewed[now.merged!.to]).toBeDefined();
    expect(main("rev-parse", "main")).toBe(now.merged!.to);
    expect(main("merge-base", "--is-ancestor", base, "main")).toBe("");
    expect(w.threadCalls.filter((c) => c.startsWith("tell"))).toEqual([]);
  });

  test("main moved under the sender: back to a live thread, whose commands work again", async () => {
    approved({}, [SENDER]);
    mainMoves("sender-app/README.md");
    mainMoves("sender-app/sender/reply.py", "\n# other\n");
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await step("working");
    await upTo(() => told().length === 1, "the message");
    expect(told()).toEqual(["Main moved under your fix. Run a trial again, then say ready."]);
    // Its thread was never stopped.
    expect(w.threadCalls.filter((c) => !c.startsWith("tell"))).toEqual([]);
    expect(only()).toMatchObject({ rebased: true, merged: null, stale: [AIR] });
    [w.terms, w.ran] = [[], []];
    expect((await ai("try", "air")).exitCode).toBe(0);
    await upTo(() => lastTrial().state === "done", "the trial");
    // The old tree kept by the trial before is from before main's sender moved: gone before a new one is kept.
    const words = w.terms.map((t) => t.command);
    expect(words.findIndex((c) => c.startsWith(`rm -rf lessons-sender-src.prev-repair-${ID} `))).toBeGreaterThanOrEqual(0);
    expect(words.findIndex((c) => c.startsWith("rm -rf"))).toBeLessThan(words.findIndex((c) => c.startsWith("test -d")));
    expect(only().stale).toEqual([]);
    expect((await ai("ready", "WhatsApp moved its search box, found by its place.")).exitCode).toBe(0);
    await upTo(() => only().merged !== null, "the merge");
    await upTo(() => w.threadCalls.includes(`archive ${THREAD}`), "the thread's end");
    expect(told().at(-1)).toMatch(/^The checks passed for/);
  });

  test("an old tree from before main moved is never put back: when it can't be dropped, nothing was installed", async () => {
    await begin({ step: "working", ready: null, changes: null, stale: [AIR] }, [SENDER]);
    w.onTerminal = (t) => (t.command.startsWith("rm -rf") ? { exitCode: 1, output: "" } : undefined);
    expect((await ai("try", "air")).exitCode).toBe(0);
    await upTo(() => lastTrial().state === "done", "the trial");
    expect(await say()).toContain("clean failed on the Mac");
    expect(w.terms.filter((t) => /^rsync -a -c --delete lessons-sender-src\.prev|install\.py/.test(t.command))).toEqual([]);
    expect(only().stale).toEqual([AIR]);
    w.onTerminal = () => undefined;
    expect((await ai("try", "air")).exitCode).toBe(0);
    await upTo(() => only().trials.length === 3 && lastTrial().state === "done", "the next trial");
    expect([await say(), only().stale]).toEqual([expect.stringContaining("pass"), []]);
  });

  test("main moved and the fix does not apply on it: not fixed", async () => {
    approved({}, [PLUGIN]);
    const head = mainMoves(PLUGIN, "export const other = 3;\n");
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await step("not-fixed");
    expect(only().ending?.why).toBe("main moved and the fix does not apply on it");
    expect(main("rev-parse", "main")).toBe(head);
  });

  test("the checks refusing the moved fix go back to the thread", async () => {
    approved({}, [PLUGIN]);
    mainMoves("test/x.test.ts", "// more\n");
    writeHealth(broken(AIR), macHealth(PRO));
    w.answer = YES;
    await start();
    await step("working");
    await upTo(() => told().length === 1, "the message");
    expect(told()[0]).toMatch(/^The checks failed for [0-9a-f]{7}: check 4: It loosens the header proof\. You have one more go/);
    expect(only()).toMatchObject({ strikes: 1, merged: null });
  });

  test("a commit made after the checks is never merged unchecked", async () => {
    const s = approved({}, [PLUGIN]);
    appendFileSync(join(s.worktree, PLUGIN), "export const late = 1;\n");
    git(s.worktree, "commit", "-qam", `fix(repair ${ID}): late`);
    const tip = git(s.worktree, "rev-parse", "HEAD");
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await upTo(() => only().merged !== null, "the merge");
    expect(w.reviews).toHaveLength(1);
    expect(only()).toMatchObject({ merged: { to: tip } });
    expect(only().reviewed[tip]).toBeDefined();
  });

  test("a merge resumed after a restart takes its commits from the branch", async () => {
    const s = approved({}, [SENDER, PLUGIN]);
    const list = main("rev-list", "--reverse", `${s.base}..repair/${ID}`).split("\n");
    // Merged, and the server died before it could write so.
    main("merge", "-q", "--ff-only", `repair/${ID}`);
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    await upTo(() => only().merged !== null, "the merge");
    expect(only().merged).toEqual({ from: s.base, to: s.ready!.commit, commits: list });
    expect(list).toHaveLength(2);
    expect(w.ran.some((r) => r.includes("merge --ff-only"))).toBe(false);
  });

  test.each<[string, Partial<RepairState>, string]>([
    ["a change to the page", { changes: { sender: false, plugin: true, page: true, tests: ["test/x.test.ts"] } }, "It changes what you see on the page or in a command."],
    ["a failure of over a day", { failure: { ...failure(), at: "2026-12-29T05:00:00.000Z" }, changes: { sender: false, plugin: true, page: false, tests: ["test/x.test.ts"] } }, "Sending from the Air was broken for more than a day."],
    ["a Mac broken for days, whose newest failure is fresh", { brokenSince: "2026-12-27T05:00:00.000Z", changes: { sender: false, plugin: true, page: false, tests: ["test/x.test.ts"] } }, "Sending from the Air was broken for more than a day."],
    ["a changed test", { changes: { sender: false, plugin: true, page: false, tests: ["test/x.test.ts"] } }, "A test was changed to follow WhatsApp."],
  ])("%s is worth one push after it goes live", async (_, over, because) => {
    await begin(over, [PLUGIN]);
    await reloaded();
    expect(pushes()).toEqual([]);
    await upTo(() => proOf().proved === "pass", "both proofs");
    for (let i = 0; i < 3; i++) await tick();
    expect(pushes()).toEqual([{ title: "Lessons: fixed by itself", body: `WhatsApp moved its search box. ${because}` }]);
  });

  test("a sender-only change is proved with no reload", async () => {
    await begin({}, [SENDER]);
    await upTo(() => proOf().proved === "pass", "both proofs");
    expect([w.reloads, airInstalls().length, proInstalls().length]).toEqual([[], 1, 1]);
  });

  test("a rehearsal repair installs and proves on its own Mac only", async () => {
    await begin({ rehearsal: true });
    await reloaded();
    await step("live");
    for (let i = 0; i < 3; i++) await tick();
    expect([airInstalls().length, proInstalls()]).toEqual([1, []]);
    expect(proofs().map((r) => r.hostId)).toEqual([AIR]);
  });

  test("clean-up removes the copy, the branch and what the installs left, and keeps the change in the record", async () => {
    const s = await begin({}, [SENDER]);
    await upTo(() => only().treesRemoved !== undefined, "the clean-up", 20);
    expect(settled(only())).toBe(true);
    expect(existsSync(s.worktree)).toBe(false);
    expect(main("branch", "--list", `repair/${ID}`)).toBe("");
    expect(w.threadCalls).toContain(`archive ${THREAD}`);
    expect(w.terms.filter((t) => t.command === `rm -rf lessons-sender-src.prev-repair-${ID} lessons-sender-src.prev-repair-${ID}.part .lessons-repair/${ID}*`).map((t) => t.hostId), JSON.stringify(w.fake.harness.inspection.logEntries)).toEqual([AIR]);
    const md = readFileSync(join(repairsFolder(), `${ID}.md`), "utf8");
    expect(md).toContain("+SPARE_0 = 1");
    const count = w.terms.length;
    for (let i = 0; i < 3; i++) await tick();
    expect(w.terms).toHaveLength(count);
    // Main keeps the fix.
    expect(subjects()[0]).toBe(`fix(repair ${ID}): part 0`);
  });

  test("a not-fixed repair keeps its copy for 7 days", async () => {
    const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const s = await begin({ step: "not-fixed", ending: { kind: "not-fixed", why: "6 trials used", at: at(6.9) } }, [SENDER]);
    for (let i = 0; i < 3; i++) await tick();
    expect(existsSync(s.worktree)).toBe(true);
    put({ ...only(), ending: { kind: "not-fixed", why: "6 trials used", at: at(7.1) } });
    await upTo(() => only().copyRemoved !== undefined, "the clean-up", 20);
    expect([existsSync(s.worktree), main("branch", "--list", `repair/${ID}`)]).toEqual([false, ""]);
    expect(readFileSync(join(repairsFolder(), `${ID}.md`), "utf8")).toContain("+SPARE_0 = 1");
  });

  test("a not-fixed branch with a private word is deleted at once", async () => {
    const s = await working();
    fix(s, { message: `fix(repair ${s.id}): the chat of Quist opens` });
    await ai("ready", "The search box has a new name.");
    await upTo(() => told().length === 1, "the strike");
    await ai("give-up", "the scan refuses my message");
    await upTo(() => only().copyRemoved !== undefined, "the clean-up");
    expect([existsSync(s.worktree), main("branch", "--list", s.branch)]).toEqual([false, ""]);
    // What the scan flagged is not kept in the record, which a command prints.
    const record = readFileSync(join(repairsFolder(), `${s.id}.md`), "utf8");
    expect(record).not.toContain("+SEARCH_SPARE_");
    expect(record).toContain("The change is not kept here: the checks found something private in it.");
    const shown = (await w.fake.harness.behavior.runCli(["repair", "--json"])).stdout!;
    expect(JSON.parse(shown).repairs[0].leaks).toBe(true);
    expect(JSON.parse(shown).repairs[0].ready ?? {}).not.toHaveProperty("text");
    expect((await view()).lines.some((l) => l.text.includes("could not be fixed by itself"))).toBe(true);
  });

  test("a trial still owed its old sender on a Mac keeps going live off it", async () => {
    putOld(old("raaaaaaaaaaaa", { trials: [trialOf({ state: "restoring", restoreSince: "2026-12-30T05:59:00.000Z" })] }));
    w.onTerminal = (t) => (t.command === "test -d lessons-sender-src.prev-repair-raaaaaaaaaaaa" ? { exitCode: null, output: "" } : undefined);
    approved({}, [SENDER]);
    writeHealth(broken(AIR), macHealth(PRO));
    await start();
    const mine = () => states().find((s) => s.id === ID)!;
    await upTo(() => proOf(mine()).installed, "the Pro's install");
    for (let i = 0; i < 2; i++) await tick();
    expect(airInstalls()).toEqual([]);
    w.onTerminal = () => undefined;
    await upTo(() => airOf(mine()).installed, "the Air's install");
  });

  test("an install on this Mac is not ended by the look for one a restart left behind", async () => {
    let go: () => void = () => undefined;
    let ends = 0;
    const r = fakes.runners as RepairRunners;
    r.local.ended = async () => {
      ends++;
      return w.groupOver;
    };
    const { run } = r.install;
    let waiting = false;
    r.install.run = async (cmd, args, o) => {
      const out = await run(cmd, args, o);
      if (args.includes("install.py")) {
        waiting = true;
        await new Promise<void>((ok) => (go = ok));
      }
      return out;
    };
    await begin({}, [SENDER]);
    await upTo(() => waiting, "the Pro's install");
    for (let i = 0; i < 3; i++) await tick();
    expect(ends).toBe(0);
    go();
    await upTo(() => proOf().installed, "the install");
  });
});
