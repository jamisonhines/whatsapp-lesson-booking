// @vitest-environment jsdom
// The Settings tab against a stand-in for the server's three calls (the real ones: server-settings.test.ts).
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { CalendarInfo } from "../src/connector";
import { DAYS_OFF_FROM_THERE, RULES_MAY_DIFFER, type SaveOut, type SettingsCalendars, type SettingsView } from "../src/settings-view";
import type { ShareCalendars, SharePickOut } from "../src/share-rpc";
import { SettingsPanel } from "../ui/SettingsView";
import { forgetSettings } from "../ui/useSettingsCards";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetSettings();
});

const VIEW: SettingsView = {
  hash: "h1",
  currency: "USD",
  lessonMinutes: 120,
  tiers: [
    { fromLessons: 1, byPeople: [110, 140, 170] },
    { fromLessons: 3, byPeople: [100, 130, 160] },
  ],
  starts: ["10:00", "12:00", "15:00"],
  name: "Ann",
  place: null,
  timeZone: "Asia/Dubai",
  confirmHours: 24,
  oneDay: { days: ["mon", "fri"], prefer: "mon" },
  auto: { present: true, on: false, quietMinutes: 2 },
  calendar: { on: true, why: null, bookings: "Old Lessons", daysOff: ["Days Off"] },
  left: null,
};
const LIST: CalendarInfo[] = [
  { id: "me@example.com", name: "Ann", canWrite: true, primary: true },
  { id: "old@group", name: "Old Lessons", canWrite: true },
  { id: "new@group", name: "New Lessons", canWrite: true },
  { id: "off@group", name: "Days Off", canWrite: true },
  { id: "club@group", name: "Ski Club", canWrite: false },
];
const CALENDARS: SettingsCalendars = { calendars: LIST, error: null, chosen: { bookings: "old@group", daysOff: ["off@group"] } };
const CHANGED = "settings.md was changed since this page opened. Look again, then save.";

type Sent = { hash: string; change: Record<string, unknown>; answer?: { token: string; choice: string } };
type Save = (sent: Sent, server: Server) => SaveOut | Promise<SaveOut>;
type Server = { view: SettingsView; calendars: SettingsCalendars | Promise<SettingsCalendars> };
const savedAs = (server: Server, over: Partial<SettingsView>, more: { note?: string; drafts?: { id: string; client: string }[] } = {}): SaveOut => {
  server.view = { ...server.view, hash: `${server.view.hash}+`, ...over };
  return { status: "saved", view: server.view, drafts: more.drafts ?? [], note: more.note ?? null };
};

async function open({ view = {}, calendars = CALENDARS, save = (_, server) => savedAs(server, {}) }: { view?: Partial<SettingsView>; calendars?: SettingsCalendars | Promise<SettingsCalendars>; save?: Save } = {}) {
  const server: Server = { view: { ...VIEW, ...view }, calendars };
  const sent: Sent[] = [];
  const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
    if (method === "settings_get") return structuredClone(server.view);
    if (method === "settings_calendars") return structuredClone(await server.calendars);
    sent.push(structuredClone(input) as Sent);
    return save(input as Sent, server);
  });
  const [report, onOpen] = [vi.fn(), vi.fn()];
  const rpc = { call } as never;
  const slot = renderSlot({ id: "t", title: "t", component: () => <SettingsPanel rpc={rpc} report={report} onOpen={onOpen} /> } as never, {} as never, {});
  await screen.findByRole("region", { name: "Prices" });
  return { server, sent, call, report, onOpen, changed: () => slot.behavior.emitRealtime("lessons-changed", null), container: slot.container };
}
const card = (name: string) => within(screen.getByRole("region", { name }));
const box = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
const pick = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const tap = (where: ReturnType<typeof card>, name: string) => fireEvent.click(where.getByRole("button", { name }));
const buttons = (where: ReturnType<typeof card>) => where.queryAllByRole("button").map((b) => b.textContent);
const settled = (name: string) => waitFor(() => expect(card(name).queryByRole("button", { name: "Cancel" })).toBeNull());
const offBox = () => card("Calendars").findByRole<HTMLSelectElement>("combobox", { name: "Days off come from" });
/** What the closed drop-down reads. */
const shown = (el: HTMLSelectElement) => el.selectedOptions[0]?.textContent;
const WRONG = "Write a price from 0 to 100000.";
const ONE = "1 person, 1 or 2 lessons";

describe("prices", () => {
  test("the grid: a box per number of people and trip size", async () => {
    await open();
    expect(Array.from(document.querySelectorAll(".pgrid b"), (b) => b.textContent)).toEqual(["1 or 2 lessons", "3 or more lessons"]);
    expect(["1 person", "2 people", "3 people"].map((p) => [box(`${p}, 1 or 2 lessons`).value, box(`${p}, 3 or more lessons`).value])).toEqual([["110", "100"], ["140", "130"], ["170", "160"]]);
    expect(card("Prices").queryByRole("button", { name: "Save" })).toBeNull();
    expect(card("Prices").queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  test("one box changed sends exactly that table with the hash it read; then Save goes", async () => {
    const { sent } = await open({ save: (_, s) => savedAs(s, { tiers: [{ fromLessons: 1, byPeople: [120, 140, 170] }, VIEW.tiers[1]] }) });
    type(ONE, "120");
    tap(card("Prices"), "Save");
    await settled("Prices");
    expect(sent).toEqual([{ hash: "h1", change: { kind: "prices", tiers: [{ fromLessons: 1, byPeople: [120, 140, 170] }, { fromLessons: 3, byPeople: [100, 130, 160] }] } }]);
    expect(box(ONE).value).toBe("120");
  });

  test("Cancel, or typing the old price again, puts it back", async () => {
    await open();
    type(ONE, "120");
    tap(card("Prices"), "Cancel");
    expect(box(ONE).value).toBe("110");
    type(ONE, "120");
    type(ONE, "110");
    expect(card("Prices").queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("empty, 12o, negative, too high and 1,500 are refused beside the box and never sent", async () => {
    const { sent } = await open();
    for (const bad of ["", "  ", "12o", "-5", "100001", "1,500", "1.500", "1e3"]) {
      type(ONE, bad);
      tap(card("Prices"), "Save");
      expect(card("Prices").getByRole("alert").textContent, bad).toBe(WRONG);
      expect(box(ONE).getAttribute("aria-invalid"), bad).toBe("true");
    }
    expect(box("2 people, 1 or 2 lessons").getAttribute("aria-invalid")).toBeNull();
    type(ONE, "0");
    expect(card("Prices").queryByRole("alert")).toBeNull();
    expect(sent).toEqual([]);
  });

  test("a comma from a phone's number keys is the decimal point", async () => {
    const { sent } = await open();
    type(ONE, "110,5");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toMatchObject({ tiers: [{ byPeople: [110.5, 140, 170] }, {}] });
  });

  const sizes = () => within(card("Prices").getByRole("list", { name: "Trip sizes" })).getAllByRole("listitem").map((li) => li.textContent);
  const TO = (n: number) => `Trip size ${n} ends at`;

  test("one to three lessons at one price, four or more at another: he types where a size ends", async () => {
    const { sent } = await open();
    expect(sizes()).toEqual(["1 to lessons", "3 or more lessons"]);
    expect(box(TO(1)).value).toBe("2");
    expect(screen.queryByRole("textbox", { name: TO(2) })).toBeNull();
    type(TO(1), "3");
    // The next size starts one later by itself, and the table's headings follow.
    expect(sizes()).toEqual(["1 to lessons", "4 or more lessons"]);
    expect(box("1 person, 1 to 3 lessons").value).toBe("110");
    expect(box("1 person, 4 or more lessons").value).toBe("100");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toEqual({ kind: "prices", tiers: [VIEW.tiers[0], { fromLessons: 4, byPeople: [100, 130, 160] }] });
  });

  test("a trip size added gives the old last one an end; one taken away gives its lessons to the size before it", async () => {
    const { sent } = await open();
    tap(card("Prices"), "+ Trip size");
    expect(sizes()).toEqual(["1 to lessons", "3 to lessons", "5 or more lessons"]);
    expect(box(TO(2)).value).toBe("4");
    expect(box("1 person, 5 or more lessons").value).toBe("100");
    type(TO(2), "6");
    type("1 person, 7 or more lessons", "90");
    tap(card("Prices"), "Remove 3 to 6 lessons");
    expect(box(TO(1)).value).toBe("6");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toEqual({ kind: "prices", tiers: [VIEW.tiers[0], { fromLessons: 7, byPeople: [90, 130, 160] }] });
  });

  test("the first one taken away gives its lessons to the next; the last, to the one before; the only one stays", async () => {
    const { sent } = await open();
    tap(card("Prices"), "Remove 3 or more lessons");
    expect(sizes()).toEqual(["1 or more lessons"]);
    expect(card("Prices").queryByRole("button", { name: /^Remove .*lessons$/ })).toBeNull();
    tap(card("Prices"), "Cancel");
    tap(card("Prices"), "Remove 1 or 2 lessons");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toEqual({ kind: "prices", tiers: [{ fromLessons: 1, byPeople: [100, 130, 160] }] });
  });

  test("a trip size can't end before it starts", async () => {
    const { sent } = await open();
    tap(card("Prices"), "+ Trip size");
    for (const bad of ["2", "", "4.5", "x"]) {
      type(TO(2), bad);
      tap(card("Prices"), "Save");
      expect(card("Prices").getByRole("alert").textContent, bad).toBe("Write a whole number of lessons, 3 or more.");
      expect(box(TO(2)).getAttribute("aria-invalid"), bad).toBe("true");
    }
    type(TO(1), "0");
    expect(card("Prices").getAllByRole("alert").map((a) => a.textContent)).toContain("Write a whole number of lessons, 1 or more.");
    expect(sent).toEqual([]);
  });

  test("a row for one more person starts empty and needs a price; only the last row has the x, never the only one", async () => {
    const { sent } = await open();
    const removes = () => card("Prices").queryAllByRole("button", { name: /^Remove the row/ }).map((b) => b.getAttribute("aria-label"));
    expect(removes()).toEqual(["Remove the row for 3 people"]);
    tap(card("Prices"), "+ Row for 4 people");
    expect(removes()).toEqual(["Remove the row for 4 people"]);
    expect(box("4 people, 1 or 2 lessons").value).toBe("");
    tap(card("Prices"), "Save");
    expect(card("Prices").getByRole("alert").textContent).toBe(WRONG);
    type("4 people, 1 or 2 lessons", "200");
    type("4 people, 3 or more lessons", "190");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    await settled("Prices");
    expect(sent[0].change).toMatchObject({ tiers: [{ byPeople: [110, 140, 170, 200] }, { byPeople: [100, 130, 160, 190] }] });
    for (const n of [3, 2]) tap(card("Prices"), `Remove the row for ${n} people`);
    expect(removes()).toEqual([]);
    expect(card("Prices").getByRole("button", { name: "+ Row for 2 people" })).toBeTruthy();
  });

  const currency = () => card("Prices").getByRole<HTMLSelectElement>("combobox", { name: "Currency" });
  test("the currency is a drop-down; it goes along with the prices in one save", async () => {
    const { sent } = await open({ save: (i, s) => savedAs(s, { currency: String(i.change.currency) }) });
    expect(Array.from(currency().options, (o) => o.value)).toEqual(["USD", "EUR", "GBP", "CHF", "GEL", "CZK", "CAD", "AUD", "NZD", "JPY", "NOK", "SEK", "other"]);
    pick(currency(), "EUR");
    expect(card("Prices").getByText("The amounts are not converted.")).toBeTruthy();
    type(ONE, "120");
    tap(card("Prices"), "Save");
    await settled("Prices");
    expect(sent.map((s) => s.change)).toEqual([{ kind: "prices", currency: "EUR", tiers: [{ fromLessons: 1, byPeople: [120, 140, 170] }, VIEW.tiers[1]] }]);
  });
  test("Other takes any three letters; one that is not in the list is in it while it is his", async () => {
    const { sent } = await open({ view: { currency: "PLN" } });
    expect(currency().value).toBe("PLN");
    pick(currency(), "other");
    tap(card("Prices"), "Save");
    expect(card("Prices").getByRole("alert").textContent).toBe("Write 3 letters, like USD.");
    type("Currency code", "tr");
    expect(card("Prices").getByRole("alert")).toBeTruthy();
    type("Currency code", " try ");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toMatchObject({ currency: "TRY" });
  });

  test("two quick taps on Save write once", async () => {
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const { sent } = await open({ save: async (_, s) => (await held, savedAs(s, {})) });
    type(ONE, "120");
    const save = card("Prices").getByRole("button", { name: "Save" });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(save);
    finish();
    await settled("Prices");
    expect(sent).toHaveLength(1);
  });

  test("a trip size typed as 3,0 is sent as the 3 that was read", async () => {
    const { sent } = await open();
    type(TO(1), "3,0");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toMatchObject({ tiers: [{ fromLessons: 1 }, { fromLessons: 4 }] });
  });

  const DRAFTS = "Check these drafts: they may quote the old prices.";
  const withDrafts: Save = (_, s) => savedAs(s, {}, { drafts: [{ id: "anna-2027-01", client: "Anna" }, { id: "ben-2027-01", client: "Ben" }] });
  test("the drafts to check are still there after opening Anna's booking and coming back, until Done", async () => {
    const { onOpen } = await open({ save: withDrafts });
    type(ONE, "120");
    tap(card("Prices"), "Save");
    await card("Prices").findByText(DRAFTS);
    tap(card("Prices"), "Anna");
    expect(onOpen).toHaveBeenCalledWith("anna-2027-01");
    cleanup();
    await open();
    expect(card("Prices").getByText(DRAFTS)).toBeTruthy();
    expect(card("Prices").getByRole("button", { name: "Ben" })).toBeTruthy();
    type(ONE, "125");
    tap(card("Prices"), "Cancel");
    expect(card("Prices").getByText(DRAFTS)).toBeTruthy();
    tap(card("Prices"), "Done");
    expect(card("Prices").queryByText(DRAFTS)).toBeNull();
    cleanup();
    await open();
    expect(card("Prices").queryByText(DRAFTS)).toBeNull();
  });
  test("saving prices again puts the new list in place of the old one", async () => {
    let drafts = [{ id: "anna-2027-01", client: "Anna" }];
    await open({ save: (_, s) => savedAs(s, {}, { drafts }) });
    type(ONE, "120");
    tap(card("Prices"), "Save");
    await card("Prices").findByRole("button", { name: "Anna" });
    drafts = [];
    type(ONE, "130");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(card("Prices").queryByText(DRAFTS)).toBeNull());
  });
});

describe("the lesson length, in Prices", () => {
  const length = () => card("Prices").getByRole<HTMLSelectElement>("combobox", { name: "Each lesson is" });
  const ask = (about: "length" | "prices"): SaveOut =>
    about === "length"
      ? { status: "ask", token: "len", ask: { about, from: 120, to: 60, coming: 1, calendar: null } }
      : { status: "ask", token: "pri", ask: { about, impact: { lessons: 1, requests: 0, rows: [{ id: "a", client: "Anna", lessons: 1, from: 110, to: 120 }] } } };
  const LENGTH = { kind: "starts", starts: VIEW.starts, lessonMinutes: 60 };
  const PRICES = { kind: "prices", tiers: [{ fromLessons: 1, byPeople: [120, 140, 170] }, VIEW.tiers[1]] };

  test("the card goes currency, trip sizes, length, prices; Times has only the starts", async () => {
    await open();
    const at = [card("Prices").getByRole("combobox", { name: "Currency" }), card("Prices").getByRole("list", { name: "Trip sizes" }), length(), box(ONE)];
    for (let i = 1; i < at.length; i++) expect(at[i - 1].compareDocumentPosition(at[i]) & Node.DOCUMENT_POSITION_FOLLOWING, String(i)).toBeTruthy();
    expect(card("Times").queryByRole("combobox")).toBeNull();
  });
  test("30 minutes to 4 hours in quarters; alone it is sent with the starts as they are, and no prices", async () => {
    const { sent } = await open();
    expect(length().value).toBe("120");
    expect(length().options).toHaveLength(15);
    expect(Array.from(length().options, (o) => o.textContent)).toEqual(expect.arrayContaining(["30 min", "1 hour", "1 hour 15 min", "2 hours", "4 hours"]));
    pick(length(), "60");
    expect(card("Prices").getByText("Prices are per lesson and stay as they are.")).toBeTruthy();
    tap(card("Prices"), "Save");
    await settled("Prices");
    expect(sent.map((s) => s.change)).toEqual([LENGTH]);
  });
  test("a length of the file's own is in the list too", async () => {
    await open({ view: { lessonMinutes: 50 } });
    expect(length().value).toBe("50");
    expect(Array.from(length().options, (o) => o.textContent).slice(0, 4)).toEqual(["30 min", "45 min", "50 min", "1 hour"]);
  });
  test("with prices: the length first, then the prices, each with its own question; the rules note stands once", async () => {
    const { sent } = await open({ save: (i, s) => (i.answer === undefined ? ask(i.change.kind === "starts" ? "length" : "prices") : savedAs(s, i.change.kind === "starts" ? { lessonMinutes: 60 } : {}, { note: i.change.kind === "starts" ? `Check the draft for Anna. ${RULES_MAY_DIFFER}` : RULES_MAY_DIFFER })) });
    pick(length(), "60");
    type(ONE, "120");
    tap(card("Prices"), "Save");
    tap(within(await screen.findByRole("dialog")), "Change");
    await screen.findByText("This changes 1 lesson that already has a price");
    tap(within(screen.getByRole("dialog")), "Change them too");
    await settled("Prices");
    expect(sent.map((s) => [s.hash, s.change, s.answer?.token])).toEqual([["h1", LENGTH, undefined], ["h1", LENGTH, "len"], ["h1+", PRICES, undefined], ["h1+", PRICES, "pri"]]);
    expect(card("Prices").getAllByText(new RegExp(RULES_MAY_DIFFER))).toHaveLength(1);
  });
  test("a bad price stops both before anything is sent; Cancel puts both back", async () => {
    const { sent } = await open();
    pick(length(), "60");
    type(ONE, "x");
    tap(card("Prices"), "Save");
    expect(sent).toEqual([]);
    tap(card("Prices"), "Cancel");
    expect([length().value, box(ONE).value]).toEqual(["120", "110"]);
  });
  test("longer than the starts are apart: change those first, under Times, and nothing is sent", async () => {
    const { sent } = await open();
    pick(length(), "150");
    type(ONE, "120");
    tap(card("Prices"), "Save");
    expect(card("Prices").getByRole("alert").textContent).toBe("Lessons of 2 hours 30 min don't fit the starts 10:00 and 12:00. Change the start times first, under Times, and save them.");
    expect(sent).toEqual([]);
    pick(length(), "105");
    expect(card("Prices").queryByRole("alert")).toBeNull();
  });
  /** The length saves; the prices do what `prices` says. */
  const lengthThen = async (prices: Save) => {
    const page = await open({ save: (i, s) => (i.change.kind === "starts" ? savedAs(s, { lessonMinutes: 60 }, { note: RULES_MAY_DIFFER }) : prices(i, s)) });
    pick(length(), "60");
    type(ONE, "120");
    tap(card("Prices"), "Save");
    return page;
  };
  test("the prices refused after the length was saved: both are said, and not that nothing was saved", async () => {
    await lengthThen(() => Promise.reject(new Error("Ben's booking has a problem in its file, so its price can't be checked. Fix that first. Nothing was saved.")));
    expect((await card("Prices").findByRole("alert")).textContent).toBe("The lesson length was saved. The prices were not: Ben's booking has a problem in its file, so its price can't be checked. Fix that first.");
    expect(card("Prices").getByText(RULES_MAY_DIFFER)).toBeTruthy();
    expect([length().value, box(ONE).value]).toEqual(["60", "120"]);
    cleanup();
    forgetSettings();
    await lengthThen(() => Promise.reject(new Error("The plugin is reloading: nothing was saved. Try again.")));
    expect((await card("Prices").findByRole("alert")).textContent).toBe("The lesson length was saved. The prices were not: The plugin is reloading. Try again.");
  });
  test("the price question left, or its answer refused, after the length was saved: said too", async () => {
    const HALF = "The lesson length was saved. The prices were not";
    await lengthThen((i) => (i.answer === undefined ? ask("prices") : Promise.reject(new Error("Anna's booking can't be changed: old format. Nothing was saved."))));
    tap(within(await screen.findByRole("dialog")), "Cancel");
    expect(card("Prices").getByText(`${HALF}.`)).toBeTruthy();
    // The next save is of the prices alone: nothing went before it.
    tap(card("Prices"), "Save");
    tap(within(await screen.findByRole("dialog")), "Keep their old price");
    expect((await card("Prices").findByRole("alert")).textContent).toBe("Anna's booking can't be changed: old format. Nothing was saved.");
    cleanup();
    forgetSettings();
    await lengthThen((i) => (i.answer === undefined ? ask("prices") : Promise.reject(new Error("Anna's booking can't be changed: old format. Nothing was saved."))));
    tap(within(await screen.findByRole("dialog")), "Keep their old price");
    expect((await card("Prices").findByRole("alert")).textContent).toBe(`${HALF}: Anna's booking can't be changed: old format.`);
  });
  test("prices stay as they are is said only when they do, on the card and in the pop-up", async () => {
    const STAY = "Prices are per lesson and stay as they are.";
    await open({ save: () => ask("length") });
    pick(length(), "60");
    expect(card("Prices").getByText(STAY)).toBeTruthy();
    type(ONE, "120");
    expect(card("Prices").queryByText(STAY)).toBeNull();
    tap(card("Prices"), "Save");
    expect((await screen.findByRole("dialog")).textContent).not.toContain(STAY);
  });
  test("starts closer than a lesson: make the lesson shorter first, and nothing is sent", async () => {
    const { sent } = await open();
    tap(card("Times"), "+ Time");
    fireEvent.change(card("Times").getByLabelText("New start time"), { target: { value: "11:00" } });
    tap(card("Times"), "Save");
    expect(card("Times").getByRole("alert").textContent).toBe("Lessons are 2 hours: these starts are too close. Make the lesson shorter first, in Prices.");
    expect(sent).toEqual([]);
  });
  test("a length picked is still there after another tab", async () => {
    await open();
    pick(length(), "60");
    cleanup();
    await open();
    expect(length().value).toBe("60");
  });
});

describe("a Save that is refused by a box", () => {
  const FIX = "Something above needs fixing.";
  test("prices: the first bad box has the cursor, on every tap, and a line stands beside Save until he types", async () => {
    await open();
    type("2 people, 3 or more lessons", "12o");
    type("Trip size 1 ends at", "0");
    expect(card("Prices").queryByText(FIX)).toBeNull();
    for (let i = 0; i < 2; i++) {
      tap(card("Prices"), "Save");
      expect(document.activeElement).toBe(box("Trip size 1 ends at"));
      expect(card("Prices").getByText(FIX).closest(".acts")!.contains(card("Prices").getByRole("button", { name: "Save" }))).toBe(true);
      (document.activeElement as HTMLElement).blur();
    }
    type("Trip size 1 ends at", "2");
    expect(card("Prices").queryByText(FIX)).toBeNull();
    tap(card("Prices"), "Save");
    expect(document.activeElement).toBe(box("2 people, 3 or more lessons"));
    tap(card("Prices"), "Cancel");
    expect(card("Prices").queryByText(FIX)).toBeNull();
  });
  test("drafts and invites too, and only that card", async () => {
    await open();
    type("Hours an invite may wait for a Yes", "x");
    tap(card("Drafts and invites"), "Save");
    expect(document.activeElement).toBe(box("Hours an invite may wait for a Yes"));
    expect(screen.getAllByText(FIX)).toHaveLength(1);
    expect(card("Drafts and invites").getByText(FIX)).toBeTruthy();
  });
});

test("a server that doesn't know this change yet: reload, in plain words", async () => {
  await open({ save: () => Promise.reject(Object.assign(new Error("rpc input validation failed for settings_save"), { code: "invalid_input" })) });
  type(ONE, "120");
  tap(card("Prices"), "Save");
  expect((await card("Prices").findByRole("alert")).textContent).toBe("Reload the page, then save again.");
  expect(box(ONE).value).toBe("120");
});

describe("leaving the tab with something typed", () => {
  test("a typed price comes back, and is saved on the file as it is now", async () => {
    await open();
    type(ONE, "120");
    cleanup();
    const { sent } = await open({ view: { hash: "h9", confirmHours: 30 } });
    expect(box(ONE).value).toBe("120");
    tap(card("Prices"), "Save");
    await settled("Prices");
    expect(sent.map((s) => s.hash)).toEqual(["h9"]);
    cleanup();
    await open();
    expect(box(ONE).value).toBe("110");
  });
  test("it is dropped when the prices in the file are others now", async () => {
    await open();
    type(ONE, "120");
    cleanup();
    await open({ view: { hash: "h9", tiers: [{ fromLessons: 1, byPeople: [115, 140, 170] }, VIEW.tiers[1]] } });
    expect(box(ONE).value).toBe("115");
    expect(card("Prices").queryByRole("button", { name: "Save" })).toBeNull();
  });
  test("cancelled, it does not come back", async () => {
    await open();
    type(ONE, "120");
    tap(card("Prices"), "Cancel");
    cleanup();
    await open();
    expect(box(ONE).value).toBe("110");
  });
  test("a days off calendar picked comes back once Google has answered", async () => {
    await open();
    pick(await offBox(), "club@group");
    cleanup();
    await open();
    expect(shown(await offBox())).toBe("Ski Club");
    expect(card("Calendars").getByRole("button", { name: "Save" })).toBeTruthy();
  });
});

describe("the price question", () => {
  const ask = (lessons: number, requests: number): SaveOut => ({
    status: "ask",
    token: "t1",
    ask: { about: "prices", impact: { lessons, requests, rows: [{ id: "anna-2027-01", client: "Anna", lessons: 2, from: 440, to: 480 }, { id: "ben-2027-01", client: "Ben", lessons: 1, from: 110, to: 120 }] } },
  });
  async function asked(lessons = 3, requests = 2, answered: Save = (_, s) => savedAs(s, {})) {
    const page = await open({ save: (i, s) => (i.answer === undefined ? ask(lessons, requests) : answered(i, s)) });
    type(ONE, "120");
    tap(card("Prices"), "Save");
    return { ...page, dialog: await screen.findByRole("dialog") };
  }

  test("says what changes, in the agreed words, and calls no amount a total", async () => {
    const { dialog } = await asked();
    expect(within(dialog).getByRole("heading").textContent).toBe("This changes 3 lessons that already have a price");
    expect(within(dialog).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["Anna: $440 to $480", "Ben: $110 to $120"]);
    expect(within(dialog).getByText("2 requests will use the new prices.")).toBeTruthy();
    expect(within(dialog).getByText("Kept lessons stay at their price, also when more lessons are added to the trip.")).toBeTruthy();
    expect(buttons(within(dialog))).toEqual(["Keep their old price", "Change them too", "Cancel"]);
    expect(dialog.textContent).not.toMatch(/total/i);
    expect(dialog.closest(".huroot")!.parentElement).toBe(document.body);
  });
  test("one lesson and no requests", async () => {
    const { dialog } = await asked(1, 0);
    expect(within(dialog).getByRole("heading").textContent).toBe("This changes 1 lesson that already has a price");
    expect(dialog.textContent).not.toContain("request");
  });
  test("each button sends its answer with the token and the same change", async () => {
    for (const [name, choice] of [["Keep their old price", "keep"], ["Change them too", "change"]]) {
      const { dialog, sent } = await asked();
      tap(within(dialog), name);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual({ ...sent[0], answer: { token: "t1", choice } });
      cleanup();
      forgetSettings();
    }
  });
  test("Cancel and Escape send nothing and keep what he typed", async () => {
    for (const leave of [(d: HTMLElement) => tap(within(d), "Cancel"), () => fireEvent.keyDown(document.body, { key: "Escape" })]) {
      const { dialog, sent } = await asked();
      // The pop-up listens for Escape from the moment it takes the focus, just after it is drawn.
      await waitFor(() => expect(document.activeElement).toBe(dialog));
      leave(dialog);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(sent).toHaveLength(1);
      expect(box(ONE).value).toBe("120");
      cleanup();
      forgetSettings();
    }
  });
  test("asked again when it would go differently by then", async () => {
    const { dialog, sent } = await asked(3, 2, (i, s) => (i.answer!.token === "t1" ? { ...(ask(4, 0) as Extract<SaveOut, { status: "ask" }>), token: "t2" } : savedAs(s, {})));
    tap(within(dialog), "Keep their old price");
    await screen.findByText("This changes 4 lessons that already have a price");
    tap(within(screen.getByRole("dialog")), "Keep their old price");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.map((s) => s.answer?.token)).toEqual([undefined, "t1", "t2"]);
  });
  test("a refusal after the answer closes the pop-up and stands on the card", async () => {
    const { dialog } = await asked(3, 0, () => Promise.reject(new Error("Anna's booking can't be changed.")));
    tap(within(dialog), "Keep their old price");
    expect((await card("Prices").findByRole("alert")).textContent).toBe("Anna's booking can't be changed.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(box(ONE).value).toBe("120");
  });
});

describe("the currency and the length questions", () => {
  async function asked(ask: Extract<SaveOut, { status: "ask" }>["ask"], start: () => void, name: string) {
    const page = await open({ save: (i, s) => (i.answer === undefined ? { status: "ask", token: "q1", ask } : savedAs(s, {})) });
    start();
    tap(card(name), "Save");
    return { ...page, dialog: within(await screen.findByRole("dialog")) };
  }
  const euro = () => pick(card("Prices").getByRole("combobox", { name: "Currency" }), "EUR");
  const rows = [{ id: "a", client: "Tomas", now: 400, next: 400 }, { id: "b", client: "Ben", now: 110, next: 120 }];
  const lines = (dialog: ReturnType<typeof within>) => dialog.getAllByRole("listitem").map((l: HTMLElement) => l.textContent);

  test("currency alone: every agreed amount, the numbers stay, Change or Cancel", async () => {
    const { dialog, sent } = await asked({ about: "currency", from: "USD", to: "EUR", rows: [rows[0]], lessons: 0, requests: 0 }, euro, "Prices");
    expect(dialog.getByRole("heading").textContent).toBe("Change the currency to EUR?");
    expect(lines(dialog)).toEqual(["$400 becomes \u20ac400 for Tomas."]);
    expect(dialog.getByText("The numbers stay the same.")).toBeTruthy();
    expect(buttons(dialog)).toEqual(["Change", "Cancel"]);
    tap(dialog, "Change");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].answer).toEqual({ token: "q1", choice: "change" });
  });
  test("with new prices: what each answer makes of it, and that Keep holds a number, not its worth", async () => {
    const { dialog, sent } = await asked({ about: "currency", from: "USD", to: "EUR", rows, lessons: 1, requests: 1 }, euro, "Prices");
    expect(dialog.getByRole("heading").textContent).toBe("Change the currency to EUR and the prices too?");
    expect(lines(dialog)).toEqual(["Tomas: $400 becomes \u20ac400.", "Ben: $110 becomes \u20ac110 if kept, \u20ac120 with the new prices."]);
    expect(dialog.getByText("Nothing is converted. Keep holds the old number, now in EUR.")).toBeTruthy();
    expect(dialog.getByText("1 request will use the new prices.")).toBeTruthy();
    expect(buttons(dialog)).toEqual(["Keep the old numbers", "Use the new prices", "Cancel"]);
    tap(dialog, "Keep the old numbers");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].answer!.choice).toBe("keep");
  });

  const hour = () => pick(card("Prices").getByRole("combobox", { name: "Each lesson is" }), "60");
  test("length: how many lessons, in the calendar, and that prices stay", async () => {
    const { dialog, sent } = await asked({ about: "length", from: 120, to: 60, coming: 5, calendar: { name: "Old Lessons", coming: 3, past: 1 } }, hour, "Prices");
    expect(dialog.getByRole("heading").textContent).toBe("Make each lesson 1 hour?");
    expect(dialog.getByText("5 coming lessons go from 2 hours to 1 hour.")).toBeTruthy();
    expect(dialog.getByText("In Old Lessons 3 coming lessons and 1 past lesson get the new length. Nobody is emailed.")).toBeTruthy();
    expect(dialog.getByText("Prices are per lesson and stay as they are.")).toBeTruthy();
    expect(buttons(dialog)).toEqual(["Change", "Cancel"]);
    tap(dialog, "Change");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ hash: "h1", change: { kind: "starts", starts: VIEW.starts, lessonMinutes: 60 }, answer: { token: "q1", choice: "change" } });
  });
  test("length with the calendar off, and with only past lessons in it", async () => {
    await asked({ about: "length", from: 120, to: 60, coming: 1, calendar: null }, hour, "Prices");
    expect(screen.getByRole("dialog").textContent).toContain("1 coming lesson goes from 2 hours to 1 hour.");
    expect(screen.getByRole("dialog").textContent).toContain("Calendar sync is off, so invites can't be checked. Turning it on later may email invited clients.");
    expect(screen.getByRole("dialog").textContent).not.toContain("Nobody is emailed");
    cleanup();
    forgetSettings();
    await asked({ about: "length", from: 120, to: 60, coming: 0, calendar: { name: "Old Lessons", coming: 0, past: 2 } }, hour, "Prices");
    expect(screen.getByRole("dialog").textContent).toContain("In Old Lessons 2 past lessons get the new length. Nobody is emailed.");
    expect(screen.getByRole("dialog").textContent).not.toContain("coming");
  });
});

describe("calendars", () => {
  const into = () => card("Calendars").findByRole<HTMLSelectElement>("combobox", { name: "Bookings go into" });
  const words = (el: HTMLSelectElement) => Array.from(el.options, (o) => o.textContent);
  const ask = (over: object = {}): SaveOut => ({ status: "ask", token: "c1", ask: { about: "calendar", from: "Old Lessons", to: "New Lessons", move: 12, stay: 0, missing: false, ...over } });
  async function moving(over: object = {}, answered: Save = (_, s) => savedAs(s, {})) {
    const page = await open({ save: (i, s) => (i.answer === undefined ? ask(over) : answered(i, s)) });
    pick(await into(), "new@group");
    tap(card("Calendars"), "Save");
    return { ...page, dialog: await screen.findByRole("dialog") };
  }

  test("the dropdown has only calendars he can write to; days off come from one just like it: None, then all but the bookings one", async () => {
    await open();
    expect(words(await into())).toEqual(["Ann", "Old Lessons", "New Lessons", "Days Off"]);
    expect((await into()).value).toBe("old@group");
    expect(words(await offBox())).toEqual(["None", "Ann", "New Lessons", "Days Off", "Ski Club"]);
    expect(shown(await offBox())).toBe("Days Off");
    // The same component, look and place in the card.
    const [a, b] = [(await into()).closest("label")!, (await offBox()).closest("label")!];
    expect([b.className, b.parentElement, (await offBox()).className]).toEqual([a.className, a.parentElement, (await into()).className]);
    expect(buttons(card("Calendars"))).toEqual([]);
    expect(card("Calendars").getByRole("link", { name: /Open Google Calendar/ }).getAttribute("href")).toBe("https://calendar.google.com/calendar/");
  });

  test("another days off calendar takes the place of the present one, with the note about his own rules until the next change", async () => {
    const { sent } = await open({ save: (_, s) => ((s.calendars = { ...CALENDARS, chosen: { bookings: "old@group", daysOff: ["club@group"] } }), savedAs(s, { calendar: { ...VIEW.calendar, daysOff: ["Ski Club"] } }, { note: RULES_MAY_DIFFER })) });
    pick(await offBox(), "club@group");
    tap(card("Calendars"), "Save");
    await card("Calendars").findByText(RULES_MAY_DIFFER);
    expect(sent).toEqual([{ hash: "h1", change: { kind: "days_off_calendars", values: ["club@group"] } }]);
    expect(shown(await offBox())).toBe("Ski Club");
    pick(await offBox(), "off@group");
    expect(card("Calendars").queryByText(RULES_MAY_DIFFER)).toBeNull();
  });

  test("none: shown, and saved as an empty list", async () => {
    const { sent } = await open();
    pick(await offBox(), "none");
    tap(card("Calendars"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toEqual({ kind: "days_off_calendars", values: [] });
    cleanup();
    forgetSettings();
    await open({ view: { calendar: { ...VIEW.calendar, daysOff: [] } }, calendars: { ...CALENDARS, chosen: { bookings: "old@group", daysOff: [] } } });
    expect(shown(await offBox())).toBe("None");
  });

  const TWO = { ...CALENDARS, chosen: { bookings: "old@group", daysOff: ["off@group", "club@group"] } };
  test("several in the file are one choice with all their names, until he picks one in their place", async () => {
    const { sent } = await open({ view: { calendar: { ...VIEW.calendar, daysOff: ["Days Off", "Ski Club"] } }, calendars: TWO });
    expect(shown(await offBox())).toBe("Days Off, Ski Club");
    pick(await offBox(), "off@group");
    expect(shown(await offBox())).toBe("Days Off");
    // The way back is no change.
    pick(await offBox(), "now");
    expect(shown(await offBox())).toBe("Days Off, Ski Club");
    expect(card("Calendars").queryByRole("button", { name: "Save" })).toBeNull();
    pick(await offBox(), "off@group");
    tap(card("Calendars"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toEqual({ kind: "days_off_calendars", values: ["off@group"] });
  });
  test("several stay as they are when only the bookings calendar changes", async () => {
    const { sent } = await open({ calendars: TWO, save: () => ask() });
    pick(await into(), "new@group");
    tap(card("Calendars"), "Save");
    await screen.findByRole("dialog");
    expect(sent.map((s) => s.change)).toEqual([{ kind: "lessons_calendar", value: "new@group" }]);
  });

  test("the move question, its words and its answer", async () => {
    const { dialog, sent } = await moving({}, (_, s) => savedAs(s, {}, { note: "One lesson could not be copied yet." }));
    expect(within(dialog).getByRole("heading").textContent).toBe("Move bookings to New Lessons?");
    expect(within(dialog).getByText("12 lessons are copied there and taken out of Old Lessons. Nobody is emailed.")).toBeTruthy();
    expect(dialog.textContent).not.toContain("past");
    expect(buttons(within(dialog))).toEqual(["Move them", "Cancel"]);
    tap(within(dialog), "Move them");
    await card("Calendars").findByText("One lesson could not be copied yet.");
    expect(sent[1]).toEqual({ hash: "h1", change: { kind: "lessons_calendar", value: "new@group" }, answer: { token: "c1", choice: "move" } });
  });
  test("past lessons with an invite, one or more", async () => {
    await moving({ stay: 2 });
    expect(screen.getByText("2 past lessons with an invite are copied too, and also stay in Old Lessons.")).toBeTruthy();
    cleanup();
    forgetSettings();
    await moving({ stay: 1, move: 1 });
    expect(screen.getByText("1 past lesson with an invite is copied too, and also stays in Old Lessons.")).toBeTruthy();
    expect(screen.getByText("1 lesson is copied there and taken out of Old Lessons. Nobody is emailed.")).toBeTruthy();
  });
  test("the old calendar is gone: said, and Use X", async () => {
    const { dialog } = await moving({ missing: true, move: 0 });
    expect(within(dialog).getByText("I can't find Old Lessons in your Google account, so nothing can be taken out of it.")).toBeTruthy();
    expect(buttons(within(dialog))).toEqual(["Use New Lessons", "Cancel"]);
    expect(dialog.textContent).not.toContain("copied");
  });

  test("a days off calendar for the bookings is refused here; None in the same save, days off go first", async () => {
    const { sent } = await open({ save: (i, s) => (i.change.kind === "lessons_calendar" ? ask() : savedAs(s, {}, { note: RULES_MAY_DIFFER })) });
    pick(await into(), "off@group");
    tap(card("Calendars"), "Save");
    expect(card("Calendars").getByRole("alert").textContent).toBe(DAYS_OFF_FROM_THERE);
    expect(DAYS_OFF_FROM_THERE).toMatch(/ Pick another one for days off first, or None, and save\.$/);
    expect(sent).toEqual([]);
    pick(await offBox(), "none");
    tap(card("Calendars"), "Save");
    await screen.findByRole("dialog");
    expect(sent.map((s) => [s.hash, s.change])).toEqual([["h1", { kind: "days_off_calendars", values: [] }], ["h1+", { kind: "lessons_calendar", value: "off@group" }]]);
    // What was saved on the way is still said.
    expect(screen.getByText(RULES_MAY_DIFFER)).toBeTruthy();
  });

  test.each<[string, (d: HTMLElement) => void, Save, string]>([
    ["left", (d) => tap(within(d), "Cancel"), () => ask(), "The days off calendar was saved. The bookings calendar was not."],
    ["refused", (d) => tap(within(d), "Move them"), (i) => (i.answer === undefined ? ask() : Promise.reject(new Error("Google did not answer."))), "The days off calendar was saved. The bookings calendar was not: Google did not answer."],
  ])("the move %s after the days off were saved: both are said", async (_, then, move, words) => {
    await open({ save: (i, s) => (i.change.kind === "lessons_calendar" ? move(i, s) : savedAs(s, {})) });
    pick(await offBox(), "club@group");
    pick(await into(), "new@group");
    tap(card("Calendars"), "Save");
    then(await screen.findByRole("dialog"));
    expect(await card("Calendars").findByText(words)).toBeTruthy();
  });

  test("the bookings calendar is named under days off too: it shows, says why, and another can take its place", async () => {
    const SAME = "Bookings go into Old Lessons, so it can't be used for days off. Pick another.";
    const { sent } = await open({ calendars: { ...CALENDARS, chosen: { bookings: "old@group", daysOff: ["old@group", "off@group"] } } });
    expect(shown(await offBox())).toBe("Old Lessons, Days Off");
    // Never one to pick by itself.
    expect(words(await offBox())).not.toContain("Old Lessons");
    expect(card("Calendars").getByText(SAME)).toBeTruthy();
    pick(await offBox(), "off@group");
    expect(card("Calendars").queryByText(SAME)).toBeNull();
    tap(card("Calendars"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toEqual({ kind: "days_off_calendars", values: ["off@group"] });
  });

  test("Google is read again after a refused calendar save, and when the page is looked at again", async () => {
    const { server, call } = await open({ save: () => Promise.reject(new Error("That calendar isn't in your Google account any more. Look again.")) });
    const reads = () => call.mock.calls.filter((c) => c[0] === "settings_calendars").length;
    pick(await into(), "new@group");
    server.calendars = { ...CALENDARS, calendars: LIST.filter((c) => c.id !== "new@group") };
    tap(card("Calendars"), "Save");
    await waitFor(async () => expect(words(await into())).not.toContain("New Lessons"));
    expect(card("Calendars").getByRole("alert").textContent).toContain("Look again.");
    expect((await into()).value).toBe("");
    expect(reads()).toBe(2);
    server.calendars = CALENDARS;
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(async () => expect(words(await into())).toContain("New Lessons"));
    expect(reads()).toBe(3);
  });

  test("a days off calendar picked that is gone from Google by now is not shown as another, nor saved as none", async () => {
    const { server, sent } = await open();
    pick(await offBox(), "club@group");
    server.calendars = { ...CALENDARS, calendars: LIST.filter((c) => c.id !== "club@group") };
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(async () => expect(shown(await offBox())).toBe("Pick another calendar"));
    tap(card("Calendars"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    // The server refuses it by name.
    expect(sent[0].change).toMatchObject({ values: ["club@group"] });
  });

  test("Google can't be read: why, the present names and Try again, while prices still save", async () => {
    const { server, sent } = await open({ calendars: { calendars: null, error: "Google did not answer.", chosen: { bookings: null, daysOff: [] } } });
    expect((await card("Calendars").findByRole("alert")).textContent).toBe("Google did not answer.");
    expect(screen.getByRole("region", { name: "Calendars" }).textContent).toContain("Old Lessons");
    expect(card("Calendars").queryByRole("combobox")).toBeNull();
    type(ONE, "120");
    tap(card("Prices"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    server.calendars = CALENDARS;
    tap(card("Calendars"), "Try again");
    expect((await into()).value).toBe("old@group");
    expect(card("Calendars").queryByRole("alert")).toBeNull();
  });

  test("the other cards never wait for Google", async () => {
    await open({ calendars: new Promise(() => {}) });
    expect(box(ONE).value).toBe("110");
    expect(card("Calendars").getByText("Reading your Google calendars...")).toBeTruthy();
  });

  test("sync off: the reason, no controls, and Google is not asked", async () => {
    const { call } = await open({ view: { calendar: { on: false, why: "Calendar sync is off (settings.md)", bookings: null, daysOff: [] } } });
    expect(card("Calendars").getByText("Calendar sync is off (settings.md)")).toBeTruthy();
    expect(card("Calendars").queryAllByRole("combobox").concat(card("Calendars").queryAllByRole("checkbox"), card("Calendars").queryAllByRole("button"))).toEqual([]);
    expect(call.mock.calls.map((c) => c[0])).toEqual(["settings_get"]);
  });

  test("a bookings calendar that is gone is named, not shown as another one; a lost days off one is said", async () => {
    await open({ view: { calendar: { ...VIEW.calendar, daysOff: ["Days Off", "Gone Days"], bookings: "Gone" } }, calendars: { ...CALENDARS, chosen: { bookings: null, daysOff: ["off@group"] } } });
    expect((await into()).value).toBe("");
    expect(words(await into())[0]).toBe("Gone (not found)");
    expect(shown(await offBox())).toBe("Days Off, Gone Days (not found)");
    expect(card("Calendars").getByText("Gone Days can't be matched to a calendar in your Google account. Picking another here takes it out.")).toBeTruthy();
    // Days Off alone is another choice than both.
    pick(await offBox(), "off@group");
    expect(card("Calendars").getByRole("button", { name: "Save" })).toBeTruthy();
  });
  test("the only days off calendar is lost: named, and None is a change", async () => {
    const { sent } = await open({ view: { calendar: { ...VIEW.calendar, daysOff: ["Gone Days"] } }, calendars: { ...CALENDARS, chosen: { bookings: "old@group", daysOff: [] } } });
    expect(shown(await offBox())).toBe("Gone Days (not found)");
    pick(await offBox(), "none");
    tap(card("Calendars"), "Save");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].change).toEqual({ kind: "days_off_calendars", values: [] });
  });

  test("old copies still to take out are counted", async () => {
    await open({ view: { left: { count: 2, from: "Old Lessons" } } });
    expect(card("Calendars").getByText(/^2 lessons are still in Old Lessons too\./)).toBeTruthy();
    cleanup();
    await open({ view: { left: { count: 1, from: "Old Lessons" } } });
    expect(card("Calendars").getByText(/^1 lesson is still in Old Lessons too\./)).toBeTruthy();
  });
});

describe("times, my week and drafts", () => {
  const change = async (name: string, page: { sent: Sent[] }) => {
    tap(card(name), "Save");
    await waitFor(() => expect(page.sent).toHaveLength(1));
    return page.sent[0].change;
  };

  const time = () => card("Times").queryByLabelText<HTMLInputElement>("New start time");
  const timeIs = (value: string) => {
    tap(card("Times"), "+ Time");
    fireEvent.change(time()!, { target: { value } });
  };
  test("the time box shows only after + Time, with the cursor in it; Cancel puts it away", async () => {
    await open();
    expect(time()).toBeNull();
    tap(card("Times"), "+ Time");
    expect(document.activeElement).toBe(time());
    expect(card("Times").queryByRole("button", { name: "+ Time" })).toBeNull();
    expect(card("Times").queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.change(time()!, { target: { value: "17:00" } });
    tap(card("Times"), "Cancel the new time");
    expect(time()).toBeNull();
    expect(card("Times").queryByRole("button", { name: "Save" })).toBeNull();
    expect(document.activeElement!.textContent).toBe("+ Time");
  });
  test("starts: one taken away, one added, sorted", async () => {
    const page = await open();
    tap(card("Times"), "Remove 15:00");
    timeIs("08:00");
    tap(card("Times"), "Add");
    expect(time()).toBeNull();
    expect(await change("Times", page)).toEqual({ kind: "starts", starts: ["08:00", "10:00", "12:00"] });
  });
  test("starts: none picked, one that is there already, and the last one stays", async () => {
    await open({ view: { starts: ["10:00"] } });
    expect(card("Times").queryByRole("button", { name: "Remove 10:00" })).toBeNull();
    tap(card("Times"), "+ Time");
    tap(card("Times"), "Add");
    expect(card("Times").getByRole("alert").textContent).toBe("Pick a time first.");
    fireEvent.change(time()!, { target: { value: "10:00" } });
    tap(card("Times"), "Add");
    expect(card("Times").getByRole("alert").textContent).toBe("10:00 is already there.");
  });
  test("a picked time not put in yet is a change: Save takes it, the card's Cancel drops it", async () => {
    const page = await open();
    timeIs("17:00");
    tap(card("Times"), "Cancel");
    expect(time()).toBeNull();
    expect(card("Times").queryByRole("button", { name: "Save" })).toBeNull();
    timeIs("08:00");
    expect(await change("Times", page)).toEqual({ kind: "starts", starts: ["08:00", "10:00", "12:00", "15:00"] });
    await settled("Times");
    expect(time()).toBeNull();
  });
  test("a picked time that is there already is not saved twice", async () => {
    const { sent } = await open();
    timeIs("10:00");
    tap(card("Times"), "Save");
    expect(card("Times").getByRole("alert").textContent).toBe("10:00 is already there.");
    expect(sent).toEqual([]);
  });
  test("a half-typed time is not lost: Add and Save say to finish it", async () => {
    const { sent } = await open();
    tap(card("Times"), "Remove 15:00");
    tap(card("Times"), "+ Time");
    // What a browser says of "10:--"; the value reads as empty then.
    Object.defineProperty(time()!, "validity", { value: { badInput: true } });
    for (const button of ["Add", "Save"]) {
      tap(card("Times"), button);
      expect(card("Times").getByRole("alert").textContent, button).toBe("Finish the time first.");
      expect(time()).not.toBeNull();
    }
    expect(sent).toEqual([]);
  });
  test("a picked time not put in yet is still there after another tab", async () => {
    await open();
    timeIs("08:00");
    cleanup();
    await open();
    expect(time()!.value).toBe("08:00");
  });

  test("my week off", async () => {
    const page = await open();
    fireEvent.click(card("My week").getByRole("checkbox"));
    expect(card("My week").queryAllByRole("combobox")).toEqual([]);
    expect(await change("My week", page)).toEqual({ kind: "one_day", rule: null });
  });
  test("my week on", async () => {
    const page = await open({ view: { oneDay: null } });
    fireEvent.click(card("My week").getByRole("checkbox"));
    pick(card("My week").getByRole("combobox", { name: "Or" }), "sat");
    pick(card("My week").getByRole("combobox", { name: "Offer first" }), "sat");
    expect(await change("My week", page)).toEqual({ kind: "one_day", rule: { days: ["mon", "sat"], prefer: "sat" } });
  });
  test("offer first follows the days, and no day can be picked twice", async () => {
    const page = await open();
    const options = (name: string) => Array.from(card("My week").getByRole<HTMLSelectElement>("combobox", { name }).options, (o) => o.value);
    expect(options("One of")).not.toContain("fri");
    pick(card("My week").getByRole("combobox", { name: "One of" }), "tue");
    expect(options("Offer first")).toEqual(["", "tue", "fri"]);
    expect(await change("My week", page)).toEqual({ kind: "one_day", rule: { days: ["tue", "fri"], prefer: "tue" } });
  });

  test("drafts and invites", async () => {
    const page = await open();
    fireEvent.click(card("Drafts and invites").getByRole("checkbox"));
    type("Minutes of quiet before a draft", "5");
    type("Hours an invite may wait for a Yes", "48");
    expect(await change("Drafts and invites", page)).toEqual({ kind: "drafts", on: true, quietMinutes: 5, confirmHours: 48 });
  });
  test("drafts: bad numbers are refused beside their box", async () => {
    const { sent } = await open();
    type("Minutes of quiet before a draft", "61");
    type("Hours an invite may wait for a Yes", "");
    tap(card("Drafts and invites"), "Save");
    expect(card("Drafts and invites").getAllByRole("alert").map((a) => a.textContent)).toEqual(["Write whole minutes from 1 to 60.", "Write hours from 1 to 720."]);
    expect(sent).toEqual([]);
  });
  test("no auto_drafts block: only the invite hours, and why", async () => {
    const page = await open({ view: { auto: { present: false, on: false, quietMinutes: 2 } } });
    expect(card("Drafts and invites").queryByRole("checkbox")).toBeNull();
    expect(card("Drafts and invites").getByText("Auto drafts are not set up. Ask Claude to set them up in settings.md.")).toBeTruthy();
    type("Hours an invite may wait for a Yes", "12");
    expect(await change("Drafts and invites", page)).toEqual({ kind: "drafts", on: false, quietMinutes: 2, confirmHours: 12 });
  });
});

test("the file-only card is folded and read-only", async () => {
  const { container } = await open();
  const fold = container.querySelector("details")!;
  expect(fold.open).toBe(false);
  expect(fold.querySelector("summary")!.textContent).toContain("Only in the file");
  expect(Array.from(fold.querySelectorAll(".kv"), (r) => Array.from(r.children, (c) => c.textContent))).toEqual([["Name", "Ann"], ["Place", "not set"], ["Time zone", "Asia/Dubai"]]);
  expect(fold.textContent).toContain("Ask Claude to change these, and your own rules.");
  expect(fold.querySelectorAll("input, select, button")).toHaveLength(0);
});

describe("the file changes while the tab is open", () => {
  const byHand: Partial<SettingsView> = { hash: "h2", tiers: [{ fromLessons: 1, byPeople: [115, 140, 170] }, VIEW.tiers[1]], confirmHours: 30 };

  test("a card without changes shows the new values; one with changes keeps them, is refused once, then shows the file", async () => {
    const page = await open({ save: (i, s) => (i.hash === s.view.hash ? savedAs(s, {}) : Promise.reject(new Error(CHANGED))) });
    type(ONE, "120");
    page.server.view = { ...page.server.view, ...byHand };
    await page.changed();
    await waitFor(() => expect(box("Hours an invite may wait for a Yes").value).toBe("30"));
    expect(box(ONE).value).toBe("120");

    tap(card("Prices"), "Save");
    expect((await card("Prices").findByRole("alert")).textContent).toBe(CHANGED);
    expect(page.sent[0].hash).toBe("h1");
    await waitFor(() => expect(box(ONE).value).toBe("115"));
    expect(card("Prices").getByRole("alert").textContent).toBe(CHANGED);
    // The refusal is this card's only.
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    type(ONE, "120");
    tap(card("Prices"), "Save");
    await settled("Prices");
    expect(page.sent[1].hash).toBe("h2");
  });

  test("his own save of one card is no hand edit to another card with changes", async () => {
    const page = await open({ save: (i, s) => (i.hash === s.view.hash ? savedAs(s, {}) : Promise.reject(new Error(CHANGED))) });
    type(ONE, "120");
    type("Hours an invite may wait for a Yes", "48");
    tap(card("Drafts and invites"), "Save");
    await settled("Drafts and invites");
    expect(box(ONE).value).toBe("120");
    tap(card("Prices"), "Save");
    await settled("Prices");
    expect(page.sent.map((s) => s.hash)).toEqual(["h1", "h1+"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("the file put back by hand to its text before a save: the next save carries that text's hash", async () => {
    const page = await open({ save: (i, s) => (i.hash === s.view.hash ? savedAs(s, {}) : Promise.reject(new Error(CHANGED))) });
    type("Hours an invite may wait for a Yes", "48");
    tap(card("Drafts and invites"), "Save");
    await settled("Drafts and invites");
    page.server.view = { ...page.server.view, hash: "h1" };
    await page.changed();
    type(ONE, "120");
    tap(card("Prices"), "Save");
    await settled("Prices");
    expect(page.sent.map((s) => s.hash)).toEqual(["h1", "h1"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("any other refusal keeps what he typed", async () => {
    await open({ save: () => Promise.reject(new Error("Anna has a lesson at 15:00. Move it first, then take that time away.")) });
    tap(card("Times"), "Remove 15:00");
    tap(card("Times"), "Save");
    await card("Times").findByRole("alert");
    expect(card("Times").queryByText("15:00")).toBeNull();
    expect(card("Times").getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false);
  });
});

test("settings.md can't be read: why, and Try again", async () => {
  let ok = false;
  const call = vi.fn(async (method: string) => {
    if (!ok) throw new Error("The file can't be read.");
    return method === "settings_get" ? VIEW : CALENDARS;
  });
  const [rpc, noop] = [{ call } as never, vi.fn()];
  renderSlot({ id: "t", title: "t", component: () => <SettingsPanel rpc={rpc} report={noop} onOpen={noop} /> } as never, {} as never, {});
  expect((await screen.findByRole("alert")).textContent).toBe("The file can't be read.");
  ok = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("region", { name: "Prices" });
});

describe("the calendar instructors see", () => {
  const card = (id: string, name: string) => ({ id, name, percent: null, sample: false, whatsapp: null, google: null, their_calendar: null });
  const book = { default_percent: 20, instructors: [card("nino", "Nino"), card("ben", "Ben")] };
  type Share = NonNullable<Parameters<typeof SettingsPanel>[0]["share"]>;
  const shareOf = (over: Partial<Share> = {}): Share => ({ people: { nino: { state: "off", why: null }, ben: { state: "off", why: null } }, others: [], old: null, needsOk: false, theirs: {}, offers: {}, me: null, starts: [], calendar: { id: "s@group", name: "Ann: open or taken" }, ...over });
  const NAME = "Ann: open or taken";
  const own = (id: string, name: string, why: string | null = null) => ({ id, name, why });
  const MINE: ShareCalendars = { calendars: [own("old@group", "Old Lessons", "bookings go here"), own("s@group", NAME), own("blank@group", "Blank"), own("new@group", "New Lessons")], fresh: null, error: null };
  type On = { picks?: ShareCalendars | Promise<ShareCalendars>; pick?: (id: string | null) => Promise<SharePickOut>; save?: () => SaveOut | Promise<SaveOut> };
  /** The tab on a share_state; `set`: it says something else from now on. */
  async function at(share: Share | null, on: On = {}) {
    cleanup();
    const server = { picks: on.picks ?? MINE };
    const [onInstructor, refetch] = [vi.fn(), vi.fn()];
    const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
      if (method === "settings_get") return structuredClone(VIEW);
      if (method === "settings_calendars") return structuredClone(CALENDARS);
      if (method === "share_calendars") return structuredClone(await server.picks);
      if (method === "share_pick") return on.pick!((input as { id: string | null }).id);
      if (method === "settings_save") return on.save!();
      throw new Error(method);
    });
    let set!: (share: Share | null) => void;
    const rpc = { call } as never;
    const [report, onOpen] = [vi.fn(), vi.fn()];
    function Page() {
      const [now, put] = useState(share);
      set = (next) => act(() => put(next));
      return <SettingsPanel rpc={rpc} report={report} onOpen={onOpen} share={now} book={book} onInstructor={onInstructor} refetch={refetch} />;
    }
    renderSlot({ id: "t", title: "t", component: Page } as never, {} as never, {});
    await screen.findByRole("region", { name: "Calendars" });
    const asked = (method: string) => call.mock.calls.filter(([m]) => m === method);
    return { server, onInstructor, refetch, set: (next: Share | null) => set(next), asked };
  }
  const shown = async (share: Share | null) => (await at(share)).onInstructor;
  /** The drop-down, once it can be used. */
  const seesBox = async () => {
    await waitFor(() => expect(card_().getByRole<HTMLSelectElement>("combobox", { name: "Instructors see" }).disabled).toBe(false));
    return card_().getByRole<HTMLSelectElement>("combobox", { name: "Instructors see" });
  };
  const reads = (el: HTMLSelectElement) => el.selectedOptions[0]?.textContent;
  const all = (el: HTMLSelectElement) => Array.from(el.options, (o) => (o.disabled ? `- ${o.textContent}` : o.textContent));
  const HOLDS = ' It holds only "Open" and "Taken" times: no names, prices or places.';

  test("its name, who sees it, a look at it, and each instructor, a link to the switch", async () => {
    const onInstructor = await shown(shareOf({ people: { nino: { state: "on", why: null }, ben: { state: "off", why: null } }, others: [{ rule: "r", who: "eve@example.com", wide: false }] }));
    expect(reads(await seesBox())).toBe(NAME);
    expect(card_().getByText(HOLDS.trim())).toBeTruthy();
    expect(card_().getByRole("region", { name: "Also on your shared times" }).textContent).toContain("eve@example.com");
    expect(card_().getByRole("link", { name: /See what they see/ }).getAttribute("href")).toBe("https://calendar.google.com/calendar/embed?src=s%40group");
    fireEvent.click(card_().getByRole("button", { name: "Ben: off" }));
    expect(card_().getByRole("button", { name: "Nino: on" })).toBeTruthy();
    expect(onInstructor.mock.calls).toEqual([["ben"]]);
  });

  test("nobody, not made yet, and a doubt, which is never nobody", async () => {
    await shown(shareOf());
    expect(card_().getByText(`Nobody sees it now.${HOLDS}`)).toBeTruthy();
    await shown(shareOf({ calendar: { id: null, name: "Ann: open or taken" } }));
    expect(card_().getByText(`Nobody sees it now.${HOLDS}`)).toBeTruthy();
    expect(card_().queryByRole("link", { name: /See what they see/ })).toBeNull();
    for (const people of [{} as Share["people"], { nino: { state: "cant-check" as const, why: null }, ben: { state: "off" as const, why: null } }]) {
      await shown(shareOf({ people }));
      expect(card_().getByText(`Can't check who sees it right now.${HOLDS}`)).toBeTruthy();
    }
    const nina = { state: "cant-check" as const, why: null };
    for (const over of [{ unread: true as const }, { calendar: { id: null, name: "x" }, people: { nino: nina, ben: nina } }]) {
      await shown(shareOf(over));
      expect(card_().getByText(`Can't check who sees it right now.${HOLDS}`)).toBeTruthy();
    }
    await shown(shareOf({ people: { nino: { state: "starting", why: null }, ben: { state: "off", why: null } } }));
    expect(card_().getByText(HOLDS.trim())).toBeTruthy();
    expect(card_().getByRole("button", { name: "Nino: being set up" })).toBeTruthy();
  });

  test("Google's OK missing, or times that may be old: said on top", async () => {
    await shown(shareOf({ needsOk: true, old: "days-off.md is missing." }));
    expect(screen.getByText("Google needs your OK once before Lessons can share. Ask Claude to set up sharing.")).toBeTruthy();
    expect(screen.getByText("Your shared times may be out of date: days-off.md is missing.")).toBeTruthy();
  });

  test("settings.md can't be read: whoever else is on his times can still be taken off", async () => {
    const call = vi.fn(async (method: string) => {
      if (method === "settings_get") throw new Error("settings.md can't be read.");
      return { ok: true };
    });
    const refetch = vi.fn();
    const share = shareOf({ others: [{ rule: "r", who: "eve@example.com", wide: false }] });
    renderSlot({ id: "t", title: "t", component: () => <SettingsPanel rpc={{ call } as never} report={vi.fn()} onOpen={vi.fn()} share={share} refetch={refetch} /> } as never, {} as never, {});
    fireEvent.click(await screen.findByRole("button", { name: "Remove eve@example.com" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(call).toHaveBeenCalledWith("share_off", { rule: "r" });
  });

  test("a drop-down like the two above: the ones that can be picked first, the others grey with why", async () => {
    await at(shareOf());
    expect(all(await seesBox())).toEqual([NAME, "Blank", "New Lessons", "- Old Lessons (bookings go here)"]);
  });

  test("a new one can be made only when none has that name, and not while the first isn't made yet", async () => {
    await at(shareOf(), { picks: { ...MINE, fresh: NAME } });
    expect(all(await seesBox())).toEqual([NAME, "Blank", "New Lessons", "Make a new one", "- Old Lessons (bookings go here)"]);
    await at(shareOf({ calendar: { id: null, name: NAME } }), { picks: { calendars: [own("blank@group", "Blank")], fresh: NAME, error: null } });
    const box = await seesBox();
    expect(all(box)).toEqual([`${NAME} (made when you first share)`, "Blank"]);
    expect(reads(box)).toBe(`${NAME} (made when you first share)`);
  });

  test("while the list is read, the box names it and can't be used; can't be read: why, and Try again", async () => {
    let answer!: (c: ShareCalendars) => void;
    const { server, asked } = await at(shareOf(), { picks: new Promise((resolve) => (answer = resolve)) });
    const box = await card_().findByRole<HTMLSelectElement>("combobox", { name: "Instructors see" });
    expect([box.disabled, reads(box)]).toEqual([true, NAME]);
    await act(async () => answer({ calendars: null, fresh: null, error: "Google could not be reached." }));
    expect(card_().getByRole("alert").textContent).toBe("Google could not be reached.");
    expect(reads(box)).toBe(NAME);
    server.picks = MINE;
    tap(card_(), "Try again");
    await seesBox();
    expect(card_().queryByRole("alert")).toBeNull();
    expect(asked("share_calendars")).toHaveLength(2);
  });

  test("the name is the one it has in Google now", async () => {
    await at(shareOf(), { picks: { ...MINE, calendars: [own("s@group", "Mountain")] } });
    expect(all(await seesBox())).toEqual(["Mountain"]);
  });

  test("a pick is sent on Save and stays in sight until the server says it too; then the list is read again", async () => {
    const note = `Open and Taken are being put in now. That takes a few minutes. "${NAME}" is being emptied and stays in your Google Calendar.`;
    const { set, asked, refetch } = await at(shareOf(), { pick: async () => ({ id: "blank@group", name: "Blank", note }) });
    pick(await seesBox(), "blank@group");
    expect(asked("share_pick")).toEqual([]);
    tap(card_(), "Save");
    await settled("Calendars");
    expect(asked("share_pick")).toEqual([["share_pick", { id: "blank@group" }]]);
    expect(asked("settings_save")).toEqual([]);
    expect(card_().getByRole("status").textContent).toBe(note);
    expect(refetch).toHaveBeenCalled();
    // The two above leave out the shared one: which that is just changed.
    await waitFor(() => expect(asked("settings_calendars")).toHaveLength(2));
    expect(reads(await seesBox())).toBe("Blank");
    // An answer from before the pick doesn't bring the old one back.
    set(shareOf());
    expect(reads(await seesBox())).toBe("Blank");
    set(shareOf({ calendar: { id: "blank@group", name: "Blank" } }));
    expect(reads(await seesBox())).toBe("Blank");
    await waitFor(() => expect(asked("share_calendars").length).toBeGreaterThan(1));
    // Changed on another page since.
    set(shareOf());
    expect(reads(await seesBox())).toBe(NAME);
  });

  test("a new one: asked for without an id, and named once it is made", async () => {
    const { asked } = await at(shareOf({ calendar: { id: "s@group", name: "Mountain" } }), { picks: { calendars: [own("s@group", "Mountain")], fresh: NAME, error: null }, pick: async () => ({ id: "made@group", name: NAME, note: null }) });
    const box = await seesBox();
    pick(box, Array.from(box.options).find((o) => o.textContent === "Make a new one")!.value);
    tap(card_(), "Save");
    await settled("Calendars");
    expect(asked("share_pick")).toEqual([["share_pick", { id: null }]]);
    expect(reads(await seesBox())).toBe(NAME);
  });

  test("refused: said, his pick stays, and the list is read again", async () => {
    const { asked } = await at(shareOf(), { pick: async () => Promise.reject(new Error("Turn sharing off first.")) });
    pick(await seesBox(), "blank@group");
    tap(card_(), "Save");
    expect((await card_().findByRole("alert")).textContent).toBe("Turn sharing off first.");
    expect(reads(await seesBox())).toBe("Blank");
    await waitFor(() => expect(asked("share_calendars")).toHaveLength(2));
    tap(card_(), "Cancel");
    expect(reads(await seesBox())).toBe(NAME);
  });

  test("with another calendar for bookings in the same Save: that first, and what was saved is said", async () => {
    const order: string[] = [];
    const { asked } = await at(shareOf(), {
      save: () => (order.push("bookings"), { status: "saved", view: { ...VIEW, hash: "h2" }, drafts: [], note: null }),
      pick: async () => (order.push("shared"), Promise.reject(new Error("Turn sharing off first."))),
    });
    pick(await seesBox(), "blank@group");
    pick(card_().getByRole("combobox", { name: "Bookings go into" }), "new@group");
    tap(card_(), "Save");
    expect((await card_().findByRole("alert")).textContent).toBe("The bookings calendar was saved. The calendar instructors see was not: Turn sharing off first.");
    expect(order).toEqual(["bookings", "shared"]);
    expect(asked("settings_save")).toHaveLength(1);
    expect(reads(await seesBox())).toBe("Blank");
  });

  test("one calendar for two of the three: refused here, nothing sent", async () => {
    const { asked } = await at(shareOf());
    pick(await seesBox(), "new@group");
    for (const other of ["Bookings go into", "Days off come from"]) {
      pick(card_().getByRole("combobox", { name: other }), "new@group");
      tap(card_(), "Save");
      expect(card_().getByRole("alert").textContent).toBe('"New Lessons" is picked twice. Pick another one for instructors.');
      pick(card_().getByRole("combobox", { name: other }), other === "Bookings go into" ? "old@group" : "off@group");
    }
    expect([...asked("settings_save"), ...asked("share_pick")]).toEqual([]);
  });

  test("not known, or nothing to share from: nothing", async () => {
    for (const share of [null, shareOf({ calendar: null })]) {
      await shown(share);
      expect(card_().queryByText("Instructors see")).toBeNull();
    }
  });
});
const card_ = () => card("Calendars");
