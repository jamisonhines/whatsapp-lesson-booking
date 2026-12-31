// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule from "../app";
import { pb, TEST_RULES } from "./helpers/rules";
import { card } from "./booking-tabs-harness";

installTestPluginRuntime();

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

const file = (client: string, slots: unknown[], sample = false) =>
  `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "snowboard"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\n---\n\n## Notes\n`;
const rows = [
  pb("tomas-2026-12", file("Tomas", [{ id: "l1", date: "2027-01-22", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1"] }])),
  pb("lena-fischer-2027-01", file("Lena Fischer", [{ id: "l1", date: "2027-01-23", start: "15:00", status: "booked", sport: "ski", guests: ["g1"] }], true)),
];

async function page(subPath: string, more: Record<string, unknown> = {}) {
  const app = await loadPluginApp(appModule);
  const panel = app.navPanels.find((p) => p.id === "lessons")!;
  const r = renderSlot(panel as never, { subPath } as never, {
    rpc: { bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows, today: "2027-01-18", drafting: {}, daysOff: [], ...more }), chat_read: () => ({ state: "sample", note: "x", mac: null, readAt: null, name: null, messages: [], total: 0 }) } as never,
  });
  await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
  const navs = () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath);
  return { navs };
}
/** The list on the left. */
const side = () => within(screen.getByRole("complementary"));
/** The right side: the list is always rendered beside it (CSS hides one on a phone). */
const main = () => within(screen.getByRole("main"));

describe("phone", () => {
  test("the list's Overview row opens the Overview, and its Calendar tab the calendar", async () => {
    const { navs } = await page("");
    fireEvent.click(screen.getByRole("button", { name: /^Overview/ }));
    fireEvent.click(screen.getByRole("tab", { name: "Calendar" }));
    expect(navs()).toEqual(["overview", "calendar"]);
  });

  test("tapping a day in the Calendar opens the Timeline on it", async () => {
    const { navs } = await page("calendar");
    fireEvent.click(await screen.findByRole("button", { name: /^Fri 22 Jan/ }));
    expect(navs()).toContain("timeline/2027-01-22");
  });

  test("tapping a name in the Timeline opens that chat; samples never show", async () => {
    const { navs } = await page("timeline/2027-01-22");
    expect(main().queryByText(/Lena Fischer/)).toBeNull();
    fireEvent.click(await main().findByRole("button", { name: /Tomas/ }));
    expect(navs()).toContain("timeline/2027-01-22/tomas-2026-12");
  });

  test("a chat opened from the Timeline: Back goes to that Timeline day", async () => {
    const { navs } = await page("timeline/2027-01-22/tomas-2026-12");
    fireEvent.click(await screen.findByLabelText("Back"));
    expect(navs()).toEqual(["timeline/2027-01-22"]);
  });

  test("a booking opened from the Commission tab: its Lessons tab, and Back goes to Commission (T3-m2)", async () => {
    rows.push(pb("tom-brandt-2027-02", file("Tom Brandt", [{ id: "l1", date: "2027-02-05", start: "10:00", status: "booked", sport: "ski", guests: ["g1"], base: 200, handoff: { way: "out", instructor: "giorgi", percent: 20 } }])));
    try {
      const { navs } = await page("commission");
      fireEvent.click(main().getByRole("button", { name: /Tom Brandt · Fri 5 Feb/ }));
      expect(navs()).toEqual(["commission/tom-brandt-2027-02/lessons"]);
      cleanup();
      const booking = await page("commission/tom-brandt-2027-02/lessons");
      fireEvent.click(await screen.findByLabelText("Back"));
      expect(booking.navs()).toEqual(["commission"]);
    } finally {
      rows.pop();
    }
  });

  test("chat, Lessons tab, back to the chat: the chat's Back still goes to the Timeline, no loop (review I2)", async () => {
    const { navs } = await page("timeline/2027-01-22/tomas-2026-12/info");
    fireEvent.click(await screen.findByRole("tab", { name: "Chat" }));
    expect(navs()).toEqual(["timeline/2027-01-22/tomas-2026-12"]);
    cleanup();
    const again = await page("timeline/2027-01-22/tomas-2026-12");
    fireEvent.click(await screen.findByLabelText("Back"));
    expect(again.navs()).toEqual(["timeline/2027-01-22"]);
  });

  test("a chat opened directly, even after one opened from a view, goes back to the list and never steps out of Lessons (review I2)", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    await page("timeline/2027-01-22/tomas-2026-12");
    cleanup();
    const { navs } = await page("tomas-2026-12");
    fireEvent.click(await screen.findByLabelText("Back"));
    expect(navs()).toEqual([""]);
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });

  test("from the list, the chat's back arrow goes to the list", async () => {
    await page("");
    fireEvent.click(await side().findByRole("button", { name: /Tomas/ }));
    cleanup();
    const { navs } = await page("tomas-2026-12");
    fireEvent.click(await screen.findByLabelText("Back"));
    expect(navs()).toContain("");
  });
});

describe("a mistyped year (review I3)", () => {
  test("the Calendar stays a few months long and the stray lesson shows in Notices", async () => {
    rows.push(pb("tom-brandt-2027-01", file("Tom Brandt", [{ id: "l1", date: "2072-01-22", start: "10:00", status: "booked", sport: "ski", guests: ["g1"] }])));
    try {
      await page("calendar");
      expect(screen.getAllByRole("heading", { level: 3 }).length).toBeLessThanOrEqual(14);
      fireEvent.click(main().getByRole("button", { name: /^Notices/ }));
      expect(main().getByRole("region", { name: "Notices" }).textContent).toContain("Tom Brandt (ski, 22 Jan 2072: check the year)");
    } finally {
      rows.pop();
    }
  });
});

describe("the new board paths", () => {
  test('"overview" is the Timeline', async () => {
    await page("overview");
    expect(screen.getByRole("tab", { name: "Timeline" }).getAttribute("aria-selected")).toBe("true");
  });

  test('"commission" shows the Commission tab', async () => {
    await page("commission");
    expect(screen.getByRole("tab", { name: "Commission" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("the list beside the right side", () => {
  test("no chat open: the list and the Timeline", async () => {
    await page("");
    expect(screen.queryByText("Pick a booking.")).toBeNull();
    expect(screen.getByRole("tab", { name: "Timeline" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("tab", { name: "Bookings" })).toBeNull();
    expect(side().getByRole("button", { name: /Tomas/ })).toBeTruthy();
  });

  test('"calendar" shows the month', async () => {
    await page("calendar");
    expect(screen.getByRole("heading", { name: "January 2027" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Calendar" }).getAttribute("aria-selected")).toBe("true");
  });

  test("with a chat open, the Overview is one tap away (review m1)", async () => {
    const { navs } = await page("tomas-2026-12");
    fireEvent.click(screen.getByRole("button", { name: /^Overview/ }));
    expect(navs()).toContain("overview");
  });
});

describe("the calendar state from bookings_list", () => {
  const lesson = { state: "in", link: "https://calendar.google.com/ev", guests: [], invitedAt: null, confirmed: false };
  const calendar = { on: true, why: null, lastRun: null, error: null, confirmHours: 24, lessons: { "tomas-2026-12/l1": lesson } };

  test("reaches the lesson's calendar choices", async () => {
    await page("tomas-2026-12/lessons", { calendar });
    fireEvent.click(card("Fri 22 Jan"));
    expect(main().getByRole("link", { name: "In your calendar" }).getAttribute("href")).toBe(lesson.link);
  });

  test("and the busy times reach the Overview", async () => {
    await page("timeline", { calendarBusy: [{ date: "2027-01-21", from: null, to: null, what: "busy: Laax" }] });
    expect(await main().findByText("busy: Laax")).toBeTruthy();
  });
});
