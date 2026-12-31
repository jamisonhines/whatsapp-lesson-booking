// people_find and bb lessons whatsapp find through the plugin, with a fake host entry on each Mac
// answering listPeople. Names and numbers here are made up.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import plugin from "../server";
import type { PeopleRead, PersonRow } from "../src/chat";
import { WHATSAPP_OFF } from "../src/chat";
import type { FoundPerson } from "../src/people";
import { testSettings } from "./helpers/rules";

/** While set, a read of settings.md waits for it: a test changes the plugin settings in that gap. */
const gate = vi.hoisted(() => ({ settingsMd: null as { reached: () => void; open: Promise<void> } | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = (async (path: unknown, ...rest: unknown[]) => {
    const g = gate.settingsMd;
    if (g !== null && String(path).endsWith("settings.md")) {
      gate.settingsMd = null;
      g.reached();
      await g.open;
    }
    return (real.readFile as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as typeof real.readFile;
  return { ...real, default: { ...real, readFile }, readFile };
});

const AIR = "host_air1";
const PRO = "host_pro1";
const READ_MACS = `${AIR}=MacBook Air,${PRO}=MacBook Pro`;
let root: string;
let data: string;
let fake: ReturnType<typeof createFakePluginHost>;
/** What each Mac's listPeople answers; undefined: not connected. */
let lists: Record<string, PeopleRead | Error | undefined>;

const T0 = "2026-12-20T10:00:00.000Z";
const T1 = "2026-12-21T10:00:00.000Z";
const T2 = "2026-12-22T10:00:00.000Z";
const person = (phone: string, name: string | null, nameKind: PersonRow["nameKind"], lastAt: string | null): PersonRow => ({ phone, name, nameKind, lastAt });
const listOf = (...people: PersonRow[]): PeopleRead => ({ people, dropped: 0, noNumber: 0 });

const bookingFile = (id: string, client: string, whatsapp: string, dates: string[]) =>
  writeFileSync(
    join(root, "bookings", `${id}.md`),
    `---\nformat: 2\nclient: "${client}"\nwhatsapp: "${whatsapp}"\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":"${whatsapp}","level":null}]\nslots: ${JSON.stringify(
      dates.map((date, i) => ({ id: `l${i + 1}`, date, start: "10:00", status: "requested", sport: "ski", guests: ["g1"] })),
    )}\ndraft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );

async function start(readMacs = READ_MACS): Promise<void> {
  fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs },
    experimental_callHostRpc: async (c: { method: string; hostId: string; input: unknown }) => {
      if (c.method !== "listPeople") throw new Error(`no fake for ${c.method}`);
      const v = lists[c.hostId];
      if (v === undefined) throw new Error("not connected");
      if (v instanceof Error) throw v;
      return v;
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  fake.harness.inspection.sdk.stub("hosts.list", async () => [
    { id: AIR, status: "connected" },
    { id: PRO, status: "connected" },
  ]);
  await plugin(fake.bb);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lessons-people-"));
  data = mkdtempSync(join(tmpdir(), "lessons-people-data-"));
  mkdirSync(join(root, "bookings"));
  writeFileSync(join(root, "settings.md"), testSettings("time_zone: Asia/Dubai\n"));
  writeFileSync(join(root, "instructors.md"), `---\ndefault_percent: 20\ninstructors:\n  - id: nino\n    name: Nino\n    whatsapp: "+999 555 010 303"\n---\n\n# Instructors\n`);
  bookingFile("ben-2027-01", "Ben Doe", "+999 555 010 202", ["2027-01-10"]);
  lists = {
    [AIR]: listOf(person("999555010101", "Ana Bera", "push", T1), person("999555010202", "Ben Doe", "saved", T0)),
    [PRO]: listOf(person("999555010101", "Ana B", "saved", T0), person("999555010303", null, "number", T2)),
  };
});

afterEach(async () => {
  gate.settingsMd = null;
  await fake.harness.lifecycle.dispose();
});

const call = (method: string, input: unknown) => fake.harness.behavior.callRpc(method, input);
const find = (q: string, booking?: string) => call("people_find", booking === undefined ? { q } : { q, booking }) as Promise<{ whatsapp: "off" | "on"; rows: FoundPerson[]; note: string | null }>;
const listCalls = () => fake.harness.inspection.experimental_hostRpcCalls.filter((c) => c.method === "listPeople");
const cli = (...argv: string[]) => fake.harness.behavior.runCli(argv);
const logs = () => JSON.stringify(fake.harness.inspection.logEntries);

describe("people_find", () => {
  test("people_find is off with no Macs and reads nothing", async () => {
    await start("");
    expect(await find("")).toEqual({ whatsapp: "off", rows: [], note: null });
    expect(await find("ana", "ben-2027-01")).toEqual({ whatsapp: "off", rows: [], note: null });
    expect(fake.harness.inspection.experimental_hostRpcCalls).toEqual([]);
  });

  test("an unknown booking id is refused while off too, with no host call", async () => {
    await start("");
    await expect(find("", "nobody-2027-01")).rejects.toThrow();
    expect(fake.harness.inspection.experimental_hostRpcCalls).toEqual([]);
  });

  test("the Macs setting emptied during the call: off, nothing logged", async () => {
    await start();
    // Emptied while the call reads settings.md, after its own look at the setting.
    let open = () => {};
    const reached = new Promise<void>((resolve) => {
      gate.settingsMd = { reached: resolve, open: new Promise<void>((r) => (open = r)) };
    });
    const out = find("");
    await reached;
    await fake.harness.behavior.setSettings({ readMacs: "" });
    open();
    expect(await out).toEqual({ whatsapp: "off", rows: [], note: null });
    expect(fake.harness.inspection.experimental_hostRpcCalls).toEqual([]);
    expect(logs()).not.toContain("people list read");
  });

  test("people_find asks every Mac and merges", async () => {
    await start();
    const out = await find("");
    expect(listCalls().map((c) => [c.hostId, c.input])).toEqual([
      [AIR, {}],
      [PRO, {}],
    ]);
    expect(out.whatsapp).toBe("on");
    expect(out.note).toBeNull();
    expect(out.rows).toEqual([
      { name: null, nameKind: "number", phone: "+999555010303", lastAt: T2, bookings: [], instructor: { id: "nino", name: "Nino" }, onThis: false },
      { name: "Ana B", nameKind: "saved", phone: "+999555010101", lastAt: T1, bookings: [], instructor: null, onThis: false },
      { name: "Ben Doe", nameKind: "saved", phone: "+999555010202", lastAt: T0, bookings: [{ id: "ben-2027-01", client: "Ben Doe" }], instructor: null, onThis: false },
    ]);
    // Typing reads the kept list, not the Macs.
    expect((await find("ben")).rows.map((r) => r.name)).toEqual(["Ben Doe"]);
    expect((await find("ben", "ben-2027-01")).rows[0].onThis).toBe(true);
    expect(listCalls()).toHaveLength(2);
  });

  test("turning the setting off drops the list: on again reads again", async () => {
    await start();
    await find("");
    expect(listCalls()).toHaveLength(2);
    await fake.harness.behavior.setSettings({ readMacs: "" });
    expect((await find("")).whatsapp).toBe("off");
    await fake.harness.behavior.setSettings({ readMacs: READ_MACS });
    await find("");
    expect(listCalls()).toHaveLength(4);
  });

  test("an unknown booking id is refused as other booking calls refuse it, before any read", async () => {
    await start();
    const other = await call("chat_counts", { id: "nobody-2027-01" }).then(() => "no error", (e: Error) => e.message);
    expect(other).not.toBe("no error");
    await expect(find("", "nobody-2027-01")).rejects.toThrow(other);
    expect(listCalls()).toEqual([]);
  });

  test("a booking made after the list was read is tagged at once", async () => {
    await start();
    expect((await find("ana")).rows[0].bookings).toEqual([]);
    const { id } = (await call("booking_add", { client: "Ana Bera", whatsapp: "+999 555 010 101", sport: "ski" })) as { id: string };
    const again = await find("ana", id);
    expect(again.rows[0]).toMatchObject({ phone: "+999555010101", bookings: [{ id, client: "Ana Bera" }], onThis: true });
    expect(listCalls()).toHaveLength(2);
  });

  test("one Mac failed: rows plus the note", async () => {
    lists[PRO] = new Error("WhatsApp's database is busy.");
    await start();
    const out = await find("");
    expect(out.rows.map((r) => r.phone)).toEqual(["+999555010101", "+999555010202"]);
    expect(out.note).toBe("Only the MacBook Air's chats are shown (the MacBook Pro couldn't be read).");
    // The CLI: no match is still no match, the note on stderr.
    expect(await cli("whatsapp", "find", "zed")).toMatchObject({ exitCode: 0, stdout: 'No chat matches "zed".', stderr: out.note });
  });

  test("no Mac could be read: the CLI says so, not no match", async () => {
    lists[AIR] = new Error("WhatsApp's database is busy.");
    lists[PRO] = new Error("WhatsApp's database is busy.");
    await start();
    expect(await cli("whatsapp", "find", "ana")).toMatchObject({ exitCode: 1, stderr: "Couldn't read WhatsApp on the MacBook Air or the MacBook Pro (WhatsApp's database is busy.)." });
  });

  test("nothing from the list is logged", async () => {
    lists[PRO] = new Error("WhatsApp's database is busy.");
    await start();
    await find("");
    await cli("whatsapp", "find", "ana");
    expect(logs()).toContain("people list read: MacBook Air 2 rows, MacBook Pro failed");
    for (const secret of ["Ana", "Bera", "Ben Doe", "999555010101", "999555010202", "999 555"]) expect(logs()).not.toContain(secret);
  });
});

describe("bb lessons whatsapp find", () => {
  test("the CLI prints at most 10 lines and no full list", async () => {
    lists[AIR] = listOf(...Array.from({ length: 15 }, (_, i) => person(`99955501${String(i + 10).padStart(4, "0")}`, `Ana ${String(i + 1).padStart(2, "0")}`, "saved", `2026-12-${String(i + 10)}T10:00:00.000Z`)));
    lists[PRO] = listOf(person("999555010202", "Ben Doe", "saved", T0), person("999555010303", null, "number", null));
    await start();
    const out = await cli("whatsapp", "find", "ana");
    expect(out.exitCode).toBe(0);
    const lines = (out.stdout ?? "").split("\n");
    expect(lines).toHaveLength(10);
    expect(lines[0]).toBe("Ana 15  +999555010024  2026-12-24");
    expect(out.stdout).not.toContain("Ben Doe");
    const json = await cli("whatsapp", "find", "ana", "--json");
    expect((JSON.parse(json.stdout ?? "") as FoundPerson[]).map((r) => r.name)).toEqual(lines.map((l) => l.split("  ")[0]));
    // Tags, and a chat with no name or messages.
    expect((await cli("whatsapp", "find", "ben")).stdout).toBe("Ben Doe  +999555010202  2026-12-20  On a booking");
    expect((await cli("whatsapp", "find", "999555010303")).stdout).toBe("+999555010303  +999555010303  no messages  Instructor");
    expect((await cli("whatsapp", "find", "zed")).stdout).toBe('No chat matches "zed".');
    expect(listCalls()).toHaveLength(2);
  });

  test("the date is the day in settings.md's time zone", async () => {
    // 22:00 UTC is 02:00 the next day in Asia/Dubai.
    lists[AIR] = listOf(person("999555010101", "Ana Bera", "saved", "2026-12-21T22:00:00.000Z"));
    lists[PRO] = listOf();
    await start();
    expect((await cli("whatsapp", "find", "ana")).stdout).toBe("Ana Bera  +999555010101  2026-12-22");
  });

  test("off prints WHATSAPP_OFF and reads nothing", async () => {
    await start("");
    expect((await cli("whatsapp", "find", "ana")).stdout).toBe(WHATSAPP_OFF);
    expect(fake.harness.inspection.experimental_hostRpcCalls).toEqual([]);
  });
});
