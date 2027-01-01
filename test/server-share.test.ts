// Sharing open times through the server: the page's three calls, what counts as taken, and that
// nothing else shares. Google is two stand-ins (his calendars, and the shared one); people are made up.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import plugin from "../server";
import { DAYS_OFF_HEADER } from "../src/daysoff";
import { NEEDS_OK, NeedsPermission } from "../src/gws-share";
import type { ShareState } from "../src/share-rpc";
import { fakeConnector, type FakeConnector } from "./fake-connector";
import { fakeShare, type FakeShare } from "./fake-share";
import { TEST_RULES_YAML } from "./helpers/rules";

/** Reads of settings.md that still work before every later one fails; null: all work. */
const reads = vi.hoisted(() => ({ failSettingsAfter: null as number | null }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const readFile = async (...args: Parameters<typeof actual.readFile>) => {
    if (reads.failSettingsAfter !== null && String(args[0]).endsWith("settings.md") && reads.failSettingsAfter-- <= 0) throw new Error("EIO");
    return actual.readFile(...args);
  };
  return { ...actual, readFile, default: { ...actual, readFile } };
});

/** Holds the next write of instructors.md until released. */
const hold = vi.hoisted(() => {
  let wait: Promise<void> | null = null;
  return {
    instructors: () => {
      let release!: () => void;
      wait = new Promise((resolve) => (release = resolve));
      return release;
    },
    taken: () => {
      const w = wait;
      wait = null;
      return w;
    },
  };
});
vi.mock("../src/store", async (original) => {
  const actual = await original<typeof import("../src/store")>();
  return {
    ...actual,
    writeAtomic: async (path: string, text: string) => {
      if (path.endsWith("instructors.md")) await hold.taken();
      return actual.writeAtomic(path, text);
    },
  };
});

/** Holds the plugin's data folder back at the start until released. */
const slow = vi.hoisted(() => ({ data: null as Promise<void> | null }));
vi.mock("../src/datadir", async (original) => {
  const actual = await original<typeof import("../src/datadir")>();
  return { ...actual, openData: async (...args: Parameters<typeof actual.openData>) => (await slow.data, actual.openData(...args)) };
});

const SETTINGS = `---\nname: Ann\nplace: Zermatt\ntime_zone: Asia/Dubai\n${TEST_RULES_YAML}calendar:\n  connector: gws\n  account: /tmp/nobody\n  lessons_calendar: cal@x\n  busy_calendars: [primary]\n---\n`;
const PEOPLE = "---\ndefault_percent: 20\ninstructors:\n  - {id: nino, name: Nino, google: nino@example.com}\n  - {id: ben, name: Ben}\n  - {id: pim, name: Pim, sample: true, google: pim@example.com}\n---\n";
const INTRO = "Days off come from the calendar since 2026-12-20; see `settings.md` for which one.";
const SHARED_LESSONS = "The calendar in lessons_calendar is the one you share with other instructors. Pick another.";

let root: string;
let data: string;
let host: ReturnType<typeof createFakePluginHost> | null;
let mine: FakeConnector;
let google: FakeShare;
let accounts: string[];

const call = (method: string, input: unknown = null) => host!.harness.behavior.callRpc(method, input);
const cli = (...argv: string[]) => host!.harness.behavior.runCli(argv);
const state = async () => (await call("share_state")) as ShareState;
const person = async (id: string) => (await state()).people[id];
const signals = () => host!.harness.inspection.realtimeSignals.filter((s) => s.channel === "lessons-changed").length;
const write = (name: string, text: string) => writeFileSync(join(root, name), text);
const people = () => readFileSync(join(root, "instructors.md"), "utf8");
const held = () => [...google.calendars_.values()][0]!;
const sharedId = () => [...google.calendars_.keys()][0]!;
const startsOf = (kind: string) => [...held().events.values()].filter((e) => e.kind === kind).map((e) => e.startUtc).sort();
const starts = () => startsOf("taken");
const guests = () => held().rules.filter((r) => r.role !== "owner").map((r) => r.who);
const ops = (op: string) => google.calls.filter((c) => c.op === op).length;
const wait = (check: () => unknown) => vi.waitFor(check, { timeout: 5000, interval: 20 });
const is = (id: string, what: string) => wait(async () => expect((await person(id))?.state).toBe(what));

function booked(client: string, lesson: Record<string, unknown> = {}, over = "") {
  const slot = { id: "l1", date: "2027-01-22", start: "10:00", status: "booked", sport: "ski", guests: ["g1"], ...lesson };
  write(
    `bookings/${client.toLowerCase()}-2027-01.md`,
    `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: [${JSON.stringify(slot)}]\n${over}draft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );
}

/** Starts the plugin; the start's sync and the sharing run after it are waited for. */
async function begin() {
  // Held here: a run still ending after its test must not reach the next test's Google.
  const [calendars, shared] = [mine, google];
  host = createFakePluginHost({ pluginId: "lessons", dataDir: data, settings: { lessonsPath: root } } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(host.bb, {
    connector: () => calendars,
    share: (account) => {
      accounts.push(account);
      return shared;
    },
  });
  await sync();
}
/** One sync, and time for the sharing run after it to end. */
async function sync() {
  await cli("calendar", "sync");
  await new Promise((r) => setTimeout(r, 60));
}
async function turnedOn(id = "nino") {
  await call("share_on", { id, email: `${id}@example.com` });
  await is(id, "on");
}
/** Later, so what is kept in memory is old. */
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00Z") });
  root = mkdtempSync(join(tmpdir(), "lessons-share-"));
  data = mkdtempSync(join(tmpdir(), "lessons-share-data-"));
  mkdirSync(join(root, "bookings"));
  write("settings.md", SETTINGS);
  write("instructors.md", PEOPLE);
  mine = fakeConnector();
  mine.calendars_.push({ id: "me@example.com", name: "me@example.com", canWrite: true, primary: true }, { id: "cal@x", name: "Lessons", canWrite: true });
  reads.failSettingsAfter = null;
  google = fakeShare();
  accounts = [];
  host = null;
});
afterEach(async () => {
  chmodSync(join(root, "instructors.md"), 0o644);
  await host?.harness.lifecycle.dispose();
  vi.useRealTimers();
  for (const d of [root, data]) rmSync(d, { recursive: true, force: true });
});

describe("the switch", () => {
  test("on: the calendar is made and filled, then they are added; a lesson booked later closes its time", async () => {
    booked("Tomas");
    await begin();
    expect(guests).toThrow();
    await turnedOn();
    expect(held().name).toBe("Ann: open or taken");
    expect(new Set(accounts)).toEqual(new Set(["/tmp/nobody"]));
    expect(guests()).toEqual(["nino@example.com"]);
    // 10:00 in Dubai, and the long block after day 60.
    expect(starts()).toEqual(["2027-01-22T06:00:00Z", "2027-02-22T20:00:00Z"]);
    expect((await person("ben"))?.state).toBe("off");
    // Every other start is Open, up to day 60.
    await wait(() => expect(startsOf("open").at(-1)).toBe("2027-02-22T11:00:00Z"));
    expect(startsOf("open")).not.toContain("2027-01-22T06:00:00Z");
    expect(startsOf("open")).toEqual(expect.arrayContaining(["2027-01-22T08:00:00Z", "2027-01-23T11:00:00Z", "2027-02-22T11:00:00Z"]));

    booked("Olga", { date: "2027-01-23", start: "15:00" });
    await sync();
    await wait(() => expect(starts()).toContain("2027-01-23T11:00:00Z"));
    expect(startsOf("open")).not.toContain("2027-01-23T11:00:00Z");
  });

  test("a lesson booked while the Open blocks are being added: its time never gets one", async () => {
    await begin();
    const adds: string[] = [];
    const real = google.create;
    google.create = async (id, b) => {
      if (b.kind === "open") adds.push(b.startUtc);
      // As slow as Google is, a little.
      await new Promise((r) => setTimeout(r, 5));
      return real(id, b);
    };
    await call("share_on", { id: "nino", email: "nino@example.com" });
    await wait(() => expect(adds.length).toBeGreaterThan(3));
    const release = mine.hold("list");
    booked("Olga", { date: "2027-02-22", start: "15:00" });
    const run = cli("calendar", "sync");
    await new Promise((r) => setTimeout(r, 60));
    const then = adds.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(adds).toHaveLength(then);
    release();
    await run;
    // All but hers and the two of today that have begun.
    await wait(() => expect(startsOf("open")).toHaveLength(61 * 3 - 3));
    expect(adds).not.toContain("2027-02-22T11:00:00Z");
  }, 10_000);

  test("a booking file that can't be read opens nothing", async () => {
    await begin();
    await turnedOn();
    await wait(() => expect(startsOf("open").length).toBeGreaterThan(100));
    held().events.clear();
    write("bookings/broken.md", "---\nformat: [\n---\n");
    await sync();
    expect((await state()).old).not.toBeNull();
    expect(startsOf("open")).toEqual([]);
  });

  test("a day off, a busy time and the one-day rule close times too", async () => {
    write("settings.md", SETTINGS.replace("calendar:\n", "one_day_per_week:\n  days: [mon, fri]\ncalendar:\n"));
    write("days-off.md", "- 2027-01-05: away\n");
    booked("Tomas");
    mine.others.push({ title: "Dentist", allDay: false, start: "2027-02-22T06:30:00Z", end: "2027-02-22T07:00:00Z", busy: true, myAnswer: "none", ours: false });
    await begin();
    await turnedOn();
    // The day off, the Monday of the lesson's week, the lesson, and the dentist on day 60.
    expect(starts()).toEqual(["2027-01-05T06:00:00Z", "2027-01-18T06:00:00Z", "2027-01-22T06:00:00Z", "2027-02-22T06:00:00Z", "2027-02-22T20:00:00Z"]);
  });

  test("no Google account now, but a calendar known in another one: never off", async () => {
    write("settings.md", SETTINGS.replace("  account: /tmp/nobody\n", ""));
    const folder = join(data, "plugins", "lessons", "data");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "sharing.json"), JSON.stringify({ calendar: null, looked: null, daysOffSeen: false, people: [], elsewhere: [{ folder: "/tmp/a", calendar: "x@group", login: null }] }));
    await begin();
    expect(await person("nino")).toEqual({ state: "cant-check", why: "Set up your Google Calendar first." });
    await expect(call("instructor_set", { id: "nino", google: null })).rejects.toThrow("Turn sharing off first.");
  });

  test("another lesson length saved on the Settings tab: the open times follow without a sync asked for, a lesson keeps its hours", async () => {
    booked("Anna");
    await begin();
    await turnedOn();
    const ends = () => [...held().events.values()].filter((e) => e.startUtc === "2027-01-22T06:00:00Z").map((e) => e.endUtc);
    await wait(() => expect(ends()).toEqual(["2027-01-22T08:00:00Z"]));
    const { rules } = (await call("bookings_list")) as { rules: { starts: string[] } };
    const { hash } = (await call("settings_get")) as { hash: string };
    const change = { kind: "starts", starts: rules.starts, lessonMinutes: 60 };
    const open = () => [...held().events.values()].filter((e) => e.startUtc === "2027-01-23T06:00:00Z").map((e) => e.endUtc);
    await wait(() => expect(open()).toEqual(["2027-01-23T08:00:00Z"]));
    expect(await call("settings_save", { hash, change })).toMatchObject({ status: "saved" });
    await wait(() => expect(open()).toEqual(["2027-01-23T07:00:00Z"]));
    expect(ends()).toEqual(["2027-01-22T08:00:00Z"]);
    expect(mine.calls.some((c) => c.notify)).toBe(false);
  }, 10_000);

  test("a busy time at a late start that ends at midnight closes it, and stays closed", async () => {
    write("settings.md", SETTINGS.replace(/starts: .*/, 'starts: ["10:00", "22:00"]'));
    mine.others.push({ title: "Dinner", allDay: false, start: "2027-01-08T18:00:00Z", end: "2027-01-08T18:30:00Z", busy: true, myAnswer: "none", ours: false });
    await begin();
    await turnedOn();
    expect(starts()).toContain("2027-01-08T18:00:00Z");
    await sync();
    expect(starts()).toContain("2027-01-08T18:00:00Z");
  });

  test("off takes them off, also with settings.md gone", async () => {
    await begin();
    await turnedOn();
    rmSync(join(root, "settings.md"));
    await call("share_off", { id: "nino" });
    expect(guests()).toEqual([]);
    expect((await person("nino"))?.state).toBe("off");
  });

  test("someone on Google's list without a card is shown, and Remove takes them off", async () => {
    await begin();
    await turnedOn();
    held().rules.push({ id: "user:x@example.com", role: "freeBusyReader", scope: "user", who: "x@example.com" });
    later(2);
    expect((await state()).others).toEqual([{ rule: "user:x@example.com", who: "x@example.com", wide: false }]);
    await call("share_off", { rule: "user:x@example.com" });
    expect(guests()).toEqual(["nino@example.com"]);
  });

  test("Google needs his OK: said, and a later tap is not refused for it", async () => {
    await begin();
    google.failNext("find", "before", new NeedsPermission());
    await call("share_on", { id: "nino", email: "nino@example.com" });
    await wait(async () => expect(await state()).toMatchObject({ needsOk: true, people: { nino: { why: NEEDS_OK } } }));
    await turnedOn();
    expect((await state()).needsOk).toBe(false);
  });

  test("off doesn't wait for the runs that keep the times right", async () => {
    await begin();
    await turnedOn();
    booked("Olga");
    const release = google.hold("events");
    void cli("calendar", "sync");
    const before = ops("events");
    await wait(() => expect(ops("events")).toBeGreaterThan(before));
    let done = false;
    const off = call("share_off", { id: "nino" }).then(() => (done = true));
    release();
    await off;
    expect(done).toBe(true);
    expect(guests()).toEqual([]);
  });

  test("nothing but the page shares: no command, no field, nothing in the file", async () => {
    write("instructors.md", PEOPLE.replace("google: nino@example.com", "google: nino@example.com, share: true"));
    await begin();
    expect((await cli("share", "nino")).exitCode).toBe(1);
    expect((await cli("share")).exitCode).toBe(1);
    for (const field of ["google=nino@example.com", "their_calendar=x@y", "share=on"]) {
      const out = await cli("instructor", "set", "ben", field);
      expect(out.exitCode).toBe(1);
      expect(out.stderr).toContain("Can't set");
    }
    await sync();
    expect((await person("nino"))?.state).toBe("off");
    expect(google.calendars_.size).toBe(0);
  });
});

describe("when something can't be read", () => {
  const olga = "2027-01-23T11:00:00Z";
  /** Shared with Nino, one lesson known; then Olga's booking comes and `spoil` happens. */
  async function spoiled(spoil: () => void) {
    booked("Tomas");
    write("days-off.md", "- 2027-01-05: away\n");
    await begin();
    await turnedOn();
    rmSync(join(root, "bookings", "tomas-2027-01.md"));
    booked("Olga", { date: "2027-01-23", start: "15:00" });
    spoil();
    await sync();
  }
  const old = (client: string, fields: string) => write(`bookings/${client.toLowerCase()}-2027-01.md`, `---\nclient: ${client}\nwhatsapp: null\nsport: ski\npeople: 1\nlessons: 1\n${fields}\n---\n`);
  const kept = () => expect(starts()).toContain("2027-01-22T06:00:00Z");

  test.each<[string, () => void, string]>([
    ["a booking file that can't be read", () => write("bookings/bad-2027-01.md", "no top"), "bad-2027-01"],
    ["a booking with a problem in a lesson", () => booked("Zoe", { status: "perhaps" }), "Zoe"],
    ["a held lesson with no date", () => booked("Zoe", { date: null }), "Zoe"],
    ["an old booking, confirmed, with a date and no time", () => old("Zoe", "status: confirmed\nslots: [{date: 2027-01-25}]"), "Zoe"],
    ["an old booking with a status nobody knows", () => old("Zoe", "status: agreed\nslots: [{date: 2027-01-25, start: '10:00'}]"), "Zoe"],
    ["a booking with no slots line", () => write("bookings/zoe-2027-01.md", '---\nformat: 2\nclient: Zoe\nwhatsapp: null\nguests: [{"id":"g1","name":"Zoe","whatsapp":null,"level":null}]\n---\n'), "Zoe"],
    ["a day off behind a star", () => write("days-off.md", "* 2027-01-05: away\n"), "2027-01-05"],
    ["a day off set in", () => write("days-off.md", "  - 2027-01-05: away\n"), "2027-01-05"],
    ["a day off with no space", () => write("days-off.md", "-2027-01-05: away\n"), "2027-01-05"],
    ["a day off in words", () => write("days-off.md", "Away on 2027-01-05\n"), "2027-01-05"],
    ["an intro with a coming date", () => write("days-off.md", `${INTRO.replace("2026-12-20", "2027-01-05")}\n- 2027-01-06: away\n`), "2027-01-05"],
    ["an intro with an old and a coming date", () => write("days-off.md", "Away 2026-12-20 to 2027-01-05.\n"), "2027-01-05"],
    ["an intro with today", () => write("days-off.md", "Away from 2026-12-24.\n"), "2026-12-24"],
    ["an old date in words after the list began", () => write("days-off.md", "- 2027-01-06: away\nAway for a month from 2026-12-20\n"), "2026-12-20"],
    ["a bold list line", () => write("days-off.md", "* **next Friday**\n"), "next Friday"],
    ["a numbered list line", () => write("days-off.md", "1. next Friday\n"), "next Friday"],
    ["a numbered list line with a bracket", () => write("days-off.md", "  2) next Friday\n"), "next Friday"],
    ["a list line with only an old date", () => write("days-off.md", "* from 2026-12-20 on\n"), "2026-12-20"],
    ["a star and no date", () => write("days-off.md", "* next Friday\n"), "next Friday"],
    ["days-off.md gone", () => rmSync(join(root, "days-off.md")), "days-off.md is missing."],
    ["a line of days-off.md", () => write("days-off.md", "- soon: away\n"), "days-off.md"],
    ["the one-day rule", () => write("settings.md", SETTINGS.replace("calendar:\n", "one_day_per_week:\n  days: [mon]\ncalendar:\n")), "one_day_per_week"],
    ["the calendars", () => mine.failNext("events", "before"), "no answer in a minute"],
    ["the sync off", () => write("settings.md", SETTINGS.replace("connector: gws", "connector: off")), "Calendar sync is off (settings.md)"],
  ])("%s: what is known is closed, nothing opens, and why is said", async (_, spoil, why) => {
    await spoiled(spoil);
    await wait(() => expect(starts()).toContain(olga));
    kept();
    expect((await state()).old).toContain(why);
  });

  test("the rules missing: nothing is changed", async () => {
    await spoiled(() => write("settings.md", SETTINGS.replace("currency: USD\n", "")));
    kept();
    expect(starts()).not.toContain(olga);
    expect(await state()).toMatchObject({ old: expect.stringContaining("currency"), starts: [] });
  });

  test("an intro that names an old date is no day off, and a freed time opens", async () => {
    booked("Tomas");
    write("days-off.md", `# Days off\n\n${INTRO}\n\n- 2027-01-05: away\n`);
    await begin();
    await turnedOn();
    expect((await state()).old).toBeNull();
    rmSync(join(root, "bookings", "tomas-2027-01.md"));
    await sync();
    await wait(() => expect(starts()).not.toContain("2027-01-22T06:00:00Z"));
    expect(starts()).toContain("2027-01-05T06:00:00Z");
  });

  test("the header, a heading, a line across and plain notes in days-off.md are no days off", async () => {
    write("days-off.md", `${DAYS_OFF_HEADER}\n---\n***\n* * *\n**Ask Ann first**\n*Maybe later*\n\n- 2027-01-05: away\n`);
    await begin();
    await turnedOn();
    expect((await state()).old).toBeNull();
    expect(starts()).toContain("2027-01-05T06:00:00Z");
  });

  test("settings.md is read once for what is taken: one that fails halfway is never a missing one-day rule", async () => {
    write("settings.md", SETTINGS.replace("calendar:\n", "one_day_per_week:\n  days: [mon, fri]\ncalendar:\n"));
    booked("Tomas");
    await begin();
    await turnedOn();
    const monday = "2027-01-18T06:00:00Z";
    expect(starts()).toContain(monday);
    // Every way the later reads of one run can fail.
    for (let good = 0; good < 8; good++) {
      reads.failSettingsAfter = good;
      await sync();
      reads.failSettingsAfter = null;
      expect(starts(), `after ${good} good reads`).toContain(monday);
    }
  });

  test("a sample's booking file with a problem stops nothing", async () => {
    booked("Sam", { status: "perhaps" });
    const file = join(root, "bookings", "sam-2027-01.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("sample: false", "sample: true"));
    await begin();
    await turnedOn();
    expect((await state()).old).toBeNull();
  });

  test("instructors.md can't be read: everyone seen before is can't check, with why", async () => {
    await begin();
    await turnedOn();
    chmodSync(join(root, "instructors.md"), 0o000);
    const s = await state();
    expect(s.people).toMatchObject({ nino: { state: "cant-check", why: "instructors.md can't be read." }, ben: { state: "cant-check" } });
    expect(s.old).toBe("instructors.md can't be read.");
  });
});

describe("when it runs", () => {
  test("a restart brings the shared times up to date by itself", async () => {
    await begin();
    await turnedOn();
    await host!.harness.lifecycle.dispose();
    booked("Olga", { date: "2027-01-23", start: "15:00" });
    host = createFakePluginHost({ pluginId: "lessons", dataDir: data, settings: { lessonsPath: root } } as unknown as Parameters<typeof createFakePluginHost>[0]);
    await plugin(host.bb, { connector: () => mine, share: () => google });
    await wait(() => expect(starts()).toContain("2027-01-23T11:00:00Z"));
  });

  test("a save while the plugin still starts makes no sync that has no sharing yet", async () => {
    let release!: () => void;
    slow.data = new Promise((resolve) => (release = resolve));
    const starting = begin();
    await new Promise((r) => setTimeout(r, 200));
    booked("Olga");
    // Longer than a sync waits after a save.
    await new Promise((r) => setTimeout(r, 3500));
    release();
    slow.data = null;
    await starting;
    expect(JSON.stringify(host!.harness.inspection.logEntries)).not.toContain("listing the calendar failed");
    expect(((await call("bookings_list")) as { calendar: { error: string | null } }).calendar.error).toBeNull();
    expect([...mine.events_.values()].map((e) => e.marker)).toEqual(["olga-2027-01/l1"]);
  }, 15_000);

  test("the lesson sync doesn't wait for a sharing run", async () => {
    await begin();
    await turnedOn();
    const release = google.hold("rules");
    await sync();
    booked("Olga");
    await cli("calendar", "sync");
    expect([...mine.events_.values()].map((e) => e.marker)).toEqual(["olga-2027-01/l1"]);
    release();
  });

  test("the account signed in to another Google login: gone there is not taken as gone", async () => {
    await begin();
    await turnedOn();
    // Just read, so it is in memory; then the folder's login changes and Google hides the calendar from it.
    await state();
    mine.calendars_[0] = { id: "other@example.com", name: "other@example.com", canWrite: true, primary: true };
    const cal = held();
    const id = sharedId();
    google.calendars_.clear();
    await sync();
    later(2);
    expect((await person("nino"))?.state).toBe("cant-check");
    google.calendars_.set(id, cal);
    mine.calendars_[0] = { id: "me@example.com", name: "me@example.com", canWrite: true, primary: true };
    later(2);
    await is("nino", "on");
  });
});

describe("picking the calendar", () => {
  type List = { calendars: { id: string; name: string; why: string | null }[] | null; fresh: string | null; error: string | null };
  const list = async () => (await call("share_calendars")) as List;
  const has = (id: string, over: Partial<ReturnType<typeof held>> = {}) =>
    google.calendars_.set(id, { name: id, timeZone: "Asia/Dubai", words: "none", events: new Map(), rules: [{ id: "user:me@example.com", role: "owner", scope: "user", who: "me@example.com" }], ...over });
  const named = (extra: string) => write("settings.md", SETTINGS.replace("  lessons_calendar: cal@x\n  busy_calendars: [primary]\n", extra));

  test("what settings.md uses can't be picked: by id, by name in any case, by primary, and both of two with one name", async () => {
    has("me@example.com", { primary: true });
    has("cal@x", { name: "Lessons" });
    has("off@x", { name: "No Lessons" });
    has("off2@x", { name: "no lessons " });
    has("busy@x", { name: "Work" });
    has("trips@x", { name: "Trips" });
    has("free@x", { name: "Free" });
    named("  lessons_calendar: cal@x\n  days_off_calendars: [No lessons]\n  busy_calendars: [primary, WORK]\n  all_day_blocks: [primary, Trips]\n");
    await begin();
    const { calendars, fresh, error } = await list();
    expect(error).toBeNull();
    expect(fresh).toBe("Ann: open or taken");
    expect(Object.fromEntries(calendars!.map((c) => [c.id, c.why]))).toEqual({
      "me@example.com": "your main calendar",
      "cal@x": "bookings go here",
      "off@x": "days off come from here",
      "off2@x": "days off come from here",
      "busy@x": "read for your busy times",
      "trips@x": "read for your busy times",
      "free@x": null,
    });
    await expect(call("share_pick", { id: "busy@x" })).rejects.toThrow('"Work" can\'t be picked: read for your busy times.');
    expect((await state()).calendar?.id).toBeNull();
  });

  test("a pick: the note, the page's name, the times go in by themselves and the old one is emptied; then sharing goes there", async () => {
    await begin();
    await turnedOn();
    const before = sharedId();
    has("free@x", { name: "Mountain" });
    await expect(call("share_pick", { id: "free@x" })).rejects.toThrow("Turn sharing off first.");
    await call("share_off", { id: "nino" });
    expect(await call("share_pick", { id: "free@x" })).toEqual({ id: "free@x", name: "Mountain", note: 'Open and Taken are being put in now. That takes a few minutes. "Ann: open or taken" is being emptied and stays in your Google Calendar.' });
    expect((await state()).calendar).toEqual({ id: "free@x", name: "Mountain" });
    await wait(() => expect(google.calendars_.get(before)!.events.size).toBe(0));
    expect(google.calendars_.get("free@x")!.events.size).toBeGreaterThan(100);
    expect(google.calendars_.get("free@x")!.rules).toHaveLength(1);
    expect(await call("share_pick", { id: "free@x" })).toEqual({ id: "free@x", name: "Mountain", note: null });
    // The one shown is no calendar for bookings.
    named("  lessons_calendar: free@x\n  busy_calendars: [primary]\n");
    mine.calendars_.push({ id: "free@x", name: "Mountain", canWrite: true });
    expect(((await call("settings_calendars")) as { calendars: { id: string }[] }).calendars.map((c) => c.id)).not.toContain("free@x");
    await turnedOn();
    expect(google.calendars_.get("free@x")!.rules.map((r) => r.who)).toContain("nino@example.com");
  }, 15_000);

  test("settings.md with a problem, or no account: the list says why, and nothing is picked", async () => {
    has("free@x");
    await begin();
    write("settings.md", SETTINGS.replace("busy_calendars: [primary]", "busy_calendars: 3"));
    expect((await list()).error).toContain("settings.md has a problem: ");
    await expect(call("share_pick", { id: "free@x" })).rejects.toThrow("settings.md has a problem: ");
    write("settings.md", SETTINGS.replace("connector: gws", "connector: off"));
    expect(await list()).toEqual({ calendars: null, fresh: null, error: "Set up your Google Calendar first." });
    expect(google.calendars_.get("free@x")!.words).toBe("none");
  });

  test("only the page can: no command does", async () => {
    await begin();
    const out = await cli("share", "pick", "free@x");
    expect(out.exitCode).not.toBe(0);
  });
});

describe("the address", () => {
  test("is checked, saved in small letters, and survives every other change", async () => {
    await begin();
    await expect(call("instructor_set", { id: "ben", google: "ben" })).rejects.toThrow("That isn't an email address.");
    await expect(call("instructor_set", { id: "ben", google: "Nino@example.com" })).rejects.toThrow("Nino already has that address.");
    await call("instructor_set", { id: "ben", google: " Ben@Example.com", their_calendar: "club@group" });
    await call("instructor_set", { id: "ben", percent: 30 });
    await call("default_percent_set", { percent: 25 });
    await cli("instructor", "set", "ben", "name=Ben B", "whatsapp=+999 555 0101");
    expect(((await call("bookings_list")) as { instructors: { instructors: unknown[] } }).instructors.instructors[1]).toMatchObject({ name: "Ben B", google: "ben@example.com", their_calendar: "club@group" });
    await call("instructor_set", { id: "ben", google: null });
    expect(people()).not.toContain("ben@example.com");
  });

  test("can't change while they are on or can't be checked; the rest of the card can", async () => {
    await begin();
    await turnedOn();
    for (const next of ["other@example.com", null]) await expect(call("instructor_set", { id: "nino", google: next })).rejects.toThrow("Turn sharing off first.");
    await call("instructor_set", { id: "nino", google: "NINO@example.com", percent: 30 });
    later(2);
    google.failNext("rules", "before");
    await expect(call("instructor_set", { id: "nino", google: null })).rejects.toThrow("Turn sharing off first.");
    // Adding one where there was none takes nobody out of sight.
    google.failNext("rules", "before");
    await call("instructor_set", { id: "ben", google: "ben@example.com" });
    await call("share_off", { id: "nino" });
    await call("instructor_set", { id: "nino", google: "other@example.com" });
    expect(people()).toContain("other@example.com");
  });

  test("Share is for the address the pop-up showed", async () => {
    await begin();
    await expect(call("share_on", { id: "nino", email: "old@example.com" })).rejects.toThrow("The address changed. Look again.");
    await expect(call("share_on", { id: "ben", email: "ben@example.com" })).rejects.toThrow("The address changed. Look again.");
    await expect(call("share_on", { id: "nino" })).rejects.toThrow();
    expect(google.calendars_.size).toBe(0);
  });

  test("sent again unchanged it is never refused, also when the file has it twice", async () => {
    write("instructors.md", PEOPLE.replace("name: Ben}", "name: Ben, google: nino@example.com}"));
    await begin();
    await call("instructor_set", { id: "ben", google: "nino@example.com", percent: 30 });
    expect(people()).toContain("percent: 30");
  });

  test("Share tapped while an address change waits: the change is refused", async () => {
    await begin();
    // The change has looked, and waits behind another write; Nino is turned on meanwhile.
    const release = hold.instructors();
    const first = call("instructor_set", { id: "ben", percent: 30 });
    const change = call("instructor_set", { id: "nino", google: "other@example.com" });
    const refused = expect(change).rejects.toThrow("Turn sharing off first.");
    await new Promise((r) => setTimeout(r, 100));
    await turnedOn();
    release();
    await Promise.all([first, refused]);
    expect(people()).toContain("nino@example.com");
  });

  test.each([["no account", "  account: /tmp/nobody\n"], ["the calendar off", "gws"]])("%s and nothing shared: an address may change; with a shared calendar it may not", async (_, cut) => {
    const without = SETTINGS.replace(cut, cut === "gws" ? "off" : "");
    write("settings.md", without);
    await begin();
    await call("instructor_set", { id: "nino", google: "new@example.com" });
    await call("instructor_set", { id: "nino", google: null });
    await call("instructor_set", { id: "nino", google: "nino@example.com" });
    write("settings.md", SETTINGS);
    await sync();
    await turnedOn();
    write("settings.md", without);
    await expect(call("instructor_set", { id: "nino", google: null })).rejects.toThrow("Turn sharing off first.");
    // On its list as Google says, so never off by the settings alone.
    expect((await person("nino"))?.state).toBe("on");
  });

  test.each([
    ["the connector", "connector: gws", "connector: gsw"],
    ["the account", "account: /tmp/nobody", "account: tmp/nobody"],
    ["the calendar block", /calendar:\n(  .*\n)+/, "calendar: gws\n"],
  ])("%s mistyped is not \"no account\": the address may not change", async (_, from, to) => {
    write("settings.md", SETTINGS.replace(from, to));
    await begin();
    expect((await person("nino"))?.state).toBe("cant-check");
    await expect(call("instructor_set", { id: "nino", google: null })).rejects.toThrow("Turn sharing off first.");
  });

  test("can't change while it is being set up", async () => {
    await begin();
    const release = google.hold("make");
    await call("share_on", { id: "nino", email: "nino@example.com" });
    await expect(call("instructor_set", { id: "nino", google: "other@example.com" })).rejects.toThrow("Turn sharing off first.");
    release();
    await is("nino", "on");
  });
});

describe("the shared calendar is no lessons or days off calendar", () => {
  const hash = async () => ((await call("settings_get")) as { hash: string }).hash;
  const inHisList = () => mine.calendars_.push({ id: sharedId(), name: held().name, canWrite: true });

  test("it is left out of the lists and refused for both", async () => {
    await begin();
    await turnedOn();
    inHisList();
    const { calendars } = (await call("settings_calendars")) as { calendars: { id: string }[] };
    expect(calendars.map((c) => c.id)).toEqual(["me@example.com", "cal@x"]);
    const before = readFileSync(join(root, "settings.md"), "utf8");
    for (const change of [{ kind: "lessons_calendar", value: sharedId() }, { kind: "days_off_calendars", values: [sharedId()] }]) {
      await expect(call("settings_save", { hash: await hash(), change })).rejects.toThrow("That calendar is the one you share with other instructors. Pick another.");
    }
    expect(readFileSync(join(root, "settings.md"), "utf8")).toBe(before);
  });

  test.each(["id", "name"])("a hand edit naming it by %s stops the lesson sync and invites, and the page can pick another", async (by) => {
    booked("Tomas", { status: "offered" });
    await begin();
    await turnedOn();
    inHisList();
    write("settings.md", SETTINGS.replace("lessons_calendar: cal@x", `lessons_calendar: "${by === "id" ? sharedId() : held().name}"`));
    booked("Olga");
    mine.calls.length = 0;
    const out = await cli("calendar", "sync");
    expect(`${out.stdout}${out.stderr}`).toContain(SHARED_LESSONS);
    expect(((await call("bookings_list")) as { calendar: { error: string } }).calendar.error).toBe(SHARED_LESSONS);
    await expect(call("calendar_invite", { id: "tomas-2027-01", lessons: ["l1"], email: "t@example.com", source: "chat" })).rejects.toThrow(SHARED_LESSONS);
    expect(mine.calls.filter((c) => ["create", "update", "remove", "invite"].includes(c.op))).toEqual([]);

    const change = { kind: "lessons_calendar", value: "cal@x" };
    const asked = (await call("settings_save", { hash: await hash(), change })) as { status: string; token: string };
    expect(asked.status).toBe("ask");
    expect(await call("settings_save", { hash: await hash(), change, answer: { token: asked.token, choice: "move" } })).toMatchObject({ status: "saved" });
  });

  test("a damaged sharing.json doesn't stop the lesson sync", async () => {
    await begin();
    const file = join(data, "plugins", "lessons", "data", "sharing.json");
    await turnedOn();
    expect(existsSync(file)).toBe(true);
    // It can't be opened either, so nothing puts it right meanwhile.
    rmSync(file);
    mkdirSync(file);
    const { calendars, error } = (await call("settings_calendars")) as { calendars: unknown[]; error: string | null };
    expect([calendars.length, error]).toEqual([2, null]);
    for (const change of [{ kind: "lessons_calendar", value: "me@example.com" }, { kind: "days_off_calendars", values: ["me@example.com"] }]) {
      await expect(call("settings_save", { hash: await hash(), change })).rejects.toThrow("sharing.json");
    }
    booked("Olga");
    await cli("calendar", "sync");
    const log = JSON.stringify(host!.harness.inspection.logEntries);
    expect(log).toContain("Settings: the shared calendar can't be left out of the list: sharing.json");
    expect(log).toContain("Calendar sync: can't tell which calendar is the shared one: sharing.json");
    expect([...mine.events_.values()].map((e) => e.marker)).toEqual(["olga-2027-01/l1"]);
    // The calendar is looked for in Google meanwhile. Nino still sees his times, so never "off".
    expect((await person("nino"))?.state).toMatch(/^(cant-check|on)$/);
  });

  test("sharing.json can't be read: the shared calendar is still known, and no lesson goes in", async () => {
    await begin();
    await turnedOn();
    await sync();
    const file = join(data, "plugins", "lessons", "data", "sharing.json");
    rmSync(file);
    mkdirSync(file);
    write("settings.md", SETTINGS.replace("lessons_calendar: cal@x", `lessons_calendar: "${sharedId()}"`));
    booked("Olga");
    expect(`${(await cli("calendar", "sync")).stderr}`).toContain(SHARED_LESSONS);
    expect(mine.events_.size).toBe(0);
  });

  test("the calendar off in settings.md: nothing is asked of Google", async () => {
    write("settings.md", SETTINGS.replace("connector: gws", "connector: off"));
    await begin();
    const s = await state();
    expect(s).toMatchObject({ me: null, people: { nino: { state: "off", why: "Set up your Google Calendar first." }, ben: { state: "off" } }, theirs: { nino: { state: "unchecked", open: [] } } });
    expect([mine.calls, google.calls]).toEqual([[], []]);
  });
});

describe("their times", () => {
  const theirs = async (id = "nino") => (await state()).theirs[id];
  const read = () => wait(async () => expect(await theirs()).toBeDefined());

  test("the state has the starts and his address, and none of it waits for Google", async () => {
    await begin();
    const release = [google.hold("busy"), mine.hold("calendars")];
    later(16);
    const s = await state();
    expect(s.starts).toEqual(["10:00", "12:00", "15:00"]);
    expect(s.theirs).toEqual({});
    const before = signals();
    for (const r of release) r();
    await wait(() => expect(signals()).toBeGreaterThan(before));
    await wait(async () => expect((await state()).me).toBe("me@example.com"));
  });

  test("open starts come from their busy times, for today and 60 days, to the end of the last", async () => {
    google.busy_.set("nino@example.com", [{ startUtc: "2026-12-25T06:30:00Z", endUtc: "2026-12-25T07:00:00Z" }, { startUtc: "2027-02-22T11:00:00Z", endUtc: "2027-02-22T12:00:00Z" }]);
    await begin();
    await read();
    const t = (await theirs())!;
    expect(t).toMatchObject({ state: "ok", from: "2026-12-24", to: "2027-02-22" });
    const on = (date: string) => t.open.filter((o) => o.date === date).map((o) => o.start);
    // 14:00 in Dubai now: only 15:00 is still to come today.
    expect([on("2026-12-24"), on("2026-12-25"), on("2027-02-22")]).toEqual([["15:00"], ["12:00", "15:00"], ["10:00", "12:00"]]);
    // Neither the one without an address nor the sample.
    expect(Object.keys((await state()).theirs)).toEqual(["nino"]);
    expect(google.calls.filter((c) => c.op === "busy").map((c) => c.id)).toEqual(["nino@example.com"]);
  });

  test("a kept answer drops a start that has begun, and is read again after 15 minutes", async () => {
    google.busy_.set("nino@example.com", []);
    await begin();
    await read();
    const asked = ops("busy");
    const today = async () => (await theirs())!.open.filter((o) => o.date === "2026-12-24");
    expect(await today()).toHaveLength(1);
    later(14);
    await state();
    expect(ops("busy")).toBe(asked);
    vi.setSystemTime(new Date("2026-12-24T10:50:00Z"));
    expect(await today()).toHaveLength(1);
    await wait(() => expect(ops("busy")).toBe(asked + 1));
    vi.setSystemTime(new Date("2026-12-24T11:01:00Z"));
    expect(await today()).toEqual([]);
    expect(ops("busy")).toBe(asked + 1);
  });

  test("not shared, an error and a failed call are never open, and nothing asks again at once", async () => {
    await begin();
    await read();
    expect(await theirs()).toMatchObject({ state: "not-shared", open: [] });
    google.busy_.set("nino@example.com", "error");
    later(16);
    await wait(async () => expect(await theirs()).toMatchObject({ state: "unchecked", open: [] }));
    google.busy_.set("nino@example.com", []);
    later(16);
    await wait(async () => expect((await theirs())?.state).toBe("ok"));
    google.failNext("busy", "before");
    later(16);
    await wait(async () => expect(await theirs()).toMatchObject({ state: "unchecked", open: [] }));
    const asked = ops("busy");
    for (let i = 0; i < 3; i++) await state();
    expect(ops("busy")).toBe(asked);
  });

  test("they share, then stop: no longer open", async () => {
    google.busy_.set("nino@example.com", []);
    await begin();
    await read();
    expect((await theirs())?.state).toBe("ok");
    google.busy_.delete("nino@example.com");
    later(16);
    await wait(async () => expect(await theirs()).toMatchObject({ state: "not-shared", open: [] }));
  });

  test("their own calendar is asked instead of the address, and a change asks again", async () => {
    google.busy_.set("club@group", []);
    await begin();
    await read();
    expect((await theirs())?.state).toBe("not-shared");
    await call("instructor_set", { id: "nino", their_calendar: "club@group" });
    expect(await theirs()).toBeUndefined();
    await wait(async () => expect((await theirs())?.state).toBe("ok"));
    expect(google.calls.filter((c) => c.op === "busy").at(-1)?.id).toBe("club@group");
  });

  const NINOS = { id: "n@group", name: "Nino: open or taken" };
  /** Open all day in their main calendar, taken from 10:00 to 12:00 on the 25th in the one their Lessons made. */
  const both = () => {
    google.busy_.set("nino@example.com", []);
    google.busy_.set("n@group", [{ startUtc: "2026-12-25T06:00:00Z", endUtc: "2026-12-25T08:00:00Z" }]);
  };
  const asked = () => google.calls.filter((c) => c.op === "busy").map((c) => c.id);

  test("the calendar their Lessons made is read by itself, never their main one", async () => {
    both();
    google.theirs_ = [{ ...NINOS, owner: "nino@example.com" }];
    await begin();
    await read();
    const t = (await theirs())!;
    expect(t).toMatchObject({ state: "ok", found: NINOS });
    expect(t.open.filter((o) => o.date === "2026-12-25").map((o) => o.start)).toEqual(["12:00", "15:00"]);
    expect(new Set(asked())).toEqual(new Set(["n@group"]));
    // It leaves his list: still the one that is read, also after a restart and when the list can't be read.
    google.theirs_ = [];
    later(16);
    await state();
    await wait(() => expect(asked().length).toBeGreaterThan(1));
    expect(await theirs()).toMatchObject({ state: "ok", found: NINOS });
    await host!.harness.lifecycle.dispose();
    google.failNext("theirs", "before");
    await begin();
    await wait(async () => expect(await theirs()).toMatchObject({ state: "ok", found: NINOS }));
    // It is no longer shared: said, and their main calendar doesn't take its place.
    google.busy_.delete("n@group");
    later(33);
    await wait(async () => expect(await theirs()).toMatchObject({ state: "not-shared", open: [], found: NINOS }));
    expect(new Set(asked())).toEqual(new Set(["n@group"]));
    // Another address on the card is another person's calendar.
    google.busy_.set("other@example.com", []);
    await call("instructor_set", { id: "nino", google: "other@example.com" });
    await wait(async () => expect((await theirs())?.state).toBe("ok"));
    expect((await theirs())?.found).toBeUndefined();
  });

  test("Google doesn't say whose it is: offered, nothing read; Use it reads it", async () => {
    both();
    google.theirs_ = [{ ...NINOS, owner: null }];
    await begin();
    await wait(async () => expect((await state()).offers).toEqual({ nino: NINOS }));
    expect(await theirs()).toBeUndefined();
    expect(asked()).toEqual([]);
    await call("instructor_set", { id: "nino", their_calendar: "n@group" });
    await wait(async () => expect((await theirs())?.state).toBe("ok"));
    expect((await state()).offers).toEqual({});
    expect(asked()).toEqual(["n@group"]);
  });

  test("the list can't be read: couldn't check, and not asked again at once; read later", async () => {
    both();
    google.failNext("theirs", "before");
    await begin();
    await wait(async () => expect(await theirs()).toMatchObject({ state: "unchecked", open: [] }));
    for (let i = 0; i < 3; i++) await state();
    expect([ops("theirs"), asked()]).toEqual([1, []]);
    later(16);
    await wait(async () => expect((await theirs())?.state).toBe("ok"));
  });

  test("his pick taken out: the list is read before anything is said", async () => {
    write("instructors.md", "---\ninstructors:\n  - {id: nino, name: Nino, google: nino@example.com, their_calendar: club@group}\n---\n");
    both();
    google.busy_.set("club@group", []);
    google.theirs_ = [{ ...NINOS, owner: "nino@example.com" }];
    await begin();
    await wait(async () => expect((await theirs())?.state).toBe("ok"));
    expect(ops("theirs")).toBe(0);
    await call("instructor_set", { id: "nino", their_calendar: null });
    await wait(async () => expect((await theirs())?.found).toEqual(NINOS));
  });
});

test("a slow Google: the state comes without it, never as off, then again when it answered", async () => {
  await begin();
  await turnedOn();
  await state();
  later(20);
  const release = google.hold("rules");
  const s = await state();
  expect(s.people.nino).toEqual({ state: "cant-check", why: "Still checking with Google." });
  const before = signals();
  release();
  await wait(() => expect(signals()).toBeGreaterThan(before));
  expect((await person("nino"))?.state).toBe("on");
}, 15_000);

describe("the calendar he shares", () => {
  test("its name before it is made, and the calendar itself after", async () => {
    await begin();
    expect((await state()).calendar).toEqual({ id: null, name: "Ann: open or taken" });
    await call("share_on", { id: "nino", email: "nino@example.com" });
    await is("nino", "on");
    expect((await state()).calendar).toEqual({ id: sharedId(), name: "Ann: open or taken" });
  });
  test("Google's list can't be read, with no card to say so: said, never nobody", async () => {
    await begin();
    expect((await state()).unread).toBeUndefined();
    await call("share_on", { id: "nino", email: "nino@example.com" });
    await is("nino", "on");
    await host!.harness.lifecycle.dispose();
    write("instructors.md", "---\ninstructors: []\n---\n");
    google.rules = () => Promise.reject(new Error("no"));
    await begin();
    expect((await state()).unread).toBe(true);
  });
  test("a damaged their-calendars.json: made anew, and its addresses are in no log", async () => {
    google.theirs_ = [{ id: "n@group", name: "Nino: open or taken", owner: "nino@example.com" }];
    google.busy_.set("n@group", []);
    await begin();
    await wait(async () => expect((await state()).theirs.nino?.state).toBe("ok"));
    await host!.harness.lifecycle.dispose();
    const file = join(data, "plugins", "lessons", "data", "their-calendars.json");
    expect(readFileSync(file, "utf8")).toContain("n@group");
    writeFileSync(file, "nino@example.com {");
    await begin();
    await wait(async () => expect((await state()).theirs.nino?.state).toBe("ok"));
    await wait(() => expect(readFileSync(file, "utf8")).toContain('"n@group"'));
    expect(JSON.stringify(host!.harness.inspection.logEntries)).not.toContain("nino@example.com {");
  });
  test("no Google account: none", async () => {
    write("settings.md", SETTINGS.replace("connector: gws", "connector: none"));
    await begin();
    expect((await state()).calendar).toBeNull();
  });
});

test("both ends: what one Lessons shares, the other reads, day off and all, with no pick", async () => {
  // Ann's side: a lesson, a day off, and the switch on for Nino.
  booked("Tom", { date: "2026-12-26", start: "12:00" });
  write("days-off.md", `${DAYS_OFF_HEADER}\n- 2026-12-27: doctor\n`);
  await begin();
  await call("share_on", { id: "nino", email: "nino@example.com" });
  await is("nino", "on");
  const [id, shared] = [sharedId(), held()];
  // Google says only when it is busy: the Open blocks are marked free.
  const taken = [...shared.events.values()].filter((e) => e.kind === "taken").map(({ startUtc, endUtc }) => ({ startUtc, endUtc }));
  await host!.harness.lifecycle.dispose();

  // Nino's side: another Lessons, with a card for Ann and her calendar added from Google's email.
  [mine, google] = [fakeConnector(), fakeShare()];
  google.theirs_ = [{ id, name: shared.name, owner: "ann@example.com" }];
  google.busy_.set(id, taken);
  google.busy_.set("ann@example.com", []);
  data = mkdtempSync(join(tmpdir(), "lessons-other-"));
  rmSync(join(root, "bookings"), { recursive: true });
  mkdirSync(join(root, "bookings"));
  rmSync(join(root, "days-off.md"));
  write("instructors.md", "---\ninstructors:\n  - {id: ann, name: Ann, google: ann@example.com}\n---\n");
  await begin();
  await wait(async () => expect((await state()).theirs.ann?.state).toBe("ok"));
  const t = (await state()).theirs.ann!;
  const on = (date: string) => t.open.filter((o) => o.date === date).map((o) => o.start);
  expect([on("2026-12-25"), on("2026-12-26"), on("2026-12-27"), on("2026-12-28")]).toEqual([["10:00", "12:00", "15:00"], ["10:00", "15:00"], [], ["10:00", "12:00", "15:00"]]);
  expect(t.found?.name).toBe("Ann: open or taken");
});

describe("deleting an instructor", () => {
  const remove = (id: string) => call("instructor_remove", { id });

  test("someone who sees his times stops seeing them, then the card goes", async () => {
    await begin();
    await turnedOn();
    await remove("nino");
    expect(guests()).toEqual([]);
    expect(people()).not.toContain("nino@example.com");
    expect((await state()).others).toEqual([]);
  });
  test("Google not answering, or not taking them off: the card stays, with the reason", async () => {
    await begin();
    await turnedOn();
    google.failNext("unshare", "before");
    await expect(remove("nino")).rejects.toThrow("Nino can still see your times");
    expect(people()).toContain("nino@example.com");
    const rules = google.rules;
    google.rules = () => Promise.reject(new Error("no"));
    later(5);
    await expect(remove("nino")).rejects.toThrow("Nino can still see your times");
    expect(people()).toContain("nino@example.com");
    // Ben has no address, so nobody drops out of sight with him.
    await remove("ben");
    expect(people()).toContain("past_instructors:\n  - id: ben");
    google.rules = rules;
  });
  test("their address taken out of the file by hand while they see his times, Google not answering: the card stays", async () => {
    await begin();
    await turnedOn();
    write("instructors.md", PEOPLE.replace(", google: nino@example.com", ""));
    google.rules = () => Promise.reject(new Error("no"));
    later(5);
    await expect(remove("nino")).rejects.toThrow("Nino can still see your times");
    expect(people()).toContain("name: Nino");
    expect(people()).not.toContain("past_instructors");
  });
  test("one being turned on: off again, and never added after", async () => {
    booked("Tom");
    await begin();
    const go = google.hold("events");
    await call("share_on", { id: "nino", email: "nino@example.com" });
    expect((await person("nino"))?.state).toBe("starting");
    const gone = remove("nino").catch((e: Error) => e.message);
    await new Promise((r) => setTimeout(r, 50));
    go();
    await gone;
    await new Promise((r) => setTimeout(r, 100));
    expect(guests()).toEqual([]);
  });
  test("no Google set up, and a sample: deleted without asking Google anything", async () => {
    write("settings.md", SETTINGS.replace("  connector: gws\n  account: /tmp/nobody\n", "  connector: off\n"));
    await begin();
    await remove("nino");
    await remove("pim");
    expect(people()).not.toContain("nino@example.com");
    expect(google.calls).toEqual([]);
  });
  test("the calendar found for them is forgotten, and a read under way can't bring it back", async () => {
    google.theirs_ = [{ id: "n@group", name: "Nino: open or taken", owner: "nino@example.com" }];
    google.busy_.set("n@group", []);
    await begin();
    await wait(async () => expect((await state()).theirs.nino?.state).toBe("ok"));
    const file = join(data, "plugins", "lessons", "data", "their-calendars.json");
    await wait(() => expect(readFileSync(file, "utf8")).toContain("n@group"));
    later(20);
    const go = google.hold("theirs");
    await state();
    await remove("nino");
    go();
    await new Promise((r) => setTimeout(r, 100));
    expect(readFileSync(file, "utf8")).not.toContain("n@group");
  });
});
