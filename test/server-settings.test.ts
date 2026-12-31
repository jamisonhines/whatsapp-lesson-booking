// The Settings tab's three calls through the server. Google is one fake per calendar; the date is
// pinned so the lessons stay inside the sync's window.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import plugin from "../server";
import type { BookingPatch } from "../src/booking";
import { findCalendar } from "../src/calendar-move";
import type { CalendarInfo } from "../src/connector";
import type { Rules } from "../src/rules";
import { CANT_EDIT, CHANGED_BY_HAND, NOTED_TRIP_SIZE, settingsHash, type SettingsChange } from "../src/settings-edit";
import type { SaveOut, SettingsCalendars, SettingsView } from "../src/settings-view";
import { fakeConnector, type FakeConnector } from "./fake-connector";

/** Called after each booking write that went through, with the booking's id. */
const store = vi.hoisted(() => ({ afterPatch: null as null | ((id: string) => void) }));
vi.mock("../src/store", async (original) => {
  const actual = await original<typeof import("../src/store")>();
  return {
    ...actual,
    patchBooking: async (dir: string, id: string, patch: BookingPatch, opts: Parameters<typeof actual.patchBooking>[3], rules: Rules) => {
      const out = await actual.patchBooking(dir, id, patch, opts, rules);
      store.afterPatch?.(id);
      return out;
    },
  };
});

const SETTINGS = `---
# My name, as clients know me.
name: Ann
place: Zermatt
time_zone: Asia/Dubai
currency: USD
lesson_minutes: 120
starts: ["10:00", "12:00", "15:00"] # no lunch lessons
# What I charge.
prices:
  - from_lessons: 1
    by_people: [110, 140, 170, 200]
  - from_lessons: 3
    by_people: [100, 130, 160, 190]
confirm_hours: 24
one_day_per_week:
  days: [mon, fri]
  prefer: mon
auto_drafts:
  # Off for now.
  on: false
  quiet_minutes: 2
calendar:
  connector: gws
  account: /tmp/nobody
  # Where the lessons go.
  lessons_calendar: Old Lessons
  days_off_calendars: [Days Off]
---

# My own rules

- Mondays or Fridays, never both.
`;
const NOTE = "Your own rules in settings.md may still say the old thing. Ask Claude to update them.";
const CALENDARS: CalendarInfo[] = [
  { id: "me@example.com", name: "me@example.com", canWrite: true, primary: true },
  { id: "old@group", name: "Old Lessons", canWrite: true },
  { id: "new@group", name: "New Lessons", canWrite: true },
  { id: "off@group", name: "Days Off", canWrite: true },
  { id: "club@group", name: "Ski Club", canWrite: false },
];

let root: string;
let data: string;
let host: ReturnType<typeof createFakePluginHost> | null;
let calendars: CalendarInfo[];
let fakes: Map<string, FakeConnector>;

const at = (id: string): FakeConnector => {
  let fake = fakes.get(id);
  if (fake === undefined) {
    fake = fakeConnector(`${id.split("@")[0]}-`);
    fake.calendars = async () => structuredClone(calendars);
    fakes.set(id, fake);
  }
  return fake;
};
const call = (method: string, input: unknown = null) => host!.harness.behavior.callRpc(method, input);
const get = async () => (await call("settings_get")) as SettingsView;
const save = async (change: SettingsChange, answer?: { token: string; choice: string }, hash = settingsHash(settings())) =>
  (await call("settings_save", { hash, change, ...(answer ? { answer } : {}) })) as SaveOut;
const settings = () => readFileSync(join(root, "settings.md"), "utf8");
const setSettings = (text: string) => writeFileSync(join(root, "settings.md"), text);
const file = (id: string) => readFileSync(join(root, "bookings", `${id}.md`), "utf8");
const files = () => Object.fromEntries(readdirSync(join(root, "bookings")).map((n) => [n, readFileSync(join(root, "bookings", n), "utf8")]));
const list = async () => (await call("bookings_list")) as { rules: Rules; oneDay: unknown; rows: { id: string; money: { total: number } }[] };
const total = async (id: string) => (await list()).rows.find((r) => r.id === id)!.money.total;
const sync = () => host!.harness.behavior.runCli(["calendar", "sync"]);
const movePath = () => join(data, "plugins", "lessons", "data", "calendar-move.json");
const markers = (id: string) => [...at(id).events_.values()].map((e) => e.marker).sort();
const writes = (id: string) => at(id).calls.filter((c) => ["create", "update", "remove", "invite"].includes(c.op));
function asked(out: SaveOut) {
  if (out.status !== "ask") throw new Error(`Expected a question, got ${out.status}`);
  return out;
}
function done(out: SaveOut) {
  if (out.status !== "saved") throw new Error(`Expected a save, got ${out.status}`);
  return out;
}

type L = { date?: string; start?: string; status?: string; guests?: string[]; price?: number };
function booked(client: string, lessons: L[], extra = "draft: null") {
  const id = `${client.toLowerCase()}-2027-01`;
  const slots = lessons.map((l, i) => ({ id: `l${i + 1}`, date: "2027-01-22", start: "10:00", status: "booked", sport: "ski", guests: ["g1"], ...l }));
  const text = `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null},{"id":"g2","name":"Guest 2","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\n${extra}\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`;
  writeFileSync(join(root, "bookings", `${id}.md`), text);
  return id;
}

/** Starts the plugin on the test's data folder; the start's sync run is waited for. */
async function begin() {
  host = createFakePluginHost({ pluginId: "lessons", dataDir: data, settings: { lessonsPath: root } } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(host.bb, { connector: (c) => at(findCalendar(calendars, c.calendarId ?? "")?.id ?? "nowhere@group") });
  await sync();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00Z") });
  root = mkdtempSync(join(tmpdir(), "lessons-settings-"));
  data = mkdtempSync(join(tmpdir(), "lessons-settings-data-"));
  mkdirSync(join(root, "bookings"));
  setSettings(SETTINGS);
  calendars = structuredClone(CALENDARS);
  fakes = new Map();
  host = null;
  store.afterPatch = null;
});
afterEach(async () => {
  chmodSync(root, 0o755);
  await host?.harness.lifecycle.dispose();
  vi.useRealTimers();
});

const TIERS = [{ fromLessons: 1, byPeople: [120, 150, 180, 210] }, { fromLessons: 3, byPeople: [100, 130, 160, 190] }];
const PRICES: SettingsChange = { kind: "prices", tiers: TIERS };

describe("reading", () => {
  test("settings_get gives the file's values and its hash", async () => {
    await begin();
    expect(await get()).toEqual({
      hash: settingsHash(SETTINGS),
      currency: "USD", lessonMinutes: 120, starts: ["10:00", "12:00", "15:00"],
      tiers: [{ fromLessons: 1, byPeople: [110, 140, 170, 200] }, { fromLessons: 3, byPeople: [100, 130, 160, 190] }],
      name: "Ann", place: "Zermatt", timeZone: "Asia/Dubai", confirmHours: 24,
      oneDay: { days: ["mon", "fri"], prefer: "mon" },
      auto: { present: true, on: false, quietMinutes: 2 },
      calendar: { on: true, why: null, bookings: "Old Lessons", daysOff: ["Days Off"] },
      left: null,
    });
  });

  test("while the rules have a problem, it throws that problem", async () => {
    await begin();
    setSettings(SETTINGS.replace("currency: USD\n", ""));
    await expect(get()).rejects.toThrow("Fix settings.md: currency is missing: add your currency");
  });

  test("notes of a move that can't be read: nothing left is shown, and the log says so", async () => {
    await begin();
    writeFileSync(movePath(), "{ broken");
    expect((await get()).left).toBeNull();
    expect(JSON.stringify(host!.harness.inspection.logEntries)).toContain("calendar-move.json can't be read.");
  });

  test("settings_calendars lists them and says which the file names", async () => {
    await begin();
    expect((await call("settings_calendars")) as SettingsCalendars).toEqual({ calendars: CALENDARS, error: null, chosen: { bookings: "old@group", daysOff: ["off@group"] } });
  });

  test("settings_calendars says why when Google fails or the sync is off", async () => {
    await begin();
    at("old@group").calendars = async () => { throw new Error("Google could not be reached."); };
    expect(await call("settings_calendars")).toMatchObject({ calendars: null, error: "Google could not be reached." });
    setSettings(SETTINGS.replace("connector: gws", "connector: off"));
    expect(await call("settings_calendars")).toMatchObject({ calendars: null, error: "Calendar sync is off (settings.md)" });
  });
});

describe("saving", () => {
  test.each<[string, SettingsChange, string, string, string | null]>([
    ["prices", PRICES, "[110, 140, 170, 200]", "[120, 150, 180, 210]", null],
    ["starts", { kind: "starts", starts: ["09:00", "12:00", "15:00"] }, '["10:00", "12:00", "15:00"]', '["09:00", "12:00", "15:00"]', null],
    ["days off", { kind: "days_off_calendars", values: ["off@group", "club@group"] }, "[Days Off]", "[Days Off, Ski Club]", NOTE],
    ["my week", { kind: "one_day", rule: { days: ["tue", "fri"], prefer: "fri" } }, "days: [mon, fri]\n  prefer: mon", "days: [tue, fri]\n  prefer: fri", NOTE],
    ["drafts", { kind: "drafts", on: true, quietMinutes: 2, confirmHours: 24 }, "on: false", "on: true", null],
  ])("%s lands in the file and nothing else changes", async (_, change, from, to, note) => {
    await begin();
    const out = done(await save(change));
    expect(settings()).toBe(SETTINGS.replace(from, to));
    expect(out.note).toBe(note);
    expect(out.view).toEqual(await get());
    expect(out.view.hash).toBe(settingsHash(settings()));
  });

  test("bookings_list shows the saved prices and week", async () => {
    await begin();
    await save(PRICES);
    await save({ kind: "one_day", rule: null });
    const now = await list();
    expect(now.rules.tiers).toEqual(TIERS);
    expect(now.oneDay).toBeNull();
  });

  test("a value settings.md would refuse is refused in its words, and nothing is written", async () => {
    await begin();
    await expect(save({ kind: "starts", starts: ["10:00", "11:00"] })).rejects.toThrow("starts 10:00 and 11:00 overlap");
    await expect(save({ kind: "drafts", on: true, quietMinutes: 99, confirmHours: 24 })).rejects.toThrow("quiet_minutes must be");
    expect(settings()).toBe(SETTINGS);
  });

  test("the same value again writes nothing and asks nothing", async () => {
    await begin();
    expect(done(await save({ kind: "one_day", rule: { days: ["mon", "fri"], prefer: "mon" } })).note).toBeNull();
    expect(settings()).toBe(SETTINGS);
  });

  test("an old hash is refused and the hand edit stays", async () => {
    await begin();
    const { hash } = await get();
    const edited = SETTINGS.replace("name: Ann", "name: Anna");
    setSettings(edited);
    await expect(save(PRICES, undefined, hash)).rejects.toThrow(CHANGED_BY_HAND);
    expect(settings()).toBe(edited);
  });

  test("two saves at once with one hash: one lands", async () => {
    await begin();
    const { hash } = await get();
    const outs = await Promise.allSettled([save(PRICES, undefined, hash), save({ kind: "drafts", on: true, quietMinutes: 5, confirmHours: 24 }, undefined, hash)]);
    expect(outs.map((o) => o.status)).toEqual(["fulfilled", "rejected"]);
    expect(String((outs[1] as PromiseRejectedResult).reason)).toContain(CHANGED_BY_HAND);
    expect(settings()).toBe(SETTINGS.replace("[110, 140, 170, 200]", "[120, 150, 180, 210]"));
  });

  test("a start a coming lesson uses can't go; a cancelled or past one doesn't hold it", async () => {
    booked("Ben", [{ status: "cancelled" }, { date: "2026-12-01", status: "done" }]);
    const change: SettingsChange = { kind: "starts", starts: ["12:00", "15:00"] };
    booked("Anna", [{}]);
    await begin();
    await expect(save(change)).rejects.toThrow("Anna has a lesson at 10:00. Move it first, then take that time away.");
    expect(settings()).toBe(SETTINGS);
    booked("Anna", [{ start: "12:00" }]);
    done(await save(change));
  });

  test("no command writes the settings", async () => {
    await begin();
    const out = await host!.harness.behavior.runCli(["settings"]);
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toMatch(/usage|bb lessons/i);
    expect(out.stdout).not.toMatch(/settings_save|bb lessons settings/);
  });
});

describe("prices with lessons already agreed", () => {
  const ANNA = "anna-2027-01";
  const BEN = "ben-2027-01";
  const both = () => {
    booked("Anna", [{ guests: ["g1", "g2"] }, { date: "2027-01-23" }], 'draft: "Two lessons, $250."');
    booked("Ben", [{ date: "2027-01-24" }, { date: "2027-01-25", status: "requested" }]);
  };
  const IMPACT = { rows: [{ id: ANNA, client: "Anna", lessons: 2, from: 250, to: 270 }, { id: BEN, client: "Ben", lessons: 1, from: 110, to: 120 }], lessons: 3, requests: 1 };

  test("it asks first and writes nothing", async () => {
    both();
    await begin();
    const before = files();
    expect(asked(await save(PRICES)).ask).toEqual({ about: "prices", impact: IMPACT });
    expect([settings(), files()]).toEqual([SETTINGS, before]);
  });

  test("keep: the lessons hold their price, the totals stay, requests follow the new list", async () => {
    both();
    await begin();
    const { token } = asked(await save(PRICES));
    const out = done(await save(PRICES, { token, choice: "keep" }));
    expect(file(ANNA)).toMatch(/"price":140/);
    expect(file(ANNA)).toMatch(/"price":110/);
    expect(file(BEN).match(/"price"/g)).toHaveLength(1);
    // Pinning a price is not a change to the booking: the list keeps its order.
    for (const id of [ANNA, BEN]) expect(file(id)).toContain('updated: "2026-12-18T08:00:00Z"');
    expect(settings()).toContain("[120, 150, 180, 210]");
    expect([await total(ANNA), await total(BEN)]).toEqual([250, 230]);
    expect(out.drafts).toEqual([{ id: ANNA, client: "Anna" }]);
  });

  test("change: only settings.md is written", async () => {
    both();
    await begin();
    const before = files();
    const { token } = asked(await save(PRICES));
    const out = done(await save(PRICES, { token, choice: "change" }));
    expect(files()).toEqual(before);
    expect(await total(ANNA)).toBe(270);
    expect(out.drafts).toEqual([{ id: ANNA, client: "Anna" }]);
  });

  test("only requests change: it saves without asking", async () => {
    booked("Ben", [{ status: "requested" }]);
    await begin();
    done(await save(PRICES));
    expect(file(BEN)).not.toContain('"price"');
  });

  test("a wrong token, a choice for calendars, or a booking added since: it asks again", async () => {
    both();
    await begin();
    const { token } = asked(await save(PRICES));
    asked(await save(PRICES, { token: "x", choice: "keep" }));
    asked(await save(PRICES, { token, choice: "move" }));
    booked("Tomas", [{}]);
    const again = asked(await save(PRICES, { token, choice: "keep" }));
    expect(again.token).not.toBe(token);
    expect(again.ask).toMatchObject({ impact: { lessons: 4 } });
    expect(settings()).toBe(SETTINGS);
  });

  test("the token is for that change only", async () => {
    booked("Anna", [{}]);
    await begin();
    const { token } = asked(await save(PRICES));
    // The same amounts for Anna, another list.
    asked(await save({ kind: "prices", tiers: [{ fromLessons: 1, byPeople: [120, 999, 999, 999] }, TIERS[1]] }, { token, choice: "change" }));
    expect(settings()).toBe(SETTINGS);
  });

  const UNREADABLE = "---\nformat: 2\nclient: \"Ben\nslots: [\n---\n";
  const whyNot = (who: string) => `${who}'s booking has a problem in its file, so its price can't be checked. Fix that first. Nothing was saved.`;
  test.each<[string, string, () => void]>([
    ["front matter that can't be read", "ben-2027-01.md", () => writeFileSync(join(root, "bookings", "ben-2027-01.md"), UNREADABLE)],
    ["a bad status on its only lesson", "Ben", () => void booked("Ben", [{ status: "maybe" }])],
    ["a lesson left out by the reader", "Ben", () => {
      booked("Ben", [{}]);
      writeFileSync(join(root, "bookings", "ben-2027-01.md"), file("ben-2027-01").replace('"id":"l1",', ""));
    }],
    ["no slots line", "Ben", () => {
      booked("Ben", [{}]);
      writeFileSync(join(root, "bookings", "ben-2027-01.md"), file("ben-2027-01").replace(/^slots: .*\n/m, ""));
    }],
  ])("%s: no price is saved, asked about or kept, with or without other bookings", async (_, who, bad) => {
    booked("Anna", [{}]);
    await begin();
    const { token } = asked(await save(PRICES));
    bad();
    const before = files();
    for (const answer of [undefined, { token, choice: "keep" }, { token, choice: "change" }]) await expect(save(PRICES, answer)).rejects.toThrow(whyNot(who));
    expect([settings(), files()]).toEqual([SETTINGS, before]);
    rmSync(join(root, "bookings", "anna-2027-01.md"));
    await expect(save(PRICES)).rejects.toThrow(whyNot(who));
    expect(settings()).toBe(SETTINGS);
  });

  test("a problem in a booking whose lessons are all cancelled stops nothing", async () => {
    booked("Ben", [{ status: "cancelled", guests: ["g1", "g9"] }]);
    await begin();
    done(await save(PRICES));
  });

  test("a booking in the old format stops Keep before any write", async () => {
    booked("Anna", [{}]);
    writeFileSync(join(root, "bookings", "tomas-2027-01.md"), "---\nclient: Tomas\nstatus: confirmed\nsport: ski\npeople: 1\nlessons: 1\nslots:\n  - {date: 2027-01-22, start: \"10:00\"}\n---\n\n## Notes\n");
    await begin();
    const before = files();
    const { token, ask } = asked(await save(PRICES));
    expect(ask).toMatchObject({ impact: { rows: [{ client: "Anna" }, { client: "Tomas" }] } });
    await expect(save(PRICES, { token, choice: "keep" })).rejects.toThrow("Tomas's booking can't be changed: This booking is in the old format. Run bb lessons migrate first. Nothing was saved.");
    expect([settings(), files()]).toEqual([SETTINGS, before]);
  });

  test("settings.md changed by hand while the bookings are written: the prices are taken back", async () => {
    both();
    await begin();
    const { token } = asked(await save(PRICES));
    const edited = SETTINGS.replace("name: Ann", "name: Anna");
    store.afterPatch = () => setSettings(edited);
    await expect(save(PRICES, { token, choice: "keep" })).rejects.toThrow(CHANGED_BY_HAND);
    expect(settings()).toBe(edited);
    for (const id of [ANNA, BEN]) expect(file(id)).toContain('updated: "2026-12-18T08:00:00Z"');
    expect(file(ANNA) + file(BEN)).not.toContain('"price"');
  });

  test("settings.md can't be written: the prices are taken back and the reason is given", async () => {
    both();
    await begin();
    const { token } = asked(await save(PRICES));
    // The folder of settings.md, not the one of the bookings.
    store.afterPatch = () => chmodSync(root, 0o555);
    await expect(save(PRICES, { token, choice: "keep" })).rejects.toThrow(/EACCES/);
    expect(settings()).toBe(SETTINGS);
    expect(file(ANNA) + file(BEN)).not.toContain('"price"');
  });

  test("a price that can't be taken back is named", async () => {
    both();
    await begin();
    const { token } = asked(await save(PRICES));
    store.afterPatch = (id) => {
      if (id !== BEN) return;
      store.afterPatch = null;
      setSettings(`${SETTINGS}\n`);
      writeFileSync(join(root, "bookings", `${ANNA}.md`), file(ANNA).replace('"sport":"ski"', '"sport":"sled"'));
    };
    await expect(save(PRICES, { token, choice: "keep" })).rejects.toThrow(`${CHANGED_BY_HAND} These bookings kept a fixed price: Anna.`);
    expect(file(BEN)).not.toContain('"price"');
  });

  test("a cancelled lesson counts too: with fewer people its file would have a problem, and lock the booking", async () => {
    booked("Anna", [{}, { date: "2027-01-23", status: "cancelled", guests: ["g1", "g2"] }]);
    await begin();
    await expect(save({ kind: "prices", tiers: [{ fromLessons: 1, byPeople: [110] }, { fromLessons: 3, byPeople: [100] }] })).rejects.toThrow("Anna has a lesson with more people than the new prices cover. Change that lesson first.");
    expect(settings()).toBe(SETTINGS);
  });

  test("fewer people than a lesson has is refused, naming the booking", async () => {
    booked("Anna", [{ guests: ["g1", "g2"] }]);
    await begin();
    await expect(save({ kind: "prices", tiers: [{ fromLessons: 1, byPeople: [110] }] })).rejects.toThrow("Anna has a lesson with more people than the new prices cover. Change that lesson first.");
    expect(settings()).toBe(SETTINGS);
  });
});

describe("the currency", () => {
  const SAME = [{ fromLessons: 1, byPeople: [110, 140, 170, 200] }, { fromLessons: 3, byPeople: [100, 130, 160, 190] }];
  const EUR: SettingsChange = { kind: "prices", tiers: SAME, currency: "EUR" };
  const BOTH: SettingsChange = { kind: "prices", tiers: TIERS, currency: "EUR" };
  const IN_EUR = SETTINGS.replace("currency: USD", "currency: EUR");

  test("no agreed price: saved at once", async () => {
    booked("Ben", [{ status: "requested" }]);
    await begin();
    expect(done(await save(EUR)).view.currency).toBe("EUR");
    expect(settings()).toBe(IN_EUR);
  });

  test("agreed prices: it asks, then only the currency line changes and the drafts are listed", async () => {
    booked("Anna", [{ price: 400 }], 'draft: "One lesson, $400."');
    booked("Ben", [{ status: "requested" }]);
    await begin();
    const before = files();
    const { token, ask } = asked(await save(EUR));
    expect(ask).toEqual({ about: "currency", from: "USD", to: "EUR", rows: [{ id: "anna-2027-01", client: "Anna", now: 400, next: 400 }], lessons: 0, requests: 0 });
    // There is nothing to keep: that answer is another question's.
    asked(await save(EUR, { token, choice: "keep" }));
    expect([settings(), files()]).toEqual([SETTINGS, before]);
    const out = done(await save(EUR, { token, choice: "change" }));
    expect([settings(), files()]).toEqual([IN_EUR, before]);
    expect(out.drafts).toEqual([{ id: "anna-2027-01", client: "Anna" }]);
  });

  test("with new prices: one question, one write, and Keep holds the number", async () => {
    booked("Anna", [{}]);
    booked("Ben", [{ price: 90 }, { date: "2027-01-23", status: "requested" }]);
    const rows = [{ id: "anna-2027-01", client: "Anna", now: 110, next: 120 }, { id: "ben-2027-01", client: "Ben", now: 90, next: 90 }];
    const written = IN_EUR.replace("[110, 140, 170, 200]", "[120, 150, 180, 210]");
    for (const [choice, anna] of [["keep", 110], ["change", 120]] as const) {
      setSettings(SETTINGS);
      if (host === null) await begin();
      const { token, ask } = asked(await save(BOTH));
      expect(ask).toEqual({ about: "currency", from: "USD", to: "EUR", rows, lessons: 1, requests: 1 });
      done(await save(BOTH, { token, choice }));
      expect(settings()).toBe(written);
      expect(await total("anna-2027-01")).toBe(anna);
      booked("Anna", [{}]);
    }
  });

  test("a booking that can't be read stops it, as it stops new prices", async () => {
    await begin();
    writeFileSync(join(root, "bookings", "ben-2027-01.md"), "---\nformat: 2\nclient: \"Ben\nslots: [\n---\n");
    await expect(save(EUR)).rejects.toThrow("ben-2027-01.md's booking has a problem in its file");
    expect(settings()).toBe(SETTINGS);
  });

  test("his own rules may still name the old currency or trip size: said after either, not after a price alone", async () => {
    await begin();
    expect(done(await save(EUR)).note).toBe(NOTE);
    expect(done(await save({ kind: "prices", tiers: [SAME[0], { ...SAME[1], fromLessons: 4 }] })).note).toBe(NOTE);
    expect(done(await save({ kind: "prices", tiers: [SAME[0]] })).note).toBe(NOTE);
    expect(done(await save({ kind: "prices", tiers: [TIERS[0]] })).note).toBeNull();
  });

  test("not three capital letters: the file's own line", async () => {
    await begin();
    await expect(save({ ...EUR, currency: "euro" })).rejects.toThrow("currency must be 3 capital letters, like USD.");
  });

  test("a trip size with its own note can't move, and it says so in plain words", async () => {
    const noted = SETTINGS.replace("  - from_lessons: 3\n", "  # the long trips\n  - from_lessons: 3\n");
    setSettings(noted);
    await begin();
    await expect(save({ kind: "prices", tiers: [SAME[0], { ...SAME[1], fromLessons: 4 }] })).rejects.toThrow(NOTED_TRIP_SIZE);
    expect(settings()).toBe(noted);
    done(await save({ kind: "prices", tiers: TIERS }));
  });
});

describe("the lesson length", () => {
  const STARTS = ["10:00", "12:00", "15:00"];
  const HOUR: SettingsChange = { kind: "starts", starts: STARTS, lessonMinutes: 60 };
  const IN_HOURS = SETTINGS.replace("lesson_minutes: 120", "lesson_minutes: 60");
  const ANNA = "anna-2027-01/l1";
  const event = (marker: string) => [...at("old@group").events_.values()].find((e) => e.marker === marker)!;
  const emailed = () => writes("old@group").some((c) => c.notify || c.op === "invite");
  const minutesOf = (marker: string) => (Date.parse(event(marker).endUtc) - Date.parse(event(marker).startUtc)) / 60_000;

  /** An invite needs an email, and a number for the draft that tells them. */
  const canInvite = (id: string) =>
    writeFileSync(join(root, "bookings", `${id}.md`), file(id).replace("email: null", 'email: "ann@example.com"').replace("whatsapp: null", 'whatsapp: "+999 555 000001"').replace('"name":"Anna","whatsapp":null', '"name":"Anna","whatsapp":"+999 555 000001"'));

  test("no lessons: saved at once, with closer starts in the same write", async () => {
    await begin();
    const starts = ["10:00", "11:00", "12:00"];
    await expect(save({ kind: "starts", starts })).rejects.toThrow("starts 10:00 and 11:00 overlap: put them at least 120 minutes apart.");
    done(await save({ ...HOUR, starts }));
    expect(settings()).toBe(IN_HOURS.replace('["10:00", "12:00", "15:00"]', '["10:00", "11:00", "12:00"]'));
  });

  test("a longer lesson needs starts further apart: the file's own line, nothing written", async () => {
    booked("Anna", [{}]);
    await begin();
    await expect(save({ ...HOUR, lessonMinutes: 150 })).rejects.toThrow("starts 10:00 and 12:00 overlap: put them at least 150 minutes apart.");
    expect(settings()).toBe(SETTINGS);
  });

  test("it asks, then the calendar has the new length and nobody is emailed", async () => {
    booked("Anna", [{}, { date: "2027-01-23", status: "requested" }]);
    booked("Ben", [{ date: "2026-12-10", status: "paid" }]);
    await begin();
    const before = files();
    const { token, ask } = asked(await save(HOUR));
    expect(ask).toEqual({ about: "length", from: 120, to: 60, coming: 2, calendar: { name: "Old Lessons", coming: 1, past: 1 } });
    asked(await save(HOUR, { token, choice: "move" }));
    expect([settings(), minutesOf(ANNA)]).toEqual([SETTINGS, 120]);
    const out = done(await save(HOUR, { token, choice: "change" }));
    // No sync asked for: the save's own.
    expect([minutesOf(ANNA), minutesOf("ben-2027-01/l1")]).toEqual([60, 60]);
    expect([settings(), files(), emailed()]).toEqual([IN_HOURS, before, false]);
    expect(out.view.lessonMinutes).toBe(60);
    expect(out.note).toBe(NOTE);
  });

  test("the free check follows: an hour taken at 11:30 no longer closes the 10:00 start", async () => {
    await begin();
    writeFileSync(join(root, "days-off.md"), "- 2027-01-22 11:30-11:45: doctor\n");
    setSettings(SETTINGS.replace("  days_off_calendars: [Days Off]\n", ""));
    const day = async () => (await host!.harness.behavior.runCli(["free", "2027-01-22", "2027-01-22"])).stdout;
    expect(await day()).toMatch(/10:00[^\n]*off/);
    done(await save(HOUR));
    expect(await day()).toMatch(/10:00[^\n]*free/);
  });

  test("an invite out refuses it, naming the client, before the question and on its answer", async () => {
    booked("Anna", [{}]);
    booked("Ben", [{ date: "2027-01-23" }]);
    await begin();
    const { token } = asked(await save(HOUR));
    event(ANNA).guests.push({ email: "ann@example.com", answer: "accepted" });
    const before = writes("old@group").length;
    const one = "Anna has a calendar invite for a lesson that is not over, and a new lesson length would email them. Change it after that lesson, or ask Claude. Nothing was saved.";
    await expect(save(HOUR)).rejects.toThrow(one);
    await expect(save(HOUR, { token, choice: "change" })).rejects.toThrow(one);
    event("ben-2027-01/l1").guests.push({ email: "ben@example.com", answer: "needsAction" });
    await expect(save(HOUR)).rejects.toThrow("Anna and Ben have calendar invites for lessons that are not over, and a new lesson length would email them. Change it after those lessons, or ask Claude. Nothing was saved.");
    expect([settings(), writes("old@group").length]).toEqual([SETTINGS, before]);
    // The starts alone email nobody.
    done(await save({ kind: "starts", starts: ["10:00", "12:00", "16:00"] }));
  });

  test("an invite to a lesson that is over stops nothing and is not emailed", async () => {
    booked("Ben", [{ date: "2026-12-10", status: "paid" }]);
    await begin();
    event("ben-2027-01/l1").guests.push({ email: "ben@example.com", answer: "accepted" });
    const { token, ask } = asked(await save(HOUR));
    expect(ask).toMatchObject({ coming: 0, calendar: { coming: 0, past: 1 } });
    done(await save(HOUR, { token, choice: "change" }));
    expect(emailed()).toBe(false);
  });

  test("an invite pressed at the same moment never lands halfway: one of the two waits, nobody is told of a change", async () => {
    const id = booked("Anna", [{}]);
    canInvite(id);
    await begin();
    const { token } = asked(await save(HOUR));
    // The invite is first in the queue: the save sees it and refuses.
    const release = at("old@group").hold("invite");
    const inviting = call("calendar_invite", { id, lessons: ["l1"], email: "ann@example.com", source: "booking" });
    await vi.waitFor(() => expect(at("old@group").calls.at(-1)?.op).toBe("invite"));
    const saving = save(HOUR, { token, choice: "change" }).then(() => "saved", (cause: Error) => cause.message);
    await new Promise((r) => setTimeout(r, 50));
    expect(settings()).toBe(SETTINGS);
    release();
    await inviting;
    expect(await saving).toContain("Anna has a calendar invite");
    expect([settings(), minutesOf(ANNA)]).toEqual([SETTINGS, 120]);
    expect(writes("old@group").some((c) => c.notify)).toBe(false);
  });

  test("the save first: an invite waits until the calendar has the new length", async () => {
    const id = booked("Anna", [{}]);
    canInvite(id);
    await begin();
    const { token } = asked(await save(HOUR));
    const release = at("old@group").hold("update");
    const saving = save(HOUR, { token, choice: "change" });
    await vi.waitFor(() => expect(at("old@group").calls.at(-1)?.op).toBe("update"));
    const inviting = call("calendar_invite", { id, lessons: ["l1"], email: "ann@example.com", source: "booking" });
    await new Promise((r) => setTimeout(r, 50));
    expect(writes("old@group").filter((c) => c.op === "invite")).toEqual([]);
    release();
    done(await saving);
    await inviting;
    expect([minutesOf(ANNA), event(ANNA).guests.length]).toEqual([60, 1]);
    expect(writes("old@group").some((c) => c.notify)).toBe(false);
  });

  test("the calendar can't be read: refused while the sync is on, no matter while it is off", async () => {
    booked("Anna", [{}]);
    await begin();
    at("old@group").list = async () => { throw new Error("Google answered 500."); };
    await expect(save(HOUR)).rejects.toThrow("Your lessons calendar can't be read, so nothing was saved: Google answered 500.");
    expect(settings()).toBe(SETTINGS);
    setSettings(SETTINGS.replace("connector: gws", "connector: off"));
    const { token, ask } = asked(await save(HOUR));
    expect(ask).toEqual({ about: "length", from: 120, to: 60, coming: 1, calendar: null });
    done(await save(HOUR, { token, choice: "change" }));
    expect(settings()).toBe(IN_HOURS.replace("connector: gws", "connector: off"));
  });

  test.each([
    ["a time zone that is none", (s: string) => s.replace("Asia/Dubai", "Asia/Dubay"), 'time_zone "Asia/Dubay" is not a time zone (write one like Europe/Zurich).'],
    ["no account", (s: string) => s.replace("  account: /tmp/nobody\n", ""), "calendar account is missing: give the folder gws signs in from."],
    ["a connector nobody knows", (s: string) => s.replace("connector: gws", "connector: gwss"), 'calendar connector must be gws, claude or off, not "gwss".'],
  ])("the sync is meant to be on but settings.md has a problem (%s): refused with that line, nothing asked", async (_, broken, line) => {
    booked("Anna", [{}]);
    await begin();
    event(ANNA).guests.push({ email: "ann@example.com", answer: "accepted" });
    const text = broken(SETTINGS);
    setSettings(text);
    await expect(save(HOUR)).rejects.toThrow(`settings.md has a problem, so the invites can't be checked: ${line} Fix that first. Nothing was saved.`);
    expect(settings()).toBe(text);
    // Starts alone move no event's end.
    done(await save({ kind: "starts", starts: ["10:00", "12:00", "16:00"] }));
  });

  test("a sync that is off on purpose asks, also beside another problem in the file", async () => {
    booked("Anna", [{ status: "requested" }]);
    await begin();
    setSettings(SETTINGS.replace("connector: gws", "connector: off").replace("confirm_hours: 24", "confirm_hours: soon"));
    expect(asked(await save(HOUR)).ask).toEqual({ about: "length", from: 120, to: 60, coming: 1, calendar: null });
  });

  test("a lesson the calendar didn't take is said, and the next sync mends it", async () => {
    booked("Anna", [{}], 'draft: "10:00 to 12:00?"');
    await begin();
    const { token } = asked(await save(HOUR));
    at("old@group").failNext("update", "before");
    const out = done(await save(HOUR, { token, choice: "change" }));
    expect(out.note).toBe(`The length was changed, but 1 lesson isn't right in your calendar yet: Google Calendar (gws) failed: no answer in a minute. Check the draft for Anna: it may still say the old length. ${NOTE}`);
    await sync();
    expect(minutesOf(ANNA)).toBe(60);
  });

  test("the file changed by hand after the question: refused, and no event moves", async () => {
    booked("Anna", [{}]);
    await begin();
    const { hash } = await get();
    const { token } = asked(await save(HOUR));
    setSettings(SETTINGS.replace("name: Ann", "name: Anna"));
    await expect(save(HOUR, { token, choice: "change" }, hash)).rejects.toThrow(CHANGED_BY_HAND);
    expect(minutesOf(ANNA)).toBe(120);
  });
});

describe("the bookings calendar", () => {
  const TO_NEW: SettingsChange = { kind: "lessons_calendar", value: "new@group" };
  const two = () => {
    booked("Anna", [{}]);
    booked("Ben", [{ date: "2027-01-23" }]);
  };
  const TWO = ["anna-2027-01/l1", "ben-2027-01/l1"];
  const move = async () => done(await save(TO_NEW, { token: asked(await save(TO_NEW)).token, choice: "move" }));

  test("asks, then moves: every lesson in the new one, none in the old, nobody emailed", async () => {
    two();
    await begin();
    expect(markers("old@group")).toEqual(TWO);
    expect(asked(await save(TO_NEW)).ask).toEqual({ about: "calendar", from: "Old Lessons", to: "New Lessons", move: 2, stay: 0, missing: false });
    expect([settings(), writes("new@group"), existsSync(movePath())]).toEqual([SETTINGS, [], false]);
    const out = await move();
    expect(settings()).toBe(SETTINGS.replace("lessons_calendar: Old Lessons", "lessons_calendar: New Lessons"));
    expect([markers("new@group"), markers("old@group")]).toEqual([TWO, []]);
    expect([...writes("old@group"), ...writes("new@group")].some((c) => c.notify)).toBe(false);
    expect(out.view.left).toBeNull();
    expect(existsSync(movePath())).toBe(false);
  });

  test("a lesson booked between the question and the answer: it asks again", async () => {
    booked("Anna", [{}]);
    await begin();
    const { token } = asked(await save(TO_NEW));
    two();
    expect(asked(await save(TO_NEW, { token, choice: "move" })).ask).toMatchObject({ move: 2 });
    expect(settings()).toBe(SETTINGS);
  });

  test("an invite still out refuses the move; a past one stays behind and is said", async () => {
    booked("Anna", [{}]);
    booked("Ben", [{ date: "2026-12-10", status: "paid" }]);
    await begin();
    const [anna, ben] = TWO.map((m) => [...at("old@group").events_.values()].find((e) => e.marker === m)!);
    ben.guests.push({ email: "ben@example.com", answer: "accepted" });
    expect(asked(await save(TO_NEW)).ask).toMatchObject({ move: 1, stay: 1 });
    anna.guests.push({ email: "ann@example.com", answer: "accepted" });
    await expect(save(TO_NEW)).rejects.toThrow("1 lesson has an invite out from Old Lessons");
    expect([settings(), writes("new@group")]).toEqual([SETTINGS, []]);
  });

  test("the old calendar can't be brought up to date first: refused with the reason", async () => {
    two();
    await begin();
    at("old@group").failNext("list", "before");
    await expect(save(TO_NEW)).rejects.toThrow("Google Calendar (gws) failed: no answer in a minute.");
    booked("Tomas", [{ date: "2027-01-24" }]);
    at("old@group").failNext("create", "before");
    await expect(save(TO_NEW)).rejects.toThrow("Google Calendar (gws) failed: no answer in a minute.");
    expect([settings(), writes("new@group")]).toEqual([SETTINGS, []]);
  });

  test("a lesson the new calendar didn't take keeps its old copy until the next sync", async () => {
    two();
    await begin();
    at("new@group").failNext("create", "before");
    const out = await move();
    expect(out.view.left).toEqual({ count: 1, from: "Old Lessons" });
    expect((await get()).left).toEqual({ count: 1, from: "Old Lessons" });
    expect([...markers("new@group"), ...markers("old@group")].sort()).toEqual(TWO);
    at("new@group").failNext("list", "before");
    await sync();
    expect((await get()).left).toEqual({ count: 1, from: "Old Lessons" });
    await sync();
    expect([markers("new@group"), markers("old@group"), (await get()).left]).toEqual([TWO, [], null]);
  });

  test("after a restart a new plugin on the same data folder finishes the move", async () => {
    two();
    await begin();
    at("old@group").failNext("remove", "before");
    at("old@group").failNext("remove", "before");
    expect((await move()).view.left).toEqual({ count: 2, from: "Old Lessons" });
    expect(existsSync(movePath())).toBe(true);
    await host!.harness.lifecycle.dispose();
    await begin();
    expect([markers("new@group"), markers("old@group"), existsSync(movePath())]).toEqual([TWO, [], false]);
  });

  test("another change while the last one is still open is refused", async () => {
    two();
    await begin();
    at("old@group").remove = async () => { throw new Error("Google answered 500."); };
    await move();
    await expect(save({ kind: "lessons_calendar", value: "me@example.com" })).rejects.toThrow("The last calendar change is still being finished. Try again in a few minutes.");
    expect((await get()).left).toEqual({ count: 2, from: "Old Lessons" });
    expect(settings()).toContain("lessons_calendar: New Lessons");
  });

  /** That calendar can't be read once settings.md names it: only the sync after the switch fails. `times`: how often. */
  const failsOnceInUse = (id: string, name: string, times: number) => {
    const fake = at(id);
    const read = fake.list;
    let left = times;
    fake.list = (from, to) => {
      if (left > 0 && settings().includes(`lessons_calendar: ${name}`)) {
        left -= 1;
        return Promise.reject(new Error("Google answered 500."));
      }
      return read(from, to);
    };
  };
  /** The app's own event with a guest, already in that calendar. */
  const invitedIn = (id: string, marker: string, startUtc = "2027-01-22T06:00:00Z") =>
    at(id).events_.set(`${marker}@${id}`, {
      id: `${marker}@${id}`, marker, title: "Ski lesson", startUtc, endUtc: startUtc.replace("06:", "08:"), location: null, description: null, link: null,
      guests: [{ email: "ann@example.com", answer: "accepted" }], invitedAt: "2026-11-01T09:00:00Z", confirmed: false,
    });
  const one = (name: string) => `${name} already holds 1 lesson with an invite out, and changing to it could email that client. Ask Claude to look at it first.`;

  test("the new calendar holds an invite already: refused before the question and again on the answer", async () => {
    two();
    await begin();
    const { token } = asked(await save(TO_NEW));
    invitedIn("new@group", "anna-2027-01/l1");
    await expect(save(TO_NEW)).rejects.toThrow(one("New Lessons"));
    await expect(save(TO_NEW, { token, choice: "move" })).rejects.toThrow(one("New Lessons"));
    invitedIn("new@group", "tomas-2027-01/l1");
    invitedIn("new@group", "tomas-2027-01/l2");
    await expect(save(TO_NEW)).rejects.toThrow("New Lessons already holds 3 lessons with an invite out, and changing to it could email those clients. Ask Claude to look at it first.");
    expect([settings(), writes("new@group"), existsSync(movePath()), markers("old@group")]).toEqual([SETTINGS, [], false, TWO]);
  });

  test("a past invite in the new calendar stops nothing, and nobody is emailed", async () => {
    two();
    await begin();
    invitedIn("new@group", "tomas-2026-12/l1", "2026-12-10T06:00:00Z");
    await move();
    expect(writes("new@group").some((c) => c.notify)).toBe(false);
  });

  test("the old calendar is gone and the new one holds an invite: refused", async () => {
    two();
    await begin();
    calendars = calendars.filter((c) => c.id !== "old@group");
    invitedIn("new@group", "anna-2027-01/l1");
    await expect(save(TO_NEW)).rejects.toThrow(one("New Lessons"));
    expect([settings(), writes("new@group")]).toEqual([SETTINGS, []]);
  });

  test("back to the old calendar, which holds an invite now or can't be read: refused, and the move stays open", async () => {
    two();
    await begin();
    failsOnceInUse("new@group", "New Lessons", 1);
    await move();
    const moved = settings();
    const before = writes("old@group").length;
    const back: SettingsChange = { kind: "lessons_calendar", value: "old@group" };
    at("old@group").failNext("list", "before");
    await expect(save(back)).rejects.toThrow("Google Calendar (gws) failed: no answer in a minute.");
    invitedIn("old@group", "tomas-2027-01/l1");
    await expect(save(back)).rejects.toThrow(one("Old Lessons"));
    expect([settings(), writes("old@group").length, existsSync(movePath())]).toEqual([moved, before, true]);
  });

  test("the new calendar can't be read: refused with its reason, nothing asked", async () => {
    two();
    await begin();
    at("new@group").failNext("list", "before");
    await expect(save(TO_NEW)).rejects.toThrow("Google Calendar (gws) failed: no answer in a minute.");
    expect([settings(), existsSync(movePath())]).toEqual([SETTINGS, false]);
  });

  test("a past lesson with an invite is copied, and also stays in the old calendar", async () => {
    two();
    booked("Ben", [{ date: "2026-12-10", status: "paid" }]);
    await begin();
    const ben = [...at("old@group").events_.values()].find((e) => e.marker === "ben-2027-01/l1")!;
    ben.guests.push({ email: "ben@example.com", answer: "accepted" });
    const out = await move();
    expect([...at("old@group").events_.values()].map((e) => [e.marker, e.guests.length])).toEqual([["ben-2027-01/l1", 1]]);
    expect(markers("new@group")).toEqual(TWO);
    expect([...writes("old@group"), ...writes("new@group")].some((c) => c.notify || c.op === "invite")).toBe(false);
    expect([out.view.left, out.note]).toEqual([null, null]);
  });

  test("the new calendar can't be read after the switch: saved, and the note says why", async () => {
    two();
    await begin();
    failsOnceInUse("new@group", "New Lessons", 1);
    const out = await move();
    expect(out.note).toBe("The calendar was changed, but the lessons aren't in it yet: Google answered 500.");
    expect(out.view.left).toEqual({ count: 2, from: "Old Lessons" });
    expect(markers("old@group")).toEqual(TWO);
  });

  test("the lessons the new calendar didn't take are counted in the note", async () => {
    two();
    await begin();
    at("new@group").failNext("create", "before");
    expect((await move()).note).toBe("The calendar was changed, but 1 lesson isn't right in it yet: Google Calendar (gws) failed: no answer in a minute.");
    await sync();
    at("old@group").failNext("create", "before");
    at("old@group").failNext("create", "before");
    const back: SettingsChange = { kind: "lessons_calendar", value: "old@group" };
    const { token } = asked(await save(back));
    expect(done(await save(back, { token, choice: "move" })).note).toBe("The calendar was changed, but 2 lessons aren't right in it yet: Google Calendar (gws) failed: no answer in a minute.");
  });

  test("back to the old calendar while the move is open, with the new one unreadable: no question, and everything is there again", async () => {
    two();
    await begin();
    // Anna's old copy goes; Ben's stays, so the move is open.
    const old = at("old@group");
    const remove = old.remove;
    const ben = [...old.events_.values()].find((e) => e.marker === "ben-2027-01/l1")!.id;
    old.remove = (id, notify) => (id === ben ? Promise.reject(new Error("Google answered 500.")) : remove(id, notify));
    expect((await move()).view.left).toEqual({ count: 1, from: "Old Lessons" });
    at("new@group").list = async () => { throw new Error("Google answered 403."); };
    const out = done(await save({ kind: "lessons_calendar", value: "old@group" }));
    expect(out.note).toBe("Bookings go into Old Lessons again. New Lessons may still hold copies: remove them there by hand.");
    expect(settings()).toBe(SETTINGS);
    expect([markers("old@group"), markers("new@group")]).toEqual([TWO, TWO]);
    expect(old.events_.has(ben)).toBe(true);
    expect([out.view.left, existsSync(movePath())]).toEqual([null, false]);
  });

  test("back while the new calendar is gone from the account, and the old one fails too: both are said", async () => {
    two();
    await begin();
    failsOnceInUse("new@group", "New Lessons", 1);
    await move();
    calendars = calendars.filter((c) => c.id !== "new@group");
    failsOnceInUse("old@group", "Old Lessons", 1);
    const out = done(await save({ kind: "lessons_calendar", value: "old@group" }));
    expect(out.note).toBe("Bookings go into Old Lessons again. New Lessons may still hold copies: remove them there by hand. The calendar was changed, but the lessons aren't in it yet: Google answered 500.");
    await sync();
    expect([markers("old@group"), (await get()).left]).toEqual([TWO, null]);
  });

  test("a client's Yes lands during a calendar save, beside another write of that booking: nothing waits on itself", async () => {
    const id = booked("Anna", [{}]);
    await begin();
    const event = [...at("old@group").events_.values()][0];
    event.guests.push({ email: "ann@example.com", answer: "accepted" });
    event.invitedAt = "2026-12-23T09:00:00Z";
    booked("Anna", [{ status: "offered" }]);
    const [saving, note] = await Promise.allSettled([save(TO_NEW), call("booking_note", { id, note: "Asked about boots." })]);
    // Booked by the save's own sync; the invite is still out, so the move itself is refused.
    expect(String((saving as PromiseRejectedResult).reason)).toContain("1 lesson has an invite out from Old Lessons");
    expect(note.status).toBe("fulfilled");
    expect(file(id)).toContain('"status":"booked"');
    expect(file(id)).toContain("Anna confirmed by calendar invite");
    expect(file(id)).toContain("Asked about boots.");
    // Every queue is free again.
    await sync();
    done(await save({ kind: "one_day", rule: null }));
  }, 5000);

  test("switched back by hand before it finished: nothing is removed there", async () => {
    two();
    await begin();
    at("old@group").failNext("remove", "before");
    at("old@group").failNext("remove", "before");
    await move();
    const removes = at("old@group").calls.filter((c) => c.op === "remove").length;
    setSettings(SETTINGS);
    await sync();
    expect(markers("old@group")).toEqual(TWO);
    expect(at("old@group").calls.filter((c) => c.op === "remove")).toHaveLength(removes);
    expect(existsSync(movePath())).toBe(false);
  });

  test("settings.md can't be written: no move is left open", async () => {
    two();
    await begin();
    const { token } = asked(await save(TO_NEW));
    chmodSync(root, 0o555);
    await expect(save(TO_NEW, { token, choice: "move" })).rejects.toThrow(/EACCES/);
    expect([settings(), existsSync(movePath()), writes("new@group"), markers("old@group")]).toEqual([SETTINGS, false, [], TWO]);
  });

  test("the old calendar is gone: it says so, then only switches", async () => {
    two();
    await begin();
    calendars = calendars.filter((c) => c.id !== "old@group");
    const first = asked(await save(TO_NEW));
    expect(first.ask).toEqual({ about: "calendar", from: "Old Lessons", to: "New Lessons", move: 0, stay: 0, missing: true });
    done(await save(TO_NEW, { token: first.token, choice: "move" }));
    expect(settings()).toContain("lessons_calendar: New Lessons");
    expect(markers("new@group")).toEqual(TWO);
    expect(existsSync(movePath())).toBe(false);
  });

  test("two calendars with the old one's name: refused, not taken as gone", async () => {
    await begin();
    const old = at("old@group");
    calendars.push({ id: "twin@group", name: "Old lessons", canWrite: true }, { id: "twin2@group", name: "Old Lessons", canWrite: true });
    fakes.set("nowhere@group", old);
    await expect(save(TO_NEW)).rejects.toThrow('Two calendars in your Google account are named "Old Lessons".');
    expect(settings()).toBe(SETTINGS);
  });

  test("a new calendar that shares its name is written by its id", async () => {
    await begin();
    calendars.push({ id: "twin@group", name: "new lessons", canWrite: true });
    await move();
    expect(settings()).toContain("lessons_calendar: new@group");
  });

  test("the calendar in use picked again: nothing is asked or written", async () => {
    await begin();
    done(await save({ kind: "lessons_calendar", value: "old@group" }));
    expect(settings()).toBe(SETTINGS);
  });

  test.each([
    ["off@group", "Days off already come from that calendar. Anything you add to that calendar yourself would block your day."],
    ["club@group", "You can't add events to that calendar."],
    ["gone@group", "That calendar isn't in your Google account any more. Look again."],
  ])("bookings into %s are refused", async (value, why) => {
    await begin();
    await expect(save({ kind: "lessons_calendar", value })).rejects.toThrow(why);
    expect(settings()).toBe(SETTINGS);
  });

  test.each([
    ["old@group", "Bookings already go into that calendar. Anything you add to that calendar yourself would block your day."],
    ["gone@group", "That calendar isn't in your Google account any more. Look again."],
  ])("days off from %s are refused", async (id, why) => {
    await begin();
    await expect(save({ kind: "days_off_calendars", values: ["off@group", id] })).rejects.toThrow(why);
    expect(settings()).toBe(SETTINGS);
  });

  test("with the sync off, both are refused with its reason", async () => {
    await begin();
    setSettings(SETTINGS.replace("connector: gws", "connector: off"));
    await expect(save(TO_NEW)).rejects.toThrow("Calendar sync is off (settings.md)");
    await expect(save({ kind: "days_off_calendars", values: [] })).rejects.toThrow("Calendar sync is off (settings.md)");
  });

  test("notes of the last move that can't be read refuse a new one", async () => {
    await begin();
    writeFileSync(movePath(), "{ broken");
    await expect(save(TO_NEW)).rejects.toThrow("The notes of the last calendar change can't be read, so the calendar can't be changed now. Ask Claude to look at calendar-move.json.");
    expect(readFileSync(movePath(), "utf8")).toBe("{ broken");
    expect(settings()).toBe(SETTINGS);
  });
});

test("a file the change can't be cut into is refused", async () => {
  setSettings(SETTINGS.replace(/auto_drafts:\n( .*\n)+/, ""));
  await begin();
  await expect(save({ kind: "drafts", on: true, quietMinutes: 2, confirmHours: 24 })).rejects.toThrow(CANT_EDIT);
});
