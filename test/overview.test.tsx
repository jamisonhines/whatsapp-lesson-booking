// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { AutoStatus } from "../server";
import { type Booking } from "../src/booking";
import { AutoCard } from "../ui/AutoCard";
import { Overview } from "../ui/Overview";
import { CSS } from "../ui/style";
import appModule from "../app";
import { FRIEND_RULES, pb, TEST_RULES } from "./helpers/rules";

installTestPluginRuntime();

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

const booking = (id: string, client: string, slots: unknown[], sample = false) =>
  pb(id, `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\n---\n\n## Notes\n`);
const L = (id: string, date: string | null, status = "booked") => ({ id, date, start: date === null ? null : "10:00", status, sport: "ski", guests: ["g1"] });

const tomas = booking("tomas-2026-12", "Tomas", [L("l1", "2027-01-22")]);
// Booked and earlier than Tomas, but in the past; and an earlier date that is only offered.
const past = booking("past-2026-12", "Past", [L("l1", "2026-12-20")]);
const offered = booking("maya-2027-01", "Maya", [L("l1", "2027-01-02", "offered")]);
const snowbox = booking("snowbox-co-2026-12", "SNOWBOX.CO", [L("l1", null, "requested")]);
const sample = booking("lena-fischer-2027-01", "Lena Fischer", [L("l1", "2027-01-01"), L("l2", null, "requested")], true);

const commission = () => ({ book: { default_percent: 20, instructors: [] }, rpc: { call: vi.fn() } as never, report: vi.fn(), refetch: vi.fn() });

function show(rows: Booking[] | null, over: Partial<Parameters<typeof Overview>[0]> = {}) {
  const props = { rows, rules: TEST_RULES, ...commission(), today: "2026-12-23", daysOff: [], availability: false, board: "timeline" as const, day: null, onBoard: vi.fn(), onDay: vi.fn(), onOpen: vi.fn(), onBack: vi.fn(), ...over };
  const { container } = render(<Overview {...props} />);
  return { props, container };
}
const kpis = (c: HTMLElement) => Array.from(c.querySelectorAll(".chips .kpi")).map((k) => k.textContent);

describe("his other calendars", () => {
  test("busy times show on the Timeline beside the days off", () => {
    show([tomas], {
      daysOff: [{ date: "2027-01-20", from: null, to: null, what: "Checkup" }],
      calendarBusy: [{ date: "2027-01-21", from: null, to: null, what: "busy: Laax" }],
    });
    expect(screen.getByText("Checkup")).toBeTruthy();
    expect(screen.getByText("busy: Laax")).toBeTruthy();
  });
});

describe("one day of a pair per week", () => {
  // 2027-01-22 (Tomas, booked) is a Friday: that week's Monday is the 18th.
  const monday = () => screen.getByRole("article", { name: "Mon 18 Jan" });

  test("the Timeline shows the other day of the pair as blocked", () => {
    show([tomas], { oneDay: { days: ["mon", "fri"], prefer: "mon" } });
    expect(within(monday()).getByText("Blocked: one of Mon/Fri")).toBeTruthy();
  });
  test("no rule: nothing is blocked", () => {
    show([tomas]);
    expect(screen.queryByText("Blocked: one of Mon/Fri")).toBeNull();
  });
  test("the page passes the rule from bookings_list to the Timeline", async () => {
    const app = await loadPluginApp(appModule);
    const panel = app.navPanels.find((p) => p.id === "lessons")!;
    renderSlot(panel as never, { subPath: "overview" } as never, {
      rpc: { bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows: [tomas], today: "2026-12-23", drafting: {}, daysOff: [], oneDay: { days: ["mon", "fri"], prefer: null } }) } as never,
    });
    await waitFor(() => expect(within(monday()).getByText("Blocked: one of Mon/Fri")).toBeTruthy());
  });
});

describe("Overview header and counts", () => {
  test("the phone Back arrow, the title and the counts on one line", () => {
    const { props, container } = show([tomas]);
    const head = container.querySelector(".ph.ohd")!;
    const back = screen.getByRole("button", { name: "Back" });
    expect(back.className).toContain("back");
    expect(head.contains(back)).toBe(true);
    expect(head.contains(screen.getByRole("heading", { level: 2, name: "Overview" }))).toBe(true);
    expect(head.querySelector(".chips .kpi")).toBeTruthy();
    expect(head.lastElementChild).toBe(screen.getByRole("button", { name: /^Notices/ }));
    expect(container.textContent).not.toContain("Wednesday 23 December");
    fireEvent.click(back);
    expect(props.onBack).toHaveBeenCalled();
  });

  test("requests waiting (orange), booked, and the next booked lesson from today on", () => {
    const { container } = show([past, offered, tomas, snowbox, sample]);
    // Every row counts, samples too; the next lesson is a real, booked, coming one.
    expect(kpis(container)).toEqual(["3 requests waiting", "2 booked", "next lesson Fri 22 Jan"]);
    expect(container.querySelector(".chips .kpi")!.className).toBe("kpi ask");
  });

  test("one request in the singular; none is not orange, and no next lesson is left out", () => {
    expect(kpis(show([snowbox]).container)).toEqual(["1 request waiting", "0 booked"]);
    cleanup();
    const { container } = show([past]);
    expect(kpis(container)).toEqual(["0 requests waiting", "1 booked"]);
    expect(container.querySelector(".kpi.hot")).toBeNull();
  });

  test("still loading: the header and tabs, no counts", () => {
    const { container } = show(null, { today: null });
    expect(screen.getByText("Loading...")).toBeTruthy();
    expect(container.querySelector(".chips")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Notices/ })).toBeNull();
  });
});

test("a booked lesson dated today is the next lesson", () => {
  const today = booking("nika-2026-12", "Nika", [L("l1", "2026-12-23")]);
  expect(kpis(show([tomas, today]).container)).toContain("next lesson Wed 23 Dec");
});

describe("more on the right side than fits", () => {
  // jsdom has no layout: what a browser scrolls is stood in for by every box around the card.
  const jumpMovesEveryBoxAround = () => {
    Element.prototype.scrollIntoView = function (this: Element) {
      for (let box = this.parentElement; box !== null; box = box.parentElement) box.scrollTop = 100;
    };
  };
  /** The Overview inside the page's right side, which is what scrolls on a phone. */
  function inMain(over: Partial<Parameters<typeof Overview>[0]>) {
    const main = document.body.appendChild(document.createElement("main"));
    main.className = "main";
    const props = { rows: [tomas], rules: TEST_RULES, ...commission(), today: "2026-12-23", daysOff: [], availability: false, board: "timeline" as const, day: null, onBoard: vi.fn(), onDay: vi.fn(), onOpen: vi.fn(), onBack: vi.fn(), ...over };
    render(<Overview {...props} />, { container: main });
    return { main, column: main.firstElementChild as HTMLElement };
  }
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  test("the Overview is the page's .scroll box: it scrolls when wide, and leaves .main to scroll on a phone or a short page", () => {
    const { column } = inMain({ rows: [snowbox] });
    expect(column.classList.contains("scroll")).toBe(true);
    // An overflow of its own would hold the sticky header and tabs, so they would not stick on a phone.
    expect(column.className).not.toContain("overflow");
    expect(column.querySelector('.ph ~ [role="tabpanel"]')).toBeTruthy();
    expect(CSS).toContain(".lessons .scroll{flex:1;min-height:0;overflow-y:auto");
    expect(CSS.split(".lessons .scroll{overflow:visible}")).toHaveLength(3);
  });

  test("opening on today leaves the counts in sight, whichever box scrolls", () => {
    jumpMovesEveryBoxAround();
    for (const board of ["timeline", "calendar"] as const) {
      const { main, column } = inMain({ board });
      expect([main.scrollTop, column.scrollTop], board).toEqual([0, 0]);
      cleanup();
    }
  });

  test("a day tapped in the Calendar is jumped to", () => {
    jumpMovesEveryBoxAround();
    const { main, column } = inMain({ day: "2027-01-22" });
    expect([main.scrollTop, column.scrollTop]).toEqual([100, 100]);
  });
});

describe("commission counts", () => {
  const handed = (id: string, price: number, way: "out" | "in", instructor: string) =>
    booking(id, id, [{ ...L("l1", "2027-01-20"), base: price, handoff: { way, instructor, percent: 20 } }]);

  test("what you are owed (green) and what you owe (plain), samples too", () => {
    const rows = [handed("a-2027-01", 200, "out", "giorgi"), { ...handed("b-2027-01", 280, "in", "nika"), sample: true }];
    const { container } = show(rows);
    expect(kpis(container)).toEqual(expect.arrayContaining(["$40 owed to you", "$56 you owe"]));
    const classes = Array.from(container.querySelectorAll(".chips .kpi")).map((k) => [k.textContent, k.className]);
    expect(classes).toContainEqual(["$40 owed to you", "kpi hot"]);
    expect(classes).toContainEqual(["$56 you owe", "kpi owe"]);
  });

  test("in another currency", () => {
    const rows = [handed("a-2027-01", 200, "out", "giorgi"), handed("b-2027-01", 280, "in", "nika")];
    expect(kpis(show(rows, { rules: FRIEND_RULES }).container)).toEqual(expect.arrayContaining(["40 GEL owed to you", "56 GEL you owe"]));
  });

  test("$0 is left out", () => {
    expect(kpis(show([tomas]).container).join()).not.toContain("owe");
  });

  test("the Commission tab shows the cards, and a row there opens the Lessons tab", () => {
    const { props } = show([handed("a-2027-01", 200, "out", "giorgi")], { board: "commission" });
    expect(screen.getByRole("tabpanel", { name: "Commission" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /a-2027-01 ·/ }));
    expect(props.onOpen).toHaveBeenCalledWith("a-2027-01", "lessons");
  });
});

const paused = (over: Partial<AutoStatus> = {}): AutoStatus => ({ present: true, on: true, quietMinutes: 10, files: [], skip: [], problems: [], paused: "Paused for today: 60 auto drafts written.", lastLearn: null, study: null, ...over });
const timed = (id: string, client: string, date: string) => booking(id, client, [{ ...L("l1", date, "requested"), start: null }]);
const bell = () => screen.getByRole("button", { name: /^Notices/ });
const fold = () => document.getElementById("lessons-notices");
const lines = () => Array.from(fold()!.querySelectorAll(".checkline"), (l) => l.textContent);
const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("Notices", () => {
  const two = booking("pavel-2026-12", "Pavel", [L("l1", null, "requested"), L("l2", null, "requested"), L("l3", null, "cancelled")]);
  const tom = timed("tom-2027-01", "Tom", "2027-01-22");

  test("the count is the lessons still to place", () => {
    show([tomas, snowbox, sample, tom]);
    expect(bell().querySelector(".n")!.textContent).toBe("2");
    expect(bell().className).toBe("nb hot");
    expect(bell().getAttribute("aria-expanded")).toBe("false");
    expect(bell().getAttribute("aria-controls")).toBe("lessons-notices");
    expect(fold()).toBeNull();
  });

  test("tapping opens the fold under the header, before the tabs", () => {
    const { container } = show([snowbox], { auto: paused() });
    fireEvent.click(bell());
    expect(bell().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("region", { name: "Notices" })).toBe(fold());
    expect(fold()!.querySelector(".checkline span")!.textContent).toBe("1 lesson has no date yet: SNOWBOX.CO (ski)");
    expect(within(fold()!).getByRole("button", { name: "Pick a date" })).toBeTruthy();
    const head = container.querySelector(".ohd")!;
    expect(head.contains(fold())).toBe(false);
    expect(head.nextElementSibling).toBe(fold());
    expect(follows(fold()!, screen.getByRole("tablist"))).toBe(true);
    // The lessons first, then the auto drafts.
    expect(follows(fold()!.querySelector(".checkline")!, within(fold()!).getByRole("region", { name: "Auto drafts" }))).toBe(true);
  });

  test("one line per lesson; only the first Pick a date is lime; samples and cancelled ones are left out", () => {
    const { props } = show([snowbox, two, sample]);
    fireEvent.click(bell());
    expect(Array.from(fold()!.querySelectorAll(".checkline span"), (l) => l.textContent)).toEqual([
      "1 lesson has no date yet: SNOWBOX.CO (ski)",
      "1 lesson has no date yet: Pavel (ski)",
      "1 lesson has no date yet: Pavel (ski)",
    ]);
    const buttons = screen.getAllByRole("button", { name: "Pick a date" });
    expect(buttons.map((b) => b.className)).toEqual(["b go", "b", "b"]);
    fireEvent.click(buttons[1]);
    expect(props.onOpen).toHaveBeenCalledWith("pavel-2026-12", "lessons");
  });

  test("Pick a date opens the Lessons tab; a no-time name opens the chat", () => {
    const { props } = show([snowbox, tom]);
    fireEvent.click(bell());
    expect(lines()[1]).toBe("1 lesson has no time yet: Tom (ski, Fri 22 Jan)");
    fireEvent.click(screen.getByRole("button", { name: "Pick a date" }));
    fireEvent.click(within(fold()!).getByRole("button", { name: "Tom (ski, Fri 22 Jan)" }));
    expect(vi.mocked(props.onOpen).mock.calls).toEqual([["snowbox-co-2026-12", "lessons"], ["tom-2027-01", "chat"]]);
  });

  test("a far-off date is said once, with the year to check", () => {
    show([timed("far-2027-01", "Far", "2072-01-22")]);
    expect(bell().querySelector(".n")!.textContent).toBe("1");
    fireEvent.click(bell());
    expect(lines()).toEqual(["1 lesson is not on the calendar: Far (ski, 22 Jan 2072: check the year)"]);
  });

  test("Escape and a second tap close it", () => {
    show([snowbox]);
    fireEvent.click(bell());
    fireEvent.click(bell());
    expect(fold()).toBeNull();
    fireEvent.click(bell());
    const inside = screen.getByRole("button", { name: "Pick a date" });
    inside.focus();
    fireEvent.keyDown(inside, { key: "Escape" });
    expect(fold()).toBeNull();
    // The focus is not lost with the fold.
    expect(document.activeElement).toBe(bell());
    fireEvent.click(bell());
    fireEvent.keyDown(bell(), { key: "Escape" });
    expect(fold()).toBeNull();
  });

  test("no lessons to place but auto drafts paused: a dot, no number", () => {
    show([tomas], { auto: paused() });
    const button = screen.getByRole("button", { name: "Notices, auto drafts need a look" });
    expect(button.querySelector(".dot")).toBeTruthy();
    expect(button.querySelector(".n")).toBeNull();
    expect(button.className).toBe("nb");
  });

  test("with lessons to place there is a number and no dot", () => {
    show([snowbox], { auto: paused() });
    expect(bell().getAttribute("aria-label")).toBe("Notices, 1 to place");
    expect(screen.getByRole("button", { name: "Notices, 1 to place" })).toBe(bell());
    expect(bell().querySelector(".dot")).toBeNull();
  });

  test("nothing at all: the button stays, quiet, and the fold says Nothing waiting.", () => {
    show([tomas]);
    expect(bell().className).toBe("nb");
    expect(bell().querySelector(".n, .dot")).toBeNull();
    fireEvent.click(bell());
    expect(fold()!.textContent).toBe("Nothing waiting.");
  });

  const FAILED = "Daily check: the Pro failed at 09:14 (chat did not open). Sending from the Pro may not work.";
  const failedCheck = { count: 1, lines: [{ text: FAILED, warn: true }] };

  test("a failed daily check adds 1 and its line opens the fold", () => {
    show([tomas], { health: failedCheck });
    expect(bell().getAttribute("aria-label")).toBe("Notices, 1 daily check to look at");
    expect(bell().querySelector(".n")!.textContent).toBe("1");
    expect(bell().className).toBe("nb hot");
    fireEvent.click(bell());
    const first = fold()!.firstElementChild!;
    expect(first.className).toBe("checkline");
    expect(first.textContent).toBe(FAILED);
    expect(fold()!.textContent).not.toContain("Nothing waiting.");
  });

  test("a repair line counts like a failed check", () => {
    show([tomas], { health: { count: 1, lines: [{ text: "Repair: the Air failed the same way after 2 repairs in 3 days. It waits for a person.", warn: true }] } });
    expect(bell().getAttribute("aria-label")).toBe("Notices, 1 daily check to look at");
  });

  test("to place and a failed check: both in the label", () => {
    show([tomas, snowbox], { health: failedCheck, auto: paused() });
    expect(bell().getAttribute("aria-label")).toBe("Notices, 1 to place, 1 daily check to look at");
    expect(bell().querySelector(".n")!.textContent).toBe("2");
    expect(bell().querySelector(".dot")).toBeNull();
    fireEvent.click(bell());
    // The check's warning first, then the lessons to place.
    expect(lines()).toEqual([FAILED, "1 lesson has no date yet: SNOWBOX.CO (ski)Pick a date"]);
    expect(screen.getByRole("button", { name: "Pick a date" }).className).toBe("b go");
  });

  test("two failed checks are plural in the label", () => {
    show([tomas], { health: { count: 2, lines: [{ text: FAILED, warn: true }, { text: "Daily check: the Air has not been checked for 2 days (locked).", warn: true }] } });
    expect(bell().getAttribute("aria-label")).toBe("Notices, 2 daily checks to look at");
  });

  test("a pass is a quiet line at the end, with no count", () => {
    const text = "Daily check: Air passed 06:02, Pro passed 11:40.";
    const health = { count: 0, lines: [{ text, warn: false }] };
    show([tomas], { health });
    expect(bell().getAttribute("aria-label")).toBe("Notices");
    expect(bell().querySelector(".n")).toBeNull();
    fireEvent.click(bell());
    expect(fold()!.lastElementChild!.matches("p.hq")).toBe(true);
    expect(fold()!.lastElementChild!.textContent).toBe(text);
    expect(fold()!.firstElementChild!.textContent).toBe("Nothing waiting.");
    cleanup();
    show([tomas], { health, auto: paused() });
    expect(screen.getByRole("button", { name: "Notices, auto drafts need a look" })).toBe(bell());
    fireEvent.click(bell());
    expect(follows(within(fold()!).getByRole("region", { name: "Auto drafts" }), fold()!.querySelector("p.hq")!)).toBe(true);
    expect(fold()!.lastElementChild!.textContent).toBe(text);
  });

  test("the page passes health from bookings_list", async () => {
    const app = await loadPluginApp(appModule);
    const panel = app.navPanels.find((p) => p.id === "lessons")!;
    renderSlot(panel as never, { subPath: "overview" } as never, {
      rpc: { bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows: [tomas], today: "2026-12-23", drafting: {}, daysOff: [], health: failedCheck }) } as never,
    });
    await waitFor(() => expect(bell().getAttribute("aria-label")).toContain("1 daily check to look at"));
  });

  test("no strip above the views", () => {
    for (const board of ["timeline", "calendar"] as const) {
      const { container } = show([snowbox, tom], { board });
      expect(container.querySelector(".checkline"), board).toBeNull();
      expect(screen.queryByRole("status"), board).toBeNull();
      cleanup();
    }
  });
});

describe("Timeline and Calendar tabs", () => {
  const selected = () => screen.getByRole("tab", { selected: true }).textContent;

  test("four tabs, Settings after Commission; the board picks the selected one", () => {
    for (const [board, label] of [["list", "Timeline"], ["timeline", "Timeline"], ["commission", "Commission"], ["calendar", "Calendar"]] as const) {
      show([tomas], { board });
      expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Timeline", "Calendar", "Commission", "Settings"]);
      expect(selected(), board).toBe(label);
      expect(screen.queryByRole("heading", { name: "January 2027" }) !== null, board).toBe(label === "Calendar");
      cleanup();
    }
  });

  test("tapping a tab asks for that board", () => {
    const { props } = show([tomas]);
    fireEvent.click(screen.getByRole("tab", { name: "Calendar" }));
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    fireEvent.click(screen.getByRole("tab", { name: "Commission" }));
    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    expect(vi.mocked(props.onBoard).mock.calls).toEqual([["calendar"], ["timeline"], ["commission"], ["settings"]]);
  });

  test("a Calendar day asks for that day; a Timeline name opens the chat", () => {
    const calendar = show([tomas], { board: "calendar" });
    fireEvent.click(screen.getByRole("button", { name: /^Fri 22 Jan/ }));
    expect(calendar.props.onDay).toHaveBeenCalledWith("2027-01-22");
    cleanup();
    const timeline = show([tomas]);
    fireEvent.click(screen.getByRole("button", { name: /Tomas/ }));
    expect(timeline.props.onOpen).toHaveBeenCalledWith("tomas-2026-12", "chat");
  });
});

describe("Overview on the page: where its taps go", () => {
  async function page(subPath: string, calendar?: { on: boolean }, more: Record<string, () => unknown> = {}) {
    const app = await loadPluginApp(appModule);
    const panel = app.navPanels.find((p) => p.id === "lessons")!;
    const r = renderSlot(panel as never, { subPath } as never, {
      rpc: { bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows: [tomas, snowbox], today: "2026-12-23", drafting: {}, daysOff: [], ...(calendar && { calendar }) }), ...more } as never,
    });
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    const navs = () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath);
    return { navs, main: within(screen.getByRole("main")) };
  }

  test("the Settings tab opens its own page, and a draft to check opens that booking's chat with the way back", async () => {
    const view = {
      hash: "h1", currency: "USD", lessonMinutes: 120, tiers: TEST_RULES.tiers, starts: TEST_RULES.starts, name: null, place: null, timeZone: "Asia/Dubai", confirmHours: 24, oneDay: null,
      auto: { present: false, on: false, quietMinutes: 2 }, calendar: { on: false, why: "Calendar sync is off (settings.md)", bookings: null, daysOff: [] }, left: null,
    };
    const { navs, main } = await page("settings", undefined, { settings_get: () => view, settings_save: () => ({ status: "saved", view, note: null, drafts: [{ id: "tomas-2026-12", client: "Tomas" }] }) });
    expect(main.getByRole("tab", { selected: true }).textContent).toBe("Settings");
    const prices = within(await main.findByRole("region", { name: "Prices" }));
    fireEvent.change(prices.getByRole("textbox", { name: "1 person, 1 or 2 lessons" }), { target: { value: "120" } });
    fireEvent.click(prices.getByRole("button", { name: "Save" }));
    fireEvent.click(await prices.findByRole("button", { name: "Tomas" }));
    expect(navs()).toEqual(["settings/tomas-2026-12"]);
    cleanup();
    const from = await page("timeline");
    fireEvent.click(from.main.getByRole("tab", { name: "Settings" }));
    expect(from.navs()).toEqual(["settings"]);
  });

  test("the Timeline has Availability links only while the calendar sync is on", async () => {
    for (const on of [true, false]) {
      const { main } = await page("overview", { on });
      expect(main.queryAllByRole("link", { name: "Availability" }).length > 0, String(on)).toBe(on);
      cleanup();
    }
  });

  test('Pick a date opens the Lessons tab; from a board it keeps the way back', async () => {
    for (const [from, to] of [
      ["", "snowbox-co-2026-12/lessons"],
      ["overview", "timeline/snowbox-co-2026-12/lessons"],
      ["calendar", "calendar/snowbox-co-2026-12/lessons"],
    ]) {
      const { navs, main } = await page(from);
      fireEvent.click(main.getByRole("button", { name: /^Notices/ }));
      fireEvent.click(main.getByRole("button", { name: "Pick a date" }));
      expect(navs()).toEqual([to]);
      cleanup();
    }
  });
});

describe("the Auto drafts card", () => {
  const status = (over: Partial<AutoStatus> = {}): AutoStatus => ({
    present: true,
    on: true,
    quietMinutes: 2,
    files: [
      { key: "voice", path: null, state: "unset", chars: 0 },
      { key: "teaching", path: "/lessons/ai/teaching.md", state: "ok", chars: 100 },
      { key: "learned", path: "/lessons/ai/learned.md", state: "missing", chars: 0 },
    ],
    skip: [],
    problems: ["learned file ai/learned.md is missing, so it is left out.", "one_day_per_week prefer must be one of its two days."],
    paused: null,
    lastLearn: null,
    study: null,
    ...over,
  });
  const card = () => screen.getByRole("region", { name: "Auto drafts" });
  const said = () => Array.from(card().querySelectorAll("p"), (p) => p.textContent);
  /** The whole card, as it is when not folded. */
  function whole(auto: AutoStatus, over: { rpc?: never } = {}) {
    const props = { auto, rpc: { call: vi.fn() } as never, report: vi.fn(), refetch: vi.fn(), ...over };
    render(<AutoCard {...props} />);
    return { props };
  }

  const NOTE = "Samples of your messages go to the AI through your Claude Code sign-in; only your style comes back and is kept.";

  test("the card is read-only but for Run study", () => {
    whole(status());
    const c = card();
    expect(c.querySelectorAll("input, textarea, select, [role=switch], [role=checkbox]")).toHaveLength(0);
    expect(Array.from(c.querySelectorAll("button"), (b) => b.textContent)).toEqual(["Run study"]);
    const lines = Array.from(c.querySelectorAll("p"), (p) => p.textContent);
    expect(lines).toEqual([
      "Auto drafts: on",
      "Drafts a reply 2 minutes after a client's last message.",
      "Voice: not set",
      "Teaching: /lessons/ai/teaching.md",
      "Learned: /lessons/ai/learned.md",
      "learned file ai/learned.md is missing, so it is left out.",
      "one_day_per_week prefer must be one of its two days.",
      "Skip list: none",
      "Last learning run: not yet",
      NOTE,
    ]);
  });

  test("folded: first line, problems and a study error in sight, the rest behind Details", () => {
    show([tomas], { auto: status({ quietMinutes: 10, paused: "Paused for today: 60 auto drafts written.", study: { running: false, line: "Read 3 chats; skipped 0.", error: "The study did not run: fix study_skip first." } }) });
    fireEvent.click(screen.getByRole("button", { name: /^Notices/ }));
    const top = [
      "Auto drafts: on. Drafts a reply 10 minutes after a client's last message.",
      "learned file ai/learned.md is missing, so it is left out.",
      "one_day_per_week prefer must be one of its two days.",
      "Paused for today: 60 auto drafts written.",
      "The study did not run: fix study_skip first.",
    ];
    expect(said()).toEqual(top);
    expect(within(card()).queryByRole("button", { name: "Run study" })).toBeNull();
    const details = within(card()).getByRole("button", { name: "Details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(said()).toEqual([...top, "Voice: not set", "Teaching: /lessons/ai/teaching.md", "Learned: /lessons/ai/learned.md", "Skip list: none", "Last learning run: not yet", NOTE]);
    expect(within(card()).getByRole("button", { name: "Run study" })).toBeTruthy();
    fireEvent.click(details);
    expect(said()).toEqual(top);
  });

  test("folded and off; a running study's line is in sight, a finished one's is behind Details", () => {
    const study = { running: true, line: "Read 3 chats; skipped 1.\nStyle for groups: 2 rules", error: null };
    show([tomas], { auto: status({ on: false, files: [], problems: [], study }) });
    fireEvent.click(screen.getByRole("button", { name: /^Notices/ }));
    expect(said()).toEqual(["Auto drafts: off.", "Read 3 chats; skipped 1.", "Style for groups: 2 rules"]);
    cleanup();
    show([tomas], { auto: status({ on: false, files: [], problems: [], study: { ...study, running: false } }) });
    fireEvent.click(screen.getByRole("button", { name: /^Notices/ }));
    expect(said()).toEqual(["Auto drafts: off."]);
    fireEvent.click(within(card()).getByRole("button", { name: "Details" }));
    expect(said().slice(-3)).toEqual([NOTE, "Read 3 chats; skipped 1.", "Style for groups: 2 rules"]);
  });

  test("off, with the skip list, the last learning run and the paused line", () => {
    whole(status({ on: false, files: [], problems: [], skip: ["Ben Jones", "Cara"], lastLearn: "Learned two things.", paused: "Paused for today: 60 auto drafts written." }));
    expect(Array.from(card().querySelectorAll("p"), (p) => p.textContent)).toEqual(["Auto drafts: off", "Skip list: Ben Jones, Cara", "Last learning run: Learned two things.", "Paused for today: 60 auto drafts written.", NOTE]);
  });

  test("Run study calls study_start and shows the note", async () => {
    const call = vi.fn(async () => ({ running: true }));
    const { props } = whole(status({ files: [], problems: [] }), { rpc: { call } as never });
    const button = within(card()).getByRole("button", { name: "Run study" });
    expect(button.className).toBe("b");
    expect(within(card()).getByText(NOTE)).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(props.refetch).toHaveBeenCalled());
    expect(call).toHaveBeenCalledWith("study_start", {});
  });

  test("Run study is off while a study runs; the last study's lines show under the note", () => {
    whole(status({ files: [], problems: [], study: { running: true, line: "Read 3 chats from 2025-03-02 to 2026-12-28; skipped 1.\nStyle for groups: 2 rules", error: null } }));
    expect((within(card()).getByRole("button", { name: "Run study" }) as HTMLButtonElement).disabled).toBe(true);
    expect(Array.from(card().querySelectorAll("p"), (p) => p.textContent).slice(-3)).toEqual([NOTE, "Read 3 chats from 2025-03-02 to 2026-12-28; skipped 1.", "Style for groups: 2 rules"]);
    cleanup();
    whole(status({ files: [], problems: [], study: { running: false, line: "Read 3 chats; skipped 0.", error: "The study did not run: fix study_skip first." } }));
    expect((within(card()).getByRole("button", { name: "Run study" }) as HTMLButtonElement).disabled).toBe(false);
    expect(Array.from(card().querySelectorAll("p"), (p) => p.textContent).slice(-2)).toEqual([NOTE, "The study did not run: fix study_skip first."]);
  });

  test("a study_start that fails is reported", async () => {
    const call = vi.fn(async () => {
      throw new Error("nope");
    });
    const { props } = whole(status({ files: [], problems: [] }), { rpc: { call } as never });
    fireEvent.click(within(card()).getByRole("button", { name: "Run study" }));
    await waitFor(() => expect(props.report).toHaveBeenCalled());
  });

  test("no auto_drafts block: one line pointing at the README", () => {
    show([tomas], { auto: status({ present: false, on: false, files: [], problems: [] }) });
    fireEvent.click(screen.getByRole("button", { name: /^Notices/ }));
    expect(card().textContent).toBe('Auto drafts are off. See "Auto drafts and how they learn" in the README.');
  });

  test("the page passes bookings_list's auto to the card", async () => {
    const app = await loadPluginApp(appModule);
    const panel = app.navPanels.find((p) => p.id === "lessons")!;
    renderSlot(panel as never, { subPath: "overview" } as never, {
      rpc: { bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows: [tomas], today: "2026-12-23", drafting: {}, daysOff: [], auto: status() }) } as never,
    });
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Notices/ }));
    await waitFor(() => expect(card().textContent).toContain("Auto drafts: on"));
  });
});

test("whose times: only instructors whose calendar is known, and the pick outlives a look at the Timeline", () => {
  const card = (id: string, name: string) => ({ id, name, percent: null, sample: false, whatsapp: null, google: null, their_calendar: null });
  const at = { open: [], from: "2026-12-23", to: "2027-02-21" };
  const share = { people: {}, others: [], old: null, needsOk: false, offers: {}, me: null, starts: [], calendar: null, theirs: { nino: { state: "ok" as const, ...at }, ben: { state: "not-shared" as const, ...at } } };
  const props = { rows: [tomas], rules: TEST_RULES, ...commission(), book: { default_percent: 20, instructors: [card("nino", "Nino"), card("ben", "Ben")] }, today: "2026-12-23", daysOff: [], availability: false, day: null, onBoard: vi.fn(), onDay: vi.fn(), onOpen: vi.fn(), onBack: vi.fn(), share };
  const { rerender } = render(<Overview {...props} board="calendar" />);
  const who = () => within(screen.getByRole("group", { name: "Whose times" })).getAllByRole("button");
  expect(who().map((b) => b.textContent)).toEqual(["You", "Nino"]);
  fireEvent.click(who()[1]!);
  rerender(<Overview {...props} board="timeline" />);
  rerender(<Overview {...props} board="calendar" />);
  expect(who()[1]!.getAttribute("aria-pressed")).toBe("true");
  // Not known any more while he looks: said, never his own times in their place.
  for (const [theirs, words] of [[{}, "Couldn't check Nino's times with Google."], [{ nino: { state: "not-shared" as const, ...at } }, "Nino doesn't share their times with you now."]] as const) {
    rerender(<Overview {...props} share={{ ...share, theirs }} board="calendar" />);
    expect(who()[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(within(screen.getByRole("group", { name: "Whose times" }).parentElement!).getByRole("status").textContent).toBe(words);
  }
  cleanup();
  // Nobody known yet: no row.
  render(<Overview {...props} share={{ ...share, theirs: { nino: { state: "unchecked", ...at } } }} board="calendar" />);
  expect(screen.queryByRole("group", { name: "Whose times" })).toBeNull();
});
