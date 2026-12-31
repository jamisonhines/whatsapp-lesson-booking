// @vitest-environment jsdom
// An instructor on the page: opened from the list and from the Overview, the tabs, the chat
// and the Agent, and the words that say "booking" or "client" elsewhere.
import { useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule from "../app";
import { NO_CARD } from "../src/instructor-chat";
import type { Instructor } from "../src/instructors";
import { TEST_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => {};
afterEach(() => cleanup());

const file = (client: string, whatsapp: string | null, slots: unknown[] = []) =>
  `---\nformat: 2\nclient: "${client}"\nwhatsapp: ${JSON.stringify(whatsapp)}\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":${JSON.stringify(whatsapp)},"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: false\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`;
const NINO = "instructor--nino";
const nino = pb(NINO, file("Nino", "+999 555 010 111"));
// A lesson with Old, whose card is gone: the list still shows what is owed.
const tom = pb("tom-2027-01", file("Tom", null, [{ id: "l1", date: "2027-01-10", start: "10:00", status: "done", sport: "ski", guests: ["g1"], handoff: { way: "out", instructor: "old", percent: 20 } }]));
const card = (id: string, name: string, whatsapp: string | null): Instructor => ({ id, name, percent: null, sample: false, whatsapp, google: null, their_calendar: null });
const BOOK = { default_percent: 20, instructors: [{ ...card("nino", "Nino", "+999 555 010 111"), google: "nino@example.com" }] };

async function page(subPath: string, { chats = [nino], old = false, rows = [tom], share, remove = () => ({ ok: true }) }: { remove?: () => unknown; chats?: unknown[] | null; old?: boolean; rows?: unknown[]; share?: unknown } = {}) {
  const app = await loadPluginApp(appModule);
  const panel = app.navPanels.find((p) => p.id === "lessons")!;
  const Page = panel.component as (props: { subPath: string }) => ReactNode;
  let move!: (sub: string) => void;
  // bb changes the address on the page as it stands.
  const Routed = () => {
    const [at, set] = useState(subPath);
    move = set;
    return <Page subPath={at} />;
  };
  const r = renderSlot({ ...panel, component: Routed } as never, { subPath } as never, {
    rpc: {
      bookings_list: () => ({ rows, ...(chats === null ? {} : { instructorChats: chats }), instructors: old ? { ...BOOK, instructors: [] } : BOOK, today: "2027-01-18", drafting: {}, daysOff: [], rules: TEST_RULES, blocked: null, place: { name: "Ann", place: "Zermatt", timeZone: "Europe/Zurich" } }),
      chat_read: () => ({ state: "ok", note: null, mac: "MacBook Air", readAt: "2027-01-18T10:00:00Z", name: "Nino", messages: [{ id: 1, fromMe: false, at: "2027-01-18T09:00:00Z", kind: "text", text: "Can you take a client?" }], total: 1, chat: "g1", members: [] }),
      send_check: () => ({ available: { kind: "none", reason: "No Mac" }, locked: null, latest: null }),
      ...(share === undefined ? {} : { share_state: () => share }),
      settings_calendars: () => ({ calendars: [], error: null, chosen: { bookings: null, daysOff: [] } }),
      instructor_remove: remove,
      photo_get: () => ({ photo: null }),
      groups_find: () => ({ groups: [], note: null }),
      dispatch_read: () => ({ past: [], live: [], running: false, error: null }),
      instructor_add: () => ({ id: "nino", book: BOOK }),
      people_find: () => ({ whatsapp: "off", rows: [], note: null }),
    } as never,
  });
  await waitFor(() => expect(screen.getAllByText("Tom").length).toBeGreaterThan(0));
  const navs = () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath);
  return { navs, changed: () => r.behavior.emitRealtime("lessons-changed", null), go: (sub: string) => act(async () => move(sub)), methods: () => r.inspection.rpcCalls.map((c) => c.method) };
}
const main = () => within(screen.getByRole("main"));
const list = () => within(screen.getByRole("region", { name: "Instructors" }));

describe("opening it", () => {
  test("a tap in the list opens the chat, and the row is marked while it or the Agent is open", async () => {
    const { navs } = await page("");
    fireEvent.click(list().getByRole("button", { name: /^NNino|^Nino/ }));
    expect(navs()).toEqual([NINO]);
    for (const sub of [NINO, `${NINO}/dispatch`, "commission/nino"]) {
      cleanup();
      await page(sub);
      expect(list().getByRole("button", { name: /Nino/ }).getAttribute("aria-current"), sub).toBe("true");
    }
  });
  test("someone whose card is gone opens their card, where the open cut is", async () => {
    const { navs } = await page("", { old: true, chats: [] });
    fireEvent.click(list().getByRole("button", { name: /owes you/ }));
    expect(navs()).toEqual(["commission/old"]);
  });
  test("a new instructor opens on their Commission tab, where the cut is set", async () => {
    const { navs } = await page("");
    fireEvent.click(list().getByRole("button", { name: "Add an instructor" }));
    const form = within(await screen.findByRole("form", { name: "Add an instructor" }));
    fireEvent.change(form.getByRole("textbox", { name: "Instructor's name" }), { target: { value: "Nino" } });
    fireEvent.click(form.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(navs()).toEqual([`${NINO}/commission`]));
  });
  test("the name on the Overview's Commission tab opens theirs, and Back returns there, through every tab", async () => {
    const { navs } = await page("commission");
    fireEvent.click(within(main().getByRole("region", { name: "Nino" })).getByRole("button", { name: "Nino" }));
    expect(navs()).toEqual([`commission/${NINO}/commission`]);
    cleanup();
    const there = await page(`commission/${NINO}/commission`);
    fireEvent.click(main().getByRole("tab", { name: "Calendar" }));
    fireEvent.click(main().getByLabelText("Back"));
    expect(there.navs()).toEqual([`commission/${NINO}/calendar`, "commission"]);
  });
});

describe("the tabs", () => {
  const S = (id: string, date: string | null, status: string, handoff: object) => ({ id, date, start: date === null ? null : "10:00", status, sport: "ski", guests: ["g1"], handoff });
  const inn = { way: "in", instructor: "nino", percent: 20 };
  const out = { way: "out", instructor: "nino", percent: 20 };
  const rows = [
    pb("sara-2027-01", file("Sara", null, [S("l1", "2027-01-20", "booked", inn), S("l2", "2027-01-10", "paid", { ...inn, settled: "2027-01-11" }), S("l3", null, "requested", inn)])),
    pb("tom-2027-01", file("Tom", null, [S("l1", "2027-01-12", "done", out), S("l2", "2027-01-13", "cancelled", out), S("l3", "2027-01-14", "booked", { ...out, instructor: "ben" })])),
  ];

  test("Chat, Lessons, Commission, Calendar, with the count the list gives", async () => {
    const { navs } = await page(NINO, { rows });
    const tabs = within(main().getByRole("tablist", { name: "Instructor" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Chat", "Lessons 4", "Commission", "Calendar"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false"]);
    for (const t of tabs) fireEvent.click(t);
    expect(navs()).toEqual([NINO, `${NINO}/lessons`, `${NINO}/commission`, `${NINO}/calendar`]);
  });

  test("Lessons: those they sent him first, then his to them, the latest day on top; a tap opens the booking, and Back returns", async () => {
    const { navs } = await page(`${NINO}/lessons`, { rows });
    const said = (name: string) => within(main().getByRole("region", { name })).getAllByRole("button").map((b) => b.textContent);
    expect(main().getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Sent you", "You sent"]);
    expect(said("Sent you")).toEqual(["Sara · no dateRequested", "Sara · Wed 20 Jan, 10:00Booked", "Sara · Sun 10 Jan, 10:00Paid"]);
    expect(said("You sent")).toEqual(["Tom · Wed 13 Jan, 10:00Cancelled", "Tom · Tue 12 Jan, 10:00Done"]);
    fireEvent.click(main().getByRole("button", { name: /Tom · Tue 12 Jan/ }));
    expect(navs()).toEqual([`${NINO}/lessons/tom-2027-01/lessons`]);
    cleanup();
    const booking = await page(`${NINO}/lessons/tom-2027-01/lessons`, { rows });
    fireEvent.click(main().getByLabelText("Back"));
    expect(booking.navs()).toEqual([`${NINO}/lessons`]);
  });

  test("no lessons with them: says so", async () => {
    await page(`${NINO}/lessons`);
    expect(main().getByText("No lessons with Nino yet. Pick who teaches on a lesson's card, in the client's booking.")).toBeTruthy();
  });

  test("what is typed in the chat is still there after a look at the other tabs", async () => {
    const { go } = await page(NINO);
    await main().findByText("Can you take a client?");
    fireEvent.change(main().getByRole("textbox"), { target: { value: "Half a" } });
    for (const tab of ["lessons", "commission", "calendar"]) {
      await go(`${NINO}/${tab}`);
      expect(main().queryByRole("textbox")).toBeNull();
    }
    await go(NINO);
    expect((main().getByRole("textbox") as HTMLTextAreaElement).value).toBe("Half a");
  });

  test("a day on their Calendar opens his Timeline there", async () => {
    const theirs = { nino: { state: "ok", open: [{ date: "2027-01-19", start: "10:00" }], from: "2027-01-18", to: "2027-01-30" } };
    const { navs } = await page(`${NINO}/calendar`, { share: { people: { nino: { state: "off", why: null } }, others: [], old: null, needsOk: false, theirs, offers: {}, me: null, starts: ["10:00"], calendar: null } });
    fireEvent.click(await main().findByRole("button", { name: "Tue 19 Jan: 10:00 looks open" }));
    expect(navs()).toEqual(["timeline/2027-01-19"]);
  });

  test("Delete leaves for where he came from", async () => {
    const { navs, methods } = await page(`commission/${NINO}/commission`);
    fireEvent.click(main().getByRole("button", { name: "Delete Nino" }));
    await new Promise((done) => setTimeout(done, 450));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(navs()).toEqual(["commission"]));
    expect(methods()).toContain("instructor_remove");
  });

  test("Delete leaves too when a read brings the news before the answer", async () => {
    let answer!: (v: unknown) => void;
    const chats: unknown[] = [nino];
    const { navs, changed } = await page(`${NINO}/commission`, { chats, remove: () => new Promise((ok) => (answer = ok)) });
    fireEvent.click(main().getByRole("button", { name: "Delete Nino" }));
    await new Promise((done) => setTimeout(done, 450));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    chats.pop();
    await changed();
    await waitFor(() => expect(main().getByText(NO_CARD)).toBeTruthy());
    await act(async () => answer({ ok: true }));
    await waitFor(() => expect(navs()).toEqual([""]));
  });
});

describe("the chat", () => {
  test("has the top line, the messages and the box, and none of a booking's tabs or a Card button", async () => {
    const { navs, methods } = await page(NINO);
    expect(await main().findByText("Can you take a client?")).toBeTruthy();
    expect(main().queryByRole("tablist", { name: "Booking" })).toBeNull();
    expect(main().getByRole("textbox")).toBeTruthy();
    expect(main().queryByRole("button", { name: "Card" })).toBeNull();
    fireEvent.click(main().getByRole("button", { name: "Agent" }));
    expect(navs()).toEqual([`${NINO}/dispatch`]);
    // Groups are made on a booking only, so none is looked for.
    expect(methods()).not.toContain("create_check");
  });
  test("a screen reader hears their name, not Client", async () => {
    await page(NINO);
    await main().findByText("Can you take a client?");
    expect(main().getByText("Nino:")).toBeTruthy();
    expect(main().queryByText("Client:")).toBeNull();
  });
  test("+ Chat links a group and does not offer to make one", async () => {
    await page(NINO);
    fireEvent.click(await main().findByRole("button", { name: "+ Chat" }));
    expect(main().getByRole("heading", { name: "Add a chat with Nino" })).toBeTruthy();
    expect(await main().findByText("No WhatsApp groups with Nino yet.")).toBeTruthy();
    expect(main().queryByText(/this booking/)).toBeNull();
    expect(main().queryByRole("button", { name: /Make a new WhatsApp group/ })).toBeNull();
  });
  test("a booking's other views in the address show the chat", async () => {
    await page(`${NINO}/people`);
    expect(await main().findByText("Can you take a client?")).toBeTruthy();
  });
  test("a file that can't be read says so above the chat", async () => {
    await page(NINO, { chats: [{ ...nino, problems: [`${NINO}.md can't be read (x).`], unreadable: true }] });
    expect(main().getByRole("alert").textContent).toContain("can't be read");
  });
  test("no card any more, or an older server: it says there is no chat", async () => {
    for (const chats of [[], null]) {
      await page(NINO, { chats });
      expect(main().getByText(NO_CARD)).toBeTruthy();
      cleanup();
    }
  });
});

describe("the Agent", () => {
  test("opens for the instructor, and says what to ask", async () => {
    const { navs } = await page(`${NINO}/dispatch`);
    expect(main().getByRole("heading", { name: "Nino · Agent" })).toBeTruthy();
    expect(await main().findByText(/tell the Agent to read it and fill in the lessons/)).toBeTruthy();
    fireEvent.click(main().getByRole("button", { name: "Back to the chat" }));
    expect(navs()).toEqual([NINO]);
  });
});
