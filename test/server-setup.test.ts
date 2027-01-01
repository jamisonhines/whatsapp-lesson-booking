// bb lessons setup and bb lessons setup page through the plugin itself.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import plugin, { type PluginDeps } from "../server";
import { newRepair } from "../src/repair";
import { writeRepair } from "../src/repair-file";
import { PART_IDS, type Part } from "../src/setup-parts";

const AIR = "host_air1";
let base: string;
let host: ReturnType<typeof createFakePluginHost>;
let calls: { method: string; input: unknown }[];
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "lessons-setup-"));
  calls = [];
});
afterEach(async () => {
  await host.harness.lifecycle.dispose();
  rmSync(base, { recursive: true, force: true });
});
async function start(settings: Record<string, unknown> = {}, deps: PluginDeps = {}) {
  host = createFakePluginHost({
    pluginId: "lessons",
    dataDir: join(base, "data"),
    settings: { dispatchWorkspace: join(base, "agent"), ...settings },
    experimental_callHostRpc: async (c: { method: string; input: unknown }) => {
      calls.push(c);
      throw new Error("WhatsApp's database can't be opened on this Mac.");
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  const { sdk } = host.harness.inspection;
  sdk.stub("hosts.list", async () => [{ id: AIR, status: "connected" }]);
  sdk.stub("projects.list", async () => [{ id: "proj_test" }]);
  sdk.stub("system.config", async () => ({ primaryHostId: AIR }));
  await plugin(host.bb, { phoneLink: async () => ({ url: null, why: "off" }), claude: async () => "ready", phones: async () => 0, ...deps });
}
const cli = (argv: string[], ctx?: { threadId?: string; cwd?: string }) => host.harness.behavior.runCli(argv, ctx);
const parts = async () => (JSON.parse((await cli(["setup", "--json"])).stdout!) as { parts: Part[] }).parts;
const page = (folder = join(base, "Lessons")) => ["setup", "page", "--folder", folder, "--name", "Robin", "--place", "High Pass", "--time-zone", "Europe/Zurich", "--currency", "EUR", "--minutes", "60", "--starts", "09:00,10:00", "--prices", "80,100"];

test("with nothing set: nine lines, all off, and the help works too", async () => {
  await start();
  expect(await parts()).toEqual(PART_IDS.map((id) => ({ id, state: "off", missing: expect.any(String) })));
  const out = await cli(["setup"]);
  expect(out.exitCode).toBe(0);
  expect(out.stdout!.split("\n").map((l) => l.split(/\s+/)[0])).toEqual([...PART_IDS]);
  for (const argv of [["help"], ["--help"], []]) expect(await cli(argv)).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("bb lessons setup page --folder") });
  expect(await cli(["setup", "page", "--help"])).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("--from-3") });
  expect(await cli(["setup", "phone"])).toMatchObject({ exitCode: 1 });
});

test("the page from the answers: made, set, and done after a reload", async () => {
  await start();
  const out = await cli(page());
  expect(out).toMatchObject({ exitCode: 0, stdout: expect.stringMatching(/Run next: bb plugin reload lessons\n/) });
  const folder = join(base, "Lessons");
  // The setting is the plugin's own work: the page part finds the folder now.
  expect((await parts()).find((p) => p.id === "page")).toEqual({ id: "page", state: "started", missing: expect.stringContaining("bb plugin reload lessons") });
  await host.harness.lifecycle.dispose();
  await start({ lessonsPath: folder });
  expect((await parts()).find((p) => p.id === "page")).toMatchObject({ id: "page", state: "done" });
  expect(await cli(["list"])).toMatchObject({ exitCode: 0, stdout: "" });
  // A second one is refused, wherever it would go.
  for (const at of [folder, join(base, "Other")]) expect((await cli(page(at))).exitCode).toBe(1);
  expect(existsSync(join(base, "Other"))).toBe(false);
});

test("refused for the Agent and for a repair, with nothing made", async () => {
  await start();
  mkdirSync(join(base, "agent"));
  expect(await cli(page(), { threadId: "thr_a", cwd: join(base, "agent") })).toMatchObject({ exitCode: 1, stderr: "bb lessons setup page is not the Agent's job." });
  const failure = { hostId: AIR, mac: "MacBook Air", label: "Air", code: "x", step: null, detail: null, at: "2026-12-30T05:00:00.000Z", versions: { whatsapp: null, macos: null, bb: null } };
  const repair = newRepair({ id: "raaaaaaaaaaaa", kind: "plugin", rehearsal: false, failure, worktree: "/tmp/x", branch: "repair/x", base: "b0", macs: [], now: new Date() });
  await writeRepair(join(base, "data", "plugins", "lessons", "data"), { ...repair, threadId: "thr_r" });
  expect(await cli(page(), { threadId: "thr_r" })).toMatchObject({ exitCode: 1, stderr: "bb lessons setup page can't be run by a repair." });
  expect(existsSync(join(base, "Lessons"))).toBe(false);
});

test("bad answers and an odd path are refused in plain words", async () => {
  await start();
  expect(await cli([...page(), "Smith"])).toMatchObject({ exitCode: 1, stderr: expect.stringContaining('"Smith" belongs to no answer') });
  expect(await cli(page("~/Lessons"))).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("~") });
  expect(readdirSync(base).filter((n) => n !== "data" && n !== "agent")).toEqual([]);
});

test("a check that hangs leaves the others, and nothing is sent, synced or written", async () => {
  const room = join(base, "room");
  cpSync(join(__dirname, "..", "template"), room, { recursive: true });
  const md = readFileSync(join(room, "settings.md"), "utf8").replace("name: Alex", "name: Robin").replace("\n---\n\n# My", `\ncalendar:\n  connector: gws\n  account: ${base}\n  lessons_calendar: Lessons\n---\n\n# My`);
  writeFileSync(join(room, "settings.md"), md);
  const asked: string[] = [];
  const connector = new Proxy({}, { get: (_, op) => () => (asked.push(String(op)), new Promise(() => {})) }) as never;
  await start({ lessonsPath: room, readMacs: `${AIR}=MacBook Air`, dispatchProject: "proj_test", dispatchHost: AIR }, { connector: () => connector, setupMs: 300 });
  // The plugin's own first sync, at its start.
  await vi.waitFor(() => expect(asked).toContain("list"));
  const before = asked.length;
  const files = () => readdirSync(room, { recursive: true }).map(String).sort();
  const was = files();
  const found = await parts();
  expect(found.map((p) => [p.id, p.state])).toEqual([["whatsapp", "started"], ["page", "done"], ["calendar", "started"], ["sending", "started"], ["drafts", "off"], ["agent", "done"], ["phone", "off"], ["instructors", "off"], ["check", "off"]]);
  expect(found[2]).toMatchObject({ missing: expect.stringContaining("gave no answer") });
  expect(asked.slice(before)).toEqual(["calendars"]);
  expect(new Set(calls.map((c) => c.method))).toEqual(new Set(["readGroup", "status"]));
  expect(calls.find((c) => c.method === "readGroup")?.input).toEqual({ jid: "00000@g.us", limit: 1 });
  expect(files()).toEqual(was);
  expect(readFileSync(join(room, "settings.md"), "utf8")).toBe(md);
  expect(JSON.stringify(found)).not.toMatch(/7700|@|Giorgi|Nika|Anna|Ben/);
});
