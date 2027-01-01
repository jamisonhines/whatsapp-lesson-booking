// A client writes, wired into the server: the minute's look, bb's notification, and opening the chat.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import plugin from "../server";
import { TICK_MS } from "../src/auto/watch";
import { testSettings } from "./helpers/rules";

vi.setConfig({ testTimeout: 30_000 });
const CARA = "9995550101";
let root: string, data: string;
let fake: ReturnType<typeof createFakePluginHost>;
let chat: { at: string; fromMe: boolean };
let sent: unknown[];
let channels: string[] | Error;
let reads: number;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
/** A time zone where it is now about this hour. */
const zoneAt = (hour: number) => {
  let off = hour - new Date().getUTCHours();
  if (off < -12) off += 24;
  if (off > 12) off -= 24;
  return `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;
};
const stateFile = () => join(data, "plugins", "lessons", "data", "client-pushes.json");

async function start(o: { hour?: number; push?: boolean } = {}): Promise<void> {
  writeFileSync(join(root, "settings.md"), testSettings(`time_zone: ${zoneAt(o.hour ?? 13)}\n`));
  fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs: "host_air1=MacBook Air", ...(o.push === undefined ? {} : { clientPush: o.push }) },
    sdk: { plugins: { callRpc: async (input: unknown) => {
      sent.push(input);
      if (channels instanceof Error) throw channels;
      return { ok: true, channels };
    } } },
    experimental_callHostRpc: async (call: { method: string }) => {
      if (call.method === "newest") {
        reads += 1;
        return { chats: [{ key: CARA, ...chat }], readAt: ago(0), partial: false };
      }
      if (call.method !== "readChat") throw new Error(`no fake for ${call.method}`);
      const jid = `${CARA}@s.whatsapp.net`;
      return { chats: [{ jid, name: "Cara" }], messages: [{ id: 1, kind: "text", text: "Hi!", ...chat }], total: 1, newestAt: chat.at, newestJid: jid, readAt: ago(0) };
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(fake.bb, { phoneLink: async () => ({ url: "https://someone.example.com/phone" }) });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lessons-push-"));
  data = mkdtempSync(join(tmpdir(), "lessons-push-data-"));
  mkdirSync(join(root, "bookings"));
  writeFileSync(join(root, "bookings", "cara.md"), `---\nformat: 2\nclient: "Cara"\nwhatsapp: "+${CARA}"\nsport: "ski"\nguests: [{"id":"g1","name":"Cara","whatsapp":"+${CARA}","level":null}]\nslots: []\nsample: false\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`);
  sent = [];
  channels = ["mobile"];
  reads = 0;
  chat = { at: ago(60), fromMe: false };
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(async () => {
  await fake.harness.lifecycle.dispose();
  vi.useRealTimers();
});
/** One minute, and the time its look needs. */
const minute = async () => {
  vi.advanceTimersByTime(TICK_MS);
  await new Promise((r) => setTimeout(r, 150));
};
const writes = () => (chat = { at: new Date(Date.now() + 1000).toISOString(), fromMe: false });

test("a client writes: one notification until the chat is opened, with who and not what", async () => {
  await start();
  await minute();
  expect(sent).toEqual([]); // from before it was first on
  writes();
  await minute();
  await minute();
  expect(sent).toMatchObject([{ pluginId: "push-notifications", method: "notifications.send", input: { title: "Cara wrote" } }]);
  expect(JSON.stringify(sent)).not.toContain("Hi!");
  chat = { at: new Date(Date.now() + 2000).toISOString(), fromMe: false };
  await minute();
  expect(sent).toHaveLength(1);
  await fake.harness.behavior.callRpc("chat_read", { id: "cara" });
  await minute();
  expect(sent).toHaveLength(1); // opened with this message in it
  chat = { at: new Date(Date.now() + 3000).toISOString(), fromMe: false };
  await minute();
  expect(sent).toHaveLength(2);
});

test("none at night, and nothing is read then", async () => {
  await start({ hour: 2 });
  await minute();
  writes();
  await minute();
  expect(sent).toEqual([]);
  expect(reads).toBe(0);
  expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toMatchObject({ told: {} }); // on since tonight: told in the morning
});

test("switched off it reads and keeps nothing", async () => {
  await start({ push: false });
  await minute();
  expect(reads).toBe(0);
  expect(existsSync(stateFile())).toBe(false);
});

test.each([["an error", new Error("down")], ["no channel on", []]])("with %s it is tried three times, and logged once", async (_, answer) => {
  await start();
  await minute();
  channels = answer;
  writes();
  for (let i = 0; i < 6; i += 1) await minute();
  expect(sent).toHaveLength(3);
  expect(fake.harness.inspection.logEntries.filter((l) => JSON.stringify(l).includes("Client notifications"))).toHaveLength(1);
});

test("the phone page is for a signed-in caller only, and the card gets its link", async () => {
  await start();
  const routes = fake.harness.inspection.registrations.httpRoutes;
  expect(routes.map((r) => `${r.method} ${r.path} ${r.auth}`).sort()).toEqual(["GET /apple-180.png local", "GET /icon-192.png local", "GET /icon-512.png local", "GET /icon-maskable-512.png local", "GET /phone local", "GET /phone.webmanifest local"]);
  expect((await fake.harness.behavior.fetchHttp("GET", "/phone")).status).toBe(200);
  expect(await fake.harness.behavior.callRpc("phone_link", null)).toEqual({ url: "https://someone.example.com/phone" });
});
