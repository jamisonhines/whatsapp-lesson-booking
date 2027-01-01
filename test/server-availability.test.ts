// Busy and free from the page, wired into the server: what is written where, and what the page then gets.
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

const OFF = "noles@x";
const withOff = (cal = OFF) => writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")).replace("  calendar_id: cal@x\n", `  calendar_id: cal@x\n  days_off_calendars: [${cal}]\n  busy_calendars: []\n  all_day_blocks: []\n`));
const set = (from: string, open: boolean, start: string | null = null, to = from, what?: string) => call("availability_set", { from, to, start, open, ...(what === undefined ? {} : { what }) });
const held = (cal = OFF) => fake.byCalendar.get(cal)!.map((e) => `${e.title} ${e.start} ${e.end}`);
const daysOff = () => readFileSync(join(root, "days-off.md"), "utf8").split("\n").filter((l) => l.startsWith("- "));
const trip = (o: object = {}) => ({ id: "t1", title: "Trip", allDay: true, start: "2027-01-19", end: "2027-01-23", busy: false, myAnswer: "none" as const, ours: false, ...o });
type Listed = { calendarBusy: { date: string; title: string }[] };

test("a day closes as one event, days in a row too, and the page has it in its next read", async () => {
  withOff();
  fake.byCalendar.set(OFF, []);
  await begin();
  await set("2027-01-19", false, null, "2027-01-21");
  expect(held()).toEqual(["Busy 2027-01-19 2027-01-22"]);
  expect(((await call("bookings_list")) as Listed).calendarBusy.map((b) => b.date)).toEqual(["2027-01-19", "2027-01-20", "2027-01-21"]);
});

test("a day with a lesson: its free times only, and the lesson's event is not touched", async () => {
  withOff();
  fake.byCalendar.set(OFF, []);
  booked("tomas-2027-01", "2027-01-20");
  await begin();
  const before = JSON.stringify([...fake.events_.values()]);
  await set("2027-01-20", false);
  expect(held()).toEqual(["Busy 2027-01-20T08:00:00Z 2027-01-20T10:00:00Z", "Busy 2027-01-20T11:00:00Z 2027-01-20T13:00:00Z"]);
  expect(JSON.stringify([...fake.events_.values()])).toBe(before);
});

test("opening a day cuts it out of a trip; an event with guests, a declined one and a lesson stay", async () => {
  withOff();
  const stay = [trip({ id: "g", title: "Guests", fixed: "guests" }), trip({ id: "d", title: "Declined", myAnswer: "declined" }), trip({ id: "o", title: "Ours", ours: true })];
  fake.byCalendar.set(OFF, [trip(), ...stay]);
  await begin();
  await set("2027-01-20", true);
  expect(held().sort()).toEqual(["Declined 2027-01-19 2027-01-23", "Guests 2027-01-19 2027-01-23", "Ours 2027-01-19 2027-01-23", "Trip 2027-01-19 2027-01-20", "Trip 2027-01-21 2027-01-23"]);
});

test("quick taps are done one after the other, each from what the last one left", async () => {
  withOff();
  fake.byCalendar.set(OFF, []);
  await begin();
  await Promise.all([set("2027-01-20", false), set("2027-01-20", true, "12:00"), set("2027-01-20", true, "10:00"), set("2027-01-20", true, "15:00")]);
  expect(held()).toEqual([]);
});

test("no days-off calendar: days-off.md, other lines left as they are, no Google write", async () => {
  writeFileSync(join(root, "days-off.md"), "# Mine\n\n- 2027-01-20: Trip\n- 2027-01-21: Trip\n- odd line\n");
  await begin();
  await set("2027-01-20", true, "12:00");
  expect(daysOff()).toEqual(["- 2027-01-20 10:00-12:00: Trip", "- 2027-01-20 15:00-17:00: Trip", "- 2027-01-21: Trip", "- odd line"]);
  await set("2027-01-20", true);
  await set("2027-01-22", false, "10:00", "2027-01-22", "Doctor");
  expect(daysOff()).toEqual(["- 2027-01-21: Trip", "- 2027-01-22 10:00-12:00: Doctor", "- odd line"]);
  expect(ops("blockAdd") + ops("blockCut")).toBe(0);
});

test("refused in plain words, with nothing written", async () => {
  withOff();
  fake.byCalendar.set(OFF, []);
  await begin();
  await expect(set("2026-12-20", false)).rejects.toThrow("over");
  await expect(set("2027-01-20", false, "11:11")).rejects.toThrow("not one of your lesson starts");
  await expect(set("2027-01-20", false, "10:00", "2027-01-21")).rejects.toThrow("one day at a time");
  await expect(set("2027-01-20", false, null, "2027-06-20")).rejects.toThrow("At most");
  expect(held()).toEqual([]);
});

test("Google refuses: the error reaches the page, which then reads what is there", async () => {
  withOff();
  fake.byCalendar.set(OFF, [trip()]);
  await begin();
  fake.failNext("blockCut", "before");
  const reads = ops("events");
  await expect(set("2027-01-20", true)).rejects.toThrow("failed");
  expect(held()).toEqual(["Trip 2027-01-19 2027-01-23"]);
  // One to work it out, one after it.
  expect(ops("events")).toBe(reads + 2);
});

test("a read of the calendar begun before a change never stands as the fresh one", async () => {
  withOff();
  fake.byCalendar.set(OFF, []);
  await begin();
  const release = fake.hold("events");
  await call("bookings_list");
  const done = set("2027-01-20", false);
  await sleep(50);
  release();
  await done;
  expect(((await call("bookings_list")) as Listed).calendarBusy.map((b) => b.date)).toEqual(["2027-01-20"]);
});
