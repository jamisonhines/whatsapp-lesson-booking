import { cpSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import plugin from "../server";
import { partHash } from "../src/lessons";
import { testSettings, TEST_RULES } from "./helpers/rules";

let root: string;
let host: ReturnType<typeof createFakePluginHost>;

// Each host gets a data folder of its own: the fake host's default is one folder every run and test file shares.
const make = async (lessonsPath: string) => {
  const h = createFakePluginHost({ pluginId: "lessons", dataDir: mkdtempSync(join(tmpdir(), "lessons-data-")), settings: { lessonsPath } } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(h.bb);
  return h;
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "lessons-"));
  cpSync(join(__dirname, "fixtures", "bookings"), join(root, "bookings"), { recursive: true });
  writeFileSync(join(root, "settings.md"), testSettings());
  host = await make(root);
});

afterEach(async () => {
  await host.harness.lifecycle.dispose();
});

const call = (method: string, input: unknown = null) => host.harness.behavior.callRpc(method, input);
const cli = (...argv: string[]) => host.harness.behavior.runCli(argv);
const file = (id: string) => readFileSync(join(root, "bookings", `${id}.md`), "utf8");
const signals = () => host.harness.inspection.realtimeSignals.filter((s) => s.channel === "lessons-changed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Row = { id: string; status: string; sports: string[]; problems: string[]; money: { total: number; due: number }; guests: { id: string; name: string; whatsapp: string | null; level: string | null }[]; slots: Record<string, unknown>[]; client: string; whatsapp: string | null; draft_for: string | null; draftWarning: string | null; draft: string | null };
const show = async (id: string) => JSON.parse((await cli("show", id, "--json")).stdout!) as Row;
const v1 = (name: string) => readFileSync(join(__dirname, "fixtures", "v1", name), "utf8");

describe("rpc", () => {
  test("bookings_list carries the rules from settings.md", async () => {
    const out = (await call("bookings_list")) as { rules: unknown; blocked: unknown; rows: unknown[] };
    expect(out.rules).toEqual(TEST_RULES);
    expect(out.blocked).toBeNull();
    expect(out.rows.length).toBeGreaterThan(0);
  });

  test("rules missing blocks the list", async () => {
    writeFileSync(join(root, "settings.md"), "---\nname: Ann\ncurrency: USD\nlesson_minutes: 120\nstarts: [\"10:00\"]\n---\n");
    const problem = "prices is missing: add your price table (see template/settings.md).";
    const out = (await call("bookings_list")) as { rules: unknown; blocked: unknown; rows: unknown[] };
    expect(out).toMatchObject({ rows: [], blocked: problem, rules: null });
    const line = `Fix settings.md: ${problem}`;
    // Every change and every bb lessons command that reads bookings says the same line.
    await expect(call("booking_patch", { id: "anna-smith-2027-01", patch: { email: "a@b.co" } })).rejects.toThrow(line);
    expect(await cli("list")).toMatchObject({ exitCode: 1, stderr: line });
    expect(await cli("lesson", "set", "anna-smith-2027-01", "l1", "status=booked")).toMatchObject({ exitCode: 1, stderr: line });
    await expect(call("commission_settle", { instructor: "giorgi", items: [{ id: "anna-smith-2027-01", lesson: "l1" }] })).rejects.toThrow(line);
    expect(readFileSync(join(root, "bookings", "anna-smith-2027-01.md"), "utf8")).not.toContain("a@b.co");
  });

  test("bookings_list returns the days off", async () => {
    writeFileSync(join(root, "days-off.md"), "# Days off\n\n- 2027-01-15: doctor\n- 2027-01-16 10:00-14:00: school run\n");
    const out = (await call("bookings_list")) as { daysOff: unknown[] };
    expect(out.daysOff).toEqual([
      { date: "2027-01-15", from: null, to: null, what: "doctor" },
      { date: "2027-01-16", from: "10:00", to: "14:00", what: "school run" },
    ]);
  });

  test("no days-off file: an empty list", async () => {
    expect(((await call("bookings_list")) as { daysOff: unknown[] }).daysOff).toEqual([]);
  });

  test("bookings_list returns every booking, a flagged typo included, and today, ordered by derived status", async () => {
    const out = (await call("bookings_list")) as { rows: Row[]; today: string };
    expect(out.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(out.rows.map((r) => r.id)).toEqual(["ben-jones-2027-01", "broken-2027-01", "typo-2027-01", "anna-smith-2027-01"]);
    // status order: new (ben, broken, typo: a lesson with an unknown status reads as requested) before offered (anna)
    expect(out.rows.map((r) => r.status)).toEqual(["new", "new", "new", "offered"]);
    expect(out.rows.find((r) => r.id === "typo-2027-01")?.problems.length).toBeGreaterThan(0);
  });

  test("bookings_list orders by derived status, then most recently touched", async () => {
    const a = await show("anna-smith-2027-01");
    await call("booking_patch", { id: "anna-smith-2027-01", patch: { slots: a.slots.map((s) => ({ ...s, status: "paid" })) } });
    const out = (await call("bookings_list")) as { rows: Row[] };
    expect(out.rows.map((r) => `${r.id} ${r.status}`).slice(-1)).toEqual(["anna-smith-2027-01 paid"]);
  });

  test("booking_patch with guests and slots and the current baseHash writes them; with an old baseHash is refused", async () => {
    const a = await show("anna-smith-2027-01");
    const baseHash = partHash(a as never);
    const slots = [{ ...a.slots[0], status: "booked", base: 120 }, ...a.slots.slice(1)];
    const out = (await call("booking_patch", { id: "anna-smith-2027-01", patch: { guests: a.guests, slots }, baseHash })) as Row;
    expect(out.slots[0]).toMatchObject({ status: "booked", base: 120 });
    expect(out.money.total).toBe(150 + 130 + 130);
    expect(signals().length).toBeGreaterThan(0);
    const before = file("anna-smith-2027-01");
    await expect(call("booking_patch", { id: "anna-smith-2027-01", patch: { slots: [] }, baseHash })).rejects.toThrow("This booking changed while you were editing");
    expect(file("anna-smith-2027-01")).toBe(before);
  });

  test("booking_patch refuses unknown fields, old fields, bad values and unsafe ids", async () => {
    const before = file("anna-smith-2027-01");
    const outside = join(root, "secret.md");
    const outsideText = readFileSync(join(root, "bookings", "anna-smith-2027-01.md"), "utf8");
    writeFileSync(outside, outsideText);
    for (const patch of [{ price: 5 }, { status: "paid" }, { people: 2 }, { slots: [{ id: "l1", date: null, start: null, status: "maybe", sport: "ski", guests: [] }] }, { sport: "golf" }]) {
      await expect(call("booking_patch", { id: "anna-smith-2027-01", patch })).rejects.toThrow();
    }
    for (const bad of ["../secret", "a/b", "Anna-2027-01", ""]) {
      await expect(call("booking_patch", { id: bad, patch: { sport: "ski" } })).rejects.toThrow();
      await expect(call("booking_note", { id: bad, note: "hi" })).rejects.toThrow();
    }
    expect(file("anna-smith-2027-01")).toBe(before);
    expect(readFileSync(outside, "utf8")).toBe(outsideText);
  });

  test("booking_patch saves a draft with the lessons it was written for", async () => {
    const out = (await call("booking_patch", { id: "anna-smith-2027-01", patch: { draft: "Hi Anna" } })) as Row;
    expect(out.draft_for).toBe("2027-01-10 10:00 ski 2 $130 | 2027-01-11 10:00 ski 2 $130 | 2027-01-12 10:00 ski 2 $130");
    expect(out.draftWarning).toBeNull();
  });

  test("booking_note appends a dated line under ## Notes", async () => {
    const out = (await call("booking_note", { id: "ben-jones-2027-01", note: "wants a morning slot" })) as { notes: string };
    expect(out.notes).toMatch(/^- \d{4}-\d{2}-\d{2}: wants a morning slot$/);
    expect(file("ben-jones-2027-01")).toMatch(/## Notes\n\n- \d{4}-\d{2}-\d{2}: wants a morning slot\n$/);
  });
});

describe("name lookup", () => {
  let fake: ReturnType<typeof createFakePluginHost>;
  let names: Record<string, string | null | Error>;
  beforeEach(async () => {
    names = {};
    fake = createFakePluginHost({
      pluginId: "lessons",
      dataDir: mkdtempSync(join(tmpdir(), "lessons-data-")),
      settings: { lessonsPath: root, readMacs: "host_air1=MacBook Air,host_pro1=MacBook Pro" },
      experimental_callHostRpc: async (c: { method: string; hostId: string; input: { phone: string } }) => {
        if (c.method !== "lookupName") throw new Error(`unexpected ${c.method}`);
        const r = names[c.hostId];
        if (r === undefined) throw new Error("not connected");
        if (r instanceof Error) throw r;
        return { name: r };
      },
    } as unknown as Parameters<typeof createFakePluginHost>[0]);
    await plugin(fake.bb);
  });
  afterEach(async () => {
    await fake.harness.lifecycle.dispose();
  });
  const fcall = (m: string, input: unknown) => fake.harness.behavior.callRpc(m, input);
  const fcli = (...argv: string[]) => fake.harness.behavior.runCli(argv);

  test("name_lookup asks the Macs in order; the first name wins; none answering gives null", async () => {
    names = { host_air1: null, host_pro1: "Nino B" };
    expect(await fcall("name_lookup", { phone: "+999 555 12 34 56" })).toEqual({ name: "Nino B" });
    expect(fake.harness.inspection.experimental_hostRpcCalls.map((c: { input: unknown }) => c.input)).toContainEqual({ phone: "999555123456" });
    names = { host_air1: "Air Name", host_pro1: "Pro Name" };
    expect(await fcall("name_lookup", { phone: "999555123456" })).toEqual({ name: "Air Name" });
    names = { host_air1: new Error("boom") };
    expect(await fcall("name_lookup", { phone: "999555123456" })).toEqual({ name: null });
    expect(await fcall("name_lookup", { phone: "555 12" })).toEqual({ name: null });
  });

  test("bb lessons guest add with a number fills the name from the host lookup; with no Mac answering keeps the number", async () => {
    names = { host_pro1: "Anna Smith" };
    expect((await fake.harness.behavior.runCli(["guest", "add", "ben-jones-2027-01", "+999", "555", "12", "34", "56"])).stdout).toBe("Updated ben-jones-2027-01");
    names = {};
    await fcli("guest", "add", "ben-jones-2027-01", "+999555000111", "--lesson", "l9");
    const failed = await fcli("guest", "add", "ben-jones-2027-01", "+999555000111");
    expect(failed.exitCode).toBe(0);
    const b = JSON.parse((await fcli("show", "ben-jones-2027-01", "--json")).stdout!) as Row;
    expect(b.guests.slice(1).map((g) => [g.id, g.name, g.whatsapp])).toEqual([
      ["g2", "Anna Smith", "+999 555 12 34 56"],
      ["g3", "+999555000111", "+999555000111"],
    ]);
  });
});

describe("cli", () => {
  test("list prints derived status, sports, people, lessons, total and due, and flags problems", async () => {
    const out = await cli("list");
    expect(out.exitCode).toBe(0);
    const lines = out.stdout!.trim().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines.find((l) => l.startsWith("anna-smith-2027-01"))).toBe("anna-smith-2027-01  offered  ski  2p  3l  $390  due $390");
    expect(lines.find((l) => l.startsWith("ben-jones-2027-01"))).toBe("ben-jones-2027-01  new  snowboard  0p  0l  $0  due $0");
    expect(lines.find((l) => l.startsWith("typo-2027-01"))?.endsWith("!")).toBe(true);
  });

  test("list prints total and due in settings.md's currency", async () => {
    writeFileSync(join(root, "settings.md"), testSettings().replace("currency: USD", "currency: EUR"));
    const lines = (await cli("list")).stdout!.trim().split("\n");
    expect(lines.find((l) => l.startsWith("anna-smith-2027-01"))).toBe("anna-smith-2027-01  offered  ski  2p  3l  \u20ac390  due \u20ac390");
  });

  test("show prints one booking as json; unknown or unsafe ids fail", async () => {
    expect((await show("anna-smith-2027-01")).money.total).toBe(390);
    expect((await cli("show", "nobody-2027-01")).exitCode).toBe(1);
    expect((await cli("show", "../bookings/anna-smith-2027-01")).exitCode).toBe(1);
  });

  test("add creates a format 2 booking; the same client again gets -2, never an error", async () => {
    const out = await cli("add", "Dana", "Ross", "--sport", "ski", "--whatsapp", "+1 555 0100");
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toMatch(/^Added dana-ross-\d{4}-\d{2}$/);
    const id = out.stdout!.slice(6);
    expect(file(id)).toMatch(/^---\nformat: 2\n/);
    expect((await cli("add", "Dana Ross")).stdout).toMatch(/^Added dana-ross-\d{4}-\d{2}-2$/);
    expect((await cli("add", "Eve", "--sport", "golf")).exitCode).toBe(1);
    expect((await cli("add", "Eve", "--sport")).stderr).toContain("--sport needs a value");
    expect((await cli("add", "x".repeat(121))).exitCode).toBe(1);
  });

  test("set people=2 (or lessons, status, dates_wanted) is refused and names the lesson and guest commands", async () => {
    const before = file("anna-smith-2027-01");
    for (const pair of ["people=2", "lessons=3", "status=paid", "dates_wanted=Jan"]) {
      const out = await cli("set", "anna-smith-2027-01", pair);
      expect(out.exitCode, pair).toBe(1);
      expect(out.stderr).toContain("bb lessons lesson");
      expect(out.stderr).toContain("bb lessons guest");
    }
    expect(file("anna-smith-2027-01")).toBe(before);
  });

  test("set changes client, whatsapp, sport, draft and email; client and whatsapp move the first person too", async () => {
    expect((await cli("set", "ben-jones-2027-01", "client=Ben J", "whatsapp=+44 7700 900777", "sport=ski", "draft=Hi Ben", "email=ben@example.com")).exitCode).toBe(0);
    const b = await show("ben-jones-2027-01");
    expect(b).toMatchObject({ client: "Ben J", whatsapp: "+44 7700 900777", draft: "Hi Ben" });
    expect(b.guests[0]).toMatchObject({ name: "Ben J", whatsapp: "+44 7700 900777" });
    expect(b.problems).toEqual([]);
    expect((await cli("set", "ben-jones-2027-01", "email=")).exitCode).toBe(0);
    expect((await cli("set", "ben-jones-2027-01", "price=5")).exitCode).toBe(1);
  });

  test("lesson add / set / delete change only slots; price= clears an override; base= and extra= point to price=", async () => {
    const before = file("ben-jones-2027-01");
    expect((await cli("lesson", "add", "ben-jones-2027-01", "2027-01-10@10:00", "--status", "booked", "--meet", "Gondola 1")).stdout).toBe("Updated ben-jones-2027-01");
    expect((await cli("lesson", "add", "ben-jones-2027-01", "none@none")).exitCode).toBe(0);
    let b = await show("ben-jones-2027-01");
    expect(b.slots).toEqual([
      { id: "l1", date: "2027-01-10", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1"], meeting_point: "Gondola 1" },
      { id: "l2", date: null, start: null, status: "requested", sport: "snowboard", guests: ["g1"] },
    ]);
    const norm = (t: string) => t.replace(/^(slots|updated): .*$/gm, "");
    expect(norm(file("ben-jones-2027-01"))).toBe(norm(before));

    expect((await cli("lesson", "set", "ben-jones-2027-01", "l1", "price=$90", "status=paid", "sport=ski", "meet=Top")).exitCode).toBe(0);
    b = await show("ben-jones-2027-01");
    expect(b.slots[0]).toMatchObject({ price: 90, status: "paid", sport: "ski", meeting_point: "Top" });
    expect(b.slots[0]).not.toHaveProperty("base");
    expect((await cli("lesson", "set", "ben-jones-2027-01", "l1", "price=")).exitCode).toBe(0);
    b = await show("ben-jones-2027-01");
    expect(b.slots[0]).not.toHaveProperty("price");
    // The list price itself is no override.
    expect((await cli("lesson", "set", "ben-jones-2027-01", "l1", "price=110")).exitCode).toBe(0);
    expect((await show("ben-jones-2027-01")).slots[0]).not.toHaveProperty("price");
    for (const old of ["base=90", "extra=40"]) expect(await cli("lesson", "set", "ben-jones-2027-01", "l1", old)).toMatchObject({ exitCode: 1, stderr: "Use price=<whole lesson price>." });
    expect((await cli("lesson", "set", "ben-jones-2027-01", "l2", "date=2027-01-11", "start=12:00", "status=offered")).exitCode).toBe(0);
    const odd = await cli("lesson", "set", "ben-jones-2027-01", "l2", "start=10:30");
    expect(odd.exitCode).toBe(1);
    expect(odd.stderr).toContain("Lessons start at 10:00, 12:00 or 15:00 only. For another time, say when the lesson ends too");
    // Another time, with its end; the length stays through a move, and end=usual drops it.
    const l2 = async (...pairs: string[]) => {
      const out = await cli("lesson", "set", "ben-jones-2027-01", "l2", ...pairs);
      const { start, minutes } = (await show("ben-jones-2027-01")).slots[1];
      return out.exitCode === 0 ? [start, minutes] : out.stderr;
    };
    expect(await l2("start=10:30", "end=13:00")).toEqual(["10:30", 150]);
    expect(await l2("end=12:30", "start=11:00")).toEqual(["11:00", 90]);
    expect(await l2("start=11:15")).toContain("say when the lesson ends too");
    expect(await l2("start=11:15", "end=12:45")).toEqual(["11:15", 90]);
    expect(await l2("start=11:15", "status=offered")).toEqual(["11:15", 90]);
    expect(await l2("end=usual")).toEqual(["11:15", undefined]);
    expect(await l2("end=11:15")).toBe("A lesson must end after it starts");
    expect(await l2("end=soon")).toBe("end is a time like 13:00, or usual for your usual length");
    expect(await l2("start=none", "end=13:00")).toBe("Give the lesson a start time too");
    expect(await l2("start=12:00", "end=usual")).toEqual(["12:00", undefined]);
    const wrong = await cli("lesson", "add", "ben-jones-2027-01", "2027-01-12@none", "--end", "13:00");
    expect([wrong.exitCode, wrong.stderr]).toEqual([1, "--end is a time like 13:00, for a lesson with a start time"]);
    expect((await cli("lesson", "add", "ben-jones-2027-01", "2027-01-12@10:30")).stderr).toContain("say when the lesson ends too");
    expect((await cli("lesson", "add", "ben-jones-2027-01", "2027-01-12@10:30", "--end", "13:00")).exitCode).toBe(0);
    expect((await show("ben-jones-2027-01")).slots[2]).toMatchObject({ date: "2027-01-12", start: "10:30", minutes: 150 });
    expect((await cli("lesson", "delete", "ben-jones-2027-01", "l3")).exitCode).toBe(0);

    const bad = await cli("lesson", "set", "ben-jones-2027-01", "l1", "price=abc");
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain("Type a price from 0 to 100000");
    expect((await cli("lesson", "add", "ben-jones-2027-01", "2027-13-01@10:00")).exitCode).toBe(1);
    expect((await cli("lesson", "add", "ben-jones-2027-01", "2027-01-10")).stderr).toContain("yyyy-mm-dd@hh:mm");
    expect((await cli("lesson", "delete", "ben-jones-2027-01", "l9")).stderr).toContain("No lesson l9");
    expect((await cli("lesson", "delete", "ben-jones-2027-01", "l1")).exitCode).toBe(0);
    expect((await show("ben-jones-2027-01")).slots.map((s) => s.id)).toEqual(["l2"]);
  });

  test("guest add, set, on, off and remove; remove g1 is refused", async () => {
    await cli("lesson", "add", "ben-jones-2027-01", "2027-01-10@10:00", "--status", "booked");
    expect((await cli("guest", "add", "ben-jones-2027-01", "Sam", "Lou", "--lesson", "l1")).exitCode).toBe(0);
    expect((await cli("guest", "add", "ben-jones-2027-01", "Kim", "--whatsapp", "+44 7700 900888")).exitCode).toBe(0);
    expect((await cli("guest", "set", "ben-jones-2027-01", "g3", "level=beginner", "name=Kim P")).exitCode).toBe(0);
    expect((await cli("guest", "on", "ben-jones-2027-01", "l1", "g3")).exitCode).toBe(0);
    let b = await show("ben-jones-2027-01");
    expect(b.guests.map((g) => [g.id, g.name, g.whatsapp, g.level])).toEqual([
      ["g1", "Ben Jones", null, null],
      ["g2", "Sam Lou", null, null],
      ["g3", "Kim P", "+44 7700 900888", "beginner"],
    ]);
    expect(b.slots[0].guests).toEqual(["g1", "g2", "g3"]);
    expect((await cli("guest", "off", "ben-jones-2027-01", "l1", "g2")).exitCode).toBe(0);
    expect((await cli("guest", "set", "ben-jones-2027-01", "g3", "level=")).exitCode).toBe(0);
    expect((await cli("guest", "set", "ben-jones-2027-01", "g3", "level=pro")).exitCode).toBe(1);
    const r = await cli("guest", "remove", "ben-jones-2027-01", "g1");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("Make someone else lead first");
    expect((await cli("guest", "remove", "ben-jones-2027-01", "g3")).exitCode).toBe(0);
    b = await show("ben-jones-2027-01");
    expect(b.guests.map((g) => g.id)).toEqual(["g1", "g2"]);
    expect(b.slots[0].guests).toEqual(["g1"]);
    expect(file("ben-jones-2027-01")).toMatch(/past_guests: .*"id":"g3".*"name":"Kim P"/);
  });

  test("migrate --dry-run writes nothing; migrate converts a v1 file and a second run says 0", async () => {
    writeFileSync(join(root, "bookings", "old-2027-01.md"), v1("anna-smith-2027-01.md"));
    const before = file("old-2027-01");
    const dry = await cli("migrate", "--dry-run");
    expect(dry.exitCode).toBe(0);
    expect(dry.stdout).toContain("--- old-2027-01.md");
    expect(dry.stdout).toContain('-status: "offered"');
    expect(dry.stdout).toContain("+format: 2");
    expect(file("old-2027-01")).toBe(before);
    expect((await cli("migrate")).stdout).toBe("Migrated 1 booking");
    expect(file("old-2027-01")).toMatch(/^---\nformat: 2\n/);
    expect((await cli("migrate")).stdout).toBe("Migrated 0 bookings");
  });

  test("an old-format file refuses lesson and guest changes with Run bb lessons migrate", async () => {
    writeFileSync(join(root, "bookings", "old-2027-01.md"), v1("anna-smith-2027-01.md"));
    const out = await cli("lesson", "add", "old-2027-01", "none@none");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain("Run bb lessons migrate");
  });

  test("set with a path-style id changes nothing, even a real booking file outside the folder", async () => {
    const outside = join(root, "outside.md");
    writeFileSync(outside, file("ben-jones-2027-01"));
    const before = readFileSync(outside, "utf8");
    for (const id of ["../outside", "..%2Foutside", "../outside.md", "./../outside"]) {
      for (const argv of [["set", id, "sport=ski"], ["lesson", "add", id, "none@none"], ["guest", "add", id, "Sam"]]) {
        const out = await cli(...argv);
        expect(out.exitCode).toBe(1);
        expect(out.stderr).toContain("Bad booking id");
      }
    }
    expect(readFileSync(outside, "utf8")).toBe(before);
  });

  test("set draft records the lessons; show warns once they have moved on", async () => {
    await cli("set", "anna-smith-2027-01", "draft=Hi Anna, $390 total");
    expect((await cli("show", "anna-smith-2027-01")).stdout).not.toContain("WARNING");
    await cli("lesson", "delete", "anna-smith-2027-01", "l3");
    const stale = await cli("show", "anna-smith-2027-01");
    expect(stale.stdout!.split("\n")[0]).toBe("WARNING: This draft was written before the lessons changed. The total is now $280.");
  });
});
describe("another client in a draft", () => {
  test("set draft naming another booking's client says so, and show warns", async () => {
    const anna = await show("anna-smith-2027-01");
    const out = await cli("set", "ben-jones-2027-01", `draft=Hi Ben, ${anna.client} is coming too`);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toBe(`Updated ben-jones-2027-01\nWARNING: This draft mentions another client: ${anna.client}`);
    expect((await cli("show", "ben-jones-2027-01")).stdout).toContain(`WARNING: This draft mentions another client: ${anna.client}`);
    const rows = ((await call("bookings_list")) as { rows: (Row & { otherClientWarning: string | null })[] }).rows;
    expect(rows.find((r) => r.id === "ben-jones-2027-01")?.otherClientWarning).toBe(`This draft mentions another client: ${anna.client}`);
  });
  test("a plain draft prints just Updated", async () => {
    expect((await cli("set", "ben-jones-2027-01", "draft=Hi Ben")).stdout).toBe("Updated ben-jones-2027-01");
  });
});

describe("realtime", () => {
  // Waits for a condition; the deadline sits well inside the test's own timeout.
  const until = async (done: () => boolean, ms: number) => {
    for (let waited = 0; !done() && waited < ms; waited += 50) await sleep(50);
  };

  test(
    "a change to days-off.md alone publishes lessons-changed; a dispatch log does not",
    async () => {
      // Prove the watchers are live first (see the test below for why).
      const probe = join(root, "bookings", ".probe");
      for (let tries = 0; signals().length === 0 && tries < 20; tries += 1) {
        writeFileSync(probe, String(tries));
        await until(() => signals().length > 0, 800);
      }
      await sleep(900);
      let quiet = signals().length;
      writeFileSync(join(root, "dispatch-x.md"), "log");
      await sleep(1200);
      expect(signals().length).toBe(quiet);
      writeFileSync(join(root, "days-off.md"), "# Days off\n\n- 2027-01-15: doctor\n");
      await until(() => signals().length > quiet, 10_000);
      expect(signals().length).toBeGreaterThan(quiet);
      quiet = signals().length;
    },
    20_000,
  );

  test(
    "a hand edit of a file publishes exactly one lessons-changed",
    async () => {
      expect(signals()).toHaveLength(0);
      // The OS watcher can take a while to start on a busy machine, and an edit made before
      // it is ready is lost. Touch a scratch file until the first signal proves it is live
      // (the plugin waits 300 ms after the last change, so give each try longer than that)...
      const probe = join(root, "bookings", ".probe");
      for (let tries = 0; signals().length === 0 && tries < 20; tries += 1) {
        writeFileSync(probe, String(tries));
        await until(() => signals().length > 0, 800);
      }
      expect(signals().length).toBeGreaterThan(0);
      // ...then let it go quiet, and count only what the real edit adds.
      await sleep(900);
      const quiet = signals().length;
      const path = join(root, "bookings", "ben-jones-2027-01.md");
      const text = readFileSync(path, "utf8");
      // A burst of file events (as an atomic save makes) must still be one signal.
      for (const [n, sport] of ["ski", "snowboard", "ski"].entries()) {
        writeFileSync(path, text.replace('sport: "snowboard"', `sport: "${sport}"`));
        writeFileSync(`${path}.tmp-x`, "x");
        renameSync(`${path}.tmp-x`, join(root, "bookings", `.moved-${n}`));
      }
      await until(() => signals().length > quiet, 10_000);
      await sleep(900);
      expect(signals().length - quiet).toBe(1);
      const out = (await call("bookings_list")) as { rows: { id: string; sport: string }[] };
      expect(out.rows.find((r) => r.id === "ben-jones-2027-01")?.sport).toBe("ski");
    },
    60_000,
  );

  test("a missing folder asks for configuration and the list says why", async () => {
    const empty = await make(join(root, "nowhere"));
    expect(empty.harness.inspection.needsConfigurationMessages[0]).toContain("No bookings folder");
    await expect(empty.harness.behavior.callRpc("bookings_list", null)).rejects.toThrow("No bookings folder");
    await empty.harness.lifecycle.dispose();
  });
});


describe("Dispatch's commands", () => {
  const realBooking = (id: string, client: string, slots: unknown[]) =>
    writeFileSync(
      join(root, "bookings", `${id}.md`),
      `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\ndraft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
    );
  const daysOff = () => readFileSync(join(root, "days-off.md"), "utf8");

  test("note adds a dated line under ## Notes", async () => {
    const out = await cli("note", "ben-jones-2027-01", "Agreed", "the", "14th,", "no", "time", "yet");
    expect(out.exitCode).toBe(0);
    expect(file("ben-jones-2027-01")).toMatch(/^- \d{4}-\d{2}-\d{2}: Agreed the 14th, no time yet$/m);
    expect((await cli("note", "ben-jones-2027-01")).exitCode).toBe(1);
  });

  test("free prints one line per day with whose lesson and what day off, then time not set", async () => {
    realBooking("tomas-2026-12", "Tomas", [
      { id: "l1", date: "2027-01-14", start: "12:00", status: "booked", sport: "ski", guests: ["g1"] },
      { id: "l2", date: "2027-01-15", start: null, status: "requested", sport: "ski", guests: ["g1"] },
    ]);
    await cli("off", "add", "2027-01-14@15:00-17:00", "doctor");
    const out = await cli("free", "2027-01-14", "2027-01-15");
    expect(out.exitCode).toBe(0);
    expect(out.stdout!.split("\n")).toEqual([
      "Thu 14 Jan: 10:00 free, 12:00 lesson tomas-2026-12 l1 (Tomas), 15:00 off (doctor)",
      "Fri 15 Jan: 10:00 free, 12:00 free, 15:00 free",
      "Fri 15 Jan: time not set for tomas-2026-12 l2 (Tomas)",
    ]);
    const json = JSON.parse((await cli("free", "2027-01-14", "2027-01-14", "--json")).stdout!);
    expect(json.slots).toHaveLength(3);
    expect(json.timeNotSet).toEqual([]);
  });

  test("free refuses 63 days and a bad date", async () => {
    const out = await cli("free", "2027-01-01", "2027-03-04");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain("62 days");
    expect((await cli("free", "2027-01-01")).exitCode).toBe(1);
  });

  // 2027-01-11 is a Monday, 2027-01-15 the Friday of that week.
  const bookedFriday = () => realBooking("tomas-2026-12", "Tomas", [{ id: "l1", date: "2027-01-15", start: "10:00", status: "booked", sport: "ski", guests: ["g1"] }]);
  const monday = async () => (await cli("free", "2027-01-11", "2027-01-17")).stdout!.split("\n").find((l) => l.startsWith("Mon 11 Jan"))!;

  test("free closes the other day of a one_day_per_week pair once one is booked", async () => {
    bookedFriday();
    expect(await monday()).toBe("Mon 11 Jan: 10:00 free, 12:00 free, 15:00 free");
    writeFileSync(join(root, "settings.md"), testSettings("one_day_per_week:\n  days: [mon, fri]\n  prefer: mon\n"));
    expect(await monday()).toContain("10:00 off (Blocked: one of Mon/Fri)");
    expect(((await call("bookings_list")) as { oneDay: unknown }).oneDay).toEqual({ days: ["mon", "fri"], prefer: "mon" });
  });

  test("free says what is wrong with a bad one_day_per_week block and blocks nothing", async () => {
    bookedFriday();
    writeFileSync(join(root, "settings.md"), testSettings("one_day_per_week:\n  days: [mon]\n"));
    const problem = "one_day_per_week days must be two different days, like [mon, fri].";
    expect(await monday()).toBe("Mon 11 Jan: 10:00 free, 12:00 free, 15:00 free");
    expect((await cli("free", "2027-01-11", "2027-01-17")).stdout).toContain(`settings.md: ${problem}`);
    expect(JSON.parse((await cli("free", "2027-01-11", "2027-01-17", "--json")).stdout!).problems).toContain(problem);
    expect(((await call("bookings_list")) as { oneDay: unknown }).oneDay).toBeNull();
  });

  test("off add, list and remove write days-off.md with its header", async () => {
    expect((await cli("off", "list")).stdout).toBe("No days off.");
    expect((await cli("off", "add", "2027-01-15@10:00-14:00", "doctor")).stdout).toBe("Added - 2027-01-15 10:00-14:00: doctor");
    await cli("off", "add", "2027-01-12", "Lou's", "birthday");
    expect(daysOff().startsWith("# Days off\n")).toBe(true);
    expect((await cli("off", "list")).stdout).toBe("- 2027-01-12: Lou's birthday\n- 2027-01-15 10:00-14:00: doctor");
    expect(JSON.parse((await cli("off", "list", "--json")).stdout!).items).toHaveLength(2);
    expect((await cli("off", "remove", "2027-01-15@10:00")).stdout).toBe("Removed the day off on 2027-01-15 at 10:00");
    expect((await cli("off", "remove", "2027-01-12")).exitCode).toBe(0);
    expect((await cli("off", "remove", "2027-01-12")).exitCode).toBe(1);
    expect((await cli("off", "add", "2027-01-15@14:00-10:00", "x")).exitCode).toBe(1);
    expect((await cli("off", "add", "tomorrow", "x")).exitCode).toBe(1);
  });

  test("settings.md: bookings_list and the link use its name, place and time zone", async () => {
    writeFileSync(join(root, "settings.md"), testSettings("name: Ann\nplace: Zermatt\ntime_zone: Europe/Zurich\n"));
    const out = (await call("bookings_list")) as { place: unknown };
    expect(out.place).toEqual({ name: "Ann", place: "Zermatt", timeZone: "Europe/Zurich" });
    const link = (await cli("link", "anna-smith-2027-01", "l1")).stdout!;
    expect(link).toContain("ctz=Europe/Zurich");
    expect(link).toContain("with%20Ann");
  });

  test("no settings.md: the Mac's own zone, no name or place", async () => {
    rmSync(join(root, "settings.md"));
    const out = (await call("bookings_list")) as { place: unknown };
    expect(out.place).toEqual({ name: null, place: null, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  });

  test("link prints the calendar link; a cancelled lesson exits 1 in plain words", async () => {
    realBooking("tomas-2026-12", "Tomas", [
      { id: "l1", date: "2027-01-14", start: "10:00", status: "booked", sport: "ski", guests: ["g1"] },
      { id: "l2", date: "2027-01-15", start: "10:00", status: "cancelled", sport: "ski", guests: ["g1"] },
    ]);
    const ok = await cli("link", "tomas-2026-12", "l1");
    expect(ok.stdout).toContain("dates=20270114T100000/20270114T120000");
    const no = await cli("link", "tomas-2026-12", "l2");
    expect(no.exitCode).toBe(1);
    expect(no.stderr).toBe("Lesson l2 is cancelled: no calendar link");
  });

  test("the usage lists the new commands and not migrate for Dispatch", async () => {
    const help = (await cli("help")).stdout!;
    for (const c of ["bb lessons chat <id>", "bb lessons note <id>", "bb lessons free <from> <to>", "bb lessons off list", "bb lessons off add", "bb lessons off remove", "bb lessons link <id> <lessonId>"]) expect(help).toContain(c);
  });
});

describe("chats on a booking", () => {
  const JID = "120363000001@g.us";
  /** Cara (lead) and Luka, two lessons, no groups yet. */
  const twoPeople = (extra = "") =>
    writeFileSync(
      join(root, "bookings", "cara-2026-12.md"),
      `---\nformat: 2\nclient: "Cara"\nwhatsapp: "+44 7700 900456"\nsport: "ski"\nguests: [{"id":"g1","name":"Cara","whatsapp":"+44 7700 900456","level":null},{"id":"g2","name":"Luka","whatsapp":"+999 555 000002","level":null}]\nslots: [{"id":"l1","date":null,"start":null,"status":"requested","sport":"ski","guests":["g1","g2"]}]\ndraft: null\nemail: null\nsample: false\n${extra}created: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
    );
  type Out = Row & { groups: { id: string; jid: string; name: string }[]; chat: string | null; draft_chat: string | null; reply_to: unknown };

  test("group_link then group_unlink leaves no group and chat null", async () => {
    twoPeople();
    const linked = (await call("group_link", { id: "cara-2026-12", jid: JID, name: `  Zermatt\n Jan ${"x".repeat(200)}` })) as Out;
    expect(linked.groups).toEqual([{ id: "c1", jid: JID, name: `Zermatt Jan ${"x".repeat(108)}` }]);
    await expect(call("group_link", { id: "cara-2026-12", jid: JID, name: "Again" })).rejects.toThrow("This group is already linked to this booking");
    await expect(call("group_link", { id: "cara-2026-12", jid: "447700900456@s.whatsapp.net", name: "Not a group" })).rejects.toThrow();
    expect(((await call("group_link", { id: "cara-2026-12", jid: "120363000002@g.us", name: "   " })) as Out).groups[1]).toEqual({ id: "c2", jid: "120363000002@g.us", name: "WhatsApp group" });
    expect(((await call("chat_use", { id: "cara-2026-12", chat: "c1" })) as Out).chat).toBe("c1");
    const out = (await call("group_unlink", { id: "cara-2026-12", chat: "c1" })) as Out;
    expect(out.groups.map((g) => g.id)).toEqual(["c2"]);
    expect(out.chat).toBeNull();
    expect(out.problems).toEqual([]);
    await expect(call("group_unlink", { id: "cara-2026-12", chat: "c1" })).rejects.toThrow("No linked group c1 on this booking");
    expect(((await call("group_unlink", { id: "cara-2026-12", chat: "c2" })) as Out).groups).toEqual([]);
    expect(file("cara-2026-12")).toContain("groups: []");
    expect(file("cara-2026-12")).toContain("chat: null");
  });

  test("group_unlink with a draft for that group is refused unless forced; forced, the draft and its tag go", async () => {
    twoPeople(`groups: [{"id":"c1","jid":"${JID}","name":"Zermatt Jan"}]\nchat: "c1"\ndraft_chat: "c1"\nreply_to: {"from_me":false,"at":"2026-12-18T10:00:00.000Z","kind":"text","text":"hi","chat":"c1"}\n`);
    await call("booking_patch", { id: "cara-2026-12", patch: { draft: "Hi all", draft_chat: "c1" } });
    const before = file("cara-2026-12");
    await expect(call("group_unlink", { id: "cara-2026-12", chat: "c1" })).rejects.toThrow("There is a draft for this group");
    expect(file("cara-2026-12")).toBe(before);
    const out = (await call("group_unlink", { id: "cara-2026-12", chat: "c1", force: true })) as Out;
    expect(out).toMatchObject({ groups: [], chat: null, draft: null, draft_for: null, draft_chat: null, reply_to: null, problems: [] });
  });

  test("group_unlink keeps a draft that is for another chat", async () => {
    twoPeople(`groups: [{"id":"c1","jid":"${JID}","name":"Zermatt Jan"}]\n`);
    await call("booking_patch", { id: "cara-2026-12", patch: { draft: "Hi Luka", draft_chat: "g2" } });
    const out = (await call("group_unlink", { id: "cara-2026-12", chat: "c1" })) as Out;
    expect(out).toMatchObject({ groups: [], draft: "Hi Luka", draft_chat: "g2" });
  });

  test("chat_use with an unknown key is refused", async () => {
    twoPeople();
    const before = file("cara-2026-12");
    await expect(call("chat_use", { id: "cara-2026-12", chat: "c1" })).rejects.toThrow("No chat c1 on this booking");
    await expect(call("chat_use", { id: "cara-2026-12", chat: "g9" })).rejects.toThrow("No chat g9 on this booking");
    await expect(call("chat_use", { id: "cara-2026-12", chat: "../x" })).rejects.toThrow();
    // The chat already open writes nothing: an old booking's file stays as it was.
    await call("chat_use", { id: "cara-2026-12", chat: "g1" });
    expect(file("cara-2026-12")).toBe(before);
    expect(((await call("chat_use", { id: "cara-2026-12", chat: "g2" })) as Out).chat).toBe("g2");
    expect(file("cara-2026-12")).toContain('chat: "g2"');
  });

  test("lead_set keeps the draft, the open chat and the tag on the old lead's chat", async () => {
    twoPeople(`reply_to: {"from_me":false,"at":"2026-12-18T10:00:00.000Z","kind":"text","text":"hi"}\n`);
    await call("booking_patch", { id: "cara-2026-12", patch: { draft: "Hi Cara" } });
    const out = (await call("lead_set", { id: "cara-2026-12", guest: "g2" })) as Out;
    expect(out).toMatchObject({ client: "Luka", draft: "Hi Cara", draft_chat: "g1", chat: "g1", reply_to: { text: "hi", chat: "g1" }, problems: [] });
    // Already the lead: nothing is pinned or moved.
    twoPeople();
    const same = (await call("lead_set", { id: "cara-2026-12", guest: "g1" })) as Out;
    expect(same).toMatchObject({ chat: null, draft_chat: null, reply_to: null });
  });

  test("lead_set with no draft and no tag pins only the open chat", async () => {
    twoPeople();
    const out = (await call("lead_set", { id: "cara-2026-12", guest: "g2" })) as Out;
    expect(out).toMatchObject({ chat: "g1", draft_chat: null, reply_to: null });
  });

  test("lead_set g2 makes Luka the name in bookings_list", async () => {
    twoPeople();
    await call("lead_set", { id: "cara-2026-12", guest: "g2" });
    const row = ((await call("bookings_list")) as { rows: Row[] }).rows.find((r) => r.id === "cara-2026-12");
    expect(row).toMatchObject({ client: "Luka", whatsapp: "+999 555 000002" });
    expect(row?.guests.map((g) => g.id)).toEqual(["g2", "g1"]);
    expect(row?.slots[0]).toMatchObject({ guests: ["g1", "g2"] });
    await expect(call("lead_set", { id: "cara-2026-12", guest: "g7" })).rejects.toThrow();
  });
});

describe("picking a chat never reorders the list", () => {
  test("chat_use leaves updated as it was", async () => {
    writeFileSync(
      join(root, "bookings", "cara-2026-12.md"),
      `---\nformat: 2\nclient: "Cara"\nwhatsapp: "+44 7700 900456"\nsport: "ski"\nguests: [{"id":"g1","name":"Cara","whatsapp":"+44 7700 900456","level":null},{"id":"g2","name":"Luka","whatsapp":"+999 555 000002","level":null}]\nslots: []\ndraft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
    );
    const out = (await call("chat_use", { id: "cara-2026-12", chat: "g2" })) as Row & { chat: string; updated: string };
    expect(out.chat).toBe("g2");
    expect(out.updated).toBe("2026-12-18T08:00:00Z");
    expect(file("cara-2026-12")).toContain('updated: "2026-12-18T08:00:00Z"');
    // Linking a group is a normal change: it does move updated.
    await call("group_link", { id: "cara-2026-12", jid: "120363000001@g.us", name: "Zermatt Jan" });
    expect(file("cara-2026-12")).not.toContain('updated: "2026-12-18T08:00:00Z"');
  });
});

describe("a fresh install: every plugin setting empty", () => {
  const NO_FOLDER = "Pick your lessons folder: in bb, open Plugins, Lessons, Settings, and set Lessons folder to the folder you copied from template/.";
  let fresh: ReturnType<typeof createFakePluginHost>;
  let spawned: number;
  beforeEach(async () => {
    spawned = 0;
    const threads = { spawn: () => ((spawned += 1), { id: "thr_x" }) };
    fresh = createFakePluginHost({ pluginId: "lessons", dataDir: mkdtempSync(join(tmpdir(), "lessons-data-")), sdk: { threads } } as unknown as Parameters<typeof createFakePluginHost>[0]);
    await plugin(fresh.bb);
  });
  afterEach(async () => {
    await fresh.harness.lifecycle.dispose();
  });

  test("the page says to pick the lessons folder, and nothing throws", async () => {
    const out = (await fresh.harness.behavior.callRpc("bookings_list", null)) as { rows: unknown[]; blocked: string | null; rules: unknown; daysOff: unknown[] };
    expect(out).toMatchObject({ rows: [], blocked: NO_FOLDER, rules: null, daysOff: [] });
    expect(fresh.harness.inspection.needsConfigurationMessages).toContain(NO_FOLDER);
  });
  test("bb lessons commands print the same words", async () => {
    for (const argv of [["list"], ["show", "anna-smith-2027-01"], ["free", "2027-01-10", "2027-01-12"]]) {
      expect(await fresh.harness.behavior.runCli(argv), argv.join(" ")).toMatchObject({ exitCode: 1, stderr: NO_FOLDER });
    }
  });
  test("the Agent starts nothing", async () => {
    await expect(fresh.harness.behavior.callRpc("dispatch_send", { id: "anna-smith-2027-01", text: "Hi" })).rejects.toThrow(NO_FOLDER);
    expect(spawned).toBe(0);
  });
});
