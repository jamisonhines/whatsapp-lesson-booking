// @vitest-environment jsdom
// A toggle in the Timeline, through the whole page: shown at once, put back with the reason
// when it is refused, and the name of a block kept when a time is opened and closed again.
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule from "../app";
import type { Block, DayChange } from "../src/availability";
import { TEST_RULES } from "./helpers/rules";

installTestPluginRuntime();
beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

const DAY = "Wed 23 Dec";
const FAMILY: Block = { date: "2026-12-23", from: "10:00", to: "12:00", what: "Blocked: Family", kind: "blocked", title: "Family" };

/** The page with a pretend server: `calendar.busy` is what Google holds, and each change waits for `answer`. */
async function page(busy: Block[]) {
  const calendar = { busy };
  const sent: DayChange[] = [];
  const answers: { ok: (now: Block[]) => void; refuse: (why: string) => void }[] = [];
  const app = await loadPluginApp(appModule);
  const panel = app.navPanels.find((p) => p.id === "lessons")!;
  renderSlot(panel as never, { subPath: "timeline" } as never, {
    rpc: {
      bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows: [], today: "2026-12-23", drafting: {}, daysOff: [], calendarBusy: calendar.busy }),
      availability_set: (c: DayChange) => {
        sent.push(c);
        return new Promise((resolve, reject) =>
          answers.push({
            ok: (now) => {
              calendar.busy = now;
              resolve({ ok: true });
            },
            refuse: (why) => reject(new Error(why)),
          }),
        );
      },
    } as never,
  });
  const day = within(await screen.findByRole("article", { name: `Today, ${DAY}` }));
  fireEvent.click(day.getByRole("button", { name: new RegExp(DAY) }));
  const at = (start: string) => day.getByRole("switch", { name: `Today, ${DAY} ${start} free` });
  const on = (start: string) => at(start).getAttribute("aria-checked") === "true";
  return { day, sent, answers, on, tap: (start: string) => fireEvent.click(at(start)) };
}

test("a tap shows before the server answers, and stays after it", async () => {
  const p = await page([]);
  expect(p.on("12:00")).toBe(true);
  p.tap("12:00");
  expect(p.on("12:00")).toBe(false);
  expect(p.on("10:00")).toBe(true);
  expect(p.sent).toEqual([{ from: "2026-12-23", to: "2026-12-23", start: "12:00", open: false }]);
  p.answers[0].ok([{ date: "2026-12-23", from: "12:00", to: "14:00", what: "Blocked: Busy", kind: "blocked", title: "Busy" }]);
  await waitFor(() => expect(p.on("12:00")).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("refused: the toggle goes back and the page says why", async () => {
  const p = await page([]);
  p.tap("12:00");
  p.answers[0].refuse("Google said no.");
  await screen.findByText("Google said no.");
  expect(p.on("12:00")).toBe(true);
});

test("one refused, one still waiting: only the refused one goes back", async () => {
  const p = await page([]);
  p.tap("10:00");
  p.tap("12:00");
  p.answers[0].refuse("Google said no.");
  await screen.findByText("Google said no.");
  expect([p.on("10:00"), p.on("12:00")]).toEqual([true, false]);
});

test("opened and closed again: its reason comes back", async () => {
  const p = await page([FAMILY]);
  expect(p.day.getByText("Family")).toBeTruthy();
  p.tap("10:00");
  expect([p.on("10:00"), p.day.queryByText("Family")]).toEqual([true, null]);
  p.answers[0].ok([]);
  p.tap("10:00");
  expect(p.sent[1]).toEqual({ from: "2026-12-23", to: "2026-12-23", start: "10:00", open: false, what: "Family" });
  expect(p.day.getByText("Family")).toBeTruthy();
  // Refused, then tapped once more: still Family.
  p.answers[1].refuse("Google said no.");
  await screen.findByText("Google said no.");
  expect(p.on("10:00")).toBe(true);
  p.tap("10:00");
  expect(p.sent[2].what).toBe("Family");
});
