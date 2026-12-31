// @vitest-environment jsdom
// Lesson requests on the page: their card in the chat, my line under a message and on the lesson's card,
// and Ask first. The server is a fake here (test/server-requests.test.ts has the real one).
import type { ReactNode } from "react";
import { parseRoute } from "../src/route";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule from "../app";
import { writeAnswer, writeDetails, writeOff, writeRequest, type Terms } from "../src/request";
import type { RequestView } from "../src/requests";
import { TEST_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => {};
afterEach(() => cleanup());

const NINO = "instructor--nino";
const CODE = "K7QM2";
const file = (client: string, slots: unknown[] = [], draft: string | null = null) =>
  `---\nformat: 2\nclient: "${client}"\nwhatsapp: "+999 555 010 111"\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":"+999 555 010 111","level":null}]\nslots: ${JSON.stringify(slots)}\ndraft: ${JSON.stringify(draft)}\nsample: false\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`;
const S = (id: string, date: string, start: string, status = "offered", handoff?: object) => ({ id, date, start, status, sport: "ski", guests: ["g1"], ...(handoff ? { handoff } : {}) });
const TOM = "tom-2027-01";
const tom = pb(TOM, file("Tom", [S("l1", "2027-01-15", "10:00"), S("l2", "2027-01-16", "10:00"), S("l3", "2027-01-10", "10:00", "paid")]));
const TERMS: Terms = { code: CODE, currency: "USD", percent: 20, lessons: [{ date: "2027-01-15", start: "10:00", end: "12:00", sport: "ski", people: 2, levels: ["beginner", null], price: 140 }] };
const DETAILS = { code: CODE, currency: "USD", percent: 20, client: "Anna Moss", whatsapp: "+447700900123", lessons: [{ date: "2027-01-15", start: "10:00", end: "12:00", sport: "ski" as const, price: 140, who: [{ name: "Anna Moss", level: "beginner" as const }, { name: "Bo", level: null }], meet: "Ski school desk" }] };
const req = (over: Partial<RequestView> = {}): RequestView => {
  const r = { way: "out" as const, instructor: "nino", code: CODE, booking: TOM, lessons: ["l1", "l2"], terms: TERMS, state: "asked" as const, at: "", wrote: null, handed: false, priced: [], added: false, createdAt: "2027-01-01T10:00:00Z", ...over };
  return { ...r, key: `${r.way}--${r.instructor}--${r.code}` };
};
type Msg = [mine: boolean, text: string];

async function page(subPath: string, o: { messages?: Msg[]; requests?: RequestView[]; rows?: unknown[]; box?: string | null; refuse?: string; sends?: unknown[]; later?: Msg[] } = {}) {
  const app = await loadPluginApp(appModule);
  const panel = app.navPanels.find((p) => p.id === "lessons")!;
  const Page = panel.component as (props: { subPath: string }) => ReactNode;
  const answer = () => {
    if (o.refuse !== undefined) throw new Error(o.refuse);
    return { ok: true };
  };
  let reads = 0;
  const chatNow = () => list([...(o.messages ?? []), ...(reads++ > 0 ? (o.later ?? []) : [])]);
  const list = (all: Msg[]) => all.map(([fromMe, text], i) => ({ id: i + 1, fromMe, at: `2027-01-02T10:0${i}:00Z`, kind: "text", text }));
  const r = renderSlot({ ...panel, component: Page } as never, { subPath } as never, {
    rpc: {
      bookings_list: () => ({ rows: o.rows ?? [tom], instructorChats: [pb(NINO, file("Nino", [], o.box ?? null))], requests: o.requests ?? [], instructors: { default_percent: 20, instructors: [{ id: "nino", name: "Nino", percent: 15, sample: false, whatsapp: "+999 555 010 111", google: null, their_calendar: null }] }, today: "2027-01-02", drafting: {}, daysOff: [], calendarBusy: [], rules: TEST_RULES, blocked: null, place: { name: "Ann", place: "Zermatt", timeZone: "Europe/Zurich" } }),
      chat_read: () => {
        const messages = chatNow();
        return { state: "ok", note: null, mac: "MacBook Air", readAt: "2027-01-02T12:00:00Z", name: "Nino", messages, total: messages.length, chat: "g1", members: [] };
      },
      send_check: () => ({ available: { kind: "none", reason: "No Mac" }, locked: null, latest: (o.sends?.length ?? 0) > 1 ? o.sends!.shift() : (o.sends?.[0] ?? null) }),
      photo_get: () => ({ photo: null }), groups_find: () => ({ groups: [], note: null }), chat_counts: () => ({ counts: {} }),
      ...Object.fromEntries(["ask", "answer", "details", "off", "said", "add", "drop", "again"].map((k) => [`request_${k}`, answer])),
      request_check: () => ({ ok: true }), request_look: () => ({ ok: true }),
    } as never,
  });
  await waitFor(() => expect(screen.getAllByText("Tom").length).toBeGreaterThan(0));
  return {
    navs: () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath),
    looks: () => r.inspection.rpcCalls.filter((c) => c.method === "request_look").length,
    calls: () => r.inspection.rpcCalls.filter((c) => c.method.startsWith("request_") && c.method !== "request_look").map((c) => [c.method, (c as unknown as { input: unknown }).input]),
  };
}
const main = () => within(screen.getByRole("main"));
const tap = (name: string) => fireEvent.click(main().getByRole("button", { name }));
const buttons = (el: HTMLElement) => within(el).queryAllByRole("button").map((b) => b.textContent);

describe("their request in the chat", () => {
  const theirs: Msg[] = [[false, writeRequest(TERMS)]];
  const card = () => main().findByRole("group", { name: "Lesson request from Nino" });
  test("is a card with the day, the money and what else is on, and Accept asks the server", async () => {
    const p = await page(NINO, { messages: theirs });
    const el = await card();
    for (const words of ["Fri 15 Jan, 10:00 to 12:00", "Ski, 2 people", "Beginner, Level not known", "Their cut, 20%", "$112", "Same time: Tom, 10:00 to 12:00 (offered)"]) expect(el.textContent).toContain(words);
    expect(buttons(el)).toEqual(["Accept", "Decline"]);
    tap("Accept");
    await waitFor(() => expect(p.calls()).toEqual([["request_answer", { instructor: "nino", code: CODE, yes: true }]]));
  });
  test("a refusal is said on the card", async () => {
    await page(NINO, { messages: theirs, refuse: "That day is over." });
    await card();
    tap("Decline");
    expect((await main().findByText("That day is over.")).getAttribute("role")).toBe("alert");
  });
  test("changed words: the message stays as it came, with no buttons", async () => {
    await page(NINO, { messages: [[false, writeRequest(TERMS).replace("140", "150")]] });
    expect(await main().findByText(/words of this message were changed/)).toBeTruthy();
    expect(main().queryByRole("button", { name: "Accept" })).toBeNull();
  });
  test("a yes in the box says so; once said yes it waits for the name", async () => {
    await page(NINO, { messages: theirs, requests: [req({ way: "in", booking: TOM, wrote: "yes" })], box: writeAnswer(CODE, true) });
    expect((await card()).textContent).toContain("Your yes is in the box");
    cleanup();
    await page(NINO, { messages: [...theirs, [true, writeAnswer(CODE, true)]], requests: [req({ way: "in", booking: TOM, state: "yes" })] });
    expect(buttons(await card())).toEqual(["Open the booking", "I can't after all"]);
  });
  test("the details: only they have buttons, and they go on the booking", async () => {
    const p = await page(NINO, { messages: [...theirs, [true, writeAnswer(CODE, true)], [false, writeDetails(DETAILS)]], requests: [req({ way: "in", booking: TOM, state: "sent" })] });
    const el = await main().findByRole("group", { name: "Lesson details from Nino" });
    for (const words of ["Anna Moss", "+447700900123", "Meet: Ski school desk"]) expect(el.textContent).toContain(words);
    expect(buttons(await card())).toEqual([]);
    tap("Add to the booking");
    await waitFor(() => expect(p.calls()).toEqual([["request_add", { instructor: "nino", code: CODE }]]));
  });
  test("words added around the request are on the card", async () => {
    await page(NINO, { messages: [[false, `${writeRequest(TERMS)}\n\nPS start is really 9:30`]] });
    const el = await card();
    expect(el.textContent).toContain("PS start is really 9:30");
    expect(el.textContent).not.toContain("Are you free?");
  });
  test("a yes that left the box can be written again", async () => {
    const p = await page(NINO, { messages: theirs, requests: [req({ way: "in", booking: TOM, wrote: "yes" })] });
    expect((await card()).textContent).toContain("Your yes isn't sent yet.");
    tap("Write it again");
    await waitFor(() => expect(p.calls()).toEqual([["request_again", { key: `in--nino--${CODE}` }]]));
  });
  test("the details after I gave it back: no Add, but I can after all", async () => {
    const messages: Msg[] = [...theirs, [true, writeAnswer(CODE, true)], [false, writeDetails(DETAILS)]];
    const details = () => main().findByRole("group", { name: "Lesson details from Nino" });
    await page(NINO, { messages: [...messages, [true, writeAnswer(CODE, false)]], requests: [req({ way: "in", booking: TOM, state: "no", added: true })] });
    expect(buttons(await details())).toEqual(["I can after all"]);
    cleanup();
    await page(NINO, { messages, requests: [req({ way: "in", booking: TOM, state: "sent", added: true, wrote: "no" })], box: writeAnswer(CODE, false) });
    expect(buttons(await details())).toEqual(["I can after all"]);
    cleanup();
    await page(NINO, { messages, requests: [req({ way: "in", booking: TOM, lessons: ["l3"], state: "sent", added: true })] });
    expect(buttons(await details())).toEqual(["Open the booking"]);
  });
  test("called off with lessons kept: they can be cancelled", async () => {
    const p = await page(NINO, { messages: [...theirs, [false, writeOff(CODE)]], requests: [req({ way: "in", booking: TOM, state: "off" })] });
    await main().findByText(/called this off/);
    tap("Cancel the lessons");
    await waitFor(() => expect(p.calls()).toEqual([["request_drop", { key: `in--nino--${CODE}` }]]));
  });
});

describe("my request", () => {
  test("under their yes: Send name and number, one tap", async () => {
    const p = await page(NINO, { messages: [[true, writeRequest(TERMS)], [false, writeAnswer(CODE, true)]], requests: [req({ state: "yes" })] });
    await main().findByText("Nino is free.");
    expect(main().getAllByText("Nino is free.")).toHaveLength(1);
    tap("Send name and number");
    await waitFor(() => expect(p.calls()).toEqual([["request_details", { key: `out--nino--${CODE}` }]]));
    expect(p.navs()).toEqual([]);
  });
  test("once a send lands the chat is read again, and the message is there once", async () => {
    const text = writeAnswer(CODE, false);
    const row = (state: string) => ({ send_id: "s1", bookingId: NINO, hostId: "h", mac: "MacBook Air", chatJid: "x", chat: "g1", text, textHash: "x", dry: false, createdAt: "2027-01-02T10:00:30Z", handedAt: null, state, code: null, finishedAt: state === "sent" ? new Date().toISOString() : null });
    await page(NINO, { messages: [[false, "Hello"]], later: [[true, text]], sends: [row("handed"), row("sent"), row("sent")] });
    await main().findByRole("status", { name: "Send in progress" });
    await waitFor(() => expect(within(main().getByRole("list", { name: "Messages" })).getByText(text)).toBeTruthy(), { timeout: 6000 });
    await waitFor(() => expect(main().queryByRole("status", { name: "Sent" })).toBeNull());
  }, 10000);
  const openLesson = async () => fireEvent.click((await main().findAllByRole("button", { name: /10:00 to 12:00/ }))[1]);
  test("on the lesson's card: where it stands, a look for answers, and the chat after a tap", async () => {
    const p = await page(`${TOM}/lessons`, { requests: [req({ state: "yes" })] });
    await openLesson();
    await main().findByText("Nino is free.");
    tap("Send name and number");
    await waitFor(() => expect(p.navs()).toEqual([`${TOM}/lessons/${NINO}`]));
    expect(p.calls().map((c) => c[0])).toEqual(["request_check", "request_details"]);
  });
  test("not sent yet: open the chat while it is in the box, else write it again", async () => {
    await page(`${TOM}/lessons`, { requests: [req({ state: null, wrote: "request" })], box: writeRequest(TERMS) });
    await openLesson();
    expect(await main().findByRole("button", { name: "Open the chat" })).toBeTruthy();
    cleanup();
    await page(`${TOM}/lessons`, { requests: [req({ state: null, wrote: "request" })] });
    await openLesson();
    expect(await main().findByRole("button", { name: "Write it again" })).toBeTruthy();
  });
  test("Ask first asks for the lessons still to come, with the cut, then opens the chat", async () => {
    const p = await page(`${TOM}/lessons`);
    await openLesson();
    fireEvent.click(main().getByRole("button", { name: "Change who teaches" }));
    expect(main().queryByRole("button", { name: "Ask first" })).toBeNull();
    fireEvent.click(main().getByRole("radio", { name: /I hand it to another/ }));
    tap("Ask first");
    expect(await main().findByText("Pick an instructor", { selector: "[role=alert]" })).toBeTruthy();
    fireEvent.change(main().getByRole("combobox", { name: "Instructor" }), { target: { value: "nino" } });
    tap("Ask first");
    await waitFor(() => expect(p.calls()).toEqual([["request_ask", { id: TOM, lessons: ["l1", "l2"], instructor: "nino", percent: 15 }]]));
    await waitFor(() => expect(p.navs()).toHaveLength(1));
  });
});

describe("a request he has not answered, outside the chat", () => {
  const two: Terms = { ...TERMS, lessons: [{ ...TERMS.lessons[0], date: "2027-01-20" }, { ...TERMS.lessons[0], date: "2027-01-22", start: "12:30", end: "14:00" }] };
  const theirs = (over: Partial<RequestView> = {}) => req({ way: "in", booking: null, lessons: [], terms: two, ...over });
  const block = (name: string) => main().findByRole("group", { name });

  test("the Timeline has a block with the answer in place of the free start; Accept takes both, then the chat", async () => {
    const p = await page("timeline", { requests: [theirs()] });
    const b = await block("Nino asks you, Wed 20 Jan 10:00");
    expect(b.textContent).toContain("Ski, 2 people, $140, their cut 20%");
    expect(b.textContent).toContain("Your answer?");
    expect(b.textContent).toContain("Together with Fri 22 Jan, 12:30");
    expect(buttons(b)).toEqual(["Accept both", "Decline", "Open the chat"]);
    const card = main().getByRole("article", { name: "Wed 20 Jan" });
    expect(within(card).getAllByText("Free")).toHaveLength(2);
    expect(within(card).getByText("3 free, 1 to answer")).toBeTruthy();
    fireEvent.click(within(b).getByRole("button", { name: "Accept both" }));
    // Back goes to the Timeline he came from.
    await waitFor(() => expect(p.navs().at(-1)).toBe(`timeline/${NINO}`));
    expect(p.calls()).toEqual([["request_answer", { instructor: "nino", code: CODE, yes: true }]]);
  });
  test("one of its days is over: no Accept, the server would refuse it; the chat leads back to that day", async () => {
    const p = await page("timeline/2027-01-22", { requests: [theirs({ terms: { ...two, lessons: [{ ...two.lessons[0], date: "2027-01-01" }, two.lessons[1]] } })] });
    const b = await block("Nino asks you, Fri 22 Jan 12:30");
    expect(b.textContent).toContain("One of these days is over");
    expect(buttons(b)).toEqual(["Decline", "Open the chat"]);
    fireEvent.click(within(b).getByRole("button", { name: "Open the chat" }));
    await waitFor(() => expect(p.navs().at(-1)).toBe(`timeline/2027-01-22/${NINO}`));
    expect(parseRoute(`timeline/2027-01-22/${NINO}`)).toMatchObject({ id: NINO, view: "chat", from: "timeline/2027-01-22" });
  });
  test("one lesson: Accept; a refusal is said in the block, and he stays", async () => {
    const p = await page("timeline", { requests: [theirs({ terms: TERMS })], refuse: "There is an unsent message." });
    const b = await block("Nino asks you, Fri 15 Jan 10:00");
    // Tom's lesson is at the same time: said, and still there.
    expect(b.textContent).toContain("Same time: Tom, 10:00 to 12:00 (offered)");
    expect(within(main().getByRole("article", { name: "Fri 15 Jan" })).getByRole("button", { name: /Tom/ })).toBeTruthy();
    const was = p.navs().length;
    fireEvent.click(within(b).getByRole("button", { name: "Decline" }));
    expect((await within(b).findByRole("alert")).textContent).toBe("There is an unsent message.");
    expect(p.calls()).toEqual([["request_answer", { instructor: "nino", code: CODE, yes: false }]]);
    expect(p.navs()).toHaveLength(was);
    expect(buttons(b)[0]).toBe("Accept");
  });
  test("the Calendar day says it and has the dot; the list's row says how many", async () => {
    await page("calendar", { requests: [theirs()] });
    const day = await main().findByRole("button", { name: "Wed 20 Jan: 10:00 free, 12:00 free, 15:00 free, 1 to answer" });
    expect(day.querySelectorAll("[data-waits]")).toHaveLength(1);
    expect(Array.from(day.querySelectorAll("span.block")).map((s) => s.className.includes("--org"))).toEqual([true, false, false]);
    expect(main().getByRole("button", { name: /^Thu 21 Jan/ }).querySelector("[data-waits]")).toBeNull();
    expect(screen.getByText("2 lessons to answer").className).toBe("chip ask");
  });
  test("answered: nothing of it is left", async () => {
    await page("timeline", { requests: [theirs({ wrote: "no" })] });
    expect(main().queryByText("Nino asks you")).toBeNull();
    expect(screen.queryByText(/to answer/)).toBeNull();
  });
  test("a lesson of mine says who is asked", async () => {
    await page("timeline", { requests: [req()] });
    expect(await main().findAllByText("asked Nino")).toHaveLength(2);
  });
  test("the chats are looked through when Lessons opens and when it is seen again", async () => {
    const p = await page("timeline");
    await waitFor(() => expect(p.looks()).toBe(1));
    fireEvent(document, new Event("visibilitychange"));
    expect(p.looks()).toBe(2);
  });
});
