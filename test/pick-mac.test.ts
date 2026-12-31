// the instructor's rules for which Mac sends (D-2026-12-20-19): the Air first; both free: the one on
// power, tie the Air; only a Mac in use left: ask; none: the reason, per Mac.
import { describe, expect, test } from "vitest";
import { pickMac, whyNot, whyNotCreate, type MacCheck } from "../src/pick-mac";
import type { MacState } from "../src/send-contract";

const JID = "999555010559@s.whatsapp.net";
const OK: MacState = {
  idleSeconds: 600,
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
  allowJids: null,
  groups: false,
  allowGroups: null,
  create: false,
  createProven: false,
};
const air = (over: Partial<MacState> = {}, connected = true): MacCheck => ({ hostId: "host_air", mac: "MacBook Air", connected, state: connected ? { ...OK, ...over } : null, error: connected ? null : "not connected to bb" });
const pro = (over: Partial<MacState> = {}, connected = true): MacCheck => ({ hostId: "host_pro", mac: "MacBook Pro", connected, state: connected ? { ...OK, ...over } : null, error: connected ? null : "not connected to bb" });

describe("pickMac", () => {
  test("only the Air available: the Air sends", () => {
    expect(pickMac([air(), pro({ locked: true })], JID)).toEqual({ kind: "send", hostId: "host_air", mac: "MacBook Air" });
  });
  test("only the Pro available: the Pro sends", () => {
    expect(pickMac([air({}, false), pro()], JID)).toEqual({ kind: "send", hostId: "host_pro", mac: "MacBook Pro" });
  });
  test("both available and both on power: the Air", () => {
    expect(pickMac([air(), pro()], JID)).toMatchObject({ kind: "send", hostId: "host_air" });
  });
  test("both available, the Air on battery and the Pro on power: the Pro", () => {
    expect(pickMac([air({ onPower: false }), pro()], JID)).toMatchObject({ kind: "send", hostId: "host_pro" });
  });
  test("both available and both on battery: the Air", () => {
    expect(pickMac([air({ onPower: false }), pro({ onPower: false })], JID)).toMatchObject({ kind: "send", hostId: "host_air" });
  });
  test("power unknown counts as not on power", () => {
    expect(pickMac([air({ onPower: null }), pro()], JID)).toMatchObject({ kind: "send", hostId: "host_pro" });
  });
  test("the Air in use and the Pro locked: ask about the Air", () => {
    expect(pickMac([air({ idleSeconds: 30 }), pro({ locked: true })], JID)).toEqual({
      kind: "ask",
      hostId: "host_air",
      mac: "MacBook Air",
      question: "Send from the MacBook Air? It takes over WhatsApp for a few seconds.",
    });
  });
  test("the Pro in use and the Air not connected: ask about the Pro", () => {
    expect(pickMac([air({}, false), pro({ idleSeconds: 5 })], JID)).toMatchObject({ kind: "ask", hostId: "host_pro", question: "Send from the MacBook Pro? It takes over WhatsApp for a few seconds." });
  });
  test("the Air available and the Pro in use: the Air, no question", () => {
    expect(pickMac([air(), pro({ idleSeconds: 3 })], JID)).toEqual({ kind: "send", hostId: "host_air", mac: "MacBook Air" });
  });
  test("both in use: ask about the Air", () => {
    expect(pickMac([air({ idleSeconds: 3 }), pro({ idleSeconds: 3 })], JID)).toMatchObject({ kind: "ask", hostId: "host_air" });
  });
  test("none: each Mac's reason on one line", () => {
    expect(pickMac([air({}, false), pro({ locked: true })], JID)).toEqual({ kind: "none", reason: "MacBook Air not connected, MacBook Pro locked." });
  });
  test("no Macs set: a plain line", () => {
    expect(pickMac([], JID)).toEqual({ kind: "none", reason: "No Macs are set to send from." });
  });
  test("idle unknown is not available and is not asked about", () => {
    expect(pickMac([air({ idleSeconds: null }), pro({ locked: true })], JID)).toEqual({ kind: "none", reason: "MacBook Air can't tell if it's in use, MacBook Pro locked." });
  });
  test("a sender allowed only another chat is not available for this one", () => {
    expect(pickMac([air({ allowJids: ["111111111111@s.whatsapp.net"] }), pro({ locked: true })], "999000111@lid")).toMatchObject({ kind: "none" });
  });
  test("exactly 120 s idle counts as free; 119 s counts as in use", () => {
    expect(pickMac([air({ idleSeconds: 120 })], JID)).toMatchObject({ kind: "send" });
    expect(pickMac([air({ idleSeconds: 119 })], JID)).toMatchObject({ kind: "ask" });
  });
  test("an app that keeps the screen on changes nothing for a real send", () => {
    expect(pickMac([air({ screenHeld: true })], JID)).toEqual({ kind: "send", hostId: "host_air", mac: "MacBook Air" });
    expect(whyNot(air({ screenHeld: true }), JID)).toBeNull();
  });
});

describe("whyNot for a group (mirrors the sender's _send)", () => {
  const G = "120363000000000001@g.us";
  const G2 = "120363000000000002@g.us";
  const NOT = "not set up to send in groups yet";
  test("groups off: refused, even with allow_groups all", () => {
    expect(whyNot(air({ groups: false, allowGroups: "all" }), G)).toBe(NOT);
    expect(whyNot(air(), G)).toBe(NOT);
  });
  test("groups on and allow_groups all with no allowlist: allowed", () => {
    expect(whyNot(air({ groups: true, allowGroups: "all" }), G)).toBeNull();
  });
  test("groups on and allow_groups a list: only the listed group", () => {
    expect(whyNot(air({ groups: true, allowGroups: [G] }), G)).toBeNull();
    expect(whyNot(air({ groups: true, allowGroups: [G] }), G2)).toBe(NOT);
  });
  test("groups on and no allow_groups: refused", () => {
    expect(whyNot(air({ groups: true, allowGroups: null }), G)).toBe(NOT);
  });
  test("allowed when allow_jids lists the group, with groups on", () => {
    expect(whyNot(air({ groups: true, allowJids: [G] }), G)).toBeNull();
  });
  test("refused when allow_jids is a list that does not name it, even with allow_groups all", () => {
    expect(whyNot(air({ groups: true, allowJids: [JID], allowGroups: "all" }), G)).toBe(NOT);
  });
  test("allow_jids listing the group but groups off: refused", () => {
    expect(whyNot(air({ groups: false, allowJids: [G] }), G)).toBe(NOT);
  });
  test("today's checks come first", () => {
    expect(whyNot(air({ locked: true, groups: true, allowGroups: "all" }), G)).toBe("locked");
  });
  test("a private chat ignores the groups settings", () => {
    expect(whyNot(air({ groups: false }), JID)).toBeNull();
  });
});

describe("whyNot", () => {
  test.each<[Partial<MacState>, string]>([
    [{ locked: true }, "locked"],
    [{ locked: null }, "can't tell if it's locked"],
    [{ displayAsleep: true }, "screen off"],
    [{ displayAsleep: null }, "can't tell if the screen is on"],
    [{ whatsappRunning: false }, "WhatsApp closed"],
    [{ senderInstalled: false }, "sender not set up"],
    [{ senderFresh: false }, "sender not running"],
    [{ axTrusted: false }, "sender not allowed to control the screen"],
    [{ axTrusted: null }, "sender not allowed to control the screen"],
    [{ versionProven: false }, "WhatsApp updated, needs a test run"],
    [{ senderBusy: true }, "busy sending"],
    [{ allowJids: [] }, "not allowed to send to this chat yet"],
    [{ idleSeconds: null }, "can't tell if it's in use"],
  ])("%o -> %s", (over, reason) => {
    expect(whyNot(air(over), JID)).toBe(reason);
  });
  test("available is null; in use is null too (the question handles it)", () => {
    expect(whyNot(air(), JID)).toBeNull();
    expect(whyNot(air({ idleSeconds: 10 }), JID)).toBeNull();
  });
  test("not connected, and a status call that failed", () => {
    expect(whyNot(air({}, false), JID)).toBe("not connected");
    expect(whyNot({ hostId: "h", mac: "MacBook Air", connected: true, state: null, error: "timed out" }, JID)).toBe("didn't answer");
  });
});

describe("whyNotCreate (make-groups)", () => {
  const ready = { create: true, createProven: true, allowJids: ["999555010559@s.whatsapp.net"] };
  test("a Mac set up to make groups can, whatever its send allowlist says", () => {
    expect(whyNotCreate(air(ready))).toBeNull();
  });
  test("create off: its own reason", () => {
    expect(whyNotCreate(air({ ...ready, create: false }))).toBe("not set up to make groups yet");
  });
  test("a version proven for sends only is not proven for creates", () => {
    expect(whyNotCreate(air({ ...ready, createProven: false, versionProven: true }))).toBe("WhatsApp needs a group test run");
  });
  test("the usual reasons come first", () => {
    expect(whyNotCreate(air({ ...ready, locked: true }))).toBe("locked");
    expect(whyNotCreate(air({}, false))).toBe("not connected");
    expect(whyNotCreate(air({ ...ready, senderBusy: true }))).toBe("busy sending");
  });
  test("pickMac with whyNotCreate: Air first, the reasons per Mac, and the ask names making a group", () => {
    expect(pickMac([air(ready), pro(ready)], null, "create")).toMatchObject({ kind: "send", hostId: "host_air" });
    expect(pickMac([air({ ...ready, create: false }), pro({ ...ready, locked: true })], null, "create")).toEqual({ kind: "none", reason: "MacBook Air not set up to make groups yet, MacBook Pro locked." });
    expect(pickMac([air({ ...ready, idleSeconds: 5 })], null, "create")).toEqual({ kind: "ask", hostId: "host_air", mac: "MacBook Air", question: "Make the group from the MacBook Air? It takes over WhatsApp for about 30 seconds." });
  });
});
