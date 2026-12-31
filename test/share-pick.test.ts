// Picking which calendar other instructors see: what can be picked, what refuses, and how the one before is
// left. Google is a stand-in; people are made up.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CalendarError } from "../src/gws-calendar";
import { NeedsPermission, type AclRule, type OwnCalendar } from "../src/gws-share";
import { makeShare, type SharePerson, type ShareRecord, type Taken } from "../src/share";
import type { SharedEvent, Span } from "../src/share-types";
import { fakeShare, type FakeShare } from "./fake-share";

const A: Span = { startUtc: "2027-01-11T06:00:00Z", endUtc: "2027-01-11T08:00:00Z" };
const B: Span = { startUtc: "2027-01-12T06:00:00Z", endUtc: "2027-01-12T08:00:00Z" };
const OFF_FIRST = "Turn sharing off first.";
const NAME = "Tamar: open or taken";
const OLD = "old@group";
const nino: SharePerson = { id: "nino", name: "Nino", sample: false, google: "nino@example.com" };
const owner: AclRule = { id: "user:me@example.com", role: "owner", scope: "user", who: "me@example.com" };
const reader = (who: string): AclRule => ({ id: `user:${who}`, role: "reader", scope: "user", who });

let dir: string;
let google: FakeShare;
let who: { account: string | null; name: string | null; timeZone: string; me: string | null };
let used: (c: OwnCalendar) => string | null;
let taken: Taken;
let time: number;
let stopped: boolean;
let lines: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "share-pick-"));
  google = fakeShare();
  who = { account: "/tmp/acct", name: "Tamar", timeZone: "Asia/Dubai", me: "me@example.com" };
  used = (c) => (c.primary ? "your main calendar" : null);
  taken = { spans: [A], open: [B], complete: true, why: null, daysOffThere: true };
  time = Date.parse("2026-12-30T10:00:00Z");
  stopped = false;
  lines = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Held = Parameters<FakeShare["calendars_"]["set"]>[1];
const block = (id: string, kind: SharedEvent["kind"], span: Span): SharedEvent => ({ id, kind, ...span });
function has(id: string, over: Partial<Held> & { holds?: SharedEvent[] } = {}): void {
  const { holds = [], ...rest } = over;
  google.calendars_.set(id, { name: id, timeZone: "Asia/Dubai", rules: [owner], words: "none", events: new Map(holds.map((e) => [e.id, e])), ...rest });
}
const file = () => join(dir, "sharing.json");
const saved = (): ShareRecord => JSON.parse(readFileSync(file(), "utf8"));
const save = (r: ShareRecord) => writeFileSync(file(), JSON.stringify(r));
const calendar = { id: OLD, name: NAME, account: "/tmp/acct", me: "me@example.com" };
/** One in use, with two blocks of the app, and nobody on it. */
function inUse(over: Partial<Held> = {}): void {
  has(OLD, { name: NAME, words: "ours", events: new Map([block("a", "taken", A), block("b", "open", B)].map((e) => [e.id, e])), ...over });
  save({ calendar, looked: "/tmp/acct", daysOffSeen: true, people: [] });
}
function open(over: Partial<Parameters<typeof makeShare>[0]> = {}) {
  const [mine] = [google];
  return makeShare({
    ownData: dir,
    connector: () => mine,
    who: async () => who,
    taken: async () => taken,
    instructors: async () => [nino],
    used: async () => (c) => used(c),
    now: () => new Date(time),
    changed: () => undefined,
    warn: (line) => void lines.push(line),
    stopped: () => stopped,
    ...over,
  });
}
const kinds = (id: string) => [...google.calendars_.get(id)!.events.values()].map((e) => e.kind).sort();
const words = (id: string) => google.calendars_.get(id)!.words;
const changesOf = () => google.calls.filter((c) => ["make", "create", "remove", "share", "unshare", "mark"].includes(c.op));

describe("what can be picked", () => {
  test("every one he owns, each that can't be with why; the one in use has none", async () => {
    inUse({ rules: [owner, reader("nino@example.com")] });
    has("me@example.com", { primary: true });
    has("lessons");
    has("shared", { rules: [owner, reader("eve@example.com")] });
    has("busy", { events: new Map([["x", block("x", "wrong", A)]]) });
    has("notes", { words: "own" });
    has("blank");
    has("ours", { words: "ours", holds: [block("t", "taken", A), block("o", "open", B)] });
    const usual = used;
    used = (c) => (c.id === "lessons" ? "bookings go here" : usual(c));
    const { list, fresh } = await open().choices();
    expect(list).toEqual([
      { id: OLD, name: NAME, why: null },
      { id: "me@example.com", name: "me@example.com", why: "your main calendar" },
      { id: "lessons", name: "lessons", why: "bookings go here" },
      { id: "shared", name: "shared", why: "already shared" },
      { id: "busy", name: "busy", why: "has other events" },
      { id: "notes", name: "notes", why: "has a description" },
      { id: "blank", name: "blank", why: null },
      { id: "ours", name: "ours", why: null },
    ]);
    expect(fresh).toBeNull();
    expect(changesOf()).toEqual([]);
  });

  test("a new one is offered only when none has the app's name, in any case", async () => {
    inUse({ name: "Mountain" });
    expect((await open().choices()).fresh).toBe(NAME);
    has("x", { name: ` ${NAME.toUpperCase()}` });
    expect((await open().choices()).fresh).toBeNull();
  });

  test("one Google won't tell about can't be picked, the others can; at most four are asked at a time", async () => {
    inUse();
    for (let i = 0; i < 9; i++) has(`c${i}`);
    const real = google.rules;
    let [now, most] = [0, 0];
    google.rules = async (id) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 2));
      now--;
      if (id === "c3") throw new Error("Google answered 500.");
      return real(id);
    };
    const { list } = await open().choices();
    expect(list.filter((c) => c.why !== null)).toEqual([{ id: "c3", name: "c3", why: "can't be checked now" }]);
    expect(most).toBe(4);
  });

  test("no account, or another one than the calendar's: said", async () => {
    inUse();
    who = { ...who, account: null };
    await expect(open().choices()).rejects.toThrow("Set up your Google Calendar first.");
    who = { ...who, account: "/tmp/other" };
    await expect(open().choices()).rejects.toThrow("Lessons is signed in to another Google account than the one that shares your times.");
  });
});

describe("a pick", () => {
  test("marked first, then written down; shares with nobody", async () => {
    inUse();
    has("blank", { name: "Mountain" });
    const mark = google.mark;
    let then: string | undefined;
    google.mark = async (id, on) => {
      then ??= saved().calendar?.id;
      return mark(id, on);
    };
    const s = open();
    expect(await s.pick("blank")).toEqual({ id: "blank", name: "Mountain", left: NAME });
    expect(then).toBe(OLD);
    expect(words("blank")).toBe("ours");
    expect(saved()).toMatchObject({ calendar: { id: "blank", name: "Mountain", account: "/tmp/acct", me: "me@example.com" }, people: [], leaving: [{ was: OLD, called: NAME, from: "/tmp/acct" }] });
    expect(await s.calendar()).toEqual({ id: "blank", name: "Mountain" });
    expect(google.calendars_.get("blank")!.rules).toEqual([owner]);
    // The new one, then the one before: should sharing.json get lost, only one is found.
    expect(changesOf().map((c) => [c.op, c.calendarId])).toEqual([["mark", "blank"], ["mark", OLD]]);
    expect(words(OLD)).toBe("none");
  });

  test("the next run fills it, then takes the app's own blocks and words off the one before, and nothing else", async () => {
    // One long past counts too.
    const past = { startUtc: "2026-02-01T06:00:00Z", endUtc: "2026-02-01T08:00:00Z" };
    inUse({ events: new Map([block("a", "taken", A), block("b", "open", B), block("p", "taken", past)].map((e) => [e.id, e])) });
    has("blank");
    const s = open();
    await s.pick("blank");
    google.calls.length = 0;
    await s.tick();
    expect(kinds("blank")).toEqual(["open", "taken"]);
    expect(kinds(OLD)).toEqual([]);
    expect(words(OLD)).toBe("none");
    expect(google.calendars_.has(OLD)).toBe(true);
    expect(saved().leaving).toBeUndefined();
    const order = changesOf().map((c) => `${c.op} ${c.calendarId}`);
    expect(order.lastIndexOf("create blank")).toBeLessThan(order.findIndex((o) => o.endsWith(OLD)));
  });

  test("his own words on the one before stay", async () => {
    inUse({ words: "own" });
    has("blank");
    const s = open();
    await s.pick("blank");
    await s.tick();
    expect(words(OLD)).toBe("own");
    expect(kinds(OLD)).toEqual([]);
  });

  test("emptying fails: a line in the log, no word on the page, and the next run ends it, also after a restart", async () => {
    inUse();
    has("blank");
    const s = open();
    await s.pick("blank");
    google.failNext("remove", "before");
    await s.tick();
    expect(kinds(OLD)).toHaveLength(2);
    expect(saved().leaving).toHaveLength(1);
    expect((await s.view()).old).toBeNull();
    expect(lines).toEqual(["Sharing: the calendar shown before could not be emptied, the next run tries again."]);
    await open().tick();
    expect(kinds(OLD)).toEqual([]);
    expect(saved().leaving).toBeUndefined();
  });

  test("the one before deleted by hand meanwhile: nothing left to do", async () => {
    inUse();
    has("blank");
    const s = open();
    await s.pick("blank");
    google.calendars_.delete(OLD);
    await s.tick();
    expect(saved().leaving).toBeUndefined();
    expect(lines).toEqual([]);
  });

  test("back to the one before, also while it is being emptied: it is right again and keeps its words", async () => {
    inUse();
    has("blank");
    const s = open();
    await s.pick("blank");
    const release = google.hold("remove");
    const run = s.tick();
    await vi.waitFor(() => expect(google.calls.some((c) => c.op === "remove")).toBe(true));
    const back = s.pick(OLD);
    release();
    expect(await back).toEqual({ id: OLD, name: NAME, left: "blank" });
    await run;
    expect(kinds(OLD)).toHaveLength(1);
    await s.tick();
    expect(kinds(OLD)).toEqual(["open", "taken"]);
    expect(words(OLD)).toBe("ours");
    expect(kinds("blank")).toEqual([]);
    expect(words("blank")).toBe("none");
    expect(saved().leaving).toBeUndefined();
  });

  test("in the middle of a fill it doesn't wait for the end, and the old one gets no more blocks", async () => {
    inUse({ events: new Map() });
    has("blank");
    const day = (n: number): Span => ({ startUtc: `2027-01-${n}T06:00:00Z`, endUtc: `2027-01-${n}T08:00:00Z` });
    taken = { ...taken, spans: [day(11), day(12), day(13), day(14)], open: [] };
    const s = open();
    const release = google.hold("create");
    const run = s.tick();
    await vi.waitFor(() => expect(google.calls.some((c) => c.op === "create")).toBe(true));
    const pick = s.pick("blank");
    release();
    await pick;
    await run;
    expect(kinds(OLD)).toEqual(["taken"]);
    expect((await s.view()).old).toBeNull();
    await s.tick();
    expect(kinds("blank")).toHaveLength(4);
    expect(kinds(OLD)).toEqual([]);
  });

  test("back to one that waits to be emptied, at the last step on the one before it: it is filled and stays", async () => {
    inUse({ events: new Map() });
    has("one");
    has("two");
    const s = open();
    await s.pick("one");
    await s.pick("two");
    const owned = google.owned;
    let back: Promise<unknown> | null = null;
    google.owned = async () => {
      const all = await owned();
      back ??= s.pick("one");
      return all;
    };
    await s.tick();
    await back;
    await s.tick();
    expect(saved().calendar?.id).toBe("one");
    expect(kinds("one")).toEqual(["open", "taken"]);
    expect(words("one")).toBe("ours");
    expect(kinds("two")).toEqual([]);
    expect(saved().leaving).toBeUndefined();
  });

  test("the new one deleted in Google, and the one before still has the app's words: that one is used and filled again", async () => {
    inUse();
    has("blank");
    const s = open();
    const mark = google.mark;
    google.mark = (id, on) => (on ? mark(id, on) : Promise.reject(new Error("Google answered 500.")));
    await s.pick("blank");
    google.calendars_.delete("blank");
    taken = { ...taken, spans: [A, B], open: [] };
    await s.tick();
    await s.tick();
    expect(saved().calendar?.id).toBe(OLD);
    expect(kinds(OLD)).toEqual(["taken", "taken"]);
  });

  test("sharing.json lost before the one before is emptied: the picked one is found again", async () => {
    inUse();
    has("blank");
    await open().pick("blank");
    expect(words(OLD)).toBe("none");
    rmSync(file());
    await open().tick();
    expect(saved().calendar?.id).toBe("blank");
  });

  test("an event of his own put in it since: nobody is added", async () => {
    has("blank");
    const s = open();
    await s.pick("blank");
    google.calendars_.get("blank")!.events.set("x", block("x", "stray", { startUtc: "2025-01-02T06:00:00Z", endUtc: "2025-01-02T08:00:00Z" }));
    await s.on("nino");
    await vi.waitFor(async () => expect((await s.view()).people.nino).toEqual({ state: "off", why: '"blank" has other events in it, or an old Open or Taken time changed by hand, and they would see that. Take it out in Google Calendar first, or pick another calendar in Settings.' }));
    expect(google.calls.some((c) => c.op === "share")).toBe(false);
    // Another one picked: that reason is about the one before.
    has("clean");
    await s.pick("clean");
    expect((await s.view()).people.nino).toEqual({ state: "off", why: null });
  });

  test("deleted in Google while someone is added: said as that", async () => {
    has("blank");
    const s = open();
    await s.pick("blank");
    const events = google.events;
    google.events = async (id, from, to) => {
      google.calendars_.delete(id);
      return events(id, from, to);
    };
    await s.on("nino");
    await vi.waitFor(async () => expect((await s.view()).people.nino).toEqual({ state: "off", why: "The shared calendar is gone from Google. Try again." }));
  });

  test("the same one: nothing to do", async () => {
    inUse({ rules: [owner, reader("nino@example.com")] });
    expect(await open().pick(OLD)).toEqual({ id: OLD, name: NAME, left: null, same: true });
    expect(changesOf()).toEqual([]);
  });

  test("none made yet: an existing one is taken up, and there is none before it", async () => {
    has("blank");
    const s = open();
    expect(await s.pick("blank")).toEqual({ id: "blank", name: "blank", left: null });
    expect(saved().leaving).toBeUndefined();
    await s.on("nino");
    await vi.waitFor(async () => expect((await s.view()).people.nino?.state).toBe("on"));
    expect(google.calendars_.size).toBe(1);
    expect(google.calendars_.get("blank")!.rules.map((r) => r.who)).toEqual(["me@example.com", "nino@example.com"]);
  });

  test("a new one, also when Google's answer got lost", async () => {
    inUse({ name: "Mountain" });
    google.failNext("make", "after");
    const s = open();
    const out = await s.pick(null);
    expect(out).toMatchObject({ name: NAME, left: "Mountain" });
    expect(google.calendars_.size).toBe(2);
    expect(saved().calendar?.id).toBe(out.id);
    await expect(s.pick(null)).rejects.toThrow(`You already have a calendar named "${NAME}". Pick that one.`);
  });
});

describe("a pick refuses", () => {
  const nothing = async (s: ReturnType<typeof open>, id: string, why: string) => {
    const before = saved();
    await expect(s.pick(id)).rejects.toThrow(why);
    expect(saved().calendar).toEqual(before.calendar);
    expect(changesOf()).toEqual([]);
  };

  test("while someone is on it, card or not", async () => {
    has("blank");
    for (const on of ["nino@example.com", "eve@example.com"]) {
      inUse({ rules: [owner, reader(on)] });
      await nothing(open(), "blank", OFF_FIRST);
    }
  });

  test("while someone is being added", async () => {
    inUse();
    has("blank");
    const s = open();
    const release = google.hold("create");
    taken = { ...taken, spans: [A, B], open: [] };
    await s.on("nino");
    await vi.waitFor(() => expect(google.calls.some((c) => c.op === "create")).toBe(true));
    const pick = s.pick("blank");
    release();
    await expect(pick).rejects.toThrow(OFF_FIRST);
    await vi.waitFor(async () => expect((await s.view()).people.nino?.state).toBe("on"));
    expect(saved().calendar?.id).toBe(OLD);
    expect(words("blank")).toBe("none");
  });

  test("one that can't be used, checked afresh", async () => {
    inUse();
    has("blank", { name: "Mountain" });
    const s = open();
    expect((await s.choices()).list.at(-1)?.why).toBeNull();
    google.calls.length = 0;
    used = () => "days off come from here";
    await nothing(s, "blank", '"Mountain" can\'t be picked: days off come from here.');
    used = () => null;
    google.calendars_.get("blank")!.events.set("x", block("x", "stray", A));
    await nothing(s, "blank", '"Mountain" can\'t be picked: has other events.');
    google.calendars_.get("blank")!.rules.push(reader("eve@example.com"));
    await nothing(s, "blank", '"Mountain" can\'t be picked: already shared.');
    google.calendars_.delete("blank");
    await nothing(s, "blank", "That calendar isn't in your Google account any more. Look again.");
  });

  test("Google or settings.md can't be read: no pick", async () => {
    inUse();
    has("blank");
    google.failNext("hasOthers", "before", new Error("Google answered 500."));
    await nothing(open(), "blank", "Google answered 500.");
    await nothing(open({ used: async () => Promise.reject(new Error("settings.md can't be read.")) }), "blank", "settings.md can't be read.");
    who = { ...who, me: null };
    await nothing(open(), "blank", "Can't check with Google right now.");
  });

  test("another account in the settings now", async () => {
    inUse();
    has("blank");
    who = { ...who, account: "/tmp/other" };
    await nothing(open(), "blank", "Lessons is signed in to another Google account than the one that shares your times.");
  });

  test("a second one while the first is on its way", async () => {
    inUse();
    has("blank");
    has("two");
    const s = open();
    const release = google.hold("owned");
    const first = s.pick("blank");
    await expect(s.pick("two")).rejects.toThrow("The last change is still being made. Try again in a moment.");
    release();
    await first;
    expect(saved().calendar?.id).toBe("blank");
  });

  test("it can't be written down: the words come off again", async () => {
    inUse();
    has("blank");
    const s = open();
    const mark = google.mark;
    google.mark = async (id, on) => {
      await mark(id, on);
      // The record is gone at the moment it is to be written.
      if (on) rmSync(file());
    };
    await expect(s.pick("blank")).rejects.toThrow("sharing.json is gone. Try again.");
    expect(words("blank")).toBe("none");
  });

  test("Google has no OK for changing a calendar he made: said so, nothing changed, and sharing itself still has its OK", async () => {
    inUse();
    has("blank");
    // The sign-in lacks the permission, or Google says the calendar isn't one the app made.
    for (const error of [new NeedsPermission(), new CalendarError("Google Calendar (gws) failed: Google answered 404.", true, true, 404)]) {
      const s = open();
      google.failNext("mark", "before", error);
      google.calls.length = 0;
      await expect(s.pick("blank")).rejects.toThrow("Google needs one more OK before you can pick a calendar you made yourself. Ask Claude to set up sharing.");
      expect(changesOf().map((c) => c.op)).toEqual(["mark"]);
      expect((await s.view()).needsOk).toBe(false);
      expect(saved().calendar?.id).toBe(OLD);
    }
  });

  test("the plugin stops just before it is written down: it doesn't say saved, and the words come off", async () => {
    inUse();
    has("blank");
    let left = -1;
    const mark = google.mark;
    google.mark = async (id, on) => {
      await mark(id, on);
      if (on) left = 1;
    };
    // The look right after the words are on still goes; the one at the write doesn't.
    const s = open({ stopped: () => left === 0 || (left > 0 && left-- < 0) });
    await expect(s.pick("blank")).rejects.toThrow("The plugin is reloading: nothing was saved. Try again.");
    expect(saved().calendar?.id).toBe(OLD);
    expect(words("blank")).toBe("none");
  });

  test("the plugin stops: nothing is written", async () => {
    inUse();
    has("blank");
    const s = open();
    const release = google.hold("hasOthers");
    const pick = s.pick("blank");
    await vi.waitFor(() => expect(google.calls.some((c) => c.op === "hasOthers")).toBe(true));
    stopped = true;
    release();
    await expect(pick).rejects.toThrow("The plugin is reloading: nothing was saved. Try again.");
    expect(saved().calendar?.id).toBe(OLD);
  });
});

describe("the record", () => {
  test("a look for the calendar in the middle of a run doesn't undo a pick", async () => {
    // Nothing recorded and not looked yet: the run asks who he is, and he picks meanwhile.
    has("blank");
    let release!: () => void;
    let wait: Promise<void> | null = new Promise((r) => (release = r));
    const s = open({
      who: async () => {
        const w = wait;
        wait = null;
        await w;
        return who;
      },
    });
    const run = s.tick();
    await new Promise((r) => setTimeout(r, 10));
    const out = await s.pick("blank");
    release();
    await run;
    expect(out.id).toBe("blank");
    expect(saved().calendar?.id).toBe("blank");
  });

  test("damaged with one still being left: that one is not taken for the calendar in use", async () => {
    inUse();
    has("blank");
    const s = open();
    await s.pick("blank");
    const text = readFileSync(file(), "utf8");
    // Only the part on the calendar in use is lost.
    writeFileSync(file(), text.replace(/"calendar": \{[^}]*\},/, '"calendar": {,'));
    google.calendars_.get(OLD)!.words = "none";
    await open().tick();
    expect(saved().calendar?.id).toBe("blank");
  });
});
