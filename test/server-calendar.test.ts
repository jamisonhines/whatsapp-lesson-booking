// The calendar sync wired into the server: when it runs, what it writes, its commands.
// Google is a fake connector; the date is pinned so the lessons stay inside the window.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import plugin from "../server";
import type { LessonEvent } from "../src/connector";
import { partHash } from "../src/lessons";
import type { Rules } from "../src/rules";
import { fakeConnector, type FakeConnector } from "./fake-connector";
import { TEST_RULES_YAML } from "./helpers/rules";

/** Runs once, just before the next list read of the bookings: the gap after a save's write. */
const store = vi.hoisted(() => ({ beforeList: null as null | (() => void) }));
vi.mock("../src/store", async (original) => {
  const actual = await original<typeof import("../src/store")>();
  return {
    ...actual,
    listBookings: async (dir: string, rules: Rules) => {
      const hook = store.beforeList;
      store.beforeList = null;
      hook?.();
      return actual.listBookings(dir, rules);
    },
  };
});

let root: string;
let host: ReturnType<typeof createFakePluginHost> | null;
let fake: FakeConnector;

const SETTINGS = (account: string) => `---\nname: Ann\nplace: Zermatt\ntime_zone: Asia/Dubai\n${TEST_RULES_YAML}calendar:\n  connector: gws\n  account: ${account}\n  calendar_id: cal@x\n---\n`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = (method: string, input: unknown = null) => host!.harness.behavior.callRpc(method, input);
const cli = (...argv: string[]) => host!.harness.behavior.runCli(argv);
const file = (id: string) => readFileSync(join(root, "bookings", `${id}.md`), "utf8");
const ops = (op: string) => fake.calls.filter((c) => c.op === op).length;
const signals = () => host!.harness.inspection.realtimeSignals.filter((s) => s.channel === "lessons-changed");

/** Waits until `ok` holds (real time), at most `ms`. */
async function until(ok: () => boolean, ms = 3000): Promise<void> {
  // performance.now, not Date: the date is pinned.
  const end = performance.now() + ms;
  while (!ok()) {
    if (performance.now() > end) throw new Error("timed out");
    await sleep(20);
  }
}

/** A real booking with one lesson. */
function booked(id: string, date: string, o: { client?: string; status?: string; sample?: boolean; email?: string | null; sport?: string } = {}) {
  const client = o.client ?? "Tomas";
  writeFileSync(
    join(root, "bookings", `${id}.md`),
    `---\nformat: 2\nclient: "${client}"\nwhatsapp: "+999 555 000001"\nsport: "${o.sport ?? "snowboard"}"\nguests: [{"id":"g1","name":"${client}","whatsapp":"+999 555 000001","level":null}]\nslots: [{"id":"l1","date":"${date}","start":"10:00","status":"${o.status ?? "booked"}","sport":"${o.sport ?? "snowboard"}","guests":["g1"]}]\ndraft: null\nemail: ${o.email ? `"${o.email}"` : "null"}\nsample: ${o.sample ?? false}\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );
}

/** Starts the plugin, with a data folder of its own (the fake host's default is shared by every run and test file); with `idle`, the start run is waited for. */
async function begin(o: { idle?: boolean } = {}) {
  host = createFakePluginHost({ pluginId: "lessons", dataDir: mkdtempSync(join(tmpdir(), "lessons-cal-data-")), settings: { lessonsPath: root } } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(host.bb, { connector: () => fake });
  if (o.idle !== false) await until(() => ops("list") >= 1).then(() => sleep(100));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00Z") });
  root = mkdtempSync(join(tmpdir(), "lessons-cal-"));
  cpSync(join(__dirname, "fixtures", "bookings"), join(root, "bookings"), { recursive: true });
  writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")));
  fake = fakeConnector();
  host = null;
  store.beforeList = null;
});

afterEach(async () => {
  await host?.harness.lifecycle.dispose();
  vi.useRealTimers();
});

/** An event for tomas's lesson as Google holds it, with a guest. */
function eventWithGuest(answer: "accepted" | "needsAction", confirmed = false): LessonEvent {
  return {
    id: "g1",
    marker: "tomas-2027-01/l1",
    title: "Snowboard lesson: Anna",
    startUtc: "2027-01-22T06:00:00Z",
    endUtc: "2027-01-22T08:00:00Z",
    location: "Zermatt",
    description: "Snowboard lesson\nWith: Anna\nLift pass and rental not included.",
    link: "https://calendar.example/g1",
    guests: [{ email: "anna@icloud.com", answer }],
    invitedAt: "2026-12-23T09:00:00Z",
    confirmed,
  };
}

test("at start, a booked lesson gets one event; a second run makes nothing more", async () => {
  booked("tomas-2027-01", "2027-01-22");
  await begin();
  expect(ops("create")).toBe(1);
  expect([...fake.events_.values()].map((e) => e.marker)).toEqual(["tomas-2027-01/l1"]);
  const out = await cli("calendar", "sync");
  expect(out.exitCode).toBe(0);
  expect(ops("create")).toBe(1);
  expect(fake.calls.filter((c) => c.op !== "list")).toHaveLength(1);
  const view = ((await call("bookings_list")) as { calendar: { on: boolean; lessons: Record<string, { state: string }> } }).calendar;
  expect(view.on).toBe(true);
  expect(view.lessons["tomas-2027-01/l1"]).toMatchObject({ state: "in" });
});

test("a booking file change syncs within a few seconds (several quick changes, one run)", async () => {
  await begin();
  const before = ops("list");
  for (const day of ["2027-01-20", "2027-01-21", "2027-01-22"]) {
    booked("tomas-2027-01", day);
    await sleep(100);
  }
  await sleep(1500);
  expect(ops("list")).toBe(before);
  await sleep(2500);
  expect(ops("list")).toBe(before + 1);
  expect([...fake.events_.values()].map((e) => e.startUtc)).toEqual(["2027-01-22T06:00:00Z"]);
}, 10_000);

test("every 15 minutes it runs again and makes an event deleted by hand in Google again", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date("2026-12-24T10:00:00Z") });
  booked("tomas-2027-01", "2027-01-22");
  await begin();
  expect(ops("create")).toBe(1);
  fake.events_.clear();
  vi.advanceTimersByTime(14 * 60 * 1000);
  await sleep(200);
  expect(ops("list")).toBe(1);
  vi.advanceTimersByTime(60 * 1000);
  await until(() => ops("create") === 2);
  expect(fake.events_.size).toBe(1);
});

test("a settings problem stops the sync and deletes nothing", async () => {
  booked("tomas-2027-01", "2027-01-22");
  await begin();
  expect(fake.events_.size).toBe(1);
  fake.calls.length = 0;
  writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")).replace("  calendar_id: cal@x\n", ""));
  booked("tomas-2027-01", "2027-01-23");
  await sleep(4000);
  expect(fake.calls.filter((c) => c.op !== "list")).toEqual([]);
  expect(fake.events_.size).toBe(1);
  expect(((await call("bookings_list")) as { calendar: unknown }).calendar).toMatchObject({ on: false, why: expect.stringMatching(/settings.md has a problem/) });
  const status = await cli("calendar", "status");
  expect(status.stdout).toContain("settings.md has a problem: lessons_calendar is missing");
}, 10_000);

test("a price table problem skips the sync: nothing reaches Google, the reason is logged once, and calendar sync prints it", async () => {
  const noPrices = SETTINGS(join(root, "gws")).replace(/prices:\n(  .*\n)+/, "");
  writeFileSync(join(root, "settings.md"), noPrices);
  booked("tomas-2027-01", "2027-01-22");
  await begin({ idle: false });
  await sleep(300);
  expect(fake.calls).toEqual([]);
  const problem = "prices is missing: add your price table (see template/settings.md).";
  for (const args of [["calendar", "sync"], ["calendar", "sync", "--dry-run"]]) expect(await cli(...args)).toMatchObject({ exitCode: 1, stderr: problem });
  expect(fake.calls).toEqual([]);
  const logged = JSON.stringify(host!.harness.inspection.logEntries).split(`Calendar sync skipped: ${problem}`).length - 1;
  expect(logged).toBe(1);
});

test("connector off: no run; calendar sync without --dry-run refuses with the reason", async () => {
  writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")).replace("connector: gws", "connector: off"));
  booked("tomas-2027-01", "2027-01-22");
  await begin({ idle: false });
  await sleep(300);
  expect(fake.calls).toEqual([]);
  const out = await cli("calendar", "sync");
  expect(out.exitCode).toBe(1);
  expect(out.stderr).toBe("Calendar sync is off (settings.md)");
  expect(fake.calls).toEqual([]);
  // No run, so nothing was ever synced. (Not "no page signal": macOS can report this test's own writes,
  // made just before the plugin began watching, and the watcher then signals.)
  expect(((await call("bookings_list")) as { calendar: unknown }).calendar).toMatchObject({ on: false, why: "Calendar sync is off (settings.md)", lastRun: null });
});

test("no settings.md: no run, and the dry run refuses with the reason", async () => {
  writeFileSync(join(root, "settings.md"), "");
  await begin({ idle: false });
  await sleep(300);
  expect(fake.calls).toEqual([]);
  const out = await cli("calendar", "sync", "--dry-run");
  expect(out.exitCode).toBe(1);
  expect(out.stderr).toBe("A dry run needs account and lessons_calendar in settings.md.");
  expect((await cli("calendar", "sync")).stderr).toBe("Calendar sync is off (settings.md)");
});

test("calendar sync --dry-run while off lists the actions and writes nothing", async () => {
  writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")).replace("connector: gws", "connector: off"));
  booked("tomas-2027-01", "2027-01-22");
  await begin({ idle: false });
  await sleep(300);
  const out = await cli("calendar", "sync", "--dry-run");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe("Dry run, nothing changed:\ncreate Tomas, Fri 22 Jan 10:00 (snowboard)");
  expect(fake.calls.map((c) => c.op)).toEqual(["list"]);
  expect(fake.events_.size).toBe(0);
});

test("a dry run with nothing to change says so", async () => {
  await begin();
  const out = await cli("calendar", "sync", "--dry-run");
  expect(out.stdout).toBe("Dry run, nothing changed:\nNothing to change.");
});

test("a listing failure writes nothing and shows the error", async () => {
  booked("tomas-2027-01", "2027-01-22");
  fake.failNext("list", "before");
  await begin();
  expect(fake.calls.map((c) => c.op)).toEqual(["list"]);
  const view = ((await call("bookings_list")) as { calendar: { error: string | null } }).calendar;
  expect(view.error).toMatch(/gws\) failed/);
  expect((await cli("calendar", "status")).stdout).toMatch(/Last try failed: Google Calendar \(gws\) failed/);
  fake.failNext("list", "before");
  const out = await cli("calendar", "sync");
  expect(out.exitCode).toBe(1);
  expect(out.stderr).toMatch(/gws\) failed/);
  expect(ops("create")).toBe(0);
});

test("an accepted invite on an offered lesson books it, adds a dated note, marks the event confirmed", async () => {
  booked("tomas-2027-01", "2027-01-22", { client: "Anna", status: "offered" });
  fake.events_.set("g1", eventWithGuest("accepted"));
  await begin();
  await until(() => ops("markConfirmed") === 1);
  const id = "tomas-2027-01";
  expect(file(id)).toMatch(/"status":"booked"/);
  expect(file(id)).toMatch(/- \d{4}-\d{2}-\d{2}: Anna confirmed by calendar invite \(Fri 22 Jan 10:00\)/);
  expect(fake.calls).toContainEqual(expect.objectContaining({ op: "markConfirmed", id: "g1" }));
  expect(fake.events_.get("g1")!.confirmed).toBe(true);
  expect(fake.calls.filter((c) => c.op === "remove" || c.op === "create")).toEqual([]);
});

test("a confirmation that fails is tried again on the next run", async () => {
  booked("tomas-2027-01", "2027-01-22", { client: "Anna", status: "offered" });
  fake.events_.set("g1", eventWithGuest("accepted"));
  fake.failNext("markConfirmed", "before");
  await begin();
  await until(() => ops("markConfirmed") === 1);
  // The status went through; the event's stamp did not. The lesson is booked, so it is not confirmed twice.
  await sleep(100);
  expect(file("tomas-2027-01").match(/confirmed by calendar invite/g)).toHaveLength(1);
});

test("a confirmed lesson whose answer was reset by a move is never un-booked", async () => {
  booked("tomas-2027-01", "2027-01-22", { client: "Anna", status: "booked" });
  fake.events_.set("g1", eventWithGuest("needsAction", true));
  await begin();
  expect(file("tomas-2027-01")).toMatch(/"status":"booked"/);
  expect(file("tomas-2027-01")).not.toMatch(/confirmed by calendar invite/);
  expect(ops("markConfirmed")).toBe(0);
  expect(fake.events_.has("g1")).toBe(true);
});

test("one run at a time: a change during a run queues exactly one more", async () => {
  booked("tomas-2027-01", "2027-01-22");
  const release = fake.hold("list");
  await begin({ idle: false });
  await until(() => ops("list") === 1);
  const runs = [cli("calendar", "sync"), cli("calendar", "sync"), cli("calendar", "sync")];
  await sleep(100);
  expect(ops("list")).toBe(1);
  release();
  const outs = await Promise.all(runs);
  expect(outs.map((o) => o.exitCode)).toEqual([0, 0, 0]);
  expect(ops("list")).toBe(2);
  expect(ops("create")).toBe(1);
});

test("calendar status prints connector, account, last run, counts and each failure", async () => {
  booked("tomas-2027-01", "2027-01-22");
  booked("cara-2027-01", "2027-01-23", { client: "Cara Lou", status: "offered" });
  fake.events_.set("g1", { ...eventWithGuest("needsAction"), marker: "cara-2027-01/l1", title: "Snowboard lesson: Cara Lou", description: "Snowboard lesson\nWith: Cara Lou\nLift pass and rental not included.", startUtc: "2027-01-23T06:00:00Z", endUtc: "2027-01-23T08:00:00Z", guests: [{ email: "cara@icloud.com", answer: "needsAction" }] });
  fake.failNext("create", "before");
  await begin();
  const out = (await cli("calendar", "status")).stdout!;
  const account = join(root, "gws");
  expect(out.split("\n")).toEqual([
    "Connector: gws",
    `Account: ${account}`,
    "Calendar: cal@x",
    "Last run: 14:00, Thu 24 Dec (1 in your calendar, 0 waiting, 1 failed)",
    "Failed: Tomas, Fri 22 Jan 10:00 (snowboard): Google Calendar (gws) failed: no answer in a minute.",
    "Invited:",
    "Cara (cara@icloud.com): no answer yet, Sat 23 Jan 10:00",
  ]);
  const json = JSON.parse((await cli("calendar", "status", "--json")).stdout!) as { on: boolean; lastRun: string };
  expect(json).toMatchObject({ on: true, lastRun: "2026-12-24T10:00:00.000Z" });
});

test("sample bookings never reach the connector", async () => {
  booked("sam-2027-01", "2027-01-22", { sample: true });
  await begin();
  expect(fake.calls.map((c) => c.op)).toEqual(["list"]);
  const view = ((await call("bookings_list")) as { calendar: { lessons: Record<string, { state: string; why?: string }> } }).calendar;
  expect(view.lessons["sam-2027-01/l1"]).toEqual({ state: "none", why: "Sample booking: never in your calendar" });
});

test("a run publishes lessons-changed; disposal stops the timers", async () => {
  booked("tomas-2027-01", "2027-01-22");
  await begin();
  expect(signals().length).toBeGreaterThan(0);
  await host!.harness.lifecycle.dispose();
  host = null;
  const n = ops("list");
  booked("tomas-2027-01", "2027-01-23");
  await sleep(3500);
  expect(ops("list")).toBe(n);
}, 10_000);

const LAAX = { title: "Mia's trip with Fam in Laax", allDay: true, start: "2026-12-30", end: "2027-01-04", busy: false, myAnswer: "none" as const, ours: false };
const off = "off (busy: Mia's trip with Fam in Laax)";
type BusyList = { calendarBusy: { date: string }[] };
const list = async () => (await call("bookings_list")) as BusyList;

test("free checks his calendars: an all-day Free family trip blocks every slot", async () => {
  fake.others.push(LAAX);
  await begin();
  const out = await cli("free", "2026-12-30", "2026-12-30");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe(`Wed 30 Dec: 10:00 ${off}, 12:00 ${off}, 15:00 ${off}`);
  // Read once for five minutes, one call per calendar.
  await cli("free", "2026-12-30", "2026-12-30");
  expect(ops("events")).toBe(1);
  vi.setSystemTime(new Date("2026-12-24T10:05:01Z"));
  await cli("free", "2026-12-30", "2026-12-30");
  expect(ops("events")).toBe(2);
});

test("free: a failed calendar read shows the slots as before, and says so", async () => {
  await begin();
  fake.failNext("events", "before");
  const out = await cli("free", "2026-12-30", "2026-12-30");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe("Wed 30 Dec: 10:00 free, 12:00 free, 15:00 free\nCouldn't check your calendar: Google Calendar (gws) failed: no answer in a minute.");
});

test("free: an offered lesson's time reads asked for, with the invite state", async () => {
  booked("tomas-2027-01", "2027-01-22", { status: "offered", email: "anna@icloud.com" });
  fake.events_.set("g1", eventWithGuest("needsAction"));
  await begin();
  const out = await cli("free", "2027-01-22", "2027-01-22");
  expect(out.stdout).toContain("10:00 asked for by tomas-2027-01 l1 (Tomas: offered, invite not answered)");
});

test("free: an offered lesson in a busy time still says it is busy", async () => {
  booked("tomas-2027-01", "2026-12-30", { status: "offered" });
  fake.others.push(LAAX);
  await begin();
  const out = await cli("free", "2026-12-30", "2026-12-30");
  expect(out.stdout).toBe(`Wed 30 Dec: 10:00 asked for by tomas-2027-01 l1 (Tomas: offered); ${off}, 12:00 ${off}, 15:00 ${off}`);
});

test("connector off: free makes no calendar read and the page gets no busy times", async () => {
  writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")).replace("connector: gws", "connector: off"));
  fake.others.push(LAAX);
  await begin({ idle: false });
  expect((await cli("free", "2026-12-30", "2026-12-30")).stdout).toBe("Wed 30 Dec: 10:00 free, 12:00 free, 15:00 free");
  expect((await list()).calendarBusy).toEqual([]);
  expect(ops("events")).toBe(0);
});

test("settings.md missing prices: the page is blocked, gets no busy times, and no calendar is read", async () => {
  writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")).replace(/prices:\n( {2}.*\n)+/, ""));
  booked("tomas-2027-01", "2026-12-30");
  fake.others.push(LAAX);
  await begin({ idle: false });
  const out = (await call("bookings_list")) as BusyList & { blocked: string | null; rows: unknown[] };
  expect(out.blocked).toContain("prices");
  expect(out.rows).toEqual([]);
  expect(out.calendarBusy).toEqual([]);
  await sleep(200);
  expect(ops("events")).toBe(0);
});

test("the page never waits for Google: one background read, then a signal, and no loop", async () => {
  fake.others.push(LAAX);
  await begin();
  const release = fake.hold("events");
  const before = signals().length;
  expect((await list()).calendarBusy).toEqual([]);
  expect((await list()).calendarBusy).toEqual([]);
  expect(ops("events")).toBe(1);
  release();
  await until(() => signals().length > before);
  expect((await list()).calendarBusy.map((d) => d.date)).toContain("2026-12-30");
  expect(ops("events")).toBe(1);
  // Stale: the old blocks show while one new read runs.
  vi.setSystemTime(new Date("2026-12-24T10:05:01Z"));
  const again = fake.hold("events");
  expect((await list()).calendarBusy).toHaveLength(5);
  expect(ops("events")).toBe(2);
  again();
});

test("a failed background read is kept for five minutes too, so it does not loop", async () => {
  await begin();
  fake.failNext("events", "before");
  const before = signals().length;
  expect((await list()).calendarBusy).toEqual([]);
  await until(() => signals().length > before);
  expect((await list()).calendarBusy).toEqual([]);
  expect(ops("events")).toBe(1);
});

// ---- The heads-up list on each lesson ----

const NO_LESSONS = "noles@x";
const headsUpSettings = (extra = "") => SETTINGS(join(root, "gws")).replace("  calendar_id: cal@x\n", `  calendar_id: cal@x\n  blocked_calendars: [${NO_LESSONS}]\n${extra}`);
const WEEKEND = { title: "Weekend", allDay: true, start: "2027-01-23", end: "2027-01-24", busy: false, myAnswer: "none" as const, ours: false };
const UNCHECKED = { kind: "unchecked", text: "Couldn't check your calendar" };
type Line = { kind: string; text: string; bookingId?: string };
type Listed = {
  rows: { id: string; slots: { date: string }[]; headsUp: Record<string, Line[]> }[];
  calendarBusy: { date: string; from: string | null; to: string | null; what: string }[];
};
const listed = async () => (await call("bookings_list")) as Listed;
const headsUpOf = (out: Listed, id: string) => out.rows.find((r) => r.id === id)!.headsUp;

/** The page's first call starts the read; this waits for it to land. */
async function listedAfterRead(): Promise<Listed> {
  const before = signals().length;
  await listed();
  await until(() => signals().length > before);
  return listed();
}

test("bookings_list: a lesson on a No lessons day gets Blocked: Weekend, and calendarBusy says Blocked: Weekend", async () => {
  writeFileSync(join(root, "settings.md"), headsUpSettings());
  fake.byCalendar.set(NO_LESSONS, [WEEKEND]);
  fake.byCalendar.set("primary", []);
  booked("tomas-2027-01", "2027-01-23");
  await begin();
  const out = await listedAfterRead();
  expect(headsUpOf(out, "tomas-2027-01").l1).toEqual([{ kind: "blocked", text: "Weekend" }]);
  // Plain day-off entries: no kind, no title.
  expect(out.calendarBusy).toContainEqual({ date: "2027-01-23", from: null, to: null, what: "Blocked: Weekend" });
  expect(out.calendarBusy.every((d) => Object.keys(d).sort().join() === "date,from,to,what")).toBe(true);
});

test("the instructor's settings: with busy_calendars and all_day_blocks empty, only No lessons is asked, and a main-calendar event shows nowhere", async () => {
  writeFileSync(join(root, "settings.md"), headsUpSettings("  busy_calendars: []\n  all_day_blocks: []\n"));
  fake.byCalendar.set(NO_LESSONS, []);
  fake.byCalendar.set("primary", [{ ...WEEKEND, title: "Dentist", busy: true }]);
  booked("tomas-2027-01", "2027-01-23");
  await begin();
  const out = await listedAfterRead();
  expect(out.calendarBusy).toEqual([]);
  expect(headsUpOf(out, "tomas-2027-01")).toEqual({});
  expect((await cli("free", "2027-01-23", "2027-01-23")).stdout).toBe("Sat 23 Jan: 10:00 lesson tomas-2027-01 l1 (Tomas), 12:00 free, 15:00 free");
  const asked = fake.calls.filter((c) => c.op === "events").map((c) => c.id);
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((id) => id === NO_LESSONS)).toBe(true);
});

test("booking_patch: moving a lesson onto another booking's time returns the Same time line at once, with no calendar call", async () => {
  writeFileSync(join(root, "settings.md"), headsUpSettings());
  booked("tomas-2027-01", "2027-01-24");
  booked("cara-2027-01", "2027-01-23", { client: "Cara Lou" });
  await begin();
  const out = await listedAfterRead();
  const slots = out.rows.find((r) => r.id === "tomas-2027-01")!.slots;
  const reads = ops("events");
  const move = async (date: string) => (await call("booking_patch", { id: "tomas-2027-01", patch: { slots: slots.map((l) => ({ ...l, date })) } })) as Listed["rows"][number];
  const saved = await move("2027-01-23");
  expect(saved.headsUp.l1).toEqual([expect.objectContaining({ kind: "same-time", bookingId: "cara-2027-01" })]);
  expect(ops("events")).toBe(reads);
  // Even when the read is old: the save uses what is there and leaves the refresh to the page.
  vi.setSystemTime(new Date("2026-12-24T10:05:01Z"));
  expect((await move("2027-01-24")).headsUp).toEqual({});
  await sleep(100);
  expect(ops("events")).toBe(reads);
});

test("sync off: headsUp holds bookings lines only and nothing asks Google", async () => {
  writeFileSync(join(root, "settings.md"), headsUpSettings().replace("connector: gws", "connector: off"));
  fake.byCalendar.set(NO_LESSONS, [WEEKEND]);
  booked("tomas-2027-01", "2027-01-23");
  booked("cara-2027-01", "2027-01-23", { client: "Cara Lou" });
  await begin({ idle: false });
  const out = await listed();
  expect(headsUpOf(out, "tomas-2027-01").l1).toEqual([expect.objectContaining({ kind: "same-time", bookingId: "cara-2027-01" })]);
  expect(out.calendarBusy).toEqual([]);
  expect(ops("events")).toBe(0);
});

test("a failed read: the lesson still lists the other booking and adds Couldn't check your calendar", async () => {
  writeFileSync(join(root, "settings.md"), headsUpSettings());
  booked("tomas-2027-01", "2027-01-23");
  booked("cara-2027-01", "2027-01-23", { client: "Cara Lou" });
  await begin();
  const other = expect.objectContaining({ kind: "same-time", bookingId: "cara-2027-01" });
  fake.failNext("events", "before");
  const release = fake.hold("events");
  const before = signals().length;
  // Not finished yet.
  expect(headsUpOf(await listed(), "tomas-2027-01").l1).toEqual([other, UNCHECKED]);
  release();
  await until(() => signals().length > before);
  // Failed.
  expect(headsUpOf(await listed(), "tomas-2027-01").l1).toEqual([other, UNCHECKED]);
});

test("booking_patch: a move that changes the days asked for still gets Blocked from a cached read that covers it", async () => {
  writeFileSync(join(root, "settings.md"), headsUpSettings());
  fake.byCalendar.set(NO_LESSONS, [{ ...WEEKEND, start: "2027-05-15", end: "2027-05-16" }]);
  fake.byCalendar.set("primary", []);
  // In June, so the first read runs to the end of June; moved to May, the days asked for end with May.
  booked("tomas-2027-01", "2027-06-12");
  await begin();
  const out = await listedAfterRead();
  const slots = out.rows.find((r) => r.id === "tomas-2027-01")!.slots;
  const reads = ops("events");
  const saved = (await call("booking_patch", { id: "tomas-2027-01", patch: { slots: slots.map((l) => ({ ...l, date: "2027-05-15" })) } })) as Listed["rows"][number];
  expect(saved.headsUp.l1).toEqual([{ kind: "blocked", text: "Weekend" }]);
  expect(ops("events")).toBe(reads);
});

test("booking_patch: a days-off.md that can't be read never fails a save", async () => {
  booked("tomas-2027-01", "2027-01-23");
  await begin();
  const slots = (await listed()).rows.find((r) => r.id === "tomas-2027-01")!.slots;
  // A folder in its place: the read fails with something other than "missing".
  rmSync(join(root, "days-off.md"), { force: true });
  mkdirSync(join(root, "days-off.md"));
  const saved = (await call("booking_patch", { id: "tomas-2027-01", patch: { slots: slots.map((l) => ({ ...l, date: "2027-01-24" })) } })) as Listed["rows"][number];
  expect(saved.slots[0].date).toBe("2027-01-24");
  expect(file("tomas-2027-01")).toContain("2027-01-24");
});

type Saved = Listed["rows"][number] & Parameters<typeof partHash>[0];

/** Tomas on 23 Jan, with the plugin running; `move` saves his lesson onto 24 Jan, the day of Cara's. */
async function beforeMove() {
  booked("tomas-2027-01", "2027-01-23");
  booked("cara-2027-01", "2027-01-24", { client: "Cara Lou" });
  await begin();
  const slots = (await listed()).rows.find((r) => r.id === "tomas-2027-01")!.slots;
  const move = async () => (await call("booking_patch", { id: "tomas-2027-01", patch: { slots: slots.map((l) => ({ ...l, date: "2027-01-24" })) } })) as Saved;
  return { slots, move };
}

test("booking_patch returns the booking it wrote, so Undo is refused after another change to it", async () => {
  const { slots, move } = await beforeMove();
  // Another writer (a command, the calendar sync) changes the same booking before the list is read.
  store.beforeList = () => {
    const path = join(root, "bookings", "tomas-2027-01.md");
    writeFileSync(path, readFileSync(path, "utf8").replace('"start":"10:00"', '"start":"15:00"'));
  };
  const saved = await move();
  expect(file("tomas-2027-01")).toContain("15:00");
  expect(saved.slots.map((l) => (l as { start?: string }).start)).toEqual(["10:00"]);
  expect(saved.headsUp.l1).toEqual([expect.objectContaining({ kind: "same-time", bookingId: "cara-2027-01" })]);
  await expect(call("booking_patch", { id: "tomas-2027-01", patch: { slots }, baseHash: partHash(saved) })).rejects.toThrow("changed");
  expect(file("tomas-2027-01")).toContain("15:00");
});

test("booking_patch: the returned booking still warns when its draft names another client", async () => {
  booked("tomas-2027-01", "2027-01-23");
  booked("cara-2027-01", "2027-01-24", { client: "Cara Lou" });
  await begin();
  const saved = (await call("booking_patch", { id: "tomas-2027-01", patch: { draft: "Hi Cara Lou, see you there" } })) as { otherClientWarning: string | null };
  expect(saved.otherClientWarning).toContain("Cara");
});

test("booking_patch: a list of bookings that can't be read after the write still returns the saved booking", async () => {
  const { move } = await beforeMove();
  store.beforeList = () => {
    throw new Error("disk gone");
  };
  const saved = await move();
  expect(saved.slots[0].date).toBe("2027-01-24");
  expect(saved.headsUp).toEqual({});
  expect(file("tomas-2027-01")).toContain("2027-01-24");
});

test("booking_patch: a settings.md that can't be read refuses the save (no prices) and leaves the file alone", async () => {
  const { move } = await beforeMove();
  const before = file("tomas-2027-01");
  rmSync(join(root, "settings.md"));
  mkdirSync(join(root, "settings.md"));
  await expect(move()).rejects.toThrow(/^Fix settings\.md: settings\.md can't be read/);
  expect(file("tomas-2027-01")).toBe(before);
});

// ---- The Agent's commands hear about clashes ----

const BLOCKED_MESSAGE = "Days off live in your Google calendar now. Add the day there.";

/** Settings with a No lessons calendar, which holds `events`; nothing else is on the main one. */
function noLessons(events = [WEEKEND]) {
  writeFileSync(join(root, "settings.md"), headsUpSettings());
  fake.byCalendar.set(NO_LESSONS, events);
  fake.byCalendar.set("primary", []);
}

test("free: a No lessons weekend reads off (Blocked: Weekend)", async () => {
  noLessons();
  await begin();
  const out = await cli("free", "2027-01-23", "2027-01-23");
  expect(out.exitCode).toBe(0);
  const blocked = "off (Blocked: Weekend)";
  expect(out.stdout).toBe(`Sat 23 Jan: 10:00 ${blocked}, 12:00 ${blocked}, 15:00 ${blocked}`);
});

test("off add and off remove refuse while a No lessons calendar is set, and the file is not touched", async () => {
  noLessons();
  const path = join(root, "days-off.md");
  writeFileSync(path, "# Days off\n\n- 2027-01-15: doctor\n");
  await begin();
  const before = readFileSync(path);
  for (const argv of [["off", "add", "2027-01-20", "dentist"], ["off", "remove", "2027-01-15"]]) {
    const out = await cli(...argv);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toBe(BLOCKED_MESSAGE);
    expect(readFileSync(path).equals(before)).toBe(true);
  }
  const listedOff = await cli("off", "list");
  expect(listedOff.exitCode).toBe(0);
  expect(listedOff.stdout).toBe("- 2027-01-15: doctor");
});

test("off add still works when blocked_calendars is empty", async () => {
  await begin();
  const out = await cli("off", "add", "2027-01-20", "dentist");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe("Added - 2027-01-20: dentist");
  expect(readFileSync(join(root, "days-off.md"), "utf8")).toContain("2027-01-20: dentist");
});

test("off add still works with a No lessons calendar set while the sync is off", async () => {
  writeFileSync(join(root, "settings.md"), headsUpSettings().replace("connector: gws", "connector: off"));
  await begin({ idle: false });
  const out = await cli("off", "add", "2027-01-20", "dentist");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe("Added - 2027-01-20: dentist");
});

test("off add still works with a No lessons calendar set while settings.md has a problem", async () => {
  writeFileSync(join(root, "settings.md"), headsUpSettings().replace("  calendar_id: cal@x\n", ""));
  await begin({ idle: false });
  const out = await cli("off", "add", "2027-01-20", "dentist");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe("Added - 2027-01-20: dentist");
});

/** Tomas on 24 Jan and Cara the day before, so a lesson added for Cara on the 24th clashes. */
function twoBookings() {
  booked("tomas-2027-01", "2027-01-24");
  booked("cara-2027-01", "2027-01-23", { client: "Cara Lou" });
}
const SAME_TIME = "Same time: Tomas, 10:00 (1 lesson, booked)";

test("lesson add on another booking's time prints the Same time line", async () => {
  twoBookings();
  await begin();
  const out = await cli("lesson", "add", "cara-2027-01", "2027-01-24@10:00");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe(`Updated cara-2027-01\nHeads-up l2: ${SAME_TIME}`);
});

test("lesson add on a No lessons day prints Heads-up ...: Blocked: Weekend", async () => {
  noLessons();
  booked("tomas-2027-01", "2027-01-24");
  await begin();
  expect(ops("events")).toBe(0);
  const out = await cli("lesson", "add", "tomas-2027-01", "2027-01-23@10:00");
  expect(out.stdout).toBe("Updated tomas-2027-01\nHeads-up l2: Blocked: Weekend");
  // One read for the page and the commands: nothing new is asked within five minutes.
  const reads = ops("events");
  expect(reads).toBeGreaterThan(0);
  expect((await cli("lesson", "set", "tomas-2027-01", "l2", "start=12:00")).stdout).toBe("Updated tomas-2027-01\nHeads-up l2: Blocked: Weekend");
  await listed();
  expect(ops("events")).toBe(reads);
});

test("lesson add prints every line, the failed calendar check too", async () => {
  noLessons();
  twoBookings();
  await begin();
  fake.failNext("events", "before");
  const out = await cli("lesson", "add", "cara-2027-01", "2027-01-24@10:00");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe(`Updated cara-2027-01\nHeads-up l2: ${SAME_TIME}\nHeads-up l2: Couldn't check your calendar`);
});

test("lesson add with no date asks Google for nothing", async () => {
  noLessons();
  booked("tomas-2027-01", "2027-01-24");
  await begin();
  const out = await cli("lesson", "add", "tomas-2027-01", "none@none");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe("Updated tomas-2027-01");
  expect(ops("events")).toBe(0);
});

test("lesson set date= prints the lesson's heads-up; lesson set status= prints none", async () => {
  twoBookings();
  await begin();
  const moved = await cli("lesson", "set", "cara-2027-01", "l1", "date=2027-01-24");
  expect(moved.stdout).toBe(`Updated cara-2027-01\nHeads-up l1: ${SAME_TIME}`);
  const status = await cli("lesson", "set", "cara-2027-01", "l1", "status=offered");
  expect(status.stdout).toBe("Updated cara-2027-01");
});

test("lesson add --json keeps stdout the booking and puts heads-up lines on stderr", async () => {
  twoBookings();
  await begin();
  const out = await cli("lesson", "add", "cara-2027-01", "2027-01-24@10:00", "--json");
  expect(out.exitCode).toBe(0);
  expect((JSON.parse(out.stdout!) as { id: string }).id).toBe("cara-2027-01");
  expect(out.stderr).toBe(`Heads-up l2: ${SAME_TIME}`);
});

test("lesson add: a days-off.md that can't be read never fails the command, since the lesson is saved", async () => {
  booked("tomas-2027-01", "2027-01-24");
  await begin();
  rmSync(join(root, "days-off.md"), { force: true });
  mkdirSync(join(root, "days-off.md"));
  const out = await cli("lesson", "add", "tomas-2027-01", "2027-01-23@10:00");
  expect(out.exitCode).toBe(0);
  expect(out.stdout).toBe("Updated tomas-2027-01\nHeads-up l2: Couldn't work out the heads-up");
});
