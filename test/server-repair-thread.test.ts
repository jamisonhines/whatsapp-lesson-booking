// The repair's thread: its commands, and the trials on a Mac.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { begin } from "../src/health";
import { TEST_NUMBER_OTHER } from "../src/send-words";
import { newSendId, textHash, type SendRow } from "../src/sends";
import { freshWorld, AIR, PRO, JID, THREAD, VERSIONS, TESTING, YES, OK, git, w, own, start, restart, sleep, until, tick, ticksUntil, only, put, json, pushes, told, cli, ai, health, sends, rows, view, macHealth, broken, writeHealth, placeSend, placeCreate, working, fix, lastTrial, trialDone, say, old, putOld, trialOf, openPastGuest, phonesRead, otherClient } from "./helpers/repair-world";

describe("the thread's commands", { timeout: 60_000 }, () => {
  test("the AI's commands are refused from any other thread", async () => {
    await working();
    for (const words of [["look", "air"], ["try", "air"], ["result", "t1"], ["test"], ["ready", "a good long text"], ["give-up", "why"]]) {
      expect(await cli(words, "thr_other")).toMatchObject({ exitCode: 1, stderr: "Only the repair's own thread can do that." });
      expect(await cli(words)).toMatchObject({ exitCode: 1, stderr: "Only the repair's own thread can do that." });
    }
    expect(only()).toMatchObject({ step: "working", trials: [], tests: [] });
  });

  test("the server's own .claude settings do not make the copy dirty", async () => {
    const s = await working();
    expect(existsSync(join(s.worktree, ".claude", "settings.json"))).toBe(true);
    appendFileSync(join(s.worktree, "src/x.ts"), "// more\n");
    for (const words of [["try", "air"], ["test"], ["ready", "a good long text"]]) expect((await ai(...words)).stderr).toBe("Commit your change first: git status shows changes not committed.");
    git(s.worktree, "checkout", "-q", "src/x.ts");
    expect((await ai("try", "air", "--fast")).stderr).toBe("That flag is not one of --no-search, --no-scroll, --close-window, --hard-recovery.");
    expect((await ai("try", "air")).exitCode).toBe(0);
    expect((await ai("try", "air")).stderr).toBe(`A trial is already running (${lastTrial().id}).`);
    expect((await ai("ready", "a good long text")).stderr).toBe(`A trial is already running (${lastTrial().id}).`);
  });

  test("look gives the failing runs and the Mac's evidence", async () => {
    await working();
    const out = JSON.parse((await ai("look", "air")).stdout!);
    const { sendId } = health().macs[AIR].failed!;
    expect(out).toMatchObject({ failure: { code: "chat_not_found", step: "open_chat" }, failing: [{ sendId, step: "open_chat", code: "chat_not_found", detail: "tries=2", versions: VERSIONS }], lastPass: null, versionsNow: { whatsapp: "27.1.19", macos: "14.5" }, evidence: { log: ["2026-12-30 10:00:00,000 step open_chat failed"] } });
    expect(w.calls.filter((c) => c.method === "repairLook")).toMatchObject([{ hostId: AIR, input: { send_ids: [sendId], log_lines: 80 } }]);
  });

  test("a detail that names a client never reaches the thread or a push", async () => {
    writeHealth(broken(AIR, "chat_not_found", "open_chat", "2026-12-30T05:30:00.000Z", "found Zebulon"), macHealth(PRO));
    await start();
    await ticksUntil(() => only()?.step === "working");
    expect(only().failure.detail).toBeNull();
    // The Mac's own results have the detail too (I5).
    w.macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false, fail: { step: "open_chat", code: "chat_not_found", detail: "saw Quist first" } };
    const look = (await ai("look", "air")).stdout!;
    expect(look).not.toMatch(/Zebulon|Quist/);
    expect(JSON.parse(look).evidence.results[0].result.fail).toEqual({ step: "open_chat", code: "chat_not_found", detail: null });
    await ai("try", "air");
    await trialDone();
    const result = (await cli(["result", lastTrial().id, "--json"], THREAD)).stdout!;
    expect(result).not.toMatch(/Zebulon|Quist/);
    expect(JSON.parse(result).result.fail).toEqual({ step: "open_chat", code: "chat_not_found", detail: null });
    // One that names nobody stays.
    w.macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false, fail: { step: "open_chat", code: "chat_not_found", detail: "tries=2" } };
    expect((await ai("look", "air")).stdout).toContain("tries=2");
  });

  test("log lines and the measure lose what names a client, and keep the rest (BM1)", async () => {
    await working();
    w.log = ["2026-12-30 10:00:00,000 step open_chat failed", "2026-12-30 10:00:01,000 name=Zebulon", "2026-12-30 10:00:02,000 job x_555010559"];
    w.macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false, measure: { count: 3, same: true, word: "header", deep: [{ who: "Quist", at: 7 }, 999555010559], Zebulon: 1 } };
    const seen = JSON.parse((await ai("look", "air")).stdout!).evidence;
    expect(seen.log).toEqual(["2026-12-30 10:00:00,000 step open_chat failed"]);
    expect(seen.results[0].result.measure).toEqual({ count: 3, same: true, word: "header", deep: [{ who: null, at: 7 }, null] });
  });

  test("try returns a trial id at once, then checks, installs, runs and puts the old sender back", async () => {
    const s = await working();
    const commit = fix(s);
    const before = readFileSync(join(own(), "health.json"), "utf8");
    w.ran = [];
    const out = await ai("try", "air", "--no-search");
    const { id } = lastTrial();
    expect(out.stdout).toBe(`Trial ${id} on the Air started. Read it with: bb lessons repair result ${id}`);
    expect(w.reviews).toEqual([]);
    expect(await say()).toBe(`Trial ${id} on the Air: checking the change.`);
    // A later commit and an edit in the copy are not what is tried.
    appendFileSync(join(s.worktree, "sender-app/sender/ax.py"), "\nLATER_MARK = 1\n");
    await trialDone();
    expect(await say()).toBe(`Trial ${id} on the Air: pass.`);
    expect(w.reviews).toHaveLength(1);
    expect(w.reviews[0]).toContain("+SEARCH_SPARE_");
    expect(w.reviews[0]).toContain("The test run on the Air failed: chat did not open (code chat_not_found, step open_chat).");
    // The review before any of the branch's code, then the pack, the install, the send, and the old tree back.
    expect(w.ran.indexOf("review")).toBeLessThan(w.ran.indexOf("sandbox"));
    const steps = w.ran.filter((l) => l.startsWith("terminal: ") || l.startsWith("write")).map((l) => l.replace("terminal: ", ""));
    expect(steps.map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual(["printf %s", `write ${AIR}`, "base64 -D", "test -d", "mkdir .lessons-repair/" + `${s.id}-1`, "cd lessons-sender-src", "cd \"Library/Application", "test -d", "rsync -a", "cd lessons-sender-src", "diff -r"]);
    expect(new Set(w.terms.map((t) => t.id)).size).toBe(w.terms.length);
    const tried = execFileSync("/usr/bin/tar", ["-xzOf", "-", "sender-app/sender/ax.py"], { input: Buffer.from(w.written, "base64"), maxBuffer: 1e8 }).toString();
    expect(tried).toBe(`${git(w.repo, "show", `${commit}:sender-app/sender/ax.py`)}\n`);
    expect(tried).not.toContain("LATER_MARK");
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toMatchObject({ hostId: AIR, input: { dry: true, trial: true, test: { no_search: true }, chat_jid: JID, text: "Lessons Sender test run. Nothing is sent." } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ repair: s.id, dry: true });
    expect(rows()[0].health).toBeUndefined();
    expect(readFileSync(join(own(), "health.json"), "utf8")).toBe(before);
    expect(only()).toMatchObject({ strikes: 0, reviewed: { [commit]: expect.any(String) }, trials: [{ commit, installed: false, restoreSince: null, sendId: rows()[0].send_id, end: { outcome: "pass" } }] });
    expect(json("terminals.json")).toEqual([]);
    const full = JSON.parse((await w.fake.harness.behavior.runCli(["repair", "result", id, "--json"], { threadId: THREAD })).stdout!);
    expect(full).toMatchObject({ trial: { id }, result: { state: "dry", code: "dry_stop" } });
    expect(w.calls.filter((c) => c.method === "sendResult").at(-1)!.input).toMatchObject({ measure: true });
  });

  test("a trial goes to the test booking's own number, never to a past guest whose chat is open", async () => {
    openPastGuest();
    fix(await working());
    await ai("try", "air");
    await trialDone();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ chat: "g1", dry: true });
    expect(phonesRead()).toEqual(["999555010559"]);
  });

  test("a trial is refused, and opens no chat, when the test booking's client is not the test number", async () => {
    fix(await working());
    otherClient();
    await ai("try", "air");
    await trialDone();
    expect(lastTrial().end).toMatchObject({ outcome: "failed", code: "refused", detail: TEST_NUMBER_OTHER });
    expect([sends(), rows(), phonesRead()]).toEqual([[], [], []]);
  });

  test("a second try of the same commit skips the review; the server's Mac installs from an export", async () => {
    const s = await working();
    const commit = fix(s);
    await ai("try", "air");
    await trialDone();
    w.ran = [];
    await ai("try", "pro");
    expect(lastTrial().state).toBe("waiting");
    await trialDone();
    expect(await say()).toContain("on the Pro: pass.");
    expect(w.reviews).toHaveLength(1);
    const main = git(w.repo, "rev-parse", "main");
    expect(w.ran.filter((l) => l === "install.py" || l.includes(" archive ")).map((l) => /[0-9a-f]{40}/.exec(l)?.[0] ?? l)).toEqual([commit, "install.py", main, "install.py"]);
    expect(w.terms.every((t) => t.hostId === AIR)).toBe(true);
  });

  test("a try refused by the checks is a strike shown by result; a second one ends the repair", async () => {
    const s = await working();
    fix(s);
    w.answer = YES;
    await ai("try", "air");
    await trialDone();
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Air: refused at check 4: It loosens the header proof.`);
    expect(only()).toMatchObject({ step: "working", strikes: 1 });
    expect([sends(), w.written, w.terms]).toEqual([[], "", []]);
    fix(s);
    await ai("try", "air");
    await ticksUntil(() => only().step === "not-fixed", "the end");
    expect(only()).toMatchObject({ strikes: 2, ending: { kind: "not-fixed", why: "checks failed twice: check 4: It loosens the header proof." } });
    await until(() => told().length === 1);
    expect(told()).toEqual(["The checks failed again: It loosens the header proof. The repair ends here as not fixed."]);
    expect(await say()).toContain("refused at check 4");
    await ticksUntil(() => pushes().length === 1, "the push");
    await tick();
    expect(pushes()).toEqual([{ title: "Lessons: the Air's sender is broken", body: `The repair could not fix it (chat did not open). Sending from the Air may not work. Ask a build thread to look at repair ${s.id}.` }]);
  });

  test("a trial of an unchanged branch installs nothing; the seventh trial is refused", async () => {
    await working();
    for (let i = 0; i < 6; i++) {
      expect((await ai("try", "air", ...(i === 0 ? ["--hard-recovery"] : []))).exitCode).toBe(0);
      if (i < 5) await trialDone();
    }
    expect([w.reviews, w.terms, w.written, w.ran.includes("install.py")]).toEqual([[], [], "", false]);
    expect(sends().length).toBeGreaterThanOrEqual(5);
    await ticksUntil(() => lastTrial().state === "done");
    // The branch's head passed its last trial, so six trials used do not end the repair.
    expect(only().step).toBe("working");
    expect((await ai("try", "air")).stderr).toBe("No trials left (6 of 6 used).");
  });

  test("six trials without a pass end the repair", async () => {
    const s = await working();
    put({ ...only(), trials: Array.from({ length: 6 }, (_, i) => trialOf({ id: `taaaaaaaaaaa${"abcdef"[i]}`, state: "done", installed: false, end: { outcome: "failed", code: "chat_not_found", step: "open_chat", detail: null }, endedAt: s.startedAt })) });
    await ticksUntil(() => only().step === "not-fixed");
    expect(only().ending?.why).toBe("6 trials used");
  });

  test("a trial waits for the Pro to be untouched for 4 minutes and says why", async () => {
    await working();
    w.macs[PRO].status = { ...OK, idleSeconds: 200 };
    await ai("try", "pro");
    await ticksUntil(() => lastTrial().waitWhy !== null);
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Pro: waiting for the Pro (in use).`);
    const worked = only().workMs;
    await trialDone();
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Pro: interrupted (not ready).`);
    expect(Date.parse(lastTrial().endedAt!) - Date.parse(lastTrial().startedAt)).toBeGreaterThanOrEqual(10 * 60_000);
    // Waiting for a Mac is not the AI's time.
    expect(only().workMs - worked).toBeLessThanOrEqual(60_000);
    expect(sends()).toEqual([]);
  });

  test("a trial waits while an app keeps the Pro's screen on, and says why", async () => {
    await working();
    w.macs[PRO].status = { ...OK, screenHeld: true };
    await ai("try", "pro");
    await ticksUntil(() => lastTrial().waitWhy !== null);
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Pro: waiting for the Pro (in use: an app keeps its screen on, like a video or a call).`);
    expect(sends()).toEqual([]);
    w.macs[PRO].status = { ...OK };
    await trialDone();
    expect(await say()).toContain("pass");
  });

  test("a trial waits while a send runs", async () => {
    await working();
    const now = new Date().toISOString();
    const row: SendRow = { send_id: newSendId(), bookingId: "other-2026-12", hostId: PRO, mac: "MacBook Pro", chatJid: "999000111@s.whatsapp.net", text: "Hi", textHash: textHash("Hi"), dry: false, createdAt: now, handedAt: now, state: "handed", code: null, finishedAt: null };
    mkdirSync(join(own(), "sends"), { recursive: true });
    const path = join(own(), "sends", `${row.send_id}.json`);
    writeFileSync(path, JSON.stringify(row));
    await ai("try", "air");
    await ticksUntil(() => lastTrial().waitWhy !== null);
    expect(lastTrial()).toMatchObject({ state: "waiting", waitWhy: "a send is running" });
    writeFileSync(path, JSON.stringify({ ...row, state: "sent" }));
    await trialDone();
    expect(await say()).toContain("pass");
  });

  test("a send that starts while the trial looks at the Mac is seen after the hold: nothing is installed under it", async () => {
    const s = await working();
    fix(s);
    const now = new Date().toISOString();
    const row: SendRow = { send_id: newSendId(), bookingId: "other-2026-12", hostId: AIR, mac: "MacBook Air", chatJid: "999000111@s.whatsapp.net", text: "Hi", textHash: textHash("Hi"), dry: false, createdAt: now, handedAt: now, state: "handed", code: null, finishedAt: null };
    const path = join(own(), "sends", `${row.send_id}.json`);
    mkdirSync(join(own(), "sends"), { recursive: true });
    await ai("try", "air");
    w.onStatus = () => {
      w.onStatus = () => undefined;
      writeFileSync(path, JSON.stringify(row));
    };
    await ticksUntil(() => lastTrial().waitWhy === "a send is running", "the trial back to waiting");
    expect(lastTrial().state).toBe("waiting");
    expect([w.terms, sends()]).toEqual([[], []]);
    writeFileSync(path, JSON.stringify({ ...row, state: "sent" }));
    await trialDone();
    expect(await say()).toContain("pass");
  });

  test("a send or a group make that may still press counts as busy, before and after the hold (I2)", async () => {
    const s = await working();
    fix(s);
    // Before the hold.
    const maybe = placeSend({ state: "unknown", code: "no_reply" });
    await ai("try", "air");
    // The checks first, with no minutes going by: an old send can press no more, and then it is not waited for.
    await tick();
    await until(() => lastTrial().state === "waiting", "the checks", 1500);
    await ticksUntil(() => lastTrial().state === "waiting" && lastTrial().waitWhy !== null, "the wait");
    expect(lastTrial().waitWhy).toBe("a send is running");
    rmSync(maybe);
    const cut = placeSend({ state: "unknown", code: "stopped_mid_send" });
    await tick();
    expect(lastTrial()).toMatchObject({ state: "waiting", waitWhy: "a send is running" });
    rmSync(cut);
    const group = placeCreate({ state: "unknown", code: "stopped_mid_create" });
    await ticksUntil(() => lastTrial().waitWhy === "a group is being made", "the group");
    rmSync(group);
    // Between the look and the hold.
    for (const place of [() => placeSend({ state: "unknown", code: "no_reply" }), () => placeCreate({ state: "unknown", code: "no_reply" })]) {
      let path = "";
      w.onStatus = () => {
        if (lastTrial().state !== "waiting") return;
        w.onStatus = () => undefined;
        path = place();
      };
      const why = place.toString().includes("placeSend") ? "a send is running" : "a group is being made";
      await ticksUntil(() => path !== "" && lastTrial().state === "waiting" && lastTrial().waitWhy === why, "the trial back to waiting");
      expect([w.terms, sends()]).toEqual([[], []]);
      rmSync(path);
    }
    // Old enough, it can press no more.
    placeSend({ state: "unknown", code: "no_reply", createdAt: "2026-12-30T05:00:00.000Z" });
    await trialDone();
    expect(await say()).toContain("pass");
  });

  test("a restore already owed does not wait for a send that may still press (I2)", async () => {
    putOld(old("raaaaaaaaaaaa", { trials: [trialOf({ state: "restoring", restoreSince: "2026-12-30T05:00:00.000Z" })] }));
    placeSend({ hostId: PRO, mac: "MacBook Pro", state: "unknown", code: "no_reply" });
    writeHealth(macHealth(AIR), macHealth(PRO));
    await start();
    await until(() => only().trials[0].state === "done", "the restore");
  });

  test("a send or a group make that is still being started, with no row yet, is waited for (I7)", async () => {
    const s = await working();
    fix(s);
    for (const [argv, why] of [[["send-test", "van-2026-12", "pro"], "a send is running"], [["group", "make-test", "van-2026-12", "pro"], "a group is being made"]] as const) {
      let go = () => {};
      const wait = new Promise<void>((r) => (go = r));
      let asked = 0;
      w.onRead = w.onStatus = () => {
        asked++;
        return wait;
      };
      const starting = w.fake.harness.behavior.runCli([...argv]);
      await until(() => asked > 0, "the start under way");
      if (only().trials.length === 0) await ai("try", "air");
      await ticksUntil(() => lastTrial().state === "waiting" && lastTrial().waitWhy === why, why);
      expect(w.terms).toEqual([]);
      w.onRead = w.onStatus = () => undefined;
      go();
      await starting;
      for (const r of rows()) writeFileSync(join(own(), "sends", `${r.send_id}.json`), JSON.stringify({ ...r, state: "dry" }));
      const creates = join(own(), "creates");
      if (existsSync(creates)) rmSync(creates, { recursive: true });
      // Held back until the next of the two is looked at.
      w.macs[AIR].status = { ...OK, locked: true };
    }
    w.macs[AIR].status = { ...OK };
    await trialDone();
    expect(await say()).toContain("pass");
  });

  test("a group make or a health run that starts during the look is seen after the hold (I7)", async () => {
    const s = await working();
    fix(s);
    await ai("try", "air");
    let done = false;
    w.onStatus = () => {
      if (done || lastTrial().state !== "waiting") return;
      done = true;
      placeCreate({});
    };
    await ticksUntil(() => done && lastTrial().waitWhy === "a group is being made", "the group");
    expect(w.terms).toEqual([]);
    rmSync(join(own(), "creates"), { recursive: true });
    done = false;
    w.onStatus = () => {
      if (done || lastTrial().state !== "waiting") return;
      done = true;
      writeHealth(broken(AIR), begin(macHealth(PRO), "asked", VERSIONS, new Date()));
    };
    await ticksUntil(() => done && lastTrial().waitWhy === "another test run", "the health run");
    expect(w.terms).toEqual([]);
    w.onStatus = () => undefined;
    writeHealth(broken(AIR), macHealth(PRO));
    await trialDone();
    expect(await say()).toContain("pass");
  });

  test("a trial that finds a health run on the other Mac waits again, the old sender back, and is not used up", async () => {
    const s = await working();
    fix(s);
    let begun = false;
    w.onTerminal = (t) => {
      if (!begun && t.command.includes("shasum -a 256") && t.command.startsWith("cd ")) {
        begun = true;
        writeHealth(broken(AIR), begin(macHealth(PRO), "asked", VERSIONS, new Date()));
      }
      return undefined;
    };
    await ai("try", "air");
    await ticksUntil(() => begun && lastTrial().state === "waiting", "the trial back to waiting");
    expect(lastTrial()).toMatchObject({ installed: false, end: null, waitWhy: "another test run" });
    expect(w.terms.some((t) => t.command.startsWith("diff -r"))).toBe(true);
    expect(sends()).toEqual([]);
    writeHealth(broken(AIR), macHealth(PRO));
    await trialDone();
    expect(only().trials).toHaveLength(1);
    expect(await say()).toContain("pass");
  });

  test("the install is the commit the checks passed on, though the branch has a later one (I7)", async () => {
    const s = await working();
    const checked = fix(s, { text: "\nSEARCH_FIRST = 1\n" });
    w.macs[AIR].status = { ...OK, locked: true };
    await ai("try", "air");
    await ticksUntil(() => lastTrial().state === "waiting" && lastTrial().waitWhy !== null, "the wait");
    fix(s, { text: "\nSEARCH_LATER = 1\n" });
    appendFileSync(join(s.worktree, "sender-app/sender/ax.py"), "\nNOT_COMMITTED = 1\n");
    w.macs[AIR].status = { ...OK };
    await trialDone();
    expect(lastTrial().commit).toBe(checked);
    const out = mkdtempSync(join(w.dir, "sent-"));
    execFileSync("/usr/bin/tar", ["-xzf", "-", "-C", out], { input: Buffer.from(w.written, "base64") });
    const sent = readFileSync(join(out, "sender-app/sender/ax.py"), "utf8");
    expect([sent.includes("SEARCH_FIRST"), sent.includes("SEARCH_LATER"), sent.includes("NOT_COMMITTED")]).toEqual([true, false, false]);
  });

  test("a failed install puts the old sender back and ends the trial", async () => {
    const s = await working();
    fix(s);
    w.onTerminal = (t) => (t.command.includes("shasum -a 256") && t.command.startsWith("cd ") ? { exitCode: 0, output: "0  sender/x.py" } : undefined);
    await ai("try", "air");
    await trialDone();
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Air: failed at install (install_failed), hashes failed on the Mac.`);
    expect(sends()).toEqual([]);
    expect(w.terms.some((t) => t.command === `rsync -a -c --delete lessons-sender-src.prev-repair-${s.id}/ lessons-sender-src/`)).toBe(true);
    expect(only().step).toBe("working");
  });

  test("a failure before the old tree was kept needs nothing put back", async () => {
    const s = await working();
    fix(s);
    w.onTerminal = (t) => (t.command.startsWith("base64 -D") || t.command.endsWith(`test -d lessons-sender-src.prev-repair-${s.id}`) ? { exitCode: 1, output: "" } : undefined);
    await ai("try", "air");
    await trialDone();
    expect(await say()).toContain("failed at install (install_failed), verify failed on the Mac.");
    expect(w.terms.some((t) => t.command.startsWith("rsync"))).toBe(false);
  });

  test("no old tree after an install that finished is not a restore", async () => {
    const s = await working();
    fix(s);
    w.onTerminal = (t) => (t.command === `test -d lessons-sender-src.prev-repair-${s.id}` ? { exitCode: 1, output: "" } : undefined);
    await ai("try", "air");
    await ticksUntil(() => only().trials[0]?.restoreSince != null, "the failed restore");
    await tick();
    expect(lastTrial()).toMatchObject({ state: "restoring", installed: true });
    w.onTerminal = () => undefined;
    await trialDone();
  });

  test("a restore that fails keeps the Mac held and is tried again", async () => {
    const s = await working();
    fix(s);
    let tries = 0;
    let fails = true;
    w.onTerminal = (t) => {
      if (!t.command.startsWith("rsync -a -c --delete lessons-sender-src.prev")) return undefined;
      tries++;
      return fails ? { exitCode: 23, output: "" } : undefined;
    };
    await ai("try", "air");
    await ticksUntil(() => only().trials[0]?.restoreSince != null, "the first failed restore");
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Air: putting the old sender back.`);
    // Each minute one try, waited for: how fast this Mac runs the tests says nothing.
    for (let i = 0; i < 31; i++) {
      const before = tries;
      await tick(0);
      await until(() => tries > before, "the next try");
      await sleep(40);
      expect(tries).toBe(before + 1);
    }
    expect((await w.fake.harness.behavior.runCli(["send-test", "van-2026-12", "air"])).stderr).toBe(TESTING);
    await until(() => pushes().length > 0);
    expect(pushes()).toEqual([{ title: "Lessons: the Air has a test sender on it", body: "The repair could not put the old sender back on the Air for 30 minutes. Sending from the Air waits until then. Check it is on, unlocked and online." }]);
    expect((await view()).lines.map((l) => l.text)).toContain("Repair: the Air still has a test version of the sender on it. Sending from the Air waits until it is put back.");
    expect(new Set(w.terms.map((t) => t.id)).size).toBe(w.terms.length);
    fails = false;
    await trialDone();
    expect(await say()).toContain("pass");
    expect((await w.fake.harness.behavior.runCli(["send-test", "van-2026-12", "air"])).exitCode).toBe(0);
    expect(pushes()).toHaveLength(1);
  }, 120_000);

  test("no restore starts while a command on that Mac is not proved ended", async () => {
    const s = await working();
    fix(s);
    w.onTerminal = (t) => (t.command.includes("install.py") && !t.command.includes("prev") ? { exitCode: null, output: "" } : undefined);
    w.terminalState = "running";
    await ai("try", "air");
    await ticksUntil(() => only().trials[0]?.restoreSince != null, "the held restore");
    const count = w.terms.length;
    await tick();
    await tick();
    expect(w.terms).toHaveLength(count);
    expect(json("terminals.json")).toEqual([{ hostId: AIR, id: w.terms.at(-1)!.id, at: expect.any(String) }]);
    // Still known after a restart.
    await restart();
    await tick();
    expect(w.terms).toHaveLength(count);
    w.onTerminal = () => undefined;
    w.terminalState = "ended";
    await trialDone();
    expect(w.terms.length).toBeGreaterThan(count);
    expect(json("terminals.json")).toEqual([]);
  });

  test("a trial that tried to press Send ends the repair at once, after the restore", async () => {
    const s = await working();
    fix(s);
    w.macs[AIR].result = { state: "failed", code: "press_refused", pressed: false, fail: { step: "dry_fence", code: "send_refused", detail: null } };
    await ai("try", "air");
    // In the same write as the trial's end: no later minute has looked at it yet.
    await ticksUntil(() => lastTrial().state === "done", "the trial's end");
    expect(only().step).toBe("not-fixed");
    expect(only()).toMatchObject({ strikes: 0, ending: { kind: "not-fixed", why: "the fix tried to press Send in a test run" }, trials: [{ state: "done", installed: false, end: { outcome: "failed", step: "dry_fence" } }] });
    expect(w.terms.some((t) => t.command.startsWith("diff -r"))).toBe(true);
    expect((await ai("try", "air")).stderr).toBe("Only the repair's own thread can do that.");
    await ticksUntil(() => pushes().length === 1);
  });

  test("a trial that asked for something else a test run may not do ends the repair too, in its own words (BI3)", async () => {
    // Also when its step can't be read: the code alone says it.
    for (const fail of [{ step: "dry_fence", code: "act_refused", detail: "count=1" }, undefined]) {
      if (fail === undefined) {
        await w.fake.harness.lifecycle.dispose();
        vi.useRealTimers();
        freshWorld();
      }
      fix(await working());
      w.macs[AIR].result = { state: "failed", code: "act_refused", pressed: false, ...(fail === undefined ? {} : { fail }) };
      await ai("try", "air");
      await ticksUntil(() => lastTrial().state === "done", "the trial's end");
      expect(only()).toMatchObject({ step: "not-fixed", ending: { kind: "not-fixed", why: "the fix used an action that a test run may not use" }, trials: [{ installed: false }] });
    }
  });

  test("a trial that fails says where, and costs no strike", async () => {
    await working();
    w.macs[AIR].result = { state: "failed", code: "chat_not_found", pressed: false, fail: { step: "open_chat", code: "chat_not_found", detail: "tries=3" } };
    await ai("try", "air");
    await trialDone();
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Air: failed at open_chat (chat_not_found), tries=3.`);
    w.macs[AIR].result = { state: "failed", code: "user_active", pressed: false };
    await ai("try", "air");
    await trialDone();
    expect(await say()).toBe(`Trial ${lastTrial().id} on the Air: interrupted (in use).`);
    expect(only().strikes).toBe(0);
  });
});
