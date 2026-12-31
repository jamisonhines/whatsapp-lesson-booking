// @vitest-environment jsdom
// The general Agent on the page: its button in the list, its window, and the way to the drafts it wrote.
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule from "../app";
import { draftHash } from "../src/draft-by";
import { parseRoute } from "../src/route";
import { TEST_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => {};
afterEach(() => cleanup());

const ALL = "agent--all";
const file = (client: string, draft: string | null = null, by = "agent") =>
  `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: []\ndraft: ${JSON.stringify(draft)}\ndraft_by: ${JSON.stringify(draft === null ? null : { by, hash: draftHash(draft) })}\nsample: false\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`;
const TOM = "tom-2027-01";
const NINO = "instructor--nino";
const IDLE = { past: [], live: [], running: false, error: null };
const SAID = { ...IDLE, live: [{ who: "dispatch", at: "2027-01-18T10:00:00Z", text: "Two are waiting." }] };

async function page(subPath: string, written = false) {
  // What the server holds: a sent message's turn runs once, and writes the drafts.
  let sent = 0;
  let reads = 0;
  let drafts: { tom: string | null; nino: string | null } = written ? { tom: "New", nino: "Hi Nino" } : { tom: "Old", nino: null };
  const app = await loadPluginApp(appModule);
  const panel = app.navPanels.find((p) => p.id === "lessons")!;
  const r = renderSlot(panel as never, { subPath } as never, {
    rpc: {
      bookings_list: () => ({ rows: [pb(TOM, file("Tom", drafts.tom, drafts.tom === "Old" ? "auto" : "agent"))], instructorChats: [pb(NINO, file("Nino", drafts.nino))], instructors: { default_percent: 20, instructors: [] }, today: "2027-01-18", drafting: {}, daysOff: [], rules: TEST_RULES, blocked: null, place: { name: "Ann", place: "Zermatt", timeZone: "Europe/Zurich" } }),
      dispatch_send: () => {
        sent += 1;
        return { thread: "thr_1" };
      },
      dispatch_read: () => {
        if (sent === 0) return IDLE;
        reads += 1;
        if (reads === 1) return { ...IDLE, running: true };
        drafts = { tom: "New", nino: "Hi Nino" };
        return SAID;
      },
    } as never,
  });
  await waitFor(() => expect(screen.getAllByText("Tom").length).toBeGreaterThan(0));
  const navs = () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath);
  return { navs, calls: r.inspection.rpcCalls };
}
const main = () => within(screen.getByRole("main"));
const button = () => screen.getByRole("button", { name: "Agent for all lessons" });

describe("the general Agent on the page", () => {
  test("the robot in the list opens it, and is marked while it is open", async () => {
    const { navs } = await page("");
    expect(button().getAttribute("aria-current")).toBe("false");
    fireEvent.click(button());
    expect(navs()).toEqual([ALL]);
    cleanup();
    await page(ALL);
    expect(button().getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: /^Overview/ }).getAttribute("aria-current")).toBe("false");
  });
  test("its window: the title, what it is for, and Back to the list", async () => {
    const { navs } = await page(ALL);
    expect(main().getByRole("heading", { name: "Agent · all lessons" })).toBeTruthy();
    expect(await main().findByText(/Ask where the chats and lessons stand/)).toBeTruthy();
    expect(main().queryByRole("button", { name: /See draft/ })).toBeNull();
    fireEvent.click(main().getByRole("button", { name: "Back" }));
    expect(navs()).toEqual([""]);
  });
  test("asks under its own id, and offers each draft it wrote, a client's and an instructor's", async () => {
    const { navs, calls } = await page(ALL);
    await main().findByText(/Ask where/);
    fireEvent.change(main().getByRole("textbox", { name: "Message to Agent" }), { target: { value: "Where do things stand?" } });
    fireEvent.click(main().getByRole("button", { name: "Send to Agent" }));
    const tom = await main().findByRole("button", { name: "See draft: Tom" }, { timeout: 5000 });
    expect(main().getByText("Two are waiting.")).toBeTruthy();
    expect(calls.find((c) => c.method === "dispatch_send")).toMatchObject({ input: { id: ALL, text: "Where do things stand?" } });
    fireEvent.click(tom);
    fireEvent.click(main().getByRole("button", { name: "See draft: Nino" }));
    expect(navs()).toEqual([TOM, NINO]);
  });
  test("coming back, the Agent's drafts still waiting are still there; an auto draft never is", async () => {
    await page(ALL, true);
    expect(await main().findByRole("button", { name: "See draft: Tom" })).toBeTruthy();
    expect(main().getByRole("button", { name: "See draft: Nino" })).toBeTruthy();
  });
  test("a board in front of it is kept for Back", () => {
    expect(parseRoute(`timeline/${ALL}`)).toMatchObject({ id: ALL, from: "timeline" });
    expect(parseRoute(ALL)).toMatchObject({ id: ALL, board: "list", from: null });
  });
});
