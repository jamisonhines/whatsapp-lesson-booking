// Two instructors pass a lesson on: two servers with a pretend WhatsApp between them. Marek asks, Nino
// is asked. "Sending" is the test's own hand: it takes the words from the box and puts them in the chat.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import plugin from "../server";
import { patchBookingText, type Booking } from "../src/booking";
import { updateLesson } from "../src/lessons";
import { readMessage, writeRequest, type Terms } from "../src/request";
import { BOX_TAKEN, CHANGED_SINCE, GOING_OUT, NOT_IN_CHAT, SAID_NO, WORDS_CHANGED, type RequestView } from "../src/requests";
import { TEST_RULES, testSettings } from "./helpers/rules";

type Name = "marek" | "nino" | "gio";
const NUMBER: Record<Name, string> = { marek: "999555010100", nino: "999555010111", gio: "999555010122" };
const LABEL: Record<Name, string> = { marek: "Marek", nino: "Nino", gio: "Gio" };
type Sent = { from: Name; to: Name; at: string; text: string };
let wa: Sent[];
let clock: number;
let away: Set<Name>;

/** WhatsApp's own: whole seconds, each message a second after the last. */
function deliver(from: Name, to: Name, text: string): void {
  clock = Math.max(clock + 1000, Math.floor(Date.now() / 1000) * 1000 + 1000);
  wa.push({ from, to, at: new Date(clock).toISOString(), text });
}

const ANNA = "anna-moss-2031-01";
const annaFile = (over: { slots?: string; whatsapp?: string | null } = {}) => {
  const whatsapp = over.whatsapp === undefined ? "+44 7700 900123" : over.whatsapp;
  const slots = over.slots ?? JSON.stringify([
    { id: "l1", date: "2031-01-16", start: "12:00", status: "offered", sport: "ski", guests: ["g1"] },
    { id: "l2", date: "2031-01-15", start: "10:00", status: "requested", sport: "ski", guests: ["g1", "g2"], meeting_point: "Ski school desk" },
    { id: "l3", date: null, start: null, status: "requested", sport: "ski", guests: ["g1"] },
    { id: "l4", date: "2031-01-17", start: "10:00", status: "done", sport: "ski", guests: ["g1"] },
  ]);
  return `---\nformat: 2\nclient: "Anna Moss"\nwhatsapp: ${JSON.stringify(whatsapp)}\nsport: "ski"\nguests: ${JSON.stringify([{ id: "g1", name: "Anna Moss", whatsapp, level: "beginner" }, { id: "g2", name: "Bo (son), Jr", whatsapp: "+44 7700 900999", level: null }])}\nslots: ${slots}\ndraft: null\nemail: "anna@example.com"\nsample: false\ncreated: "2026-12-18T08:00:00Z"\nupdated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n\n- 2026-12-18: Secret note\n`;
};

async function person(me: Name, knows: Name[], settings = testSettings(), readMacs = "host_a=Mac") {
  const root = mkdtempSync(join(tmpdir(), `lessons-req-${me}-`));
  const data = mkdtempSync(join(tmpdir(), `lessons-req-data-${me}-`));
  mkdirSync(join(root, "bookings"));
  writeFileSync(join(root, "settings.md"), settings);
  writeFileSync(join(root, "instructors.md"), `---\ndefault_percent: 20\ninstructors:\n${knows.map((k) => `  - {id: ${k}, name: ${LABEL[k]}, whatsapp: "+${NUMBER[k]}"}\n`).join("")}  - {id: nonum, name: Nonum}\n---\n`);
  const fake = createFakePluginHost({
    pluginId: "lessons",
    dataDir: data,
    settings: { lessonsPath: root, readMacs, claudePath: "/nonexistent", draftModel: "sonnet", dispatchWorkspace: join(root, "ws"), dispatchProject: "p", dispatchHost: "h" },
    experimental_callHostRpc: async (c: { method: string; input: { phone: string; limit: number } }) => {
      if (c.method !== "readChat") throw new Error(`no fake for ${c.method}`);
      if (away.has(me)) throw new Error("The Mac is asleep");
      const other = (Object.keys(NUMBER) as Name[]).find((n) => NUMBER[n] === c.input.phone)!;
      const mine = wa.filter((m) => (m.from === me && m.to === other) || (m.from === other && m.to === me));
      const jid = `${c.input.phone}@s.whatsapp.net`;
      const newest = mine.at(-1)?.at ?? null;
      return {
        chats: mine.length === 0 ? [] : [{ jid, name: other }],
        messages: mine.slice(-c.input.limit).map((m, i) => ({ id: i + 1, fromMe: m.from === me, at: m.at, kind: "text", text: m.text })),
        total: mine.length, newestAt: newest, newestJid: newest === null ? null : jid, readAt: new Date().toISOString(),
      };
    },
  } as unknown as Parameters<typeof createFakePluginHost>[0]);
  await plugin(fake.bb);
  const call = (method: string, input: unknown = null) => fake.harness.behavior.callRpc(method, input);
  const list = async () => (await call("bookings_list")) as { rows: Booking[]; instructorChats: Booking[]; requests: RequestView[] };
  const chat = async (who: Name) => (await list()).instructorChats.find((b) => b.id === `instructor--${who}`)!;
  return {
    root, data, call, list, chat,
    sent: () => fake.harness.inspection.experimental_hostRpcCalls.filter((c) => c.method !== "readChat"),
    reads: () => fake.harness.inspection.experimental_hostRpcCalls.filter((c) => c.method === "readChat"),
    cli: (...argv: string[]) => fake.harness.behavior.runCli(argv),
    box: async (who: Name) => (await chat(who)).draft,
    type: (who: Name, draft: string | null) => call("booking_patch", { id: `instructor--${who}`, patch: { draft } }),
    /** He taps Send: the words go over and the box is empty. */
    send: async (who: Name) => {
      const text = (await chat(who)).draft!;
      deliver(me, who, text);
      await call("booking_patch", { id: `instructor--${who}`, patch: { draft: null } });
      return text;
    },
    open: (who: Name) => call("chat_read", { id: `instructor--${who}` }),
    requests: async () => (await list()).requests,
    request: async () => (await list()).requests.at(-1)!,
    booking: async (id: string) => (await list()).rows.find((b) => b.id === id)!,
    files: () => (existsSync(join(data, "plugins", "lessons", "data", "requests")) ? readdirSync(join(data, "plugins", "lessons", "data", "requests")) : []),
    put: (id: string, text: string) => writeFileSync(join(root, "bookings", `${id}.md`), text),
    dispose: () => fake.harness.lifecycle.dispose(),
  };
}
type Person = Awaited<ReturnType<typeof person>>;
let v: Person;
let n: Person;

beforeEach(async () => {
  wa = [];
  clock = 0;
  away = new Set();
  v = await person("marek", ["nino", "gio"]);
  n = await person("nino", ["marek"]);
  v.put(ANNA, annaFile());
});
afterEach(async () => {
  expect([...v.sent(), ...n.sent()]).toEqual([]);
  await v.dispose();
  await n.dispose();
});

const ask = (over: Record<string, unknown> = {}) => v.call("request_ask", { id: ANNA, lessons: ["l1", "l2"], instructor: "nino", percent: 20, ...over });
/** Asked and sent; gives the code. */
async function asked(): Promise<string> {
  await ask();
  await v.send("nino");
  return (await v.request()).code;
}
async function accepted(): Promise<string> {
  const code = await asked();
  await n.call("request_answer", { instructor: "marek", code, yes: true });
  await n.send("marek");
  await v.open("nino");
  return code;
}
async function detailed(): Promise<string> {
  const code = await accepted();
  await v.call("request_details", { key: (await v.request()).key });
  await v.send("nino");
  return code;
}
const kept = async () => (await n.list()).rows[0];

describe("asking", () => {
  test("writes the request in the box, in date order, with nobody's name, number or notes", async () => {
    await ask();
    const text = (await v.box("nino"))!;
    const said = readMessage(text)!;
    expect(said).toMatchObject({ kind: "request", terms: { currency: "USD", percent: 20, lessons: [
      { date: "2031-01-15", start: "10:00", end: "12:00", people: 2, levels: ["beginner", null] },
      { date: "2031-01-16", start: "12:00", end: "14:00", people: 1, levels: ["beginner"] },
    ] } });
    for (const secret of ["Anna", "Bo", "7700", "example.com", "Secret", "Ski school"]) expect(text).not.toContain(secret);
    const r = await v.request();
    expect(r).toMatchObject({ way: "out", instructor: "nino", booking: ANNA, lessons: ["l2", "l1"], state: null, wrote: "request" });
    expect(await v.chat("nino")).toMatchObject({ draft_chat: "g1", chat: "g1" });
    expect((await v.booking(ANNA)).slots.every((s) => s.handoff === undefined)).toBe(true);
  });
  test("once it is in the chat it counts as asked", async () => {
    await asked();
    await v.call("request_check", { id: ANNA });
    expect(await v.request()).toMatchObject({ state: "asked", wrote: null });
  });
  test.each([
    ["no day or time", { lessons: ["l3"] }, "Give the lesson a day and a time first."],
    ["done", { lessons: ["l4"] }, "Only a lesson that is still to come"],
    ["not there", { lessons: ["l9"] }, "Only a lesson that is still to come"],
    ["no number", { instructor: "nonum" }, "No WhatsApp number"],
    ["no card", { instructor: "ghost" }, "no card any more"],
    ["percent", { percent: 101 }, "Commission percent"],
  ])("refused: %s", async (_, over, words) => {
    await expect(ask(over)).rejects.toThrow(words);
    expect(v.files()).toEqual([]);
  });
  test("refused: a day that is over, nobody on it, already shared", async () => {
    const one = (o: object) => v.put(ANNA, annaFile({ slots: JSON.stringify([{ id: "l1", date: "2031-01-16", start: "12:00", status: "offered", sport: "ski", guests: ["g1"], ...o }]) }));
    one({ date: "2020-01-01" });
    await expect(ask({ lessons: ["l1"] })).rejects.toThrow("That day is over.");
    one({ guests: [] });
    await expect(ask({ lessons: ["l1"] })).rejects.toThrow("Nobody is on this lesson yet.");
    one({ handoff: { way: "in", instructor: "gio", percent: 20 } });
    await expect(ask({ lessons: ["l1"] })).rejects.toThrow("already shared");
  });
  test("an unsent message in the box is never written over, and nothing is kept", async () => {
    await v.type("nino", "Hi Nino, coffee?");
    await expect(ask()).rejects.toThrow(BOX_TAKEN);
    expect(await v.box("nino")).toBe("Hi Nino, coffee?");
    expect(v.files()).toEqual([]);
  });
  test("the same instructor twice is refused, another one is fine", async () => {
    await asked();
    await expect(ask({ lessons: ["l1"] })).rejects.toThrow("You already asked Nino");
    await ask({ instructor: "gio" });
    expect(new Set((await v.requests()).map((r) => r.code)).size).toBe(2);
  });
});

describe("answering", () => {
  test("yes keeps the lessons as an offered booking with no name, at the agreed price", async () => {
    const code = await accepted();
    const b = await kept();
    expect(b).toMatchObject({ client: "Marek's client", whatsapp: null, status: "offered", problems: [] });
    expect(b.guests.map((g) => [g.name, g.level])).toEqual([["Marek's client", "beginner"], ["Person 2", null]]);
    expect(b.slots.map((s) => [s.date, s.start, s.guests, s.price, s.handoff])).toEqual([
      ["2031-01-15", "10:00", ["g1", "g2"], 130, { way: "in", instructor: "marek", percent: 20 }],
      ["2031-01-16", "12:00", ["g1"], 100, { way: "in", instructor: "marek", percent: 20 }],
    ]);
    expect(b.notes).toContain(code);
    expect(await v.request()).toMatchObject({ state: "yes" });
    expect((await v.booking(ANNA)).slots.every((s) => s.handoff === undefined)).toBe(true);
  });
  test("a request with its own hours is kept with them: the starts it takes are gone, the next one is free", async () => {
    v.put(ANNA, annaFile({ slots: JSON.stringify([{ id: "l1", date: "2031-01-16", start: "10:30", minutes: 150, status: "offered", sport: "ski", guests: ["g1"] }]) }));
    await ask({ lessons: ["l1"] });
    expect(await v.send("nino")).toContain("10:30 to 13:00");
    await n.call("request_answer", { instructor: "marek", code: (await v.request()).code, yes: true });
    const b = await kept();
    expect(b.slots).toMatchObject([{ date: "2031-01-16", start: "10:30", minutes: 150 }]);
    expect(b.problems).toEqual([]);
    const free = (await n.cli("free", "2031-01-16", "2031-01-16")).stdout;
    expect(free).toMatch(/10:00[^\n]*asked[^]*12:00[^\n]*asked[^]*15:00[^\n]*free/i);
  });

  test("a second yes makes no second booking; a no after it cancels, and a yes again brings it back", async () => {
    const code = await asked();
    const answer = (yes: boolean) => n.call("request_answer", { instructor: "marek", code, yes });
    await answer(true);
    await answer(true);
    expect((await n.list()).rows).toHaveLength(1);
    await answer(false);
    expect((await kept()).status).toBe("cancelled");
    expect(readMessage(await n.box("marek"))).toEqual({ kind: "no", code });
    await answer(true);
    expect((await kept()).status).toBe("offered");
    expect((await n.list()).rows).toHaveLength(1);
  });
  test("no keeps nothing, and the sender sees it", async () => {
    const code = await asked();
    await n.call("request_answer", { instructor: "marek", code, yes: false });
    await n.send("marek");
    await v.call("request_check", { id: ANNA });
    expect((await n.list()).rows).toEqual([]);
    expect(await v.request()).toMatchObject({ state: "no" });
  });
  test("a changed price is refused, and so is a request that isn't in the chat", async () => {
    await ask();
    const text = (await v.box("nino"))!;
    const code = (await v.request()).code;
    deliver("marek", "nino", text.replace("130 USD", "150 USD"));
    await expect(n.call("request_answer", { instructor: "marek", code, yes: true })).rejects.toThrow(WORDS_CHANGED);
    await expect(n.call("request_answer", { instructor: "marek", code: "CDFGH", yes: true })).rejects.toThrow(NOT_IN_CHAT);
    expect((await n.list()).rows).toEqual([]);
  });
  test("my own request can't be answered by me", async () => {
    const code = await asked();
    await expect(v.call("request_answer", { instructor: "nino", code, yes: true })).rejects.toThrow(NOT_IN_CHAT);
  });
  test("an unsent message in the box refuses it before any booking is made", async () => {
    const code = await asked();
    await n.type("marek", "Hey");
    await expect(n.call("request_answer", { instructor: "marek", code, yes: true })).rejects.toThrow(BOX_TAKEN);
    expect((await n.list()).rows).toEqual([]);
  });
  test("a chat that can't be read says why", async () => {
    const code = await asked();
    away.add("nino");
    await expect(n.call("request_answer", { instructor: "marek", code, yes: true })).rejects.toThrow("asleep");
  });
  test("another currency: their own list prices it, the note has the message's", async () => {
    await n.dispose();
    n = await person("nino", ["marek"], testSettings().replace("USD", "GEL"));
    await accepted();
    const b = await kept();
    expect(b.slots.map((s) => s.price)).toEqual([undefined, undefined]);
    expect(b.notes).toContain("230 USD");
  });
  test("a start that isn't in their settings is kept, and more people than theirs is refused", async () => {
    await n.dispose();
    n = await person("nino", ["marek"], testSettings().replace('"10:00", ', ""));
    await accepted();
    expect((await kept()).slots[0].start).toBe("10:00");
    await n.dispose();
    n = await person("nino", ["marek"], testSettings().replace("[110, 140, 170, 200]", "[110]").replace("[100, 130, 160, 190]", "[100]"));
    await expect(n.call("request_answer", { instructor: "marek", code: (await v.request()).code, yes: true })).rejects.toThrow("most per lesson");
  });
});

describe("the name and number", () => {
  test("refused before a yes; after it the lessons are handed over", async () => {
    await asked();
    const { key } = await v.request();
    await expect(v.call("request_details", { key })).rejects.toThrow("Nino hasn't said yes yet.");
    const { code } = await v.request();
    deliver("nino", "marek", `yes ${code}`);
    await v.call("request_details", { key });
    const text = (await v.box("nino"))!;
    expect(readMessage(text)).toMatchObject({ kind: "details", details: { client: "Anna Moss", whatsapp: "+447700900123", lessons: [{ meet: "Ski school desk", who: [{ name: "Anna Moss", level: "beginner" }, { name: "Bo son Jr", level: null }] }, {}] } });
    for (const secret of ["example.com", "Secret", "900999"]) expect(text).not.toContain(secret);
    expect((await v.booking(ANNA)).slots.map((s) => s.handoff)).toEqual([{ way: "out", instructor: "nino", percent: 20 }, { way: "out", instructor: "nino", percent: 20 }, undefined, undefined]);
    // The page never gets the words: they hold the client's number.
    expect(JSON.stringify(await v.requests())).not.toContain("7700");
    await expect(v.call("request_details", { key })).rejects.toThrow("already written");
  });
  test("added on the other side: the names, number and meeting point, on the same booking", async () => {
    const code = await detailed();
    await n.open("marek");
    expect(await n.request()).toMatchObject({ state: "sent", added: false });
    await n.call("request_add", { instructor: "marek", code });
    const rows = (await n.list()).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ client: "Anna Moss", whatsapp: "+447700900123", problems: [] });
    expect(rows[0].guests.map((g) => g.name)).toEqual(["Anna Moss", "Bo son Jr"]);
    expect(rows[0].slots.map((s) => [s.guests, s.meeting_point ?? null, s.price])).toEqual([[["g1", "g2"], "Ski school desk", 130], [["g1"], null, 100]]);
    expect(await n.request()).toMatchObject({ added: true });
  });
  test("added without an earlier tap: the booking comes from the details", async () => {
    const code = await asked();
    deliver("nino", "marek", `Yes ${code}`);
    await v.call("request_details", { key: (await v.request()).key });
    await v.send("nino");
    await n.call("request_add", { instructor: "marek", code });
    expect(await kept()).toMatchObject({ client: "Anna Moss", whatsapp: "+447700900123", status: "offered" });
  });
  test("changed words are refused", async () => {
    await accepted();
    await v.call("request_details", { key: (await v.request()).key });
    const code = (await v.request()).code;
    deliver("marek", "nino", (await v.box("nino"))!.replace("Total ", "Sum "));
    await expect(n.call("request_add", { instructor: "marek", code })).rejects.toThrow(WORDS_CHANGED);
  });
  test("refused when the lessons changed, when there is no number, and after a late no", async () => {
    const code = await accepted();
    const { key } = await v.request();
    v.put(ANNA, annaFile().replace("2031-01-16", "2031-01-18"));
    await expect(v.call("request_details", { key })).rejects.toThrow(CHANGED_SINCE);
    v.put(ANNA, annaFile({ whatsapp: null }));
    await expect(v.call("request_details", { key })).rejects.toThrow("no WhatsApp number");
    v.put(ANNA, annaFile());
    deliver("nino", "marek", `no ${code}`);
    await expect(v.call("request_details", { key })).rejects.toThrow("Nino said no.");
    expect((await v.booking(ANNA)).slots.every((s) => s.handoff === undefined)).toBe(true);
  });
  test("two said yes: the first who gets the details has it, the second is refused", async () => {
    await accepted();
    await ask({ instructor: "gio" });
    await v.send("gio");
    const [nino, gio] = await v.requests();
    deliver("gio", "marek", `yes ${gio.code}`);
    await v.call("request_details", { key: nino.key });
    await expect(v.call("request_details", { key: gio.key })).rejects.toThrow("already shared");
  });
  test("they said yes on the phone", async () => {
    await asked();
    const { key } = await v.request();
    away.add("marek");
    await v.call("request_said", { key, yes: true });
    await v.call("request_details", { key });
    expect(readMessage(await v.box("nino"))?.kind).toBe("details");
  });
});

describe("calling it off", () => {
  test("never sent: it just goes, with its draft and no message", async () => {
    await ask();
    await v.call("request_off", { key: (await v.request()).key });
    expect(await v.box("nino")).toBeNull();
    expect(v.files()).toEqual([]);
  });
  test("after the details: the lessons come back, and the other side is told", async () => {
    const code = await detailed();
    await n.call("request_add", { instructor: "marek", code });
    await v.call("request_off", { key: (await v.request()).key });
    expect((await v.booking(ANNA)).slots.every((s) => s.handoff === undefined)).toBe(true);
    expect(await v.send("nino")).toBe(`Lesson request ${code}: called off.`);
    await n.open("marek");
    const r = await n.request();
    expect(r.state).toBe("off");
    // Reading changes no booking; the tap does.
    expect((await kept()).status).toBe("offered");
    await n.call("request_drop", { key: r.key });
    expect((await kept()).status).toBe("cancelled");
    await expect(n.call("request_answer", { instructor: "marek", code, yes: true })).rejects.toThrow("called this off");
  });
  test("a settled lesson stays handed over", async () => {
    await detailed();
    await v.call("commission_settle", { instructor: "nino", items: [{ id: ANNA, lesson: "l1" }] });
    await v.call("request_off", { key: (await v.request()).key });
    expect((await v.booking(ANNA)).slots.map((s) => s.handoff?.settled !== undefined)).toEqual([true, false, false, false]);
    expect((await v.booking(ANNA)).slots[1].handoff).toBeUndefined();
  });
  test("a chat that can't be read, and the box is empty: they may have it, so the message is written", async () => {
    await asked();
    away.add("marek");
    await v.call("request_off", { key: (await v.request()).key });
    expect(readMessage(await v.box("nino"))?.kind).toBe("off");
  });
});

describe("the rest", () => {
  test("cleared from the box by hand: write it again", async () => {
    await ask();
    const text = await v.box("nino");
    await v.type("nino", null);
    await v.call("request_again", { key: (await v.request()).key });
    expect(await v.box("nino")).toBe(text);
    await v.send("nino");
    await v.open("nino");
    await expect(v.call("request_again", { key: (await v.request()).key })).rejects.toThrow("already sent");
  });
  test("with no reading of WhatsApp a message counts when it is written", async () => {
    await v.dispose();
    v = await person("marek", ["nino"], testSettings(), "");
    v.put(ANNA, annaFile());
    await ask();
    expect(await v.request()).toMatchObject({ state: "asked", wrote: null });
    await v.call("request_said", { key: (await v.request()).key, yes: true });
    await v.call("request_details", { key: (await v.request()).key });
    expect(await v.request()).toMatchObject({ state: "sent", handed: true });
  });
  test("deleting an instructor deletes their requests", async () => {
    await asked();
    await ask({ instructor: "gio" });
    await v.type("nino", null);
    await v.call("instructor_remove", { id: "nino" });
    expect((await v.requests()).map((r) => r.instructor)).toEqual(["gio"]);
  });
  test("a key that is a path is refused, and a broken file is left out", async () => {
    await expect(v.call("request_off", { key: "out--../../x--CDFGH" })).rejects.toThrow();
    await ask();
    expect(v.files()).toHaveLength(1);
    expect(readFileSync(join(v.root, "bookings", `${ANNA}.md`), "utf8")).toBe(annaFile());
  });
});

describe("the agreed price and people hold", () => {
  const list = testSettings();
  const three = JSON.stringify(["15", "16", "17"].map((d, i) => ({ id: `l${i + 1}`, date: `2031-01-${d}`, start: "10:00", status: "offered", sport: "ski", guests: ["g1"] })));
  /** What the page saves after one change on a lesson's card. */
  const change = async (p: Person, id: string, lesson: string, to: Parameters<typeof updateLesson>[2]) => {
    const b = await p.booking(id);
    const next = updateLesson({ guests: b.guests, slots: b.slots, client: b.client, whatsapp: b.whatsapp, past_guests: b.past_guests }, lesson, to, TEST_RULES);
    p.put(id, patchBookingText(readFileSync(join(p.root, "bookings", `${id}.md`), "utf8"), { slots: next.slots }));
  };
  const prices = async (p: Person, id: string) => (await p.booking(id)).money.lessons.map((m) => m.price);
  test("on both sides, after Booked and after another lesson is cancelled", async () => {
    expect(list).toContain("prices");
    v.put(ANNA, annaFile({ slots: three }));
    await ask({ lessons: ["l1", "l2"] });
    await v.send("nino");
    const { code, key } = await v.request();
    await n.call("request_answer", { instructor: "marek", code, yes: true });
    await n.send("marek");
    await v.call("request_details", { key });
    const agreed = (await v.request()).terms.lessons.map((l) => l.price);
    const mine = (await kept()).id;
    for (const l of ["l1", "l2"]) await change(n, mine, l, { status: "booked" });
    expect((await prices(n, mine))).toEqual(agreed);
    await change(n, mine, "l1", { status: "cancelled" });
    expect((await prices(n, mine))[1]).toBe(agreed[1]);
    for (const l of ["l2", "l3"]) await change(v, ANNA, l, { status: l === "l2" ? "booked" : "cancelled" });
    expect((await prices(v, ANNA)).slice(0, 2)).toEqual(agreed);
    // Taken back, they follow the list again.
    await v.send("nino");
    await v.call("request_off", { key });
    expect((await v.booking(ANNA)).slots.map((s) => s.price)).toEqual([undefined, undefined, undefined]);
  });
  test("a price of the sender's own stays when the lessons come back", async () => {
    v.put(ANNA, annaFile({ slots: JSON.stringify([{ id: "l1", date: "2031-01-15", start: "10:00", status: "offered", sport: "ski", guests: ["g1"], price: 77 }]) }));
    await ask({ lessons: ["l1"] });
    await v.send("nino");
    const { key } = await v.request();
    await v.call("request_said", { key, yes: true });
    await v.call("request_details", { key });
    await v.send("nino");
    await v.call("request_off", { key });
    expect((await v.booking(ANNA)).slots[0]).toMatchObject({ price: 77 });
  });
  test("a level that is not known is not guessed from another lesson", async () => {
    v.put(ANNA, annaFile().replace('"level":"beginner"', '"level":null').replace('"level":null}]', '"level":"advanced"}]').replace('"guests":["g1"]},{"id":"l2"', '"guests":["g2"]},{"id":"l2"'));
    const code = await detailed();
    await n.call("request_add", { instructor: "marek", code });
    expect((await kept()).guests.map((g) => [g.name, g.level])).toEqual([["Anna Moss", null], ["Bo son Jr", "advanced"]]);
  });
});

describe("no way to get stuck or lose one", () => {
  const answer = (code: string, yes: boolean) => n.call("request_answer", { instructor: "marek", code, yes });
  test("a yes with a condition is no yes", async () => {
    const code = await asked();
    deliver("nino", "marek", `Lesson request ${code}: yes, but only the first day`);
    await expect(v.call("request_details", { key: (await v.request()).key })).rejects.toThrow("hasn't said yes yet");
  });
  test("given back after the details: not added again without a new yes", async () => {
    const code = await detailed();
    await n.call("request_add", { instructor: "marek", code });
    await answer(code, false);
    await expect(n.call("request_add", { instructor: "marek", code })).rejects.toThrow(SAID_NO);
    await n.send("marek");
    await n.open("marek");
    await expect(n.call("request_add", { instructor: "marek", code })).rejects.toThrow(SAID_NO);
    await answer(code, true);
    expect(await kept()).toMatchObject({ client: "Anna Moss", status: "offered" });
    await n.send("marek");
    await v.open("nino");
    expect(await v.request()).toMatchObject({ state: "yes", handed: true });
  });
  test("a no after the details that was never sent is just taken back", async () => {
    const code = await detailed();
    await n.call("request_add", { instructor: "marek", code });
    await answer(code, false);
    await answer(code, true);
    expect(await n.box("marek")).toBeNull();
    expect((await kept()).status).toBe("offered");
    expect(await n.request()).toMatchObject({ state: "sent", wrote: null, added: true });
  });
  test("called off while it isn't seen in the chat: the message is written, a second tap removes it", async () => {
    await ask();
    await v.type("nino", null);
    const { key } = await v.request();
    await v.call("request_off", { key });
    expect(readMessage(await v.box("nino"))?.kind).toBe("off");
    await v.call("request_off", { key });
    expect(await v.box("nino")).toBeNull();
    expect(v.files()).toEqual([]);
  });
  test("called off while it may be going out: refused, or the message is written", async () => {
    await ask();
    const { key } = await v.request();
    const row = (state: string) => {
      const dir = join(v.data, "plugins", "lessons", "data", "sends");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `s${"a".repeat(20)}.json`), JSON.stringify({ send_id: `s${"a".repeat(20)}`, bookingId: "instructor--nino", hostId: "host_a", mac: "Mac", chatJid: "x", text: "x", textHash: "x", dry: false, createdAt: new Date().toISOString(), handedAt: null, state, code: null, finishedAt: null }));
    };
    row("handed");
    await expect(v.call("request_off", { key })).rejects.toThrow(GOING_OUT);
    row("unknown");
    await v.call("request_off", { key });
    expect(readMessage(await v.box("nino"))?.kind).toBe("off");
  });
  test("handed over with Done after their yes: the details still go, and calling off takes it back", async () => {
    await accepted();
    const { key } = await v.request();
    const h = { way: "out", instructor: "nino", percent: 20 };
    v.put(ANNA, annaFile().replaceAll('"guests":["g1"]}', `"guests":["g1"],"handoff":${JSON.stringify(h)}}`).replace('"meeting_point"', `"handoff":${JSON.stringify(h)},"meeting_point"`));
    await v.call("request_details", { key });
    expect(readMessage(await v.box("nino"))?.kind).toBe("details");
    await v.send("nino");
    await v.call("request_off", { key });
    expect((await v.booking(ANNA)).slots.slice(0, 2).map((s) => s.handoff)).toEqual([undefined, undefined]);
  });
  test("an old They said yes tap leaves the details in the box", async () => {
    await accepted();
    const { key } = await v.request();
    await v.call("request_said", { key, yes: true });
    await v.call("request_details", { key });
    await expect(v.call("request_said", { key, yes: true })).rejects.toThrow("already");
    expect(readMessage(await v.box("nino"))?.kind).toBe("details");
  });
  test("yes, no, yes within a minute: the last yes waits in the box", async () => {
    const code = await accepted();
    await answer(code, false);
    await n.send("marek");
    await n.open("marek");
    await answer(code, true);
    await n.open("marek");
    expect(await n.request()).toMatchObject({ state: "no", wrote: "yes" });
  });
  test("I can't after all, when the request is no longer among the newest messages", async () => {
    const code = await accepted();
    for (let i = 0; i < 70; i += 1) deliver("marek", "nino", `Hello ${i}`);
    await answer(code, false);
    expect((await kept()).status).toBe("cancelled");
    expect(readMessage(await n.box("marek"))).toEqual({ kind: "no", code });
  });
});

describe("a request he has not answered yet", () => {
  const sampleToo = (p: Person) => {
    const f = join(p.root, "instructors.md");
    writeFileSync(f, readFileSync(f, "utf8").replace("  - {id: nonum", "  - {id: demo, name: Demo, sample: true, whatsapp: \"+999555010133\"}\n  - {id: nonum"));
  };
  const open = async () => (await n.requests()).filter((r) => r.state === "asked" && r.booking === null);
  const reads = (p: Person) => p.reads().length;

  test("is kept once its chat was read, once, with no booking and no time taken", async () => {
    const free = () => n.cli("free", "2031-01-15", "2031-01-16");
    const before = await free();
    const code = await asked();
    expect(n.files()).toEqual([]);
    await n.open("marek");
    await n.open("marek");
    expect(n.files()).toHaveLength(1);
    expect(await n.request()).toMatchObject({ way: "in", instructor: "marek", code, booking: null, lessons: [], state: "asked", wrote: null, terms: { lessons: [{ date: "2031-01-15" }, { date: "2031-01-16" }] } });
    expect((await n.list()).rows).toEqual([]);
    expect(await free()).toEqual(before);
    expect(await n.box("marek")).toBeNull();
  });
  test("is found with no chat opened; a second look within 2 minutes reads nothing", async () => {
    sampleToo(n);
    await asked();
    const was = reads(n);
    expect(await n.call("request_look")).toEqual({ ok: true });
    expect(await open()).toHaveLength(1);
    // Marek only: Nonum has no number, Demo is a sample.
    expect(reads(n) - was).toBe(1);
    await n.call("request_look");
    expect(reads(n) - was).toBe(1);
  });
  test("a look while the Mac is asleep is quiet", async () => {
    await asked();
    away.add("nino");
    expect(await n.call("request_look")).toEqual({ ok: true });
    expect(n.files()).toEqual([]);
  });
  test("is no longer open after a yes, a no, or when it was called off", async () => {
    const code = await asked();
    await n.open("marek");
    await answerIt(code, false);
    expect(await n.request()).toMatchObject({ wrote: "no", booking: null });
    await n.send("marek");
    await n.open("marek");
    expect(await n.request()).toMatchObject({ state: "no", wrote: null });
    await answerIt(code, true);
    expect((await n.request()).booking).not.toBeNull();
    expect((await n.list()).rows).toHaveLength(1);
    await n.send("marek");

    await v.call("request_off", { key: (await v.request()).key });
    await v.send("nino");
    await n.open("marek");
    expect(await n.request()).toMatchObject({ state: "off" });
  });
  test("one called off before it was ever read is not kept", async () => {
    await asked();
    await v.call("request_check", { id: ANNA });
    await v.call("request_off", { key: (await v.request()).key });
    await v.send("nino");
    await n.open("marek");
    expect(n.files()).toEqual([]);
  });
  test("Accept makes one booking, at the money that was asked", async () => {
    const code = await asked();
    await n.open("marek");
    await answerIt(code, true);
    await answerIt(code, true);
    expect((await n.list()).rows).toHaveLength(1);
    expect((await kept()).slots.map((s) => s.price)).toEqual([130, 100]);
    expect(n.files()).toHaveLength(1);
  });
  test("asked again in other words of money: the newest counts", async () => {
    const code = await asked();
    await n.open("marek");
    deliver("marek", "nino", writeRequest({ ...(await n.request()).terms, percent: 10 }));
    await n.open("marek");
    expect(await n.request()).toMatchObject({ code, state: "asked", terms: { percent: 10 } });
    expect(n.files()).toHaveLength(1);
  });
  test("not kept: a day that is over, changed words, my own request, a sample instructor's", async () => {
    await asked();
    const terms = readMessage(wa[0].text) as { terms: Terms };
    wa = [];
    const past = { ...terms.terms, code: "CDFGH", lessons: terms.terms.lessons.map((l) => ({ ...l, date: "2020-01-15" })) };
    deliver("marek", "nino", writeRequest(past));
    deliver("marek", "nino", writeRequest(terms.terms).replace("130 USD", "150 USD"));
    deliver("nino", "marek", writeRequest({ ...terms.terms, code: "MNPQR" }));
    await n.open("marek");
    expect(n.files()).toEqual([]);
    // One day of two still to come: kept.
    deliver("marek", "nino", writeRequest({ ...past, code: "CDFGJ", lessons: [past.lessons[0], terms.terms.lessons[1]] }));
    await n.open("marek");
    expect((await n.requests()).map((r) => r.code)).toEqual(["CDFGJ"]);

    const f = join(n.root, "instructors.md");
    writeFileSync(f, readFileSync(f, "utf8").replace("name: Marek,", "name: Marek, sample: true,"));
    deliver("marek", "nino", writeRequest({ ...terms.terms, code: "CDFGK" }));
    await n.open("marek").catch(() => undefined);
    expect(n.files()).toHaveLength(1);
  });
  test("my own words sent back by them stay my request", async () => {
    await asked();
    deliver("nino", "marek", wa[0].text);
    await v.open("nino");
    expect((await v.requests()).map((r) => r.way)).toEqual(["out"]);
  });
});
const answerIt = (code: string, yes: boolean) => n.call("request_answer", { instructor: "marek", code, yes });
