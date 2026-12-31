// What a Mac reports about itself before a send: idle, lock, screen, power, WhatsApp and the
// Lessons Sender's own status file. Commands are faked; files live in a temp home.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readMacState, realRunner, type Runner } from "../src/mac-status";
import { macState } from "../src/send-contract";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

type Out = { code: number; stdout: string };
/** What `pmset -g assertions` prints, with these lines among the ones every Mac has. */
const holds = (...lines: string[]) =>
  [
    "2026-12-30 23:06:37 +0400 ",
    "Assertion status system-wide:",
    "   BackgroundTask                 0",
    "   UserIsActive                   1",
    // The counts hold caffeinate's too, so they are never the answer.
    "   PreventUserIdleDisplaySleep    1",
    "   NoDisplaySleepAssertion        1",
    "Listed by owning process:",
    '   pid 354(powerd): [0x0009edae00019572] 01:54:17 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on"  ',
    '   pid 354(powerd): [0x000a085a00108930] 00:00:16 InternalPreventDisplaySleep named: "com.apple.powermanagement.delayDisplayOff"  ',
    "\tTimeout will fire in 103 secs Action=TimeoutActionTurnOff",
    '   pid 413(WindowServer): [0x000a085000099bd3] 00:00:16 UserIsActive named: "com.apple.iohideventsystem.queue.tickle"  ',
    "\tTimeout will fire in 103 secs Action=TimeoutActionRelease",
    ...lines,
    "No kernel assertions.",
    "",
  ].join("\n");
const hold = (who: string, type: string, name: string, time = "00:08:34") => `   pid 812(${who}): [0x000a0850000a9bd3] ${time} ${type} named: "${name}"  `;
function runner(over: Partial<Record<"idle" | "lock" | "display" | "batt" | "holds" | "pgrep", Out | "throw">> = {}): Runner {
  const base: Record<string, Out> = {
    idle: { code: 0, stdout: '    "HIDIdleTime" = 11406000000000\n' },
    lock: { code: 0, stdout: '+-o Root  <class IORegistryEntry>\n    "IOKitBuildVersion" = "x"\n' },
    display: { code: 0, stdout: "False\n" },
    batt: { code: 0, stdout: "Now drawing from 'AC Power'\n -InternalBattery-0 100%\n" },
    holds: { code: 0, stdout: holds() },
    pgrep: { code: 0, stdout: "85235\n" },
  };
  return async (cmd, args) => {
    const key =
      cmd === "/usr/sbin/ioreg" && args.includes("IOHIDSystem") ? "idle" :
      cmd === "/usr/sbin/ioreg" && args.includes("Root") ? "lock" :
      cmd === "/usr/bin/python3" ? "display" :
      cmd === "/usr/bin/pmset" && args.join(" ") === "-g batt" ? "batt" :
      cmd === "/usr/bin/pmset" && args.join(" ") === "-g assertions" ? "holds" :
      cmd === "/usr/bin/pgrep" ? "pgrep" : null;
    if (key === null) throw new Error(`unexpected command ${cmd} ${args.join(" ")}`);
    const o = over[key] ?? base[key];
    if (o === "throw") throw new Error("failed");
    return o;
  };
}

function home(status?: Record<string, unknown>, config?: Record<string, unknown>): string {
  const h = mkdtempSync(join(tmpdir(), "mac-home-"));
  if (status === undefined && config === undefined) return h;
  const sup = join(h, "Library", "Application Support", "lessons-sender");
  mkdirSync(sup, { recursive: true });
  if (status) writeFileSync(join(sup, "status.json"), JSON.stringify(status));
  if (config) writeFileSync(join(sup, "config.json"), JSON.stringify(config));
  return h;
}

const FRESH = { updated: iso(20_000), app_running: true, ax_trusted: true, busy: false, version_guard: { version: "27.1.19", proven: true, proven_list: [] } };
const ALLOW = { allow_jids: ["999555010559@s.whatsapp.net"] };

describe("readMacState", () => {
  test("the read of who holds the screen gets 2 s, so a hang there leaves the rest of the answer", async () => {
    const run = runner();
    const waits: Array<[string, number | undefined]> = [];
    await readMacState({ home: home(FRESH, ALLOW), run: (cmd, args, ms) => (waits.push([args.join(" "), ms]), run(cmd, args)), now: NOW });
    expect(waits.filter(([, ms]) => ms !== undefined)).toEqual([["-g assertions", 2_000]]);
    const began = Date.now();
    expect((await realRunner("/bin/sleep", ["4"], 200)).code).not.toBe(0);
    expect(Date.now() - began).toBeLessThan(3_000);
  });

  test("an Air-like Mac: idle 11406 s, unlocked, screen on, on power, WhatsApp running, sender fresh and proven", async () => {
    const s = await readMacState({ home: home(FRESH, ALLOW), run: runner(), now: NOW });
    expect(s).toEqual({
      idleSeconds: 11406,
      locked: false,
      displayAsleep: false,
      onPower: true,
      screenHeld: false,
      whatsappRunning: true,
      whatsappVersion: "27.1.19",
      versionProven: true,
      senderInstalled: true,
      senderFresh: true,
      senderBusy: false,
      axTrusted: true,
      allowJids: ["999555010559@s.whatsapp.net"],
      groups: false,
      allowGroups: null,
      create: false,
      createProven: false,
    });
  });

  test("the lock key reads locked; battery reads not on power; WhatsApp not running", async () => {
    const s = await readMacState({
      home: home(FRESH, ALLOW),
      run: runner({ lock: { code: 0, stdout: '    "CGSSessionScreenIsLocked"=Yes\n' }, batt: { code: 0, stdout: "Now drawing from 'Battery Power'\n" }, pgrep: { code: 1, stdout: "" } }),
      now: NOW,
    });
    expect([s.locked, s.onPower, s.whatsappRunning]).toEqual([true, false, false]);
  });

  test("a status file written 200 s ago is not fresh; busy is read", async () => {
    const s = await readMacState({ home: home({ ...FRESH, updated: iso(200_000), busy: true }, ALLOW), run: runner(), now: NOW });
    expect([s.senderFresh, s.senderBusy]).toEqual([false, true]);
  });

  test("no sender folder: not installed, nothing proven, no allowed chats", async () => {
    const s = await readMacState({ home: home(), run: runner(), now: NOW });
    expect([s.senderInstalled, s.senderFresh, s.versionProven, s.axTrusted, s.allowJids]).toEqual([false, false, false, null, []]);
  });

  test("allow_jids null means any chat", async () => {
    const s = await readMacState({ home: home(FRESH, { allow_jids: null }), run: runner(), now: NOW });
    expect(s.allowJids).toBeNull();
  });

  test("groups and allow_groups are read: all, a list, or absent", async () => {
    const all = await readMacState({ home: home(FRESH, { allow_jids: null, groups: true, allow_groups: "all" }), run: runner(), now: NOW });
    expect([all.groups, all.allowGroups]).toEqual([true, "all"]);
    const list = await readMacState({ home: home(FRESH, { groups: true, allow_groups: ["120363000000000001@g.us"] }), run: runner(), now: NOW });
    expect([list.groups, list.allowGroups]).toEqual([true, ["120363000000000001@g.us"]]);
    const none = await readMacState({ home: home(FRESH, ALLOW), run: runner(), now: NOW });
    expect([none.groups, none.allowGroups]).toEqual([false, null]);
  });

  test("a command that fails gives null for its field, not a guess", async () => {
    const s = await readMacState({ home: home(FRESH, ALLOW), run: runner({ idle: "throw", lock: { code: 1, stdout: "" }, display: { code: 1, stdout: "" }, batt: "throw" }), now: NOW });
    expect([s.idleSeconds, s.locked, s.displayAsleep, s.onPower]).toEqual([null, null, null, null]);
  });

  const held = async (out: Out | "throw") => (await readMacState({ home: home(FRESH, ALLOW), run: runner({ holds: out }), now: NOW })).screenHeld;
  test.each([
    ["a video", [hold("Google Chrome", "NoDisplaySleepAssertion", "Video Wake Lock")], true],
    ["the other type, held for days", [hold("Google Chrome", "PreventUserIdleDisplaySleep", "Video Wake Lock", "300:12:01")], true],
    ["a process name with brackets", [hold("Google Chrome Helper (Renderer)", "NoDisplaySleepAssertion", "Video Wake Lock")], true],
    ["a hold made for another process", [hold("coreaudiod", "PreventUserIdleDisplaySleep", "Playing"), "\tCreated for PID: 812. "], true],
    ["caffeinate and a video", [hold("caffeinate", "PreventUserIdleDisplaySleep", "caffeinate command-line tool"), hold("Google Chrome", "NoDisplaySleepAssertion", "Video Wake Lock")], true],
    ["nothing", [], false],
    ["caffeinate", [hold("caffeinate", "PreventUserIdleDisplaySleep", "caffeinate command-line tool", "300:00:09")], false],
    ["Lessons Sender itself", [hold("lessons-sender", "PreventUserIdleDisplaySleep", "x")], false],
    ["a screenshot", [hold("Google Chrome", "NoDisplaySleepAssertion", "Capturing")], false],
    ["sound with the screen free to sleep", [hold("coreaudiod", "PreventUserIdleSystemSleep", "com.apple.audio.context.preventuseridlesleep"), "\tCreated for PID: 812. "], false],
    ["a type only named in a hold's own words", [hold("Google Chrome", "PreventUserIdleSystemSleep", "NoDisplaySleepAssertion named: x")], false],
  ])("the screen held on: %s", async (_, lines, want) => {
    expect(await held({ code: 0, stdout: holds(...lines) })).toBe(want);
  });

  test("the screen's holds not read: null, not a guess", async () => {
    const video = holds(hold("Google Chrome", "NoDisplaySleepAssertion", "Video Wake Lock"));
    for (const out of ["throw", { code: 1, stdout: video }, { code: 0, stdout: "" }, { code: 0, stdout: "something else\n" }] as const) expect(await held(out)).toBeNull();
  });

  test("only yes or no about the screen leaves the Mac, and a Mac that does not say yet still answers", async () => {
    const s = await readMacState({ home: home(FRESH, ALLOW), run: runner({ holds: { code: 0, stdout: holds(hold("Google Chrome", "NoDisplaySleepAssertion", "Video Wake Lock")) } }), now: NOW });
    expect(JSON.stringify(s)).not.toMatch(/Chrome|Wake/);
    expect(macState.parse(s)).toEqual(s);
    const { screenHeld: _, ...before } = s;
    expect(macState.parse(before)).toEqual(before);
    expect(macState.safeParse({ ...s, screenHeld: "Google Chrome" }).success).toBe(false);
  });

  test("create is read from config: true when set, false when absent or not a boolean", async () => {
    expect((await readMacState({ home: home(FRESH, { ...ALLOW, create: true }), run: runner(), now: NOW })).create).toBe(true);
    expect((await readMacState({ home: home(FRESH, ALLOW), run: runner(), now: NOW })).create).toBe(false);
    expect((await readMacState({ home: home(FRESH, { ...ALLOW, create: "yes" }), run: runner(), now: NOW })).create).toBe(false);
  });

  test("createProven comes from the sender's create_guard, never from the send guard", async () => {
    expect((await readMacState({ home: home({ ...FRESH, create_guard: { version: "27.1.19", proven: true } }, ALLOW), run: runner(), now: NOW })).createProven).toBe(true);
    expect((await readMacState({ home: home(FRESH, ALLOW), run: runner(), now: NOW })).createProven).toBe(false);
  });
});
