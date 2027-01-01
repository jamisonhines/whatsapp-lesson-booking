// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule from "../app";
import { NO_FOLDER } from "../src/setup-words";
import { TEST_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => {};
afterEach(() => cleanup());

const tom = pb(
  "tom-brandt-2027-01",
  `---\nformat: 2\nclient: "Tom Brandt"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Tom Brandt","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-01-22","start":"10:00","status":"booked","sport":"ski","guests":["g1"]}]\nsample: true\n---\n\n## Notes\n`,
);

async function page(subPath: string, { fail = false, place, blocked }: { fail?: boolean; place?: { name: string | null; place: string | null; timeZone: string }; blocked?: string } = {}) {
  const app = await loadPluginApp(appModule);
  const panel = app.navPanels.find((p) => p.id === "lessons")!;
  const r = renderSlot(panel as never, { subPath } as never, {
    rpc: {
      bookings_list: () => {
        if (fail) throw new Error("The lessons folder is gone");
        if (blocked !== undefined) return { rows: [], today: "2027-01-18", drafting: {}, daysOff: [], rules: null, blocked };
        return { rows: [tom], today: "2027-01-18", drafting: {}, daysOff: [], rules: TEST_RULES, blocked: null, ...(place === undefined ? {} : { place }) };
      },
      chat_read: () => ({ state: "sample", note: "x", mac: null, readAt: null, name: null, messages: [], total: 0 }),
    } as never,
  });
  await waitFor(() => expect(screen.queryByRole("alert") ?? screen.queryAllByText("Tom Brandt")[0] ?? document.querySelector(".lessons .blocked")).toBeTruthy());
  const navs = () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath);
  return { navs, rpcMethods: () => r.inspection.rpcCalls.map((c) => c.method) };
}
const app = () => document.querySelector(".lessons .app")!;
const main = () => within(screen.getByRole("main"));

describe("the page frame", () => {
  test("settings.md's rules have a problem: one full-width panel says what to fix, in place of the list", async () => {
    await page("tom-brandt-2027-01", { blocked: "prices is missing: add your price table (see template/settings.md)." });
    const panel = screen.getByText("Fix settings.md: prices is missing: add your price table (see template/settings.md).");
    expect(panel.closest(".blocked")).toBeTruthy();
    expect(app().querySelector(".body")).toBeNull();
    expect(screen.queryByRole("main")).toBeNull();
    expect(screen.queryByText("Tom Brandt")).toBeNull();
  });

  test("no lessons folder set: one line, the message to paste, and Copy", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } });
    await page("tom-brandt-2027-01", { blocked: NO_FOLDER });
    const panel = within(screen.getByRole("region", { name: "Set up Lessons" }));
    expect(panel.getByText("Lessons isn't set up yet. Paste this into a bb chat:").closest(".blocked")).toBeTruthy();
    expect(panel.getByText("Set up Lessons with me.")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Copy" }));
    expect(await panel.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(copied).toEqual(["Set up Lessons with me."]);
    expect(app().querySelector(".body")).toBeNull();
    expect(screen.queryByText(/Fix settings\.md|bb lessons setup/)).toBeNull();
  });

  test("no lessons folder set: a browser that refuses to copy leaves the message to select", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => Promise.reject(new Error("no")) } });
    await page("", { blocked: NO_FOLDER });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Couldn't copy" })).toBeTruthy();
    expect(screen.getByText("Set up Lessons with me.")).toBeTruthy();
  });

  test("no lessons folder set: the page asks for the list only, even with a booking or the board in the address", async () => {
    for (const sub of ["", "tom-brandt-2027-01", "overview"]) {
      const { rpcMethods } = await page(sub, { blocked: NO_FOLDER });
      await new Promise((r) => setTimeout(r, 50));
      expect(new Set(rpcMethods()), sub).toEqual(new Set(["bookings_list"]));
      cleanup();
    }
  });

  test("list and right side always render; no path: not open, the right side is the Overview", async () => {
    await page("");
    expect(app().classList.contains("open")).toBe(false);
    expect(document.querySelector(".lessons style")?.textContent).toContain(".lessons .app");
    expect(app().querySelector(".body > aside.side .people")).toBeTruthy();
    expect(main().getByRole("heading", { level: 2, name: "Overview" })).toBeTruthy();
    expect(main().getByRole("tab", { name: "Timeline" }).getAttribute("aria-selected")).toBe("true");
  });

  test("the list and the right side each start with their navigation shown", async () => {
    await page("tom-brandt-2027-01");
    expect(app().querySelector(".side")!.getAttribute("data-nav")).toBe("shown");
    expect(app().querySelector(".main")!.getAttribute("data-nav")).toBe("shown");
    expect(document.querySelector(".lessons style")?.textContent).toContain(".lessons [data-nav=hidden] .navi{max-height:0!important");
    expect(document.querySelector(".lessons style")?.textContent).toContain(".lessons .navi{transition:max-height .2s ease, min-height .2s ease, padding .2s ease, margin .2s ease}");
  });

  test("the root keeps the theme classes the chat parts need", async () => {
    await page("");
    expect(document.querySelector(".lessons")!.className).toContain("bg-background");
  });

  test("the Overview row opens it; its Back goes to the list", async () => {
    const { navs } = await page("overview");
    expect(app().classList.contains("open")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Overview/ }));
    fireEvent.click(main().getByLabelText("Back"));
    fireEvent.click(main().getByRole("tab", { name: "Calendar" }));
    expect(navs()).toEqual(["overview", "", "calendar"]);
  });

  test("a booking path: open, and Back is an arrow with no words", async () => {
    await page("tom-brandt-2027-01");
    expect(app().classList.contains("open")).toBe(true);
    const back = main().getByLabelText("Back");
    expect(back.textContent).toBe("");
    expect(back.className).toContain("back");
    expect(back.querySelector("svg")).toBeTruthy();
  });

  test.each([
    ["the settings' place", { name: "Ann", place: "Zermatt", timeZone: "Europe/Zurich" }, "text=Ski%20lesson%20with%20Ann&", "ctz=Europe/Zurich&location=Zermatt"],
    ["no place yet", undefined, "text=Ski%20lesson&", `ctz=${Intl.DateTimeFormat().resolvedOptions().timeZone}&details=`],
  ])("the calendar link in the facts column uses %s", async (_, place, title, rest) => {
    await page("tom-brandt-2027-01", { place });
    fireEvent.click(screen.getByRole("button", { name: /^Calendar for/ }));
    const href = screen.getByRole("link", { name: "Add to my calendar" }).getAttribute("href")!;
    expect(href).toContain(title);
    expect(href).toContain(rest);
  });

  test("an unknown booking says so and can be left", async () => {
    const { navs } = await page("nobody-2027-01");
    expect(main().getByText("No booking by that name.")).toBeTruthy();
    fireEvent.click(main().getByLabelText("Back"));
    expect(navs()).toEqual([""]);
  });

  test('"<id>/info/money" opens the booking with Money open', async () => {
    await page("tom-brandt-2027-01/info/money");
    expect(main().getByRole("button", { name: /^Money/ }).getAttribute("aria-expanded")).toBe("true");
  });

  test("the error bar shows and Dismiss removes it", async () => {
    await page("", { fail: true });
    const bar = screen.getByRole("alert");
    expect(bar.className).toContain("toast err");
    expect(bar.textContent).toContain("The lessons folder is gone");
    fireEvent.click(within(bar).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
