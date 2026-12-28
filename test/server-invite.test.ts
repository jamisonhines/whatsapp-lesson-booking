// Invite by email through the plugin: a fake calendar, a fake Mac for the chat read,
// and a pinned date (as server-calendar.test.ts).
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import plugin from "../server";
import { draftHash } from "../src/draft-by";
import { fakeConnector, type FakeConnector } from "./fake-connector";
import { TEST_RULES_YAML } from "./helpers/rules";

let root: string;
/** The plugin's own data folder. */
let data: string;
let host: ReturnType<typeof createFakePluginHost> | null;
let fake: FakeConnector;
let chatText: { fromMe: boolean; text: string }[] | Error;

const SETTINGS = (account: string) => `---\nname: Ann\nplace: Zermatt\ntime_zone: Asia/Dubai\n${TEST_RULES_YAML}calendar:\n  connector: gws\n  account: ${account}\n  calendar_id: cal@x\n---\n`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = (method: string, input: unknown = null) => host!.harness.behavior.callRpc(method, input);
const file = (id = ID) => readFileSync(join(root, "bookings", `${id}.md`), "utf8");
const ops = (op: string) => fake.calls.filter((c) => c.op === op).length;
const events = () => [...fake.events_.values()];
const ID = "anna-2027-01";
const EMAIL = "anna@icloud.com";

async function until(ok: () => boolean, ms = 3000): Promise<void> {
  const end = performance.now() + ms;
  while (!ok()) {
    if (performance.now() > end) throw new Error("timed out");
    await sleep(20);
  }
}

type L = { id?: string; date?: string | null; start?: string | null; status?: string; handoff?: unknown };
function booking(o: { id?: string; lessons?: L[]; email?: string | null; draft?: string | null; sample?: boolean; chat?: string } = {}) {
  const slots = (o.lessons ?? [{}]).map((l, n) => ({ id: l.id ?? `l${n + 1}`, date: l.date === undefined ? "2027-01-22" : l.date, start: l.start === undefined ? "10:00" : l.start, status: l.status ?? "offered", sport: "snowboard", guests: ["g1"], ...(l.handoff ? { handoff: l.handoff } : {}) }));
  writeFileSync(
    join(root, "bookings", `${o.id ?? ID}.md`),
    `---\nformat: 2\nclient: "Anna Smith"\nwhatsapp: "+999 555 000001"\nsport: "snowboard"\nguests: [{"id":"g1","name":"Anna Smith","whatsapp":"+999 555 000001","level":null}]\nslots: ${JSON.stringify(slots)}\ndraft: ${JSON.stringify(o.draft ?? null)}\nemail: ${JSON.stringify(o.email === undefined ? EMAIL : o.email)}\nsample: ${o.sample ?? false}\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`,
  );
}

async function begin() {
  host = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs: "host_air1=MacBook Air" },
    experimental_callHostRpc: async (c: { method: string; input: unknown }) => {
      if (c.method !== "readChat") throw new Error(`no fake for ${c.method}`);
      if (chatText instanceof Error) throw chatText;
      const messages = chatText.map((m, n) => ({ id: n + 1, at: "2026-12-20T10:00:00.000Z", kind: "text", ...m }));
      return { chats: [{ jid: "999555000001@s.whatsapp.net", name: "Anna" }], messages, total: messages.length, newestAt: "2026-12-20T10:00:00.000Z", newestJid: "999555000001@s.whatsapp.net", readAt: "2026-12-20T12:00:00.000Z" };
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(host.bb, { connector: () => fake });
  await until(() => ops("list") >= 1).then(() => sleep(100));
  fake.calls.length = 0;
}

type Out = { invited: string[]; already: string[]; failed: { lesson: string; why: string }[]; draft: string; draftText: string };
const press = (over: Record<string, unknown> = {}) => call("calendar_invite", { id: ID, lessons: ["l1"], email: EMAIL, source: "booking", ...over }) as Promise<Out>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00Z") });
  root = mkdtempSync(join(tmpdir(), "lessons-invite-"));
  data = mkdtempSync(join(tmpdir(), "lessons-invite-data-"));
  cpSync(join(__dirname, "fixtures", "bookings"), join(root, "bookings"), { recursive: true });
  writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")));
  fake = fakeConnector();
  chatText = [];
  host = null;
});

afterEach(async () => {
  await host?.harness.lifecycle.dispose();
  vi.useRealTimers();
});

const DRAFT = "Hi Anna! I just sent a calendar invite to anna@icloud.com. Tap Yes in it to confirm your lesson on Fri 22 Jan, 10:00 to 12:00. Until you do, I can't promise the time.";

test("invite on an offered lesson makes its event, adds the guest, saves the draft in the lead's chat, notes it, keeps the event next sync", async () => {
  booking();
  await begin();
  const out = await press();
  expect(out).toEqual({ invited: ["l1"], already: [], failed: [], draft: "saved", draftText: DRAFT });
  expect(events()).toMatchObject([{ marker: `${ID}/l1`, guests: [{ email: EMAIL, answer: "needsAction" }] }]);
  expect(file()).toContain(`draft: ${JSON.stringify(DRAFT)}`);
  // The instructor pressed Invite, so the draft counts as theirs and is never replaced.
  expect(file()).toContain(`draft_by: ${JSON.stringify({ by: "you", hash: draftHash(DRAFT) })}`);
  expect(file()).toMatch(/draft_chat: "?g1"?/);
  expect(file()).toContain(`Calendar invite sent to ${EMAIL} for Fri 22 Jan 10:00`);
  await until(() => ops("list") >= 2, 5000);
  await sleep(200);
  expect(ops("remove")).toBe(0);
  expect(ops("create")).toBe(1);
  expect(events()).toHaveLength(1);
}, 10_000);

test("the invite draft is archived as a template, so the learning run never learns from it", async () => {
  booking();
  await begin();
  expect(await press()).toMatchObject({ draft: "saved" });
  const archive = join(data, "plugins", "lessons", "data", "auto", "archive");
  await until(() => existsSync(archive) && readdirSync(archive).length === 1);
  const entry = JSON.parse(readFileSync(join(archive, readdirSync(archive)[0]), "utf8"));
  expect(entry).toMatchObject({ source: "you", text: DRAFT, template: true });
});

test("source chat: saves the found address to email; refused when the booking already has an email", async () => {
  booking({ email: null });
  await begin();
  expect((await press({ source: "chat" })).invited).toEqual(["l1"]);
  expect(file()).toMatch(/email: "?anna@icloud.com"?\n/);
  await expect(press({ source: "chat", email: "other@ex.com" })).rejects.toThrow(/already has an email/);
  expect(events()[0].guests).toHaveLength(1);
});

test("source booking: refused when the email differs from the booking's (it changed since the page showed it)", async () => {
  booking({ email: "new@ex.com" });
  await begin();
  await expect(press()).rejects.toThrow(/booking's email is not anna@icloud.com/);
  expect(fake.calls).toEqual([]);
});

test("a draft already in the box is kept; the answer says kept-yours and gives the text", async () => {
  booking({ draft: "My own words" });
  await begin();
  const out = await press();
  expect(out).toMatchObject({ invited: ["l1"], draft: "kept-yours", draftText: DRAFT });
  expect(file()).toContain('draft: "My own words"');
  expect(file()).toContain("Calendar invite sent to");
});

test("refused: sample booking, sync off, a requested/cancelled/handed-out/undated lesson, a bad address", async () => {
  booking({ lessons: [{}, { status: "requested" }, { status: "cancelled" }, { handoff: { way: "out", instructor: "nika", percent: 20 } }, { status: "requested", date: null, start: null }, { date: "2030-01-01" }, { status: "done" }, { status: "booked", date: "2026-12-23" }] });
  booking({ id: "sam-2027-01", sample: true });
  await begin();
  await expect(press({ id: "sam-2027-01" })).rejects.toThrow(/Sample booking/);
  await expect(press({ lessons: ["l1", "l2"] })).rejects.toThrow("Anna Smith, Fri 22 Jan 10:00 (snowboard): only an offered or booked lesson can be invited.");
  await expect(press({ lessons: ["l3"] })).rejects.toThrow(/only an offered or booked/);
  await expect(press({ lessons: ["l4"] })).rejects.toThrow(/someone else teaches it/);
  await expect(press({ lessons: ["l5"] })).rejects.toThrow(/Anna Smith, no date/);
  await expect(press({ lessons: ["l6"] })).rejects.toThrow(/too far from today/);
  await expect(press({ lessons: ["l7"] })).rejects.toThrow(/only an offered or booked/);
  await expect(press({ lessons: ["l8"] })).rejects.toThrow("Anna Smith, Wed 23 Dec 10:00 (snowboard): That lesson is in the past: no invite");
  await expect(press({ lessons: ["l9"] })).rejects.toThrow("There is no lesson l9 on this booking.");
  await expect(press({ email: "anna@home" })).rejects.toThrow(/email address/);
  writeFileSync(join(root, "settings.md"), SETTINGS(join(root, "gws")).replace("connector: gws", "connector: off"));
  await expect(press()).rejects.toThrow("Calendar sync is off (settings.md)");
  expect(ops("create") + ops("invite")).toBe(0);
});

test("a booked lesson with no event yet is created by the invite", async () => {
  booking({ lessons: [{ status: "booked" }] });
  fake.failNext("create", "before");
  await begin();
  expect(events()).toHaveLength(0);
  expect((await press()).invited).toEqual(["l1"]);
  expect(events()).toMatchObject([{ guests: [{ email: EMAIL }] }]);
});

test("a lesson moved since the last sync is moved in the calendar before the invite goes", async () => {
  booking({ lessons: [{ status: "booked" }] });
  await begin();
  booking({ lessons: [{ status: "booked", start: "12:00" }] });
  expect((await press()).invited).toEqual(["l1"]);
  expect(fake.calls.filter((c) => c.op === "update" || c.op === "invite").map((c) => c.op)).toEqual(["update", "invite"]);
  expect(events()).toMatchObject([{ startUtc: "2027-01-22T08:00:00Z" }]);
});

test("a failed invite that Google took is reported as sent", async () => {
  booking();
  await begin();
  fake.failNext("invite", "after");
  const out = await press();
  expect(out).toMatchObject({ invited: ["l1"], failed: [], draft: "saved" });
  expect(ops("get")).toBe(1);
});

test("a failed invite Google did not take is a failure, and no draft is saved", async () => {
  booking({ email: null });
  await begin();
  fake.failNext("invite", "before");
  const out = await press({ source: "chat" });
  expect(out).toEqual({ invited: [], already: [], failed: [{ lesson: "l1", why: "Google Calendar (gws) failed: no answer in a minute." }], draft: "kept-yours", draftText: "" });
  expect(file()).toContain("draft: null");
  expect(file()).toContain("email: null");
  expect(file()).not.toContain("Calendar invite sent");
});

test("when the read back fails too, it is a failure that says it may have gone, and the next press sends nothing", async () => {
  booking();
  await begin();
  fake.failNext("invite", "after");
  fake.failNext("get", "before");
  const out = await press();
  expect(out.invited).toEqual([]);
  expect(out.failed[0].why).toMatch(/may have gone/);
  expect((await press()).already).toEqual(["l1"]);
  expect(events()[0].guests).toHaveLength(1);
});

test("a second press while one runs waits and then finds the guest", async () => {
  booking();
  await begin();
  const [a, b] = await Promise.all([press(), press()]);
  expect(a.invited).toEqual(["l1"]);
  expect(b).toMatchObject({ invited: [], already: ["l1"], draftText: "" });
  expect(events().map((e) => e.guests)).toEqual([[{ email: EMAIL, answer: "needsAction" }]]);
  expect(file().match(/Calendar invite sent/g)).toHaveLength(1);
});

test("a sync never runs in the middle of an invite", async () => {
  booking();
  await begin();
  const release = fake.hold("invite");
  const pressed = press();
  await until(() => ops("invite") === 1);
  booking({ id: "other-2027-01", lessons: [{ status: "booked", date: "2027-01-23" }] });
  await sleep(4000);
  expect(ops("list")).toBe(1); // the press's own
  expect(ops("remove")).toBe(0);
  release();
  expect((await pressed).invited).toEqual(["l1"]);
  await until(() => ops("list") >= 2 && events().length === 2, 5000);
  expect(ops("remove")).toBe(0);
  expect(events().find((e) => e.marker === `${ID}/l1`)!.guests).toHaveLength(1);
}, 15_000);

test("invite to all: every offered or booked lesson in the window not yet invited with this address", async () => {
  booking({ lessons: [{ date: "2027-01-23", start: "12:00" }, { status: "booked" }] });
  await begin();
  expect((await press({ lessons: ["l2"] })).invited).toEqual(["l2"]);
  booking({ lessons: [{ date: "2027-01-23", start: "12:00" }, { status: "booked" }, { date: "2027-01-24" }] });
  const out = await press({ lessons: ["l1", "l2", "l3", "l1"] });
  expect(out).toMatchObject({ invited: ["l1", "l3"], already: ["l2"], failed: [] });
  expect(out.draftText).toContain("your lessons on Sat 23 Jan, 12:00 to 14:00 and Sun 24 Jan, 10:00 to 12:00.");
  expect(file()).toContain(`Calendar invite sent to ${EMAIL} for Sat 23 Jan 12:00, Sun 24 Jan 10:00`);
  expect(events().map((e) => e.guests.length)).toEqual([1, 1, 1]);
});

test("calendar_email_find reads only the lead's private chat", async () => {
  booking({ email: null });
  chatText = [{ fromMe: false, text: "Anna@iCloud.com" }, { fromMe: true, text: "mine is alex@x.com" }];
  await begin();
  expect(await call("calendar_email_find", { id: ID })).toEqual({ found: [EMAIL], unreadable: false, note: null });
  const reads = host!.harness.inspection.experimental_hostRpcCalls;
  expect(reads.map((r) => r.method)).toEqual(["readChat"]);
  expect(reads[0].input).toMatchObject({ phone: "999555000001" });
  chatText = new Error("asleep");
  expect(await call("calendar_email_find", { id: ID })).toMatchObject({ found: [], note: expect.stringMatching(/Couldn't read WhatsApp/) });
  booking({ id: "sam-2027-01", sample: true });
  expect(await call("calendar_email_find", { id: "sam-2027-01" })).toEqual({ found: [], unreadable: false, note: "Sample booking: there is no real chat to read." });
});

const RELOADING = "The plugin is reloading: nothing was sent. Try again.";

test("after dispose, a press halfway writes nothing to Google", async () => {
  booking();
  await begin();
  const release = fake.hold("list");
  const pressed = press();
  const refused = expect(pressed).rejects.toThrow(RELOADING);
  await until(() => ops("list") === 1);
  await host!.harness.lifecycle.dispose();
  host = null;
  release();
  await refused;
  expect(ops("create") + ops("update") + ops("invite")).toBe(0);
});

test("disposed between making the event and inviting: no invite goes", async () => {
  booking();
  await begin();
  const release = fake.hold("create");
  const pressed = press();
  const refused = expect(pressed).rejects.toThrow(RELOADING);
  await until(() => ops("create") === 1);
  await host!.harness.lifecycle.dispose();
  host = null;
  release();
  await refused;
  expect(ops("invite")).toBe(0);
});

test("the move before an invite emails nobody when the event has no guest, and everyone on it when it has one", async () => {
  booking({ lessons: [{ status: "booked" }] });
  await begin();
  booking({ lessons: [{ status: "booked", start: "12:00" }] });
  await press();
  expect(fake.calls.filter((c) => c.op === "update").map((c) => c.notify)).toEqual([false]);
  // Now it has a guest; moved again, a second address is invited before the sync has run.
  fake.calls.length = 0;
  booking({ lessons: [{ status: "booked", start: "14:00" }], email: "tom@ex.com" });
  await press({ email: "tom@ex.com" });
  expect(fake.calls.filter((c) => c.op === "update").map((c) => c.notify)).toEqual([true]);
});
