// create_start, create_check and create_checked through the plugin (make-groups Task 5), with a
// fake host entry on each Mac: what it says about itself, the create call and the sender's result.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import plugin, { rpcContract } from "../server";
import type { CreateResultOut, MacState } from "../src/send-contract";
import { newCreateId, type CreateRow } from "../src/creates";
import { testSettings } from "./helpers/rules";

const AIR = "host_air1";
const PRO = "host_pro1";
const GJID = "120363000000000001@g.us";
const OK: MacState = {
  idleSeconds: 600, locked: false, displayAsleep: false, onPower: true, whatsappRunning: true, whatsappVersion: "27.1.19",
  versionProven: true, senderInstalled: true, senderFresh: true, senderBusy: false, axTrusted: true, allowJids: null, groups: false, allowGroups: null, create: true, createProven: true,
};
type Mac = { status?: MacState | Error; create?: Error | "hang"; result?: CreateResultOut | Error };
let root: string;
let data: string;
let fake: ReturnType<typeof createFakePluginHost>;
let macs: Record<string, Mac>;

const GUESTS = [
  { id: "g1", name: "SNOWBOX.CO", whatsapp: "+999 555 010 559", level: null },
  { id: "g2", name: "Mom", whatsapp: "+1 555 555 0122", level: null },
  { id: "g3", name: "Nino", whatsapp: null, level: null },
];
const booking = (id: string, guests: unknown[] = GUESTS) =>
  writeFileSync(
    join(root, "bookings", `${id}.md`),
    `---\nformat: 2\nclient: "SNOWBOX.CO"\nwhatsapp: "+999 555 010 559"\nsport: "ski"\nguests: ${JSON.stringify(guests)}\nslots: []\ndraft: null\nemail: null\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );

async function start(): Promise<void> {
  fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs: `${AIR}=MacBook Air,${PRO}=MacBook Pro` },
    experimental_callHostRpc: async (c: { method: string; hostId: string; input: unknown }) => {
      const m = macs[c.hostId];
      if (m === undefined) throw new Error("not connected");
      const v = c.method === "status" ? m.status : c.method === "createResult" ? (m.result ?? { state: "pending" }) : c.method === "create" ? m.create : undefined;
      if (v === "hang") return new Promise(() => undefined);
      if (v instanceof Error) throw v;
      if (c.method === "create") return { handed: true };
      if (v === undefined) throw new Error(`no fake for ${c.method}`);
      return v;
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(fake.bb);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "lessons-create-"));
  data = mkdtempSync(join(tmpdir(), "lessons-data-"));
  mkdirSync(join(root, "bookings"));
  writeFileSync(join(root, "settings.md"), testSettings());
  writeFileSync(join(root, "CONTEXT.md"), "# Room\n\n## Price list (locked)\n\n| 1 | $110 | $100 |\n");
  booking("van-2026-12");
  macs = { [AIR]: { status: OK }, [PRO]: { status: OK } };
  await start();
});

afterEach(async () => {
  await fake.harness.lifecycle.dispose();
});

const call = (method: string, input: unknown = null) => fake.harness.behavior.callRpc(method, input);
const creates = () => fake.harness.inspection.experimental_hostRpcCalls.filter((c) => c.method === "create");
const rows = (): CreateRow[] => {
  try {
    return readdirSync(join(data, "plugins", "lessons", "data", "creates")).map((f) => JSON.parse(readFileSync(join(data, "plugins", "lessons", "data", "creates", f), "utf8")) as CreateRow);
  } catch {
    return [];
  }
};
const file = () => readFileSync(join(root, "bookings", "van-2026-12.md"), "utf8");
const until = async (check: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const go = (over: Record<string, unknown> = {}) => call("create_start", { booking: "van-2026-12", name: "Lessons test", guests: ["g1", "g2"], ...over });
const made = (id: string): CreateResultOut => ({ create_id: id, state: "made", code: null, pressed: 1, group_jid: GJID, left_open: false, finished: new Date().toISOString() });

describe("create_start", () => {
  test("happy path: one job to the Air with the numbers as +digits; made links the group, opens it, and notes it", async () => {
    const out = (await go()) as { row: CreateRow };
    expect(out.row).toMatchObject({ state: "handed", hostId: AIR, mac: "MacBook Air", name: "Lessons test", guests: ["g1", "g2"], dry: false });
    expect(out.row.create_id).toMatch(/^g[a-z2-7]{20}$/);
    expect(creates()).toHaveLength(1);
    const input = creates()[0].input as Record<string, unknown>;
    expect(input).toMatchObject({ create_id: out.row.create_id, name: "Lessons test", members: ["+999555010559", "+15555550122"] });
    expect(input).not.toHaveProperty("dry");
    expect(typeof input.issued_at).toBe("string");
    macs[AIR].result = made(out.row.create_id);
    await until(() => rows()[0]?.state === "made");
    await until(() => file().includes("Made WhatsApp group Lessons test with SNOWBOX.CO and Mom from the MacBook Air"));
    expect(file()).toContain(GJID);
    expect(file()).toMatch(/chat: "?c1"?/);
    expect(rows()[0]).toMatchObject({ group_jid: GJID, left_open: false });
    const check = (await call("create_check", { booking: "van-2026-12" })) as { row: CreateRow | null };
    expect(check.row?.state).toBe("made");
  });

  test.each([
    [{ guests: ["g3"] }, "Nino has no WhatsApp number with a country code."],
    [{ guests: ["g9"] }, "g9 isn't on this booking."],
    [{ guests: ["g1", "g1"] }, "A person is ticked twice."],
    [{ guests: [] }, "Tick at least one person."],
    [{ name: "   " }, "Give the group a name."],
    [{ name: "a".repeat(101) }, "A group name is 100 characters at most."],
    [{ name: "two\nlines" }, "A group name is one line."],
  ])("refuses %j", async (over, words) => {
    await expect(go(over)).rejects.toThrow(words);
    expect(creates()).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  test("10 people are refused", async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ id: `g${i + 1}`, name: `P${i + 1}`, whatsapp: `+99955501050${i}`, level: null }));
    booking("big-2026-12", many);
    await expect(call("create_start", { booking: "big-2026-12", name: "Big", guests: many.map((g) => g.id) })).rejects.toThrow("A group has 9 people at most, plus you.");
  });

  test("the Air with create off: the Pro makes it; both off: the reason per Mac", async () => {
    macs[AIR].status = { ...OK, create: false };
    expect(((await go()) as { row: CreateRow }).row.hostId).toBe(PRO);
    booking("two-2026-12");
    macs[PRO].status = { ...OK, create: false };
    await expect(call("create_start", { booking: "two-2026-12", name: "X", guests: ["g1"] })).rejects.toThrow("MacBook Air not set up to make groups yet, MacBook Pro not set up to make groups yet.");
  });

  test("only a Mac in use: ask first, and the confirmed Mac makes it", async () => {
    macs[AIR].status = { ...OK, idleSeconds: 5 };
    macs[PRO].status = { ...OK, locked: true };
    const ask = (await go()) as { ask: { hostId: string; question: string } };
    expect(ask.ask).toMatchObject({ hostId: AIR, question: "Make the group from the MacBook Air? It takes over WhatsApp for about 30 seconds." });
    expect(creates()).toHaveLength(0);
    expect(((await go({ confirm: AIR })) as { row: CreateRow }).row.hostId).toBe(AIR);
  });

  test("Review Focus 5: a repeat while handed returns the same row and writes one job; two taps at once make one job", async () => {
    const [a, b] = await Promise.allSettled([go(), go()]);
    const ok = [a, b].filter((r) => r.status === "fulfilled");
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const first = (ok[0] as PromiseFulfilledResult<{ row: CreateRow }>).value.row;
    const again = (await go()) as { row: CreateRow };
    expect(again.row.create_id).toBe(first.create_id);
    expect(creates()).toHaveLength(1);
    expect(rows()).toHaveLength(1);
  });

  test("the create call fails: unknown no_reply, never tried on the Pro, the booking locks until I checked after 7 minutes", async () => {
    macs[AIR].create = new Error("timed out");
    const out = (await go()) as { row: CreateRow };
    expect(out.row).toMatchObject({ state: "unknown", code: "no_reply" });
    expect(creates().map((c) => c.hostId)).toEqual([AIR]);
    await expect(go()).rejects.toThrow("A group may have been made. Check WhatsApp, then tap I checked.");
    await expect(call("create_checked", { create_id: out.row.create_id })).rejects.toThrow(/^.*Wait until \d\d:\d\d, then check WhatsApp\./);
    const p = join(data, "plugins", "lessons", "data", "creates", `${out.row.create_id}.json`);
    // a slow walk can press Create late in the job's 300 s, plus the DB proof: 6.5 min is still too early
    writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), createdAt: new Date(Date.now() - 6.5 * 60_000).toISOString() }));
    await expect(call("create_checked", { create_id: out.row.create_id })).rejects.toThrow(/Wait until/);
    writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), createdAt: new Date(Date.now() - 7.5 * 60_000).toISOString() }));
    const checked = (await call("create_checked", { create_id: out.row.create_id })) as { row: CreateRow };
    expect(checked.row.state).toBe("checked");
    macs[AIR].create = undefined;
    expect(((await go()) as { row: CreateRow }).row.state).toBe("handed");
  });

  test("a result of unknown with left_open keeps it; failed codes come through", async () => {
    const out = (await go()) as { row: CreateRow };
    macs[AIR].result = { create_id: out.row.create_id, state: "unknown", code: "create_db_members_mismatch", pressed: 1, group_jid: null, left_open: true, finished: new Date().toISOString() };
    await until(() => rows()[0]?.state === "unknown");
    expect(rows()[0]).toMatchObject({ left_open: true, code: "create_db_members_mismatch" });
    expect(file()).not.toContain("Made WhatsApp group");
  });

  test("the RPC never makes a dry or a forced job: dry in the input is dropped", async () => {
    await go({ dry: true });
    expect(creates()[0].input).not.toHaveProperty("dry");
    expect(Object.keys(rpcContract).filter((k) => /create/.test(k)).sort()).toEqual(["create_check", "create_checked", "create_start"]);
  });
});

describe("restart", () => {
  test("a row still handing becomes unknown stopped_mid_create, never handed again", async () => {
    await fake.harness.lifecycle.dispose();
    const id = newCreateId();
    mkdirSync(join(data, "plugins", "lessons", "data", "creates"), { recursive: true });
    const r: CreateRow = { create_id: id, booking: "van-2026-12", name: "X", guests: ["g1"], mac: "MacBook Air", hostId: AIR, dry: false, state: "handing", code: null, group_jid: null, left_open: false, createdAt: new Date().toISOString() };
    writeFileSync(join(data, "plugins", "lessons", "data", "creates", `${id}.json`), JSON.stringify(r));
    await start();
    await until(() => rows()[0]?.state === "unknown");
    expect(rows()[0].code).toBe("stopped_mid_create");
    expect(creates()).toHaveLength(0);
  });
});

describe("bb lessons group make-test", () => {
  const cli = (...argv: string[]) => fake.harness.behavior.runCli(argv);
  test("a dry create on the named Mac, past its idle time and version, with the default name and every guest with a number", async () => {
    macs[PRO].status = { ...OK, idleSeconds: 3, createProven: false };
    writeFileSync(join(root, "settings.md"), testSettings("place: Zermatt\n"));
    const r = await cli("group", "make-test", "van-2026-12", "pro");
    expect(r.exitCode).toBe(0);
    expect(creates()).toHaveLength(1);
    expect(creates()[0]).toMatchObject({ hostId: PRO, input: { name: "SNOWBOX.CO, Zermatt lessons", members: ["+999555010559", "+15555550122"], dry: true } });
    expect(rows()[0]).toMatchObject({ dry: true, state: "handed" });
    const id = rows()[0].create_id;
    expect(r.stdout).toContain(id);
    macs[PRO].result = { create_id: id, state: "dry", code: null, pressed: 0, group_jid: null, left_open: false, finished: new Date().toISOString() };
    await until(() => rows()[0]?.state === "dry");
    const res = await cli("group", "make-test", "van-2026-12", "--result", id);
    expect(res.stdout).toContain("dry");
    // A dry run never locks the booking and is not the page's row.
    expect(((await call("create_check", { booking: "van-2026-12" })) as { row: CreateRow | null }).row).toBeNull();
  });
  test("no Mac named, or one that isn't set, is refused in plain words and nothing is created", async () => {
    for (const argv of [["group", "make-test", "van-2026-12"], ["group", "make-test", "van-2026-12", "--name", "Practice"]]) {
      const r = await cli(...argv);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('Say which Mac, for example "bb lessons group make-test <id> air"');
    }
    const r = await cli("group", "make-test", "van-2026-12", "imac");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('No Mac called "imac" in "Macs to read WhatsApp from". Your Macs: MacBook Air, MacBook Pro.');
    expect(creates()).toHaveLength(0);
  });
  test("--name and --guests are used", async () => {
    await cli("group", "make-test", "van-2026-12", "air", "--name", "Practice", "--guests", "g1");
    expect(creates()[0].input).toMatchObject({ name: "Practice", members: ["+999555010559"], dry: true });
  });
});

describe("booking_add (the page's + button)", () => {
  const read = (id: string) => readFileSync(join(root, "bookings", `${id}.md`), "utf8").replace(/^(created|updated): .*$/gm, "$1: T");

  test("makes the same file `bb lessons add` makes", async () => {
    const byPage = (await call("booking_add", { client: " Zed Zulu ", whatsapp: "+999 555 000 111", sport: "snowboard" })) as { id: string };
    const byCli = await fake.harness.behavior.runCli(["add", "Zed", "Zulu", "--sport", "snowboard", "--whatsapp", "+999 555 000 111", "--json"]);
    const other = JSON.parse(byCli.stdout!) as { id: string };
    expect(byPage.id).toMatch(/^zed-zulu-\d{4}-\d{2}$/);
    expect(other.id).toBe(`${byPage.id}-2`);
    expect(read(byPage.id)).toBe(read(other.id));
    expect(fake.harness.inspection.realtimeSignals.filter((s) => s.channel === "lessons-changed").length).toBeGreaterThanOrEqual(2);
  });

  test("no number is fine; a blank name is refused", async () => {
    const out = (await call("booking_add", { client: "Ann", whatsapp: null, sport: "ski" })) as { id: string };
    expect(read(out.id)).toContain("whatsapp: null");
    const before = readdirSync(join(root, "bookings"));
    await expect(call("booking_add", { client: "   ", whatsapp: null, sport: "ski" })).rejects.toThrow("Give the client a name");
    expect(readdirSync(join(root, "bookings"))).toEqual(before);
  });
});
