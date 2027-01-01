// Which chats are told when a client writes: once until opened, never old news, never at night.
import { describe, expect, test } from "vitest";
import type { Newest, WatchedChat } from "../src/auto/watch";
import type { Booking } from "../src/booking";
import { duePushes, freshPushState, isNight, keyOfChat, opened, pushTitle, told, wasSeen, type PushState } from "../src/client-push";

const NOW = new Date("2027-01-10T12:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const CHAT: WatchedChat = { key: "p:9995550101", bookingId: "cara", tab: "g1", kind: "person", phone: "9995550101", jid: null };
const on: PushState = { since: at(3 * 24 * 60), seen: {}, told: {} };
const look = (s: PushState, n: Newest, now = NOW) => duePushes(s, [CHAT], new Map([[CHAT.key, n]]), now);
const theirs = (minutes: number): Newest => ({ at: at(minutes), fromMe: false });
const mine = (minutes: number): Newest => ({ at: at(minutes), fromMe: true });

describe("duePushes", () => {
  test("a client's new message is told", () => {
    expect(look(on, theirs(1)).due).toEqual([{ ...CHAT, at: at(1) }]);
  });
  test("not his own message, no message, or one nobody can tell who wrote", () => {
    for (const n of [mine(1), { at: null, fromMe: null }, { at: at(1), fromMe: null }]) expect(look(on, n).due).toEqual([]);
  });
  test("nothing from before it was first on, and nothing older than a day", () => {
    expect(look(freshPushState(NOW), theirs(1)).due).toEqual([]);
    expect(look(on, theirs(24 * 60 + 1)).due).toEqual([]);
  });
  test("once per chat until it is opened, then the next message is told", () => {
    let s = told(on, CHAT.key, at(10));
    expect(look(s, theirs(5)).due).toEqual([]);
    s = opened(s, CHAT.key, at(5));
    expect(look(s, theirs(5)).due).toEqual([]);
    expect(look(s, theirs(1)).due).toHaveLength(1);
  });
  test("an answer in WhatsApp counts as opening it", () => {
    const s = look(told(on, CHAT.key, at(10)), mine(5)).state;
    expect(s.told).toEqual({});
    expect(look(s, theirs(1)).due).toHaveLength(1);
  });
  test("an answer the client has already written after counts too", () => {
    const { due, state } = look(told(on, CHAT.key, at(10)), { ...theirs(1), mineAt: at(5) });
    expect(due).toEqual([{ ...CHAT, at: at(1) }]);
    expect(state).toMatchObject({ seen: { [CHAT.key]: at(5) }, told: {} });
    // One from before what was told is no answer to it.
    expect(look(told(on, CHAT.key, at(10)), { ...theirs(1), mineAt: at(20) }).due).toEqual([]);
  });
  test("a message that was opened is seen, a later one is not", () => {
    const s = opened(on, CHAT.key, at(5));
    expect([at(6), at(5), at(4)].map((m) => wasSeen(s, CHAT.key, m))).toEqual([true, true, false]);
    expect(wasSeen(on, CHAT.key, at(5))).toBe(false);
  });
  test("what did not get through is told again", () => {
    expect(look(told(told(on, CHAT.key, at(1)), CHAT.key, null), theirs(1)).due).toHaveLength(1);
  });
  test("a read behind the message that was told does not tell it again", () => {
    expect(look(opened(told(on, CHAT.key, at(5)), CHAT.key, at(60)), theirs(5)).due).toEqual([]);
  });
  test("a quiet minute changes nothing, so nothing is written", () => {
    for (const n of [mine(5), mine(3 * 24 * 60), theirs(3 * 24 * 60)]) {
      const once = look(on, n).state;
      expect(look(once, n).state).toBe(once);
    }
    const s = opened(on, CHAT.key, at(5));
    expect(opened(s, CHAT.key, at(5))).toBe(s);
  });
  test("old entries go: what was seen after a day, what was told after 30", () => {
    const s: PushState = { since: at(90 * 24 * 60), seen: { a: at(25 * 60), b: at(60) }, told: { c: at(31 * 24 * 60), d: at(29 * 24 * 60) } };
    expect(duePushes(s, [], new Map(), NOW).state).toEqual({ since: s.since, seen: { b: at(60) }, told: { d: at(29 * 24 * 60) } });
  });
});

test.each([["21:59", false], ["22:00", true], ["03:00", true], ["07:59", true], ["08:00", false]])("%s is night: %s", (time, night) => {
  // Dubai is UTC+4 all year.
  expect(isNight(new Date(Date.parse(`2027-01-10T${time}:00Z`) - 4 * 60 * 60_000), "Asia/Dubai")).toBe(night);
});

const BOOKING = {
  id: "cara",
  client: "Cara",
  whatsapp: "+9995550101",
  guests: [{ id: "g1", name: "Cara", whatsapp: "+9995550101" }, { id: "g2", name: "Dan", whatsapp: "+9995550102" }, { id: "g3", name: "Kid", whatsapp: null }],
  past_guests: [{ id: "g4", name: "Old", whatsapp: "+9995550104" }],
  groups: [{ id: "c1", jid: "1@g.us", name: "Ski week" }],
} as unknown as Booking;

test("an opened tab is the same chat the look watches", () => {
  expect(["g1", "g2", "g3", "g4", "c1", "zz"].map((k) => keyOfChat(BOOKING, k))).toEqual(["p:9995550101", "p:9995550102", null, "p:9995550104", "g:1@g.us", null]);
});

test("the title says who wrote", () => {
  expect(pushTitle(CHAT, BOOKING)).toBe("Cara wrote");
  expect(pushTitle({ ...CHAT, tab: "g2" }, BOOKING)).toBe("Dan wrote");
  const group: WatchedChat = { key: "g:1@g.us", bookingId: "cara", tab: "c1", kind: "group", phone: null, jid: "1@g.us" };
  expect(pushTitle(group, BOOKING)).toBe("New message in Ski week");
  expect(pushTitle(group, { ...BOOKING, groups: [{ id: "c1", jid: "1@g.us", name: "" }] })).toBe("New message in Cara's group");
});
