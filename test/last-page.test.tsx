// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule from "../app";
import { LAST_PAGE_KEY, readLastPage, reopenTarget, saveLastPage } from "../ui/lastPage";
import { TEST_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => {};
beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe("reopenTarget: the page he was on last, only when bb opened the page fresh at its top", () => {
  test("opened at the top from outside (nothing the page did): back to the last page", () => {
    expect(reopenTarget("", undefined, "tom-brandt-2027-01/lessons")).toBe("tom-brandt-2027-01/lessons");
  });
  test("bb sent the page to its top while it stayed open (the page's last own move was elsewhere): back to the last page", () => {
    expect(reopenTarget("", "timeline/2027-01-22", "timeline/2027-01-22")).toBe("timeline/2027-01-22");
  });
  test("he went to the top himself (Back to the list): stays there", () => {
    expect(reopenTarget("", "", "tom-brandt-2027-01")).toBeNull();
  });
  test("opened on a page already (a link): stays there", () => {
    expect(reopenTarget("calendar", undefined, "tom-brandt-2027-01")).toBeNull();
  });
  test("nothing remembered, or the top remembered: stays at the top", () => {
    expect(reopenTarget("", undefined, null)).toBeNull();
    expect(reopenTarget("", undefined, "")).toBeNull();
  });
});

describe("readLastPage and saveLastPage keep one sub-path in this browser", () => {
  test("saved, then read back", () => {
    saveLastPage("tom-brandt-2027-01/people");
    expect(localStorage.getItem(LAST_PAGE_KEY)).toBe("tom-brandt-2027-01/people");
    expect(readLastPage()).toBe("tom-brandt-2027-01/people");
  });
  test("anything odd stored is ignored", () => {
    localStorage.setItem(LAST_PAGE_KEY, "x".repeat(500));
    expect(readLastPage()).toBeNull();
    localStorage.setItem(LAST_PAGE_KEY, "https://example.com/");
    expect(readLastPage()).toBeNull();
  });
});

const tom = pb(
  "tom-brandt-2027-01",
  `---\nformat: 2\nclient: "Tom Brandt"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Tom Brandt","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-01-22","start":"10:00","status":"booked","sport":"ski","guests":["g1"]}]\nsample: true\n---\n\n## Notes\n`,
);

async function page(subPath: string) {
  const app = await loadPluginApp(appModule);
  const panel = app.navPanels.find((p) => p.id === "lessons")!;
  const r = renderSlot(panel as never, { subPath } as never, {
    rpc: {
      bookings_list: () => ({ rows: [tom], today: "2027-01-18", drafting: {}, daysOff: [], rules: TEST_RULES, blocked: null }),
      chat_read: () => ({ state: "sample", note: "x", mac: null, readAt: null, name: null, messages: [], total: 0 }),
    } as never,
  });
  await waitFor(() => expect(screen.queryAllByText("Tom Brandt")[0]).toBeTruthy());
  return () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath);
}

describe("the Lessons page reopens where he left it", () => {
  test("a booking's tab he looks at is remembered", async () => {
    await page("tom-brandt-2027-01/people");
    expect(readLastPage()).toBe("tom-brandt-2027-01/people");
  });

  test("opened at the top with a page remembered: it goes there, and the top does not overwrite it", async () => {
    saveLastPage("tom-brandt-2027-01/lessons");
    const navs = await page("");
    expect(navs()).toEqual(["tom-brandt-2027-01/lessons"]);
    expect(readLastPage()).toBe("tom-brandt-2027-01/lessons");
  });

  test("opened at the top with nothing remembered: it stays on the list and the Overview", async () => {
    const navs = await page("");
    expect(navs()).toEqual([]);
    expect(readLastPage()).toBe("");
  });

  test("opened by a link to a page: it stays on that page", async () => {
    saveLastPage("tom-brandt-2027-01/lessons");
    const navs = await page("calendar");
    expect(navs()).toEqual([]);
    expect(readLastPage()).toBe("calendar");
  });
});
