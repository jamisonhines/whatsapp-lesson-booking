// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { AutoStatus } from "../server";
import { type Booking } from "../src/booking";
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
const kpis = (c: HTMLElement) => Array.from(c.querySelectorAll(".kpis .kpi")).map((k) => k.textContent);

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
  test("the phone Back arrow, the title and the day", () => {
    const { props, container } = show([tomas]);
    expect(screen.getByRole("heading", { level: 2, name: "Overview" })).toBeTruthy();
    expect(container.querySelector(".phi .sub")!.textContent).toBe("Wednesday 23 December");
    const back = screen.getByRole("button", { name: "Back" });
    expect(back.className).toContain("back");
    expect(container.querySelector(".ph")!.contains(back)).toBe(true);
    fireEvent.click(back);
    expect(props.onBack).toHaveBeenCalled();
  });

  test("requests waiting (lime), booked, and the next booked lesson from today on", () => {
    const { container } = show([past, offered, tomas, snowbox, sample]);
    // Every row counts, samples too; the next lesson is a real, booked, coming one.
    expect(kpis(container)).toEqual(["3 requests waiting", "2 booked", "next lesson Fri 22 Jan"]);
    expect(container.querySelector(".band .kpis .kpi")!.className).toBe("kpi hot");
  });

  test("one request in the singular; none is not lime, and no next lesson is left out", () => {
    expect(kpis(show([snowbox]).container)).toEqual(["1 request waiting", "0 booked"]);
    cleanup();
    const { container } = show([past]);
    expect(kpis(container)).toEqual(["0 requests waiting", "1 booked"]);
    expect(container.querySelector(".kpi.hot")).toBeNull();
  });

  test("still loading: the header and tabs, no counts", () => {
    const { container } = show(null, { today: null });
    expect(screen.getByText("Loading...")).toBeTruthy();
    expect(container.querySelector(".kpis")).toBeNull();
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

  test("what you are owed (lime) and what you owe (orange), samples too", () => {
    const rows = [handed("a-2027-01", 200, "out", "giorgi"), { ...handed("b-2027-01", 280, "in", "nika"), sample: true }];
    const { container } = show(rows);
    expect(kpis(container)).toEqual(expect.arrayContaining(["$40 owed to you", "$56 you owe"]));
    const classes = Array.from(container.querySelectorAll(".band .kpi")).map((k) => [k.textContent, k.className]);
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

describe("lessons with no date", () => {
  const two = booking("pavel-2026-12", "Pavel", [L("l1", null, "requested"), L("l2", null, "requested"), L("l3", null, "cancelled")]);

  test("one line per lesson, each with Pick a date; only the first is lime; samples and cancelled ones are left out", () => {
    const { props, container } = show([snowbox, two, sample]);
    const lines = Array.from(container.querySelectorAll(".band .checkline"));
    expect(lines.map((l) => l.querySelector("span")!.textContent)).toEqual([
      "1 lesson has no date yet: SNOWBOX.CO (ski)",
      "1 lesson has no date yet: Pavel (ski)",
      "1 lesson has no date yet: Pavel (ski)",
    ]);
    const buttons = screen.getAllByRole("button", { name: "Pick a date" });
    expect(buttons.map((b) => b.className)).toEqual(["b go", "b", "b"]);
    fireEvent.click(buttons[1]);
    expect(props.onOpen).toHaveBeenCalledWith("pavel-2026-12", "lessons");
    // Said once: the strip above the Timeline does not repeat them.
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("a dated lesson with no time stays in the strip above the view", () => {
    const noTime = booking("tom-2027-01", "Tom", [{ ...L("l1", "2027-01-22", "requested"), start: null }]);
    show([noTime]);
    expect(screen.getByRole("status").textContent).toContain("Tom (ski, Fri 22 Jan)");
    expect(screen.getByRole("status").className).toContain("checkline");
    expect(screen.queryByRole("button", { name: "Pick a date" })).toBeNull();
  });
});

describe("Timeline and Calendar tabs", () => {
  const selected = () => screen.getByRole("tab", { selected: true }).textContent;

  test("three tabs; the board picks the selected one", () => {
    for (const [board, label] of [["list", "Timeline"], ["timeline", "Timeline"], ["commission", "Commission"], ["calendar", "Calendar"]] as const) {
      show([tomas], { board });
      expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Timeline", "Calendar", "Commission"]);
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
    expect(vi.mocked(props.onBoard).mock.calls).toEqual([["calendar"], ["timeline"], ["commission"]]);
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
  async function page(subPath: string, calendar?: { on: boolean }) {
    const app = await loadPluginApp(appModule);
    const panel = app.navPanels.find((p) => p.id === "lessons")!;
    const r = renderSlot(panel as never, { subPath } as never, {
      rpc: { bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows: [tomas, snowbox], today: "2026-12-23", drafting: {}, daysOff: [], ...(calendar && { calendar }) }) } as never,
    });
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    const navs = () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath);
    return { navs, main: within(screen.getByRole("main")) };
  }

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

  const NOTE = "Samples of your messages go to the AI through your Claude Code sign-in; only your style comes back and is kept.";

  test("the card is read-only but for Run study", () => {
    const { container } = show([tomas], { auto: status() });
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
    // Under the counts, above the tabs.
    const after = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(container.querySelector(".kpis")!, c)).toBe(true);
    expect(after(c, screen.getByRole("tablist"))).toBe(true);
  });

  test("off, with the skip list, the last learning run and the paused line", () => {
    show([tomas], { auto: status({ on: false, files: [], problems: [], skip: ["Ben Jones", "Cara"], lastLearn: "Learned two things.", paused: "Paused for today: 60 auto drafts written." }) });
    expect(Array.from(card().querySelectorAll("p"), (p) => p.textContent)).toEqual(["Auto drafts: off", "Skip list: Ben Jones, Cara", "Last learning run: Learned two things.", "Paused for today: 60 auto drafts written.", NOTE]);
  });

  test("Run study calls study_start and shows the note", async () => {
    const call = vi.fn(async () => ({ running: true }));
    const { props } = show([tomas], { auto: status({ files: [], problems: [] }), rpc: { call } as never });
    const button = within(card()).getByRole("button", { name: "Run study" });
    expect(button.className).toBe("b");
    expect(within(card()).getByText(NOTE)).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(props.refetch).toHaveBeenCalled());
    expect(call).toHaveBeenCalledWith("study_start", {});
  });

  test("Run study is off while a study runs; the last study's lines show under the note", () => {
    show([tomas], { auto: status({ files: [], problems: [], study: { running: true, line: "Read 3 chats from 2025-03-02 to 2026-12-28; skipped 1.\nStyle for groups: 2 rules", error: null } }) });
    expect((within(card()).getByRole("button", { name: "Run study" }) as HTMLButtonElement).disabled).toBe(true);
    expect(Array.from(card().querySelectorAll("p"), (p) => p.textContent).slice(-3)).toEqual([NOTE, "Read 3 chats from 2025-03-02 to 2026-12-28; skipped 1.", "Style for groups: 2 rules"]);
    cleanup();
    show([tomas], { auto: status({ files: [], problems: [], study: { running: false, line: "Read 3 chats; skipped 0.", error: "The study did not run: fix study_skip first." } }) });
    expect((within(card()).getByRole("button", { name: "Run study" }) as HTMLButtonElement).disabled).toBe(false);
    expect(Array.from(card().querySelectorAll("p"), (p) => p.textContent).slice(-2)).toEqual([NOTE, "The study did not run: fix study_skip first."]);
  });

  test("a study_start that fails is reported", async () => {
    const call = vi.fn(async () => {
      throw new Error("nope");
    });
    const { props } = show([tomas], { auto: status({ files: [], problems: [] }), rpc: { call } as never });
    fireEvent.click(within(card()).getByRole("button", { name: "Run study" }));
    await waitFor(() => expect(props.report).toHaveBeenCalled());
  });

  test("no auto_drafts block: one line pointing at the README", () => {
    show([tomas], { auto: status({ present: false, on: false, files: [], problems: [] }) });
    expect(card().textContent).toBe('Auto drafts are off. See "Auto drafts and how they learn" in the README.');
  });

  test("the page passes bookings_list's auto to the card", async () => {
    const app = await loadPluginApp(appModule);
    const panel = app.navPanels.find((p) => p.id === "lessons")!;
    renderSlot(panel as never, { subPath: "overview" } as never, {
      rpc: { bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows: [tomas], today: "2026-12-23", drafting: {}, daysOff: [], auto: status() }) } as never,
    });
    await waitFor(() => expect(card().textContent).toContain("Auto drafts: on"));
  });
});
