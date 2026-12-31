// @vitest-environment jsdom
// The navigation (the name line, steps, tabs, "Your move", the chat tabs; the Overview's header,
// Notices fold and tabs; the list's search strip) folds away on a scroll down and comes back on a
// scroll up. jsdom has no layout: each scroll box gets its sizes by hand, and the clock is Date.now().
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule, { LessonsPage } from "../app";
import { TEST_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => {};

const tom = pb(
  "tom-brandt-2027-01",
  `---\nformat: 2\nclient: "Tom Brandt"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Tom Brandt","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-01-22","start":"10:00","status":"booked","sport":"ski","guests":["g1"]}]\nsample: true\n---\n\n## Notes\n`,
);

// No lessons yet: her chat has a "Your move" line.
const ann = pb("ann-park-2027-01", `---\nformat: 2\nclient: "Ann Park"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Ann Park","whatsapp":null,"level":null}]\nslots: []\nsample: true\n---\n\n## Notes\n`);

beforeEach(() => {
  // Only the clock is fake: the page's own waits still run.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-18T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function page(subPath: string) {
  const app = await loadPluginApp(appModule);
  const panel = app.navPanels.find((p) => p.id === "lessons")!;
  const r = renderSlot(panel as never, { subPath } as never, {
    rpc: {
      bookings_list: () => ({ rows: [tom, ann], today: "2027-01-18", drafting: {}, daysOff: [], rules: TEST_RULES, blocked: null }),
      chat_read: () => ({ state: "sample", note: "x", mac: null, readAt: null, name: null, messages: [], total: 0 }),
    } as never,
  });
  await waitFor(() => expect(screen.queryAllByText("Tom Brandt")[0]).toBeTruthy());
  return { go: (sub: string) => r.rerender(<LessonsPage subPath={sub} />) };
}

/** A box that scrolls: taller content than the box, overflow-y auto. */
function scroller(el: Element, { content = 1400, box = 400, top = 0 } = {}) {
  const h = el as HTMLElement;
  h.style.overflowY = "auto";
  Object.defineProperty(h, "scrollHeight", { configurable: true, value: content });
  Object.defineProperty(h, "clientHeight", { configurable: true, value: box });
  Object.defineProperty(h, "scrollTop", { configurable: true, writable: true, value: top });
  return h;
}

const main = () => document.querySelector<HTMLElement>(".lessons .main")!;
const side = () => document.querySelector<HTMLElement>(".lessons .side")!;
const nav = (el: HTMLElement) => el.getAttribute("data-nav");
const chatBox = () => scroller(screen.getByLabelText("WhatsApp chat"));
const wheel = (el: Element, deltaY: number, deltaX = 0) => fireEvent.wheel(el, { deltaY, deltaX });

describe("the navigation folds away while scrolling down", () => {
  test("a wheel down over a booking's chat hides the name line and tabs; a wheel up shows them", async () => {
    await page("ann-park-2027-01");
    expect(main().querySelector(".bline")!.classList.contains("navi")).toBe(true);
    expect(main().querySelector(".sline")!.classList.contains("navi")).toBe(true);
    expect(main().querySelector('[role=tablist][aria-label="Booking"]')!.classList.contains("navi")).toBe(true);
    expect(main().querySelector(".mv")!.classList.contains("navi")).toBe(true);
    const box = chatBox();
    expect(nav(main())).toBe("shown");
    wheel(box, 30);
    expect(nav(main())).toBe("hidden");
    later(300);
    wheel(box, -30);
    expect(nav(main())).toBe("shown");
  });

  test("the chat box, Send and the chat itself are never part of the navigation", async () => {
    await page("tom-brandt-2027-01");
    for (const el of [screen.getByLabelText("Message"), screen.getByLabelText("Send"), screen.getByLabelText("WhatsApp chat")]) expect(el.closest(".navi")).toBeNull();
  });

  test("opening a chat leaves the navigation shown", async () => {
    await page("tom-brandt-2027-01");
    // The open jumps to the newest message: a scroll with no hand on the wheel.
    const box = chatBox();
    box.scrollTop = 1000;
    fireEvent.scroll(box);
    expect(nav(main())).toBe("shown");
  });

  test("going to another booking or tab shows it again", async () => {
    const { go } = await page("tom-brandt-2027-01");
    wheel(chatBox(), 40);
    expect(nav(main())).toBe("hidden");
    act(() => go("tom-brandt-2027-01/notes"));
    expect(nav(main())).toBe("shown");
    act(() => go("tom-brandt-2027-01"));
    wheel(chatBox(), 40);
    expect(nav(main())).toBe("hidden");
    act(() => go("ann-park-2027-01"));
    expect(nav(main())).toBe("shown");
    // The Overview is a new .main: its listeners are on it, not on the booking's.
    act(() => go("overview"));
    await waitFor(() => expect(main().querySelector(".ohd")).toBeTruthy());
    expect(nav(main())).toBe("shown");
    const timeline = scroller(main().querySelector('[role=tabpanel] .overflow-y-auto')!);
    wheel(timeline, 40);
    expect(nav(main())).toBe("hidden");
  });

  test("focus in the chat box keeps it shown", async () => {
    await page("tom-brandt-2027-01");
    const box = chatBox();
    screen.getByLabelText("Message").focus();
    wheel(box, 100);
    expect(nav(main())).toBe("shown");
  });

  test("an open menu keeps it shown", async () => {
    await page("tom-brandt-2027-01");
    const box = chatBox();
    fireEvent.click(screen.getByRole("button", { name: /^More:/ }));
    expect(screen.getByRole("menu")).toBeTruthy();
    wheel(box, 100);
    expect(nav(main())).toBe("shown");
  });

  test("Tab into the hidden name line shows it", async () => {
    await page("tom-brandt-2027-01");
    wheel(chatBox(), 40);
    expect(nav(main())).toBe("hidden");
    // Right after the hide: focus is not a scroll, it always shows.
    fireEvent.focusIn(screen.getByRole("button", { name: "Agent" }));
    expect(nav(main())).toBe("shown");
  });

  test("Escape brings it back", async () => {
    await page("tom-brandt-2027-01");
    wheel(chatBox(), 40);
    expect(nav(main())).toBe("hidden");
    fireEvent.keyDown(screen.getByLabelText("WhatsApp chat"), { key: "Escape" });
    expect(nav(main())).toBe("shown");
  });

  test("a sideways wheel and a box with nothing to scroll never hide it", async () => {
    await page("tom-brandt-2027-01");
    const box = chatBox();
    wheel(box, 10, 200);
    wheel(box, 10, 200);
    wheel(box, 10, 200);
    expect(nav(main())).toBe("shown");
    scroller(box, { content: 400, box: 400 });
    wheel(box, 100);
    expect(nav(main())).toBe("shown");
  });

  test("a box whose overflow is smaller than the navigation never hides", async () => {
    await page("tom-brandt-2027-01");
    // The name line, steps, tabs and "Your move" are 50 px each: hiding them would clamp a box with 150 px to spare to its top.
    for (const el of Array.from(main().querySelectorAll<HTMLElement>(".navi"))) Object.defineProperty(el, "offsetHeight", { configurable: true, value: 50 });
    const box = chatBox();
    scroller(box, { content: 550, box: 400 });
    wheel(box, 100);
    expect(nav(main())).toBe("shown");
    scroller(box, { content: 1400, box: 400 });
    wheel(box, 100);
    expect(nav(main())).toBe("hidden");
  });

  test("the box back at its top shows it", async () => {
    await page("tom-brandt-2027-01");
    const box = chatBox();
    box.scrollTop = 200;
    wheel(box, 40);
    expect(nav(main())).toBe("hidden");
    later(300);
    box.scrollTop = 0;
    fireEvent.scroll(box);
    expect(nav(main())).toBe("shown");
  });

  test("the list's search strip hides on the list's own scroll", async () => {
    await page("tom-brandt-2027-01");
    expect(side().querySelector(".sift")!.classList.contains("navi")).toBe(true);
    const list = scroller(side().querySelector(".people")!);
    expect(nav(side())).toBe("shown");
    wheel(list, 40);
    expect(nav(side())).toBe("hidden");
    expect(nav(main())).toBe("shown");
  });

  test("the list's search open keeps the strip shown", async () => {
    await page("tom-brandt-2027-01");
    fireEvent.click(screen.getAllByRole("button", { name: "Search bookings" })[0]);
    expect(side().querySelector(".sift")!.hasAttribute("data-keepnav")).toBe(true);
    (document.activeElement as HTMLElement | null)?.blur();
    wheel(scroller(side().querySelector(".people")!), 40);
    expect(nav(side())).toBe("shown");
  });

  test("an open Money card does not keep the navigation shown", async () => {
    await page("tom-brandt-2027-01/info/money");
    expect(main().querySelector("details[open]")).toBeTruthy();
    (document.activeElement as HTMLElement | null)?.blur();
    wheel(scroller(main().querySelector(".tabp")!), 40);
    expect(nav(main())).toBe("hidden");
  });

  test("the list's open search does not hold the booking's navigation", async () => {
    await page("tom-brandt-2027-01");
    fireEvent.click(screen.getAllByRole("button", { name: "Search bookings" })[0]);
    expect(side().querySelector(".sift")!.hasAttribute("data-keepnav")).toBe(true);
    (document.activeElement as HTMLElement | null)?.blur();
    wheel(chatBox(), 40);
    expect(nav(main())).toBe("hidden");
  });

  test("the phone's open steps list keeps it shown; a pop-up anywhere does too", async () => {
    await page("tom-brandt-2027-01");
    const box = chatBox();
    const pill = main().querySelector<HTMLDetailsElement>("details.stp")!;
    pill.open = true;
    wheel(box, 100);
    expect(nav(main())).toBe("shown");
    pill.open = false;
    // A sheet drawn outside the page (portalled to the body) still holds it.
    const sheet = document.body.appendChild(document.createElement("div"));
    sheet.setAttribute("role", "dialog");
    // jsdom has no layout: a drawn dialog is one with a client rect.
    sheet.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
    wheel(box, 100);
    expect(nav(main())).toBe("shown");
    sheet.remove();
    wheel(box, 100);
    expect(nav(main())).toBe("hidden");
  });

  test("a dialog that is mounted but closed (no rects) does not hold the navigation", async () => {
    await page("tom-brandt-2027-01");
    const box = chatBox();
    const closed = document.body.appendChild(document.createElement("div"));
    closed.setAttribute("role", "dialog");
    wheel(box, 100);
    expect(nav(main())).toBe("hidden");
    closed.remove();
  });

  // What a host can leave mounted on <body>: attributes, the rect it reports (none: jsdom's own), an inert wrapper.
  test.each<{ name: string; attrs: Record<string, string>; rect?: () => DOMRect; inertParent?: boolean; want: "hidden" | "shown" }>([
    { name: "bb's closed sidebar (inert, closed, drawn off screen)", attrs: { "aria-modal": "true", inert: "", "data-state": "closed" }, rect: () => new DOMRect(-300, 0, 280, 800), want: "hidden" },
    { name: "a modal dialog inside an inert parent", attrs: { "aria-modal": "true" }, inertParent: true, want: "hidden" },
    { name: "a modal dialog marked closed", attrs: { "aria-modal": "true", "data-state": "closed" }, want: "hidden" },
    { name: "a dialog drawn wholly outside the window", attrs: {}, rect: () => new DOMRect(window.innerWidth + 10, 0, 300, 800), want: "hidden" },
    { name: "an open modal dialog on screen", attrs: { "aria-modal": "true", "data-state": "open" }, rect: () => new DOMRect(0, 0, 300, 300), want: "shown" },
  ])("$name: the navigation is $want after a wheel down", async ({ attrs, rect, inertParent, want }) => {
    await page("tom-brandt-2027-01");
    const box = chatBox();
    const root = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => root.remove());
    const dialog = inertParent ? root.appendChild(document.createElement("div")) : root;
    if (inertParent) root.setAttribute("inert", "");
    dialog.setAttribute("role", "dialog");
    for (const [key, value] of Object.entries(attrs)) dialog.setAttribute(key, value);
    if (rect) dialog.getClientRects = () => [rect()] as unknown as DOMRectList;
    wheel(box, 100);
    expect(nav(main())).toBe(want);
  });

  test("a finger moving more sideways than up hides nothing", async () => {
    await page("tom-brandt-2027-01");
    const box = chatBox();
    fireEvent.touchStart(box, { touches: [{ clientX: 200, clientY: 300 }] });
    fireEvent.touchMove(box, { touches: [{ clientX: 140, clientY: 270 }] });
    expect(nav(main())).toBe("shown");
    // The same finger going straight up from there does.
    fireEvent.touchMove(box, { touches: [{ clientX: 140, clientY: 230 }] });
    expect(nav(main())).toBe("hidden");
  });

  test("the Overview: header and tabs are navi, the Notices fold open keeps them shown", async () => {
    await page("overview");
    await waitFor(() => expect(main().querySelector(".ohd")).toBeTruthy());
    expect(main().querySelector(".ohd")!.classList.contains("navi")).toBe(true);
    expect(main().querySelector('[role=tablist][aria-label="View"]')!.classList.contains("navi")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Notices/ }));
    const fold = main().querySelector("#lessons-notices")!;
    expect(fold.classList.contains("navi")).toBe(true);
    expect(fold.hasAttribute("data-keepnav")).toBe(true);
    (document.activeElement as HTMLElement | null)?.blur();
    const timeline = scroller(main().querySelector('[role=tabpanel] .overflow-y-auto')!);
    wheel(timeline, 100);
    expect(nav(main())).toBe("shown");
    fireEvent.click(screen.getByRole("button", { name: /^Notices/ }));
    (document.activeElement as HTMLElement | null)?.blur();
    later(300);
    wheel(timeline, 100);
    expect(nav(main())).toBe("hidden");
  });
});
