import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CalendarError } from "../src/gws-calendar";
import { NEEDS_OK, NeedsPermission, type AclRule } from "../src/gws-share";
import { doubtOf, type Standing } from "../src/share-record";
import { makeShare, type ShareRecord, type SharePerson, type Taken } from "../src/share";
import type { Span } from "../src/share-types";
import { fakeShare, type FakeShare } from "./fake-share";

const CANT = "Can't check with Google right now.";
const TWO = 'Google has two "open or taken" calendars from Lessons. Ask Claude to look.';
const TWO_ACCOUNTS = "Lessons shares your times from two Google accounts. Ask Claude to look.";
const LOST = 'Google\'s answer got lost. Check "Also on your shared times".';
const OTHER_LOGIN = "Lessons is signed in to another Google account than the one that shares your times.";
const NO_ACCOUNT = "Set up your Google Calendar first.";
const cantReach = (name: string) => `Couldn't reach Google, so ${name} can still see your times. Try again.`;

const A: Span = { startUtc: "2027-01-11T06:00:00Z", endUtc: "2027-01-11T08:00:00Z" };
const B: Span = { startUtc: "2027-01-12T06:00:00Z", endUtc: "2027-01-12T08:00:00Z" };
const C: Span = { startUtc: "2027-01-13T06:00:00Z", endUtc: "2027-01-13T08:00:00Z" };
const all = (...spans: Span[]): Taken => ({ spans, open: [], complete: true, why: null, daysOffThere: true });
/** A full read that also has open starts. */
const both = (spans: Span[], ...open: Span[]): Taken => ({ ...all(...spans), open });
const part = (why: string, ...spans: Span[]): Taken => ({ spans, open: [], complete: false, why, daysOffThere: false });

const nino: SharePerson = { id: "nino", name: "Nino", sample: false, google: "nino@example.com" };
const ben: SharePerson = { id: "ben", name: "Ben", sample: false, google: "ben@example.com" };
const rule = (who: string | null, over: Partial<AclRule> = {}): AclRule => ({ id: `user:${who}`, role: "freeBusyReader", scope: "user", who, ...over });
const PUBLIC: AclRule = { id: "default", role: "reader", scope: "default", who: null };

let dir: string;
let google: FakeShare;
let google2: FakeShare;
let cards: SharePerson[];
let who: { account: string | null; name: string | null; timeZone: string; me: string | null };
let taken: Taken | Error;
let time: number;
let stopped: boolean;
let lines: string[];
let changes: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "share-"));
  google = fakeShare();
  google2 = fakeShare();
  cards = [nino, ben];
  who = { account: "/tmp/acct", name: "Tamar", timeZone: "Asia/Dubai", me: "me@example.com" };
  taken = all(A, B);
  time = Date.parse("2026-12-30T10:00:00Z");
  stopped = false;
  lines = [];
  changes = 0;
  // Nothing was found at the last look. "No record" below starts without it.
  save({ calendar: null, looked: "/tmp/acct", daysOffSeen: false, people: [] });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function open(over: Partial<Parameters<typeof makeShare>[0]> = {}) {
  // Its own: work left over from one test must not reach the next one's Google.
  const [first, second] = [google, google2];
  return makeShare({
    ownData: dir,
    connector: (account) => (account === "/tmp/acct" ? first : second),
    who: async () => who,
    taken: async () => {
      if (taken instanceof Error) throw taken;
      return taken;
    },
    instructors: async () => cards,
    used: async () => () => null,
    now: () => new Date(time),
    changed: () => void changes++,
    warn: (line) => void lines.push(line),
    stopped: () => stopped,
    ...over,
  });
}
type Share = ReturnType<typeof open>;

const file = () => join(dir, "sharing.json");
const saved = (): ShareRecord => JSON.parse(readFileSync(file(), "utf8"));
const save = (r: ShareRecord) => writeFileSync(file(), JSON.stringify(r));
const held = () => [...google.calendars_.values()][0]!;
const startsOf = (kind: string) => [...held().events.values()].filter((e) => e.kind === kind).map((e) => e.startUtc).sort();
const spans = () => startsOf("taken");
const opens = () => startsOf("open");
const people = () => held().rules.filter((r) => r.role !== "owner").map((r) => r.who);
const ops = (op: string) => google.calls.filter((c) => c.op === op);
const later = (ms = 61_000) => void (time += ms);
const state = async (s: Share, id: string) => (await s.view()).people[id];
const settled = (s: Share, id: string, is: string) => vi.waitFor(async () => expect((await state(s, id))?.state).toBe(is));
const until = (op: string, n = 1) => vi.waitFor(() => expect(ops(op).length).toBeGreaterThanOrEqual(n));

async function turnedOn(s: Share, ...ids: string[]) {
  for (const id of ids) {
    await s.on(id);
    await settled(s, id, "on");
  }
}
/** A calendar Google and the record both know, with nobody on it. */
async function made(...rules: AclRule[]): Promise<string> {
  const { id } = await google.make("Tamar: open or taken", "Asia/Dubai");
  held().rules.push(...rules);
  google.calls.length = 0;
  save({ calendar: { id, name: "Tamar: open or taken", account: "/tmp/acct", me: "me@example.com" }, looked: "/tmp/acct", daysOffSeen: true, people: [] });
  return id;
}
const recorded = (email: string, ruleId: string): ShareRecord["people"][number] => ({ instructor: "nino", name: "Nino", email, rule: ruleId, at: "2026-12-30T10:00:00.000Z" });

describe("on", () => {
  test("off for everyone at first, and after one look nothing asks Google", async () => {
    const s = open();
    await s.tick();
    expect(await s.view()).toEqual({ people: { nino: { state: "off", why: null }, ben: { state: "off", why: null } }, others: [], old: null, needsOk: false });
    await s.tick();
    expect(await s.calendarId()).toBeNull();
    expect(google.calls.map((c) => c.op)).toEqual(["find"]);
  });

  test("makes the calendar, fills it, then adds the person and reads the list back", async () => {
    const s = open();
    await s.on("nino");
    expect((await state(s, "nino"))?.state).toBe("starting");
    await settled(s, "nino", "on");
    expect(held().name).toBe("Tamar: open or taken");
    expect(held().timeZone).toBe("Asia/Dubai");
    expect(spans()).toEqual([A.startUtc, B.startUtc]);
    const order = google.calls.map((c) => c.op);
    expect(order.indexOf("find")).toBeLessThan(order.indexOf("make"));
    expect(order.lastIndexOf("create")).toBeLessThan(order.indexOf("share"));
    expect(order.lastIndexOf("rules")).toBeGreaterThan(order.indexOf("share"));
    expect(saved()).toEqual({
      calendar: { id: await s.calendarId(), name: "Tamar: open or taken", account: "/tmp/acct", me: "me@example.com" },
      looked: "/tmp/acct",
      daysOffSeen: true,
      people: [{ instructor: "nino", name: "Nino", email: "nino@example.com", rule: "user:nino@example.com", at: "2026-12-30T10:00:00.000Z" }],
    });
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect((await state(s, "ben"))?.state).toBe("off");
    expect(changes).toBeGreaterThan(0);
  });

  test("uses the app's own calendar when its id was lost", async () => {
    const { id } = await google.make("Tamar: open or taken", "Asia/Dubai");
    const s = open();
    await turnedOn(s, "nino");
    expect(await s.calendarId()).toBe(id);
    expect(google.calendars_.size).toBe(1);
  });

  test("a make that timed out but landed is used", async () => {
    google.failNext("make", "after");
    await turnedOn(open(), "nino");
    expect(google.calendars_.size).toBe(1);
  });

  test("a make that failed is the person's why", async () => {
    google.failNext("make", "before", new Error("Google said no."));
    const s = open();
    await s.on("nino");
    await vi.waitFor(async () => expect(await state(s, "nino")).toEqual({ state: "off", why: "Google said no." }));
    expect(ops("find")).toHaveLength(2);
  });

  test("two calendars of the app: find's words are the person's why", async () => {
    await google.make("a", "Asia/Dubai");
    await google.make("b", "Asia/Dubai");
    google.calls.length = 0;
    const s = open();
    await s.on("nino");
    await vi.waitFor(async () => expect(await state(s, "nino")).toEqual({ state: "cant-check", why: TWO }));
    expect(ops("make")).toEqual([]);
  });

  test("times that can't all be read: they stay off, with the reason", async () => {
    taken = part("Ben's booking can't be read.", A);
    const s = open();
    await s.on("nino");
    await vi.waitFor(async () => expect(await state(s, "nino")).toEqual({ state: "off", why: "Ben's booking can't be read." }));
    expect(ops("share")).toEqual([]);
    taken = all(A);
    await turnedOn(s, "nino");
    expect((await state(s, "nino"))?.why).toBeNull();
  });

  test("a fill that fails halfway shares with nobody", async () => {
    google.failNext("create", "before");
    const s = open();
    await s.on("nino");
    await vi.waitFor(async () => expect((await state(s, "nino"))?.why).toMatch(/no answer in a minute/));
    expect(people()).toEqual([]);
  });

  test.each<[string, () => void, string]>([
    ["nobody by that id", () => void (cards = [ben]), "No instructor nino"],
    ["a sample", () => void (cards = [{ ...nino, sample: true }]), "Nino is a sample, so nothing can be shared with them."],
    ["no address", () => void (cards = [{ ...nino, google: null }]), "Add their Google address first."],
    ["an address on two cards", () => void (cards = [nino, { ...ben, google: "Nino@Example.com" }]), "Ben has the same Google address."],
    ["his own address", () => void (cards = [{ ...nino, google: "Me@example.com" }]), "That is your own Google address."],
    ["no Google account", () => void (who = { ...who, account: null }), "Set up your Google Calendar first."],
  ])("refused: %s", async (_, set, words) => {
    set();
    const s = open();
    await expect(s.on("nino")).rejects.toThrow(words);
    expect(google.calls).toEqual([]);
    expect((await state(s, "nino"))?.state ?? "").not.toMatch(/^(on|starting)$/);
  });

  test.each<[string, AclRule, string]>([
    ["public", PUBLIC, "Anyone has more access than Lessons gives. Remove that first."],
    ["a domain", rule("example.com", { id: "domain:example.com", scope: "domain" }), "example.com has more access"],
    ["a group", rule("ski@example.com", { id: "group:ski@example.com", scope: "group" }), "ski@example.com has more access"],
    ["a writer", rule("nino@example.com", { role: "writer" }), "nino@example.com has more access"],
  ])("refused while a rule is too wide: %s", async (_, wide, words) => {
    await made(wide);
    const s = open();
    await expect(s.on("ben")).rejects.toThrow(words);
    expect(ops("share")).toEqual([]);
    expect((await s.view()).others).toEqual([{ rule: wide.id, who: wide.who ?? "Anyone", wide: true }]);
  });

  test("a rule too wide that came during the fill stops it too", async () => {
    const s = open();
    const release = google.hold("create");
    await s.on("nino");
    await until("create");
    held().rules.push(PUBLIC);
    release();
    await vi.waitFor(async () => expect((await state(s, "nino"))?.why).toMatch(/^Anyone has more access/));
    expect(ops("share")).toEqual([]);
  });

  test("refused while the list can't be read", async () => {
    await made();
    google.failNext("rules", "before");
    await expect(open().on("nino")).rejects.toThrow(CANT);
    expect(ops("share")).toEqual([]);
  });

  test("the address changed while setting up: nobody is added", async () => {
    const s = open();
    const release = google.hold("create");
    await s.on("nino");
    await until("create");
    cards = [{ ...nino, google: "other@example.com" }];
    release();
    await vi.waitFor(async () => expect((await state(s, "nino"))?.why).toBe("Nino's Google address changed. Try again."));
    expect(people()).toEqual([]);
  });

  test("a second tap while setting up does nothing more", async () => {
    const s = open();
    await Promise.all([s.on("nino"), s.on("nino")]);
    await settled(s, "nino", "on");
    expect(ops("share")).toHaveLength(1);
  });

  test("someone already on the list is not emailed again", async () => {
    await made(rule("nino@example.com"));
    const s = open();
    await s.on("nino");
    await vi.waitFor(() => expect(saved().people).toHaveLength(1));
    expect(ops("share")).toEqual([]);
  });

  test("an insert that timed out but landed is on", async () => {
    google.failNext("share", "after");
    const s = open();
    await turnedOn(s, "nino");
    expect(await state(s, "nino")).toEqual({ state: "on", why: null });
    expect(saved().people[0]!.rule).toBe("user:nino@example.com");
  });

  test("Google writes the address in a form the app doesn't know: on, by its rule, and off takes it away", async () => {
    google.writes = () => "n.k@example.org";
    const s = open();
    await turnedOn(s, "nino");
    expect(saved().people[0]!.rule).toBe("user:n.k@example.org");
    expect((await s.view()).others).toEqual([]);
    await s.tick();
    expect((await state(s, "nino"))?.state).toBe("on");
    await s.on("nino");
    await settled(s, "nino", "on");
    expect(ops("share")).toHaveLength(1);
    await s.off({ instructor: "nino" });
    expect(people()).toEqual([]);
    expect(saved().people).toEqual([]);
  });

  test("the rule's id is in the record before the list is read back", async () => {
    google.writes = () => "n.k@example.org";
    const s = open();
    const release = google.hold("share");
    await s.on("nino");
    await until("share");
    google.failNext("rules", "before");
    const before = changes;
    release();
    await vi.waitFor(() => expect(changes).toBeGreaterThan(before));
    expect(saved().people[0]!.rule).toBe("user:n.k@example.org");
    expect((await state(open(), "nino"))?.state).toBe("on");
  });

  describe("no answer to the insert, and it landed under an address the app doesn't know", () => {
    const N_K = "n.k@example.org";
    beforeEach(() => {
      google.writes = () => N_K;
      google.failNext("share", "after");
    });

    test("on, recorded, not among the others, and off takes them away", async () => {
      await made(rule("old@example.com"));
      const s = open();
      await turnedOn(s, "nino");
      expect(await state(s, "nino")).toEqual({ state: "on", why: null });
      expect(saved().people).toEqual([{ ...recorded("nino@example.com", `user:${N_K}`) }]);
      expect((await s.view()).others.map((o) => o.who)).toEqual(["old@example.com"]);
      await s.off({ instructor: "nino" });
      expect(people()).toEqual(["old@example.com"]);
    });

    test.each([500, 503, 408, 429])("%i is no answer either", async (status) => {
      google.failNext("share", "after", new CalendarError("x", false, false, status));
      // The one of beforeEach first.
      const s = open();
      await turnedOn(s, "nino");
      await s.off({ instructor: "nino" });
      await turnedOn(s, "nino");
      expect(saved().people[0]!.rule).toBe(`user:${N_K}`);
    });

    test("two new ones: neither is taken as theirs, the card says so, and off throws", async () => {
      const s = open();
      const release = google.hold("share");
      await s.on("nino");
      await until("share");
      held().rules.push(rule("old@example.com"));
      release();
      await settled(s, "nino", "cant-check");
      expect(await state(s, "nino")).toEqual({ state: "cant-check", why: LOST });
      expect((await s.view()).others.map((o) => o.who)).toEqual(["old@example.com", N_K]);
      await expect(s.off({ instructor: "nino" })).rejects.toThrow(LOST);
      expect(people()).toHaveLength(2);
      const n = ops("rules").length;
      await s.view();
      await s.view();
      expect(ops("rules")).toHaveLength(n);
      expect(await state(open(), "nino")).toEqual({ state: "cant-check", why: LOST });
      await s.off({ rule: "user:old@example.com" });
      // One left may still be theirs, or the stranger's: which one went isn't known.
      expect(await state(s, "nino")).toEqual({ state: "cant-check", why: LOST });
      expect((await s.view()).others.map((o) => o.who)).toEqual([N_K]);
      await expect(s.off({ instructor: "nino" })).rejects.toThrow(LOST);
      expect(await state(open(), "nino")).toEqual({ state: "cant-check", why: LOST });
      await s.off({ rule: `user:${N_K}` });
      expect(await state(s, "nino")).toEqual({ state: "off", why: null });
      expect(saved().people).toEqual([]);
    });

    describe("already lost once", () => {
      const lost = async () => {
        await made(rule("old@example.com"), rule("new@example.com"));
        save({ ...saved(), people: [{ ...recorded("nino@example.com", ""), before: ["user:me@example.com"] }] });
      };
      /** Turns Nino on again and waits until that is over. */
      const again = async (s: Share) => {
        await s.on("nino");
        await vi.waitFor(async () => expect((await state(s, "nino"))?.state).not.toBe("starting"));
      };

      test("on again, and Google refuses it: still can't check, also after a restart", async () => {
        await lost();
        const real = google.share;
        google.share = async () => Promise.reject(new CalendarError("x", false, false, 403));
        const s = open();
        await again(s);
        expect(await state(s, "nino")).toEqual({ state: "cant-check", why: LOST });
        expect(await state(open(), "nino")).toEqual({ state: "cant-check", why: LOST });
        await expect(s.off({ instructor: "nino" })).rejects.toThrow(LOST);
        google.share = real;
      });

      test("on again, and that answer is lost too: still can't check", async () => {
        await lost();
        google.share = async () => Promise.reject(new Error("no answer"));
        const s = open();
        await again(s);
        expect(await state(s, "nino")).toEqual({ state: "cant-check", why: LOST });
        await expect(open().off({ instructor: "nino" })).rejects.toThrow(LOST);
      });

      test("on again with an answer: on by Google's id, and off takes away only theirs", async () => {
        await lost();
        google.share = async (id) => {
          google.calendars_.get(id)!.rules.push(rule(N_K));
          return `user:${N_K}`;
        };
        const s = open();
        await turnedOn(s, "nino");
        await s.off({ instructor: "nino" });
        expect(people()).toEqual(["old@example.com", "new@example.com"]);
        expect((await state(s, "nino"))?.state).toBe("off");
      });

      test("Remove on the line shown from the record alone does not say they are off", async () => {
        await lost();
        cards = [ben];
        await expect(open().off({ rule: "user:nino@example.com" })).rejects.toThrow(LOST);
        expect(people()).toHaveLength(2);
      });

      test("one with their address: on", async () => {
        await lost();
        const s = open();
        await s.tick();
        held().rules.push(rule("nino@example.com"));
        await s.tick();
        expect((await state(s, "nino"))?.state).toBe("on");
        expect(saved().people).toEqual([recorded("nino@example.com", "user:nino@example.com")]);
      });
    });

    test("someone else's recorded rule is not taken for theirs, whatever its address", async () => {
      await made(rule("b@example.org"));
      save({ ...saved(), people: [{ ...recorded("nino@example.com", ""), before: ["user:me@example.com"] }, { ...recorded("ben@example.com", "user:b@example.org"), instructor: "ben", name: "Ben" }] });
      const s = open();
      expect((await s.view()).people).toMatchObject({ nino: { state: "off" }, ben: { state: "on" } });
      await s.off({ instructor: "nino" });
      expect(people()).toEqual(["b@example.org"]);
    });

    test("Remove on one shown from the record alone leaves another card's new rule", async () => {
      await made(rule("ben@example.com"));
      save({ ...saved(), people: [{ ...recorded("gone@example.com", ""), instructor: "gone", before: ["user:me@example.com"] }] });
      await open().off({ rule: "user:gone@example.com" });
      expect(people()).toEqual(["ben@example.com"]);
    });

    test("off while it is on its way takes them away too", async () => {
      const s = open();
      const release = google.hold("share");
      await s.on("nino");
      await until("share");
      const off = s.off({ instructor: "nino" });
      release();
      await off;
      expect(people()).toEqual([]);
    });

    test("stopped before the list was read back: the next start shows them on", async () => {
      const release = google.hold("share");
      await open().on("nino");
      await until("share");
      stopped = true;
      release();
      await vi.waitFor(() => expect(people()).toEqual([N_K]));
      stopped = false;
      const s = open();
      expect((await state(s, "nino"))?.state).toBe("on");
      await s.off({ instructor: "nino" });
      expect(people()).toEqual([]);
    });

    test("after a restart too, someone else's new rule is not taken for theirs", async () => {
      await made(rule("ben@example.com"));
      save({ ...saved(), people: [{ ...recorded("nino@example.com", ""), before: ["user:me@example.com"] }] });
      const s = open();
      await s.tick();
      expect(saved().people).toEqual([]);
      await s.off({ instructor: "nino" });
      expect(people()).toEqual(["ben@example.com"]);
    });

    test("someone else's new rule is not taken for theirs", async () => {
      google.writes = (email) => email;
      const s = open();
      const real = google.share;
      google.share = (id) => {
        held().rules.push(rule("ben@example.com"));
        return real(id, "ben@example.com");
      };
      await s.on("nino");
      await settled(s, "nino", "off");
      expect((await state(s, "ben"))?.state).toBe("on");
    });
  });

  test("Google refused the insert: a rule that came meanwhile is not theirs", async () => {
    const s = open();
    google.failNext("share", "before", new CalendarError("Google Calendar (gws) failed: Google answered 400.", false, false, 400));
    const release = google.hold("share");
    await s.on("nino");
    await until("share");
    held().rules.push(rule("old@example.com"));
    release();
    await settled(s, "nino", "off");
    expect((await s.view()).others.map((o) => o.who)).toEqual(["old@example.com"]);
  });

  test("an insert that did not land is off, with the reason, and out of the record", async () => {
    google.failNext("share", "before");
    const s = open();
    await s.on("nino");
    await vi.waitFor(async () => expect(await state(s, "nino")).toEqual({ state: "off", why: "Google Calendar (gws) failed: no answer in a minute." }));
    expect(saved().people).toEqual([]);
  });

  test("an insert that landed while the list can't be read: can't check, then on", async () => {
    const s = open();
    const release = google.hold("share");
    await s.on("nino");
    await until("share");
    google.failNext("rules", "before");
    google.failNext("rules", "before");
    // No view until it is done: a view would use up a failure.
    const before = changes;
    release();
    await vi.waitFor(() => expect(changes).toBeGreaterThan(before));
    expect((await state(s, "nino"))?.state).toBe("cant-check");
    expect(await state(s, "nino")).toEqual({ state: "on", why: null });
    await vi.waitFor(() => expect(saved().people[0]!.rule).toBe("user:nino@example.com"));
  });

  test("a missing permission says so, until it is there", async () => {
    google.failNext("make", "before", new NeedsPermission());
    const s = open();
    await s.on("nino");
    await vi.waitFor(async () => expect(await state(s, "nino")).toEqual({ state: "off", why: NEEDS_OK }));
    expect((await s.view()).needsOk).toBe(true);
    await turnedOn(s, "nino");
    expect((await s.view()).needsOk).toBe(false);
  });

  test("an owner rule for the calendar's own id is nobody", async () => {
    google.ownsItself = true;
    const s = open();
    await turnedOn(s, "nino");
    expect((await s.view()).others).toEqual([]);
  });
});

describe("off", () => {
  test("takes them off at once, and out of the record", async () => {
    const s = open();
    await turnedOn(s, "nino", "ben");
    await s.off({ instructor: "nino" });
    expect(people()).toEqual(["ben@example.com"]);
    expect((await state(s, "nino"))?.state).toBe("off");
    expect((await state(s, "ben"))?.state).toBe("on");
    expect(saved().people.map((p) => p.instructor)).toEqual(["ben"]);
  });

  test("every rule of theirs goes, whatever way the address is written", async () => {
    cards = [{ ...nino, google: "nino.k@gmail.com" }, ben];
    const id = await made(rule("NinoK@gmail.com"), rule("n.i.n.o.k+ski@googlemail.com"), rule("old@example.com"), rule("ben@example.com"));
    save({ ...saved(), people: [recorded("nino.k@gmail.com", "user:old@example.com")] });
    await open().off({ instructor: "nino" });
    expect(people()).toEqual(["ben@example.com"]);
    expect(ops("unshare")).toHaveLength(3);
    expect(saved().calendar?.id).toBe(id);
  });

  test("dots count outside Gmail", async () => {
    await made(rule("ni.no@example.com"));
    const s = open();
    expect((await state(s, "nino"))?.state).toBe("off");
    await s.off({ instructor: "nino" });
    expect(people()).toEqual(["ni.no@example.com"]);
  });

  test.each(["rules", "unshare"] as const)("Google can't be reached (%s): it says so, they stay on, and the next tap works", async (op) => {
    const s = open();
    await turnedOn(s, "nino");
    google.failNext(op, "before");
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(cantReach("Nino"));
    expect((await state(s, "nino"))?.state).toBe("on");
    expect(saved().people).toHaveLength(1);
    await s.off({ instructor: "nino" });
    expect(people()).toEqual([]);
  });

  test("the list can't be read back: not said to be off", async () => {
    const s = open();
    await turnedOn(s, "nino");
    const release = google.hold("unshare");
    const off = s.off({ instructor: "nino" });
    await until("unshare");
    google.failNext("rules", "before");
    release();
    await expect(off).rejects.toThrow(cantReach("Nino"));
  });

  test("a removal that timed out but landed is off", async () => {
    const s = open();
    await turnedOn(s, "nino");
    google.failNext("unshare", "after");
    await s.off({ instructor: "nino" });
    expect((await state(s, "nino"))?.state).toBe("off");
  });

  test("needs nothing from the settings, the times or the cards", async () => {
    await turnedOn(open(), "nino");
    const broken = async () => Promise.reject(new Error("broken"));
    await open({ who: broken, taken: broken, instructors: broken }).off({ instructor: "nino" });
    expect(people()).toEqual([]);
  });

  test("cards that can't be read and nobody recorded: not said to be off", async () => {
    await made(rule("nino@example.com"));
    await expect(open({ instructors: async () => Promise.reject(new Error("broken")) }).off({ instructor: "nino" })).rejects.toThrow("broken");
  });

  test("during their own fill: cancelled, never shared", async () => {
    const s = open();
    const release = google.hold("create");
    await s.on("nino");
    await until("create");
    const off = s.off({ instructor: "nino" });
    release();
    await off;
    await settled(s, "nino", "off");
    expect(ops("create")).toHaveLength(1);
    await s.tick();
    expect(ops("share")).toEqual([]);
    expect((await state(s, "nino"))?.why).toBeNull();
  });

  test("while the insert is on its way: taken off again", async () => {
    const s = open();
    const release = google.hold("share");
    await s.on("nino");
    await until("share");
    const off = s.off({ instructor: "nino" });
    expect((await state(s, "nino"))?.state).toBe("starting");
    release();
    await off;
    await settled(s, "nino", "off");
    expect(people()).toEqual([]);
    expect(saved().people).toEqual([]);
  });

  test("goes ahead of someone else's fill, which then goes on", async () => {
    const s = open();
    await turnedOn(s, "nino");
    taken = all(A, B, C, { ...C, endUtc: "2027-01-13T10:00:00Z" });
    const release = google.hold("create");
    const before = ops("create").length;
    await s.on("ben");
    await until("create", before + 1);
    const off = s.off({ instructor: "nino" });
    release();
    await off;
    expect(ops("create")).toHaveLength(before + 1);
    await settled(s, "ben", "on");
    expect(people()).toEqual(["ben@example.com"]);
  });

  test("off while waiting behind someone else's fill: off at once, not still setting up", async () => {
    const s = open();
    const first = google.hold("create");
    const second = google.hold("create");
    await s.on("ben");
    await until("create");
    await s.on("nino");
    const off = s.off({ instructor: "nino" });
    first();
    await off;
    await until("create", 2);
    expect((await state(s, "nino"))?.state).toBe("off");
    expect((await state(s, "ben"))?.state).toBe("starting");
    second();
    await settled(s, "ben", "on");
    expect(people()).toEqual(["ben@example.com"]);
  });

  test("someone else turned off just before the insert: the new one is in the record when Google is asked", async () => {
    const offs: Promise<void>[] = [];
    let armed = false;
    let asked = 0;
    const s: Share = open({
      now: () => {
        // The clock is read for the list, then for the person's own record: the tap lands there.
        if (armed && ++asked === 2) offs.push(s.off({ instructor: "ben" }));
        return new Date(time);
      },
    });
    await turnedOn(s, "ben");
    const real = google.share;
    let recordedThen: string[] = [];
    google.share = (id, email) => {
      recordedThen = saved().people.map((p) => p.instructor);
      return real(id, email);
    };
    const n = ops("rules").length;
    const rules = google.rules;
    // From the last read of the list before the insert on.
    google.rules = (id) => ((armed ||= ops("rules").length === n + 2), rules(id));
    await s.on("nino");
    await settled(s, "nino", "on");
    await Promise.all(offs);
    expect(offs).toHaveLength(1);
    expect(recordedThen).toContain("nino");
    expect(people()).toEqual(["nino@example.com"]);
    expect(saved().people.map((p) => p.instructor)).toEqual(["nino"]);
  });

  test("someone else turned off during the insert, whose address Google writes its own way: still on", async () => {
    const s = open();
    await turnedOn(s, "ben");
    google.writes = () => "n.k@example.org";
    const release = google.hold("share");
    await s.on("nino");
    await until("share", 2);
    const off = s.off({ instructor: "ben" });
    release();
    await off;
    await settled(s, "nino", "on");
    expect(saved().people).toMatchObject([{ instructor: "nino", rule: "user:n.k@example.org" }]);
  });

  test("an insert with no answer that lands only after someone else's off: still in the record", async () => {
    const s = open();
    await turnedOn(s, "ben");
    google.failNext("share", "before");
    const release = google.hold("share");
    await s.on("nino");
    await until("share", 2);
    const n = ops("rules").length;
    const real = google.rules;
    google.rules = (id) => {
      // The off reads the list twice; it lands after that.
      if (ops("rules").length === n + 2) held().rules.push(rule("nino@example.com"));
      return real(id);
    };
    const off = s.off({ instructor: "ben" });
    release();
    await off;
    await settled(s, "nino", "on");
    expect(saved().people).toMatchObject([{ instructor: "nino", rule: "user:nino@example.com" }]);
  });

  test.each(["taken", "who"] as const)("does not wait while %s() is still being read", async (slow) => {
    await turnedOn(open(), "nino", "ben");
    let release!: () => void;
    let asked = false;
    const wait = new Promise<void>((resolve) => (release = resolve));
    const slowly = <T,>(give: () => T) => async () => ((asked = true), await wait, give());
    const s = open(slow === "taken" ? { taken: slowly(() => taken as Taken) } : { who: slowly(() => who) });
    const tick = s.tick();
    await vi.waitFor(() => expect(asked).toBe(true));
    await s.off({ instructor: "nino" });
    await s.off({ instructor: "ben" });
    expect(people()).toEqual([]);
    release();
    await tick;
  });

  test("on again right after off ends on", async () => {
    const s = open();
    const release = google.hold("create");
    await s.on("nino");
    await until("create");
    const off = s.off({ instructor: "nino" });
    const on = s.on("nino");
    release();
    await Promise.all([off, on]);
    await settled(s, "nino", "on");
    expect(people()).toEqual(["nino@example.com"]);
  });

  test("a stranger goes by rule, and his own rule never does", async () => {
    await made(rule("old@example.com"), PUBLIC);
    const s = open();
    await s.off({ rule: "user:old@example.com" });
    await s.off({ rule: "default" });
    expect((await s.view()).others).toEqual([]);
    await expect(s.off({ rule: "user:me@example.com" })).rejects.toThrow("That is the calendar's owner.");
    google.failNext("rules", "before");
    await expect(s.off({ rule: "default" })).rejects.toThrow(cantReach("anyone"));
  });
});

describe("view", () => {
  test("Google's list is the truth", async () => {
    await made(rule("Nino@Example.com"));
    save({ ...saved(), people: [{ ...recorded("ben@example.com", "user:ben@example.com"), instructor: "ben", name: "Ben" }] });
    const v = await open().view();
    expect(v.people).toEqual({ nino: { state: "on", why: null }, ben: { state: "off", why: null } });
    expect(v.others).toEqual([]);
  });

  test("Google writes the address its own way: still on", async () => {
    cards = [{ ...nino, google: "ni.no@gmail.com" }];
    google.writes = () => "Nino@gmail.com";
    const s = open();
    await turnedOn(s, "nino");
    expect((await s.view()).others).toEqual([]);
  });

  test("whoever matches no real card is listed", async () => {
    cards = [{ ...nino, sample: true }];
    await made(rule("nino@example.com"), rule("gone@example.com"));
    save({ ...saved(), people: [{ ...recorded("gone@example.com", "user:gone@example.com"), instructor: "gone", name: "Gone" }] });
    expect((await open().view()).others).toEqual([
      { rule: "user:nino@example.com", who: "nino@example.com", wide: false },
      { rule: "user:gone@example.com", who: "gone@example.com", wide: false },
    ]);
  });

  test("a person on a card who can change it is on, and listed as wide", async () => {
    await made(rule("nino@example.com", { role: "writer" }));
    const v = await open().view();
    expect(v.people.nino!.state).toBe("on");
    expect(v.others).toEqual([{ rule: "user:nino@example.com", who: "nino@example.com", wide: true }]);
  });

  test("me unknown: a single owner is him, two are both shown", async () => {
    who.me = null;
    const id = await made();
    save({ ...saved(), calendar: { ...saved().calendar!, me: null } });
    held().rules.push(rule(id, { role: "owner" }));
    const s = open();
    expect((await s.view()).others).toEqual([]);
    held().rules.push(rule("co@example.com", { role: "owner" }));
    later();
    expect((await s.view()).others.map((o) => o.who)).toEqual(["me@example.com", "co@example.com"]);
  });

  test("another owner is shown", async () => {
    await made(rule("co@example.com", { role: "owner" }));
    expect((await open().view()).others).toEqual([{ rule: "user:co@example.com", who: "co@example.com", wide: true }]);
  });

  test("a list that can't be read: can't check, never off; strangers seen before stay listed", async () => {
    await made(rule("old@example.com"));
    const s = open();
    await s.view();
    later();
    google.failNext("rules", "before");
    const v = await s.view();
    expect(v.people).toEqual({ nino: { state: "cant-check", why: CANT }, ben: { state: "cant-check", why: CANT } });
    expect(v.others.map((o) => o.who)).toEqual(["old@example.com"]);
  });

  test("a list never read yet: recorded people without a card are listed, and can be removed", async () => {
    await made(rule("Gone@Example.com"), rule("old@example.com"));
    const gone = { ...recorded("gone@example.com", ""), instructor: "gone", name: "Gone" };
    save({ ...saved(), people: [recorded("nino@example.com", "user:nino@example.com"), gone, { ...gone, instructor: "old", email: "old@example.com", rule: "user:old@example.com" }] });
    const s = open();
    google.failNext("rules", "before");
    const { others } = await s.view();
    expect(others).toEqual([
      { rule: "user:gone@example.com", who: "gone@example.com", wide: false },
      { rule: "user:old@example.com", who: "old@example.com", wide: false },
    ]);
    await s.off({ rule: others[0]!.rule });
    expect(people()).toEqual(["old@example.com"]);
  });

  test("the list is kept for a minute, and read fresh after a change", async () => {
    const s = open();
    await turnedOn(s, "nino");
    await s.view();
    const n = ops("rules").length;
    held().rules.push(rule("old@example.com"));
    later(30_000);
    expect((await s.view()).others).toEqual([]);
    expect(ops("rules")).toHaveLength(n);
    later(31_000);
    expect((await s.view()).others).toHaveLength(1);
  });

  test("a list asked for before a change is not used after it", async () => {
    const s = open();
    await turnedOn(s, "nino");
    later();
    // The fake answers after the wait, so the old list is given by hand.
    const old = structuredClone(held().rules);
    let release!: () => void;
    const real = google.rules;
    google.rules = () => new Promise((resolve) => (release = () => resolve(old)));
    const view = s.view();
    await vi.waitFor(() => expect(release).toBeDefined());
    google.rules = real;
    await s.off({ instructor: "nino" });
    release();
    expect((await view).people.nino!.state).toBe("off");
    expect((await state(s, "nino"))?.state).toBe("off");
  });

});

describe.each<[string, () => void]>([
  ["no sharing.json", () => rmSync(file())],
  ["a sharing.json that can't be read", () => writeFileSync(file(), "{ nino")],
])("%s", (_, lose) => {
  beforeEach(lose);

  test("nothing in Google: can't check until looked, then off, with a fresh record", async () => {
    const s = open();
    expect((await s.view()).people).toEqual({ nino: { state: "cant-check", why: CANT }, ben: { state: "cant-check", why: CANT } });
    await settled(s, "nino", "off");
    expect(saved()).toEqual({ calendar: null, looked: "/tmp/acct", daysOffSeen: false, people: [] });
    expect(changes).toBeGreaterThan(0);
    await s.off({ instructor: "nino" });
    await s.view();
    expect(ops("find")).toHaveLength(1);
  });

  test("the calendar is there, under another name: taken back, and everyone on it shows", async () => {
    const { id } = await google.make("Renamed", "Asia/Dubai");
    held().rules.push(rule("nino@example.com"), rule("old@example.com"));
    const s = open();
    await s.tick();
    const v = await s.view();
    expect(v.people).toEqual({ nino: { state: "on", why: null }, ben: { state: "off", why: null } });
    expect(v.others.map((o) => o.who)).toEqual(["old@example.com"]);
    expect(saved().calendar).toEqual({ id, name: "Renamed", account: "/tmp/acct", me: "me@example.com" });
    expect(spans()).toEqual([A.startUtc, B.startUtc]);
    await s.off({ instructor: "nino" });
    expect(people()).toEqual(["old@example.com"]);
  });

  test("off can't be confirmed before that", async () => {
    await google.make("x", "Asia/Dubai");
    held().rules.push(rule("nino@example.com"));
    const s = open();
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(cantReach("Nino"));
    await expect(s.off({ rule: "user:old@example.com" })).rejects.toThrow(cantReach("old@example.com"));
    expect(people()).toEqual(["nino@example.com"]);
  });

  test("on looks first, uses what it finds, and shares with nobody when it can't look", async () => {
    await google.make("Renamed", "Asia/Dubai");
    google.calls.length = 0;
    google.failNext("find", "before");
    const s = open();
    const before = changes;
    await s.on("nino");
    await vi.waitFor(() => expect(changes).toBeGreaterThan(before + 1));
    expect(google.calls.map((c) => c.op)).toEqual(["find"]);
    await turnedOn(s, "nino");
    expect(google.calendars_.size).toBe(1);
  });

  test("on makes one when there is none, having looked once", async () => {
    await turnedOn(open(), "nino");
    expect(ops("find")).toHaveLength(1);
    expect(ops("make")).toHaveLength(1);
  });

  test("a look that fails is tried again at the next view or tick, not by itself", async () => {
    google.failNext("find", "before");
    google.failNext("find", "before");
    const s = open();
    await s.view();
    await until("find");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ops("find")).toHaveLength(1);
    await s.tick();
    expect(ops("find")).toHaveLength(2);
    await s.tick();
    expect((await state(s, "nino"))?.state).toBe("off");
  });

  test("two calendars: the reason is shown", async () => {
    await google.make("a", "Asia/Dubai");
    await google.make("b", "Asia/Dubai");
    const s = open();
    await s.tick();
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: TWO });
  });

  test("no permission: the reason is shown", async () => {
    google.failNext("find", "before", new NeedsPermission());
    const s = open();
    await s.tick();
    const v = await s.view();
    expect(v.people.nino!.why).toBe(NEEDS_OK);
    expect(v.needsOk).toBe(true);
  });

  test("no Google account set: can't check, says what to do, and the log stays quiet", async () => {
    who.account = null;
    const s = open();
    await s.tick();
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: "Set up your Google Calendar first." });
    expect(lines).toEqual([]);
    expect(google.calls).toEqual([]);
  });
});

describe("no calendar recorded", () => {
  /** Nino is on account A's list, the record is lost, and the settings are on B. */
  async function lostOnB(): Promise<Share> {
    await google.make("Tamar: open or taken", "Asia/Dubai");
    held().rules.push(rule("nino@example.com"));
    rmSync(file());
    who.account = "/tmp/other";
    const s = open();
    await s.tick();
    return s;
  }

  test("back on the old account it is looked for again, and off is not said before", async () => {
    const s = await lostOnB();
    expect(saved()).toMatchObject({ calendar: null, looked: "/tmp/other" });
    who.account = "/tmp/acct";
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(CANT);
    expect((await state(s, "nino"))?.state).toBe("cant-check");
    await settled(s, "nino", "on");
    await s.off({ instructor: "nino" });
    expect(people()).toEqual([]);
  });

  test("tick looks again after a change of account, and once at each start", async () => {
    const s = await lostOnB();
    await s.tick();
    expect(google2.calls.map((c) => c.op)).toEqual(["find"]);
    await open().tick();
    expect(google2.calls.map((c) => c.op)).toEqual(["find", "find"]);
    who.account = "/tmp/acct";
    await s.tick();
    expect((await state(s, "nino"))?.state).toBe("on");
  });

  test("at a start: can't check and off throws until the look has worked", async () => {
    google.failNext("find", "before");
    const s = open();
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(CANT);
    await s.tick();
    expect((await state(s, "nino"))?.state).toBe("cant-check");
    await settled(s, "nino", "off");
    await s.off({ instructor: "nino" });
  });

  test("whose account it is can't be read: can't check, and off throws", async () => {
    const s = open({ who: async () => Promise.reject(new Error("broken")) });
    expect((await state(s, "nino"))?.state).toBe("cant-check");
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(CANT);
  });

  test("no permission: the card and a tap to turn off give that reason, not that they can see the times", async () => {
    for (let i = 0; i < 9; i++) google.failNext("find", "before", new NeedsPermission());
    const s = open();
    await s.tick();
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: NEEDS_OK });
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(NEEDS_OK);
  });

  test("no Google Calendar set up: a tap to turn off says that, also with no look before", async () => {
    who.account = null;
    const s = open();
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(NO_ACCOUNT);
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: NO_ACCOUNT });
    // Set up since: that reason is not kept.
    who.account = "/tmp/acct";
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: CANT });
    await settled(s, "nino", "off");
  });

  test("a calendar recorded and nobody on it: off gives the real reason", async () => {
    await made();
    const s = open();
    google.failNext("rules", "before", new NeedsPermission());
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(NEEDS_OK);
    google.failNext("rules", "before");
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(CANT);
    // One on Google's list as last read can still see them, recorded or not.
    held().rules.push(rule("nino@example.com"));
    await s.tick();
    google.failNext("rules", "before", new NeedsPermission());
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(cantReach("Nino"));
  });

  test("two calendars there, then the settings move to another account: still never off", async () => {
    await google.make("a", "Asia/Dubai");
    await google.make("b", "Asia/Dubai");
    const s = open();
    await s.tick();
    who.account = "/tmp/other";
    await s.tick();
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: OTHER_LOGIN });
  });

  test("a look keeps what was known of days-off.md", async () => {
    save({ calendar: null, looked: "/tmp/other", daysOffSeen: true, people: [] });
    await open().tick();
    expect(saved()).toEqual({ calendar: null, looked: "/tmp/acct", daysOffSeen: true, people: [] });
  });

  test("a look that works takes the missing permission back", async () => {
    google.failNext("find", "before", new NeedsPermission());
    const s = open();
    await s.tick();
    expect((await s.view()).needsOk).toBe(true);
    await settled(s, "nino", "off");
    expect((await s.view()).needsOk).toBe(false);
  });
});

describe("a damaged sharing.json that still names the calendar", () => {
  const damaged = (id: string, over = "") => `{"calendar": {"id": "${id}", "name": "x", "account": "/tmp/acct", "me": "me@example.com"}, ${over}"people": [ oops`;

  test("found by the look: taken back", async () => {
    const id = await made(rule("nino@example.com"));
    writeFileSync(file(), damaged(id));
    const s = open();
    await s.tick();
    expect((await state(s, "nino"))?.state).toBe("on");
    expect(saved().calendar?.id).toBe(id);
  });

  test("settings on another account: can't check, with why, and the file is left", async () => {
    const id = await made(rule("nino@example.com"));
    writeFileSync(file(), damaged(id));
    who = { ...who, account: "/tmp/other", me: "work@example.com" };
    const s = open();
    await s.tick();
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: OTHER_LOGIN });
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(OTHER_LOGIN);
    await s.on("nino");
    await vi.waitFor(async () => expect((await state(s, "nino"))?.state).toBe("cant-check"));
    expect(readFileSync(file(), "utf8")).toBe(damaged(id));
    expect(google2.calls.every((c) => c.op === "find")).toBe(true);
  });

  test("another login in the same folder, which has a calendar of its own: can't check, not that one", async () => {
    await made();
    writeFileSync(file(), damaged("lost@group"));
    who.me = "else@example.com";
    const s = open();
    await s.tick();
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: OTHER_LOGIN });
    expect(saved().calendar).toMatchObject({ id: "lost@group", me: "me@example.com" });
  });

  test("really gone from his own account: off", async () => {
    writeFileSync(file(), damaged("lost@group"));
    const s = open();
    await s.tick();
    await settled(s, "nino", "off");
  });

  test("only the account can be read, and the calendar isn't there: can't check", async () => {
    writeFileSync(file(), '{"calendar": {"account": "/tmp/acct", oops');
    const s = open();
    await s.tick();
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: OTHER_LOGIN });
  });
});

describe("a restart", () => {
  test("between the record and the share: off, and out of the record", async () => {
    await made();
    save({ ...saved(), people: [recorded("nino@example.com", "")] });
    const s = open();
    expect((await state(s, "nino"))?.state).toBe("off");
    await vi.waitFor(() => expect(saved().people).toEqual([]));
  });

  test("between the share and the read back: on, with its rule", async () => {
    await made(rule("nino@example.com"));
    save({ ...saved(), people: [recorded("nino@example.com", "")] });
    await open().tick();
    expect(saved().people[0]!.rule).toBe("user:nino@example.com");
    expect((await state(open(), "nino"))?.state).toBe("on");
  });

  test("the person is in the record before Google is asked to add them", async () => {
    const s = open();
    const release = google.hold("share");
    await s.on("nino");
    await until("share");
    expect(saved().people).toMatchObject([{ email: "nino@example.com", rule: "" }]);
    release();
    await settled(s, "nino", "on");
  });

  test("stopped during a fill: nothing more is made, shared or written", async () => {
    const s = open();
    const release = google.hold("create");
    await s.on("nino");
    await until("create");
    const before = readFileSync(file(), "utf8");
    stopped = true;
    release();
    await s.tick();
    expect(ops("create")).toHaveLength(1);
    expect(ops("share")).toEqual([]);
    expect(readFileSync(file(), "utf8")).toBe(before);
  });
});

describe("tick", () => {
  test("nobody but him: the times are kept right all the same, as he looks at them himself", async () => {
    await made();
    const s = open();
    taken = both([A], B);
    await s.tick();
    expect([spans(), opens()]).toEqual([[A.startUtc], [B.startUtc]]);
    taken = part("Ben's booking can't be read.", A);
    await s.tick();
    expect((await s.view()).old).toBe("Ben's booking can't be read.");
  });

  test.each(["reader", "freeBusyReader"])("someone who may read it or see it as free/busy (%s) is on, and has no more than that", async (role) => {
    await made(rule("nino@example.com", { role }));
    const s = open();
    expect((await state(s, "nino"))?.state).toBe("on");
    expect((await s.view()).others).toEqual([]);
  });

  describe("Open blocks", () => {
    const order = () => google.calls.filter((c) => c.op === "create" || c.op === "remove").map((c) => c.op);

    test("a time that gets taken loses its Open before anything is added", async () => {
      await made();
      const s = open();
      taken = both([A], B, C);
      await s.tick();
      google.calls.length = 0;
      taken = both([A, B], C);
      await s.tick();
      expect([spans(), opens()]).toEqual([[A.startUtc, B.startUtc], [C.startUtc]]);
      expect(order()).toEqual(["remove", "create"]);
    });

    test("a time that opens loses its Taken before Open is added", async () => {
      await made();
      const s = open();
      taken = both([A, B]);
      await s.tick();
      google.calls.length = 0;
      taken = both([A], B);
      await s.tick();
      expect([spans(), opens()]).toEqual([[A.startUtc], [B.startUtc]]);
      expect(order()).toEqual(["remove", "create"]);
    });

    test("a partial read adds none and takes out only the one now taken", async () => {
      await made();
      const s = open();
      taken = both([], A, B);
      await s.tick();
      taken = { ...part("Ben's booking can't be read.", A), open: [C] };
      await s.tick();
      expect([spans(), opens()]).toEqual([[A.startUtc], [B.startUtc]]);
    });

    test("a Taken that can't be added still takes its Open out, and opens nothing", async () => {
      await made();
      const s = open();
      taken = both([], A);
      await s.tick();
      taken = both([A], C);
      google.failNext("create", "before");
      await s.tick();
      expect([spans(), opens()]).toEqual([[], []]);
      expect((await s.view()).old).toMatch(/no answer in a minute/);
    });

    test("an Open that can't be taken out doesn't keep a time from being closed, but nothing opens", async () => {
      await made();
      const s = open();
      taken = both([], A);
      await s.tick();
      taken = both([A], C);
      google.failNext("remove", "before");
      await s.tick();
      expect([spans(), opens()]).toEqual([[A.startUtc], [A.startUtc]]);
      expect((await s.view()).old).toMatch(/no answer in a minute/);
      await s.tick();
      expect([spans(), opens()]).toEqual([[A.startUtc], [C.startUtc]]);
    });

    test("one that can't be added doesn't stop the share: the page says so, and the next run adds it", async () => {
      const s = open();
      taken = both([], A, B);
      google.failNext("create", "before");
      await turnedOn(s, "nino");
      expect(opens()).toEqual([B.startUtc]);
      expect((await s.view()).old).toMatch(/no answer in a minute/);
      await s.tick();
      expect(opens()).toEqual([A.startUtc, B.startUtc]);
      expect((await s.view()).old).toBeNull();
    });

    test("a newer run that waits takes over: no Open is added from an old read", async () => {
      await made();
      let due = false;
      const s = open({ due: () => due });
      taken = both([], A, B, C);
      const release = google.hold("create");
      const run = s.tick();
      await until("create");
      due = true;
      taken = both([B], A, C);
      release();
      await run;
      expect(opens()).toEqual([A.startUtc]);
      due = false;
      await s.tick();
      expect([spans(), opens()]).toEqual([[B.startUtc], [A.startUtc, C.startUtc]]);
    });

    test("the same while someone is turned on: a run asked for meanwhile adds the rest", async () => {
      const s = open();
      taken = both([], A, B, C);
      const release = google.hold("create");
      await s.on("nino");
      await until("create");
      taken = both([B], A, C);
      const run = s.tick();
      release();
      await run;
      await settled(s, "nino", "on");
      expect([spans(), opens()]).toEqual([[B.startUtc], [A.startUtc, C.startUtc]]);
    });

    test("an Open changed by hand goes when its time is taken, though Taken can't be added", async () => {
      await made();
      held().events.set("x", { ...A, id: "x", kind: "stray" });
      taken = both([A]);
      google.failNext("create", "before");
      await open().tick();
      expect(held().events.size).toBe(0);
    });

    test("three refusals in a row end the adding of Open blocks; one doesn't", async () => {
      await made();
      const no = () => new CalendarError("Google Calendar (gws) failed: Google answered 403.", false, false, 403);
      const s = open();
      taken = both([], A, B, C, { startUtc: "2027-01-14T06:00:00Z", endUtc: "2027-01-14T08:00:00Z" });
      for (let i = 0; i < 3; i++) google.failNext("create", "before", no());
      await s.tick();
      expect(ops("create")).toHaveLength(3);
      google.failNext("create", "before", no());
      await s.tick();
      expect(opens()).toHaveLength(3);
    });

    test("one changed by hand is replaced", async () => {
      await made();
      held().events.set("x", { ...A, id: "x", kind: "wrong" });
      taken = both([A]);
      await open().tick();
      expect([...held().events.values()].map((e) => e.kind)).toEqual(["taken"]);
    });
  });

  test("a stranger on the list gets right times too", async () => {
    await made(rule("old@example.com"));
    await open().tick();
    expect(spans()).toEqual([A.startUtc, B.startUtc]);
  });

  test("adds before it removes", async () => {
    const s = open();
    await turnedOn(s, "nino");
    google.calls.length = 0;
    taken = all(B, C);
    await s.tick();
    expect(spans()).toEqual([B.startUtc, C.startUtc]);
    expect(google.calls.map((c) => c.op).filter((o) => o === "create" || o === "remove")).toEqual(["create", "remove"]);
  });

  test("an add that fails removes nothing, and the page says the times may be old", async () => {
    const s = open();
    await turnedOn(s, "nino");
    taken = all(B, C);
    google.failNext("create", "before");
    await s.tick();
    expect(spans()).toEqual([A.startUtc, B.startUtc]);
    expect((await s.view()).old).toMatch(/no answer in a minute/);
    await s.tick();
    expect(spans()).toEqual([B.startUtc, C.startUtc]);
    expect((await s.view()).old).toBeNull();
  });

  test("an add Google refuses doesn't stop the others, and nothing is removed", async () => {
    const s = open();
    await turnedOn(s, "nino");
    const D: Span = { startUtc: "2027-01-14T06:00:00Z", endUtc: "2027-01-14T08:00:00Z" };
    taken = all(B, C, D);
    google.failNext("create", "before", new CalendarError("Google Calendar (gws) failed: Google answered 400.", false, false, 400));
    await s.tick();
    expect(spans()).toEqual([A.startUtc, B.startUtc, D.startUtc]);
    expect((await s.view()).old).toMatch(/answered 400/);
  });

  test("three adds in a row with no answer end the run", async () => {
    await made(rule("nino@example.com"));
    taken = all(...[1, 2, 3, 4, 5].map((d) => ({ startUtc: `2027-01-0${d}T06:00:00Z`, endUtc: `2027-01-0${d}T08:00:00Z` })));
    for (let i = 0; i < 5; i++) google.failNext("create", "before");
    await open().tick();
    expect(ops("create")).toHaveLength(3);
  });

  test("a partial read still closes a new time, removes nothing and says why", async () => {
    const s = open();
    await turnedOn(s, "nino");
    taken = part("Ben's booking can't be read.", C);
    await s.tick();
    expect(spans()).toEqual([A.startUtc, B.startUtc, C.startUtc]);
    expect((await s.view()).old).toBe("Ben's booking can't be read.");
    expect((await state(s, "nino"))?.state).toBe("on");
  });

  test("times that can't be read at all remove nothing, and the log names nobody", async () => {
    const s = open();
    await turnedOn(s, "nino");
    taken = new Error("Ben broke it");
    await s.tick();
    expect(spans()).toEqual([A.startUtc, B.startUtc]);
    expect((await s.view()).old).toBe("Ben broke it");
    google.failNext("events", "before", new Error("nino@example.com"));
    await s.tick();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join()).not.toMatch(/ben|nino|@/i);
  });

  test("lists from the start of today to 00:00 of day 401, in his time zone", async () => {
    await made(rule("nino@example.com"));
    const asked: string[][] = [];
    const real = google.events;
    google.events = (id, from, to) => (asked.push([from, to]), real(id, from, to));
    time = Date.parse("2026-12-30T21:00:00Z"); // already the 31st in Dubai
    await open().tick();
    expect(asked).toEqual([["2026-12-30T20:00:00Z", "2028-02-04T20:00:00Z"]]);
  });

  test("a list that can't be read still closes times", async () => {
    await made(rule("nino@example.com"));
    google.failNext("rules", "before");
    await open().tick();
    expect(spans()).toEqual([A.startUtc, B.startUtc]);
  });

  test("ticks that wait join one", async () => {
    await made(rule("nino@example.com"));
    const s = open();
    const release = google.hold("rules");
    const first = s.tick();
    await until("rules");
    const more = [s.tick(), s.tick(), s.tick()];
    release();
    await Promise.all([first, ...more]);
    expect(ops("rules")).toHaveLength(2);
  });

  test("daysOffSeen: only a complete run with days-off.md there sets it", async () => {
    await made(rule("nino@example.com"));
    save({ ...saved(), daysOffSeen: false });
    const s = open();
    taken = { ...all(A), daysOffThere: false };
    await s.tick();
    expect(await s.daysOffSeen()).toBe(false);
    taken = { ...part("x", A), daysOffThere: true };
    await s.tick();
    expect(await s.daysOffSeen()).toBe(false);
    taken = all(A);
    await s.tick();
    expect(await s.daysOffSeen()).toBe(true);
  });

  test("days-off.md gone missing after a good run: nothing opens", async () => {
    let there = true;
    // As the server's taken() is to ask it.
    const s: Share = open({
      taken: async () => (there ? all(A, B) : (await s.daysOffSeen()) ? part("days-off.md is missing.", B) : { ...all(B), daysOffThere: false }),
    });
    await turnedOn(s, "nino");
    there = false;
    await s.tick();
    await s.tick();
    expect(spans()).toEqual([A.startUtc, B.startUtc]);
    expect((await s.view()).old).toBe("days-off.md is missing.");
  });
});

describe("the calendar gone", () => {
  test("in Google, and it is his account: everyone is off and it is forgotten", async () => {
    const s = open();
    await turnedOn(s, "nino");
    google.calendars_.clear();
    await s.tick();
    expect((await s.view()).people.nino).toEqual({ state: "off", why: null });
    expect(await s.calendarId()).toBeNull();
    expect(saved()).toMatchObject({ calendar: null, people: [], daysOffSeen: true });
    await turnedOn(s, "nino");
    expect(google.calendars_.size).toBe(1);
  });

  test("seen by view first: can't check until it was looked for, then off, and forgotten", async () => {
    await turnedOn(open(), "nino");
    google.calendars_.clear();
    const s = open();
    expect((await state(s, "nino"))?.state).toBe("cant-check");
    await settled(s, "nino", "off");
    await vi.waitFor(async () => expect(await s.calendarId()).toBeNull());
  });

  test.each<[string, string | null, string]>([
    ["another account is signed in", "else@example.com", OTHER_LOGIN],
    ["who is signed in is not known", null, CANT],
  ])("but %s: can't check, and nothing is forgotten", async (_, me, why) => {
    const s = open();
    await turnedOn(s, "nino");
    const before = saved();
    google.calendars_.clear();
    who.me = me;
    await s.tick();
    expect((await s.view()).people).toEqual({ nino: { state: "cant-check", why }, ben: { state: "cant-check", why } });
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(cantReach("Nino"));
    await expect(s.on("ben")).rejects.toThrow(why);
    expect(saved()).toEqual(before);
  });

  test("but the settings name another account folder with the same address: can't check, nothing forgotten", async () => {
    const s = open();
    await turnedOn(s, "nino");
    const before = saved();
    google.calendars_.clear();
    who.account = "/tmp/other";
    await s.tick();
    expect((await s.view()).people.nino).toEqual({ state: "cant-check", why: CANT });
    expect(saved()).toEqual(before);
  });

  test("gone, but the app has another one there: it is looked for before anyone is off", async () => {
    const s = open();
    await turnedOn(s, "ben");
    google.calendars_.clear();
    await google.make("Another", "Asia/Dubai");
    held().rules.push(rule("nino@example.com"));
    google.calls.length = 0;
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(CANT);
    expect((await state(s, "nino"))?.state).toBe("cant-check");
    await settled(s, "nino", "on");
    expect(ops("find")).toHaveLength(1);
    await s.off({ instructor: "nino" });
    expect(people()).toEqual([]);
  });

  test("a calendar made while his address was unknown learns it later", async () => {
    who.me = null;
    const s = open();
    await turnedOn(s, "nino");
    expect(saved().calendar!.me).toBeNull();
    who.me = "me@example.com";
    await s.tick();
    expect(saved().calendar!.me).toBe("me@example.com");
  });

  test("a network failure is not gone", async () => {
    const s = open();
    await turnedOn(s, "nino");
    google.failNext("rules", "before");
    google.failNext("events", "before");
    await s.tick();
    expect(await s.calendarId()).not.toBeNull();
    expect((await state(s, "nino"))?.state).toBe("on");
  });
});

describe("another account", () => {
  beforeEach(async () => {
    await turnedOn(open(), "nino");
    who = { ...who, account: "/tmp/other", me: "work@example.com" };
  });

  test("refused while anyone is shared from the old one, which is still shown, kept and turned off there", async () => {
    const s = open();
    expect((await s.view()).people.nino!.state).toBe("on");
    expect((await s.view()).others).toEqual([]);
    await expect(s.on("ben")).rejects.toThrow("Your times are still shared from another Google account. Turn that off first.");
    taken = all(C);
    await s.tick();
    expect(spans()).toEqual([C.startUtc]);
    await s.off({ instructor: "nino" });
    expect(people()).toEqual([]);
    expect(google2.calls.map((c) => c.op)).toEqual(["find"]);
  });

  /** Nino is on A's list. The record was lost with the settings on B, and Ben was turned on there. */
  async function sharedFromBoth(): Promise<Share> {
    rmSync(file());
    // Both stand-ins count from 1: this one's calendar gets another id than the first one's.
    await google2.make("x", "x");
    google2.calendars_.clear();
    const real = google2.make;
    google2.make = async (name, zone) => {
      const made = await real(name, zone);
      google2.calendars_.get(made.id)!.rules = [rule("work@example.com", { role: "owner" })];
      return made;
    };
    const s = open();
    await turnedOn(s, "ben");
    who = { ...who, account: "/tmp/acct", me: "me@example.com" };
    return s;
  }

  test("shared from two: whoever isn't on the recorded one is can't check, never off", async () => {
    const s = await sharedFromBoth();
    // Not looked there yet.
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(CANT);
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: CANT });
    await vi.waitFor(async () => expect(await state(s, "nino")).toEqual({ state: "cant-check", why: TWO_ACCOUNTS }));
    expect((await state(s, "ben"))?.state).toBe("on");
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(TWO_ACCOUNTS);
    // Also with the settings on the recorded one again.
    who = { ...who, account: "/tmp/other", me: "work@example.com" };
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: TWO_ACCOUNTS });
  });

  test("shared from two: off for one on the recorded list takes them off there, and says there may be more", async () => {
    const s = await sharedFromBoth();
    await s.tick();
    await expect(s.off({ instructor: "ben" })).rejects.toThrow(TWO_ACCOUNTS);
    expect([...google2.calendars_.values()][0]!.rules).toHaveLength(1);
    expect((await state(s, "ben"))?.state).toBe("cant-check");
  });

  test("shared from two: right again once the other one is gone", async () => {
    const s = await sharedFromBoth();
    await s.tick();
    google.calendars_.clear();
    await s.tick();
    expect((await state(s, "nino"))?.state).toBe("off");
    await s.off({ instructor: "nino" });
  });

  describe("the recorded calendar gone, and one known in the other account", () => {
    const toB = () => void (who = { ...who, account: "/tmp/other", me: "work@example.com" });
    async function goneOnB(): Promise<Share> {
      const s = await sharedFromBoth();
      await s.tick();
      toB();
      google2.calendars_.clear();
      await s.tick();
      expect(saved().calendar).toBeNull();
      return s;
    }

    test("whoever may be on that one is can't check, and off throws, also after a restart", async () => {
      const s = await goneOnB();
      for (const x of [s, open()]) {
        await x.tick();
        expect(await state(x, "nino")).toEqual({ state: "cant-check", why: OTHER_LOGIN });
        await expect(x.off({ instructor: "nino" })).rejects.toThrow(OTHER_LOGIN);
      }
    });

    test("nobody is turned on from here meanwhile: that would be a second one", async () => {
      const s = await goneOnB();
      await s.on("ben");
      await vi.waitFor(async () => expect((await state(s, "ben"))?.state).toBe("cant-check"));
      expect(google2.calendars_.size).toBe(0);
    });

    test("the settings back on that account: taken back, and off works", async () => {
      const s = await goneOnB();
      who = { ...who, account: "/tmp/acct", me: "me@example.com" };
      await s.tick();
      expect((await state(s, "nino"))?.state).toBe("on");
      await s.off({ instructor: "nino" });
      expect(people()).toEqual([]);
      expect((await state(s, "nino"))?.state).toBe("off");
    });

    test("deleted there too: off once the settings are back there, not before", async () => {
      const s = await goneOnB();
      google.calendars_.clear();
      await s.tick();
      // Not asked: who is signed in to that folder now isn't known.
      expect((await state(s, "nino"))?.state).toBe("cant-check");
      who = { ...who, account: "/tmp/acct", me: "me@example.com" };
      await s.tick();
      expect((await state(s, "nino"))?.state).toBe("off");
      await s.off({ instructor: "nino" });
      expect(saved().elsewhere).toBeUndefined();
    });

    test("that folder signed in to a third login: not forgotten, and found again when it is back", async () => {
      const s = await goneOnB();
      const theirs = new Map(google.calendars_);
      google.calendars_.clear();
      who = { ...who, account: "/tmp/acct", me: "third@example.com" };
      for (const x of [s, open()]) {
        await x.tick();
        expect(await state(x, "nino")).toEqual({ state: "cant-check", why: OTHER_LOGIN });
        await expect(x.off({ instructor: "nino" })).rejects.toThrow(OTHER_LOGIN);
      }
      await s.on("ben");
      await vi.waitFor(async () => expect((await state(s, "ben"))?.state).toBe("cant-check"));
      expect(google.calendars_.size).toBe(0);
      for (const [id, cal] of theirs) google.calendars_.set(id, cal);
      who.me = "me@example.com";
      await s.tick();
      expect((await state(s, "nino"))?.state).toBe("on");
    });

    test("a record that can't be written while it is taken back does not lose it", async () => {
      const s = await goneOnB();
      who = { ...who, account: "/tmp/acct", me: "me@example.com" };
      chmodSync(dir, 0o500);
      await s.tick();
      chmodSync(dir, 0o700);
      toB();
      await s.tick();
      expect(await state(s, "nino")).toEqual({ state: "cant-check", why: OTHER_LOGIN });
    });

    test("a damaged sharing.json still says where", async () => {
      await goneOnB();
      const text = readFileSync(file(), "utf8");
      for (const damaged of [text.slice(0, -2), text.replace('"people"', "people")]) {
        writeFileSync(file(), damaged);
        const s = open();
        await s.tick();
        expect(await state(s, "nino")).toEqual({ state: "cant-check", why: OTHER_LOGIN });
        expect(saved().calendar).toBeNull();
      }
    });
  });

  test("found there, then that folder signed in to a third login: still can't check", async () => {
    const s = await sharedFromBoth();
    await s.tick();
    google.calendars_.clear();
    who.me = "third@example.com";
    await s.tick();
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: TWO_ACCOUNTS });
  });

  describe("a second folder signed in to the same login", () => {
    const same = () => open({ connector: () => google });
    beforeEach(() => void (who.me = "me@example.com"));

    test("finds the app's own calendar: not a second one", async () => {
      const s = same();
      await s.tick();
      expect((await s.view()).people).toEqual({ nino: { state: "on", why: null }, ben: { state: "off", why: null } });
      await s.off({ instructor: "nino" });
      expect((await state(s, "nino"))?.state).toBe("off");
      expect(saved().elsewhere).toBeUndefined();
    });

    test("one saved as elsewhere that is the recorded one is cleared", async () => {
      save({ ...saved(), elsewhere: [{ folder: "/tmp/other", calendar: saved().calendar!.id, login: null }] });
      const s = same();
      await s.tick();
      expect((await state(s, "ben"))?.state).toBe("off");
      expect(saved().elsewhere).toBeUndefined();
    });
  });

  test("a third account does not make the app forget the one found", async () => {
    await (await sharedFromBoth()).tick();
    const third = fakeShare();
    const s = open({ connector: (account) => (account === "/tmp/acct" ? google : account === "/tmp/other" ? google2 : third) });
    await s.tick();
    who = { ...who, account: "/tmp/third", me: "third@example.com" };
    await s.tick();
    expect(third.calls.map((c) => c.op)).toEqual(["find"]);
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: TWO_ACCOUNTS });
    who = { ...who, account: "/tmp/other", me: "work@example.com" };
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why: TWO_ACCOUNTS });
  });

  test.each<[string, () => Promise<typeof who>, string, string]>([
    ["can't be read", async () => Promise.reject(new Error("broken")), CANT, CANT],
    ["name no account", async () => ({ ...who, account: null, me: null }), NO_ACCOUNT, NO_ACCOUNT],
  ])("the settings %s: can't check, but someone on the recorded list still goes off", async (_, asked, why, words) => {
    await sharedFromBoth();
    const s = open({ who: asked });
    expect(await state(s, "nino")).toEqual({ state: "cant-check", why });
    await expect(s.off({ instructor: "nino" })).rejects.toThrow(words);
    expect((await state(s, "ben"))?.state).toBe("on");
    await s.off({ instructor: "ben" });
    expect([...google2.calendars_.values()][0]!.rules).toHaveLength(1);
  });

  test("no permission in the other account: that is the reason", async () => {
    for (let i = 0; i < 9; i++) google2.failNext("find", "before", new NeedsPermission());
    const s = open();
    await s.tick();
    const v = await s.view();
    expect(v.people).toEqual({ nino: { state: "on", why: null }, ben: { state: "cant-check", why: NEEDS_OK } });
    expect(v.needsOk).toBe(true);
    await expect(s.off({ instructor: "ben" })).rejects.toThrow(NEEDS_OK);
  });

  test("a look in the other account that fails: can't check, and tried again", async () => {
    google2.failNext("find", "before");
    const s = open();
    await s.tick();
    expect(await state(s, "ben")).toEqual({ state: "cant-check", why: CANT });
    expect((await state(s, "nino"))?.state).toBe("on");
    await settled(s, "ben", "off");
    await s.tick();
    expect(google2.calls.map((c) => c.op)).toEqual(["find", "find"]);
  });

  test("with nobody left on the old one, a new calendar is made in the new one", async () => {
    const s = open();
    const real = google2.make;
    google2.make = async (name, zone) => {
      const made = await real(name, zone);
      google2.calendars_.get(made.id)!.rules = [rule("work@example.com", { role: "owner" })];
      return made;
    };
    await s.off({ instructor: "nino" });
    await turnedOn(s, "ben");
    expect(google2.calendars_.size).toBe(1);
    expect(saved().calendar).toMatchObject({ account: "/tmp/other", me: "work@example.com" });
    expect(people()).toEqual([]);
  });
});

describe("doubtOf: the one place that says someone is on no list", () => {
  const A = "/a";
  const B = "/b";
  const C = "/c";
  const base: Standing = { recorded: null, account: A, lastNamed: null, empty: null, found: [], failed: null, unread: null, lost: false, removed: false };
  const no = (why: string, look = false) => ({ why, look });

  test.each<[string, Partial<Standing>, ReturnType<typeof doubtOf>]>([
    // No calendar recorded.
    ["not looked", {}, no(CANT, true)],
    ["looked, nothing there", { empty: A }, null],
    ["looked in another account only", { empty: B }, no(CANT, true)],
    ["the look failed", { failed: { account: A, why: TWO } }, no(TWO, true)],
    ["no permission", { failed: { account: A, why: NEEDS_OK } }, no(NEEDS_OK, true)],
    ["a look failed in another account", { failed: { account: B, why: NEEDS_OK } }, no(CANT, true)],
    ["looked, found in another one", { empty: A, found: [B] }, no(OTHER_LOGIN)],
    ["not looked, found in another one", { found: [B] }, no(OTHER_LOGIN, true)],
    ["found in this one, not taken back yet", { found: [A] }, no(CANT, true)],
    ["found in this one, looked, and it wasn't there: another login", { found: [A], empty: A }, no(OTHER_LOGIN)],
    ["recorded, another one in the same folder", { recorded: A, found: [A] }, no(TWO_ACCOUNTS)],
    ["no account set", { account: null }, no(NO_ACCOUNT)],
    ["no account set, looked before", { account: null, empty: A }, no(NO_ACCOUNT)],
    ["account unknown", { account: undefined }, no(CANT)],
    ["account unknown, looked before", { account: undefined, empty: A }, no(CANT)],
    // One recorded, and they are not on its list.
    ["recorded, same account", { recorded: A }, null],
    ["recorded, same account, found in another", { recorded: A, found: [B] }, no(TWO_ACCOUNTS)],
    ["recorded, another account, not looked", { recorded: B }, no(CANT, true)],
    ["recorded, another account, nothing there", { recorded: B, empty: A }, null],
    ["recorded, another account, looked in a third", { recorded: B, empty: C }, no(CANT, true)],
    ["recorded, another account, found there", { recorded: B, found: [A] }, no(TWO_ACCOUNTS)],
    ["recorded, another account, nothing there, found in a third", { recorded: B, empty: A, found: [C] }, no(TWO_ACCOUNTS)],
    ["recorded, another account, no permission", { recorded: B, failed: { account: A, why: NEEDS_OK } }, no(NEEDS_OK, true)],
    ["recorded, no account set", { recorded: B, account: null }, no(NO_ACCOUNT)],
    ["recorded, account unknown", { recorded: B, account: undefined }, no(CANT)],
    ["recorded, account unknown, looked before", { recorded: B, account: undefined, empty: A }, no(CANT)],
    ["recorded, account unknown, was the same one", { recorded: B, account: undefined, lastNamed: B }, null],
    ["recorded, no account set, was the same one", { recorded: B, account: null, lastNamed: B }, null],
    ["recorded, account unknown, was another one with nothing there", { recorded: B, account: undefined, lastNamed: A, empty: A }, null],
    ["recorded, account unknown, was another one not looked in", { recorded: B, account: undefined, lastNamed: A }, no(CANT)],
    ["recorded, account unknown, was the same one, found in another", { recorded: B, account: undefined, lastNamed: B, found: [A] }, no(TWO_ACCOUNTS)],
    ["not recorded, account unknown, was one with nothing there", { account: undefined, lastNamed: A, empty: A }, no(CANT)],
    ["recorded, its list can't be read", { recorded: A, unread: NEEDS_OK }, no(NEEDS_OK)],
    ["recorded, the answer lost", { recorded: A, lost: true }, no(LOST)],
    // Just taken off the recorded one: the settings are not asked.
    ["taken off", { recorded: B, account: undefined, removed: true }, null],
    ["taken off, found in another", { recorded: B, account: undefined, removed: true, found: [A] }, no(TWO_ACCOUNTS)],
  ])("%s", (_, over, is) => expect(doubtOf({ ...base, ...over })).toEqual(is));
});
