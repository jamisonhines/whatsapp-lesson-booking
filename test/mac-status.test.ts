// What a Mac reports about itself before a send: idle, lock, screen, power, WhatsApp and the
// Lessons Sender's own status file. Commands are faked; files live in a temp home.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readMacState, type Runner } from "../src/mac-status";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

type Out = { code: number; stdout: string };
function runner(over: Partial<Record<"idle" | "lock" | "display" | "batt" | "pgrep", Out | "throw">> = {}): Runner {
  const base: Record<string, Out> = {
    idle: { code: 0, stdout: '    "HIDIdleTime" = 11406000000000\n' },
    lock: { code: 0, stdout: '+-o Root  <class IORegistryEntry>\n    "IOKitBuildVersion" = "x"\n' },
    display: { code: 0, stdout: "False\n" },
    batt: { code: 0, stdout: "Now drawing from 'AC Power'\n -InternalBattery-0 100%\n" },
    pgrep: { code: 0, stdout: "85235\n" },
  };
  return async (cmd, args) => {
    const key =
      cmd === "/usr/sbin/ioreg" && args.includes("IOHIDSystem") ? "idle" :
      cmd === "/usr/sbin/ioreg" && args.includes("Root") ? "lock" :
      cmd === "/usr/bin/python3" ? "display" :
      cmd === "/usr/bin/pmset" ? "batt" :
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
  test("an Air-like Mac: idle 11406 s, unlocked, screen on, on power, WhatsApp running, sender fresh and proven", async () => {
    const s = await readMacState({ home: home(FRESH, ALLOW), run: runner(), now: NOW });
    expect(s).toEqual({
      idleSeconds: 11406,
      locked: false,
      displayAsleep: false,
      onPower: true,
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
