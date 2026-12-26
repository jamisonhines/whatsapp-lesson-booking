// @vitest-environment jsdom
// One booking's top: the one-line header, the steps (a line on a wide page, a
// pill of dots on a phone), the Chat, Lessons, People and Notes tabs, and the
// Chat panel that stays mounted while another tab is open.
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { View } from "../src/route";
import { BookingDetail } from "../ui/BookingDetail";
import { forgetPhotos } from "../ui/usePhoto";
import appModule from "../app";
import { pb, TEST_RULES } from "./helpers/rules";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => {};
afterEach(() => {
  cleanup();
  forgetPhotos();
});

const GUESTS = [
  { id: "g1", name: "Tom Brandt", whatsapp: "+15550100101", level: null },
  { id: "g2", name: "Ana", whatsapp: null, level: null },
  { id: "g3", name: "Ben", whatsapp: null, level: null },
  { id: "g4", name: "Cleo", whatsapp: null, level: null },
];
const ALL = ["g1", "g2", "g3", "g4"];
/** A confirmed booking: 4 people, two lessons (Thu 14 and Fri 15 Jan), $200 each. */
const tomFile = (extra = "") =>
  `---\nformat: 2\nclient: "Tom Brandt"\nwhatsapp: "+15550100101"\nsport: "ski"\nguests: ${JSON.stringify(GUESTS)}\nslots: ${JSON.stringify([
    { id: "l1", date: "2027-01-14", start: "10:00", status: "booked", sport: "ski", guests: ALL },
    { id: "l2", date: "2027-01-15", start: "10:00", status: "booked", sport: "ski", guests: ALL },
  ])}\n${extra}---\n\n## Notes\n`;
const tom = (extra = "") => pb("tom-brandt-2027-01", tomFile(extra));
/** Nothing yet: no lessons, nobody but the client, no number, no draft. */
const bare = () =>
  pb("nobody-2027-01", `---\nformat: 2\nclient: "Nobody"\nwhatsapp: null\nsport: null\nguests: [{"id":"g1","name":"Nobody","whatsapp":null,"level":null}]\nslots: []\n---\n`);

const PIC = "data:image/jpeg;base64,/9j/TOM";
function rpc() {
  return vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
    if (method === "chat_read") return { state: "ok", note: null, mac: "MacBook Air", readAt: "", name: null, total: 0, messages: [] };
    if (method === "photo_get") return { photo: (input as { phone: string }).phone === "+15550100101" ? PIC : null };
    if (method === "booking_patch") return null;
    return null;
  });
}

/** BookingDetail with the route held in state, as the page does: a tab tap changes the view. */
function Routed({ row, call, go, start = "chat" as View }: { row: ReturnType<typeof tom>; call: ReturnType<typeof rpc>; go: (v: View) => void; start?: View }) {
  const [view, setView] = useState<View>(start);
  return (
    <BookingDetail rules={TEST_RULES}
      row={row as never}
      rpc={{ call } as never}
      report={vi.fn()}
      refetch={vi.fn()}
      view={view}
      go={(v) => {
        go(v);
        setView(v);
      }}
      onBack={() => undefined}
    />
  );
}
function show(row = tom(), start: View = "chat") {
  const call = rpc();
  const go = vi.fn();
  render(<Routed row={row} call={call} go={go} start={start} />);
  return { call, go };
}
const head = () => document.querySelector(".bline") as HTMLElement;
const pill = () => document.querySelector("details.stp") as HTMLDetailsElement;

describe("the one-line header", () => {
  test("name, SKI tag, 4 people, 2 lessons, $400 and the Agent button, all on one line", async () => {
    const { go } = show();
    const h = within(head());
    expect(h.getByText("Tom Brandt").className).toContain("nm");
    expect(h.getByText("SKI")).toBeTruthy();
    expect(h.getByText("4")).toBeTruthy();
    expect(h.getByText("2")).toBeTruthy();
    expect(h.getAllByText("$400").length).toBeGreaterThan(0);
    await waitFor(() => expect(head().querySelector(".av img")?.getAttribute("src")).toBe(PIC));
    fireEvent.click(h.getByRole("button", { name: "Agent" }));
    expect(go).toHaveBeenLastCalledWith("dispatch");
  });

  test("Back is an arrow with no words", () => {
    show();
    const back = within(head()).getByRole("button", { name: "Back" });
    expect(back.textContent).toBe("");
    expect(back.querySelector("svg")).toBeTruthy();
  });

  test("a sample shows its tag; a file with a problem shows the amber dot", () => {
    show(tom("sample: true\n"));
    expect(within(head()).getByText("Sample")).toBeTruthy();
    expect(within(head()).queryByRole("img", { name: "Needs a look" })).toBeNull();
    cleanup();
    show(pb("tom-brandt-2027-01", tomFile().replace('whatsapp: "+15550100101"', 'whatsapp: "0555 12 34"')));
    expect(within(head()).getByRole("img", { name: "Needs a look" })).toBeTruthy();
  });

  test("a booking with nothing yet says no null, undefined or NaN anywhere", () => {
    show(bare());
    const text = document.body.textContent ?? "";
    for (const bad of ["null", "undefined", "NaN"]) expect(text).not.toContain(bad);
    expect(within(head()).getByText("Nobody")).toBeTruthy();
  });
});

describe("the steps", () => {
  test("a confirmed 2-lesson booking: 6 steps, the first lesson is now, the ones before it done", () => {
    show();
    const items = Array.from(document.querySelectorAll(".sline .steps li"));
    expect(items.map((li) => li.querySelector("b")?.textContent)).toEqual(["New", "Offered", "Confirmed", "Thu 14", "Fri 15", "Paid"]);
    expect(items.map((li) => li.className.split(" ").filter((c) => c === "d" || c === "now").join(""))).toEqual(["d", "d", "d", "now", "", ""]);
    expect(items[5].querySelector("small")?.textContent).toBe("$400 due");
  });

  test("on a phone the steps are a pill of dots with the total; opening it drops the steps as a list", () => {
    show();
    const summary = within(pill()).getByLabelText("Booking steps");
    expect(summary.tagName).toBe("SUMMARY");
    const dots = Array.from(summary.querySelectorAll(".md"));
    expect(dots.length).toBe(6);
    expect(dots.map((d) => d.className)).toEqual(["md d", "md d", "md d", "md n", "md", "md"]);
    expect(summary.querySelector(".pm")?.textContent).toBe("$400");
    const list = pill().querySelector(".stpp") as HTMLElement;
    expect(list.querySelectorAll(".vst").length).toBe(6);
    expect(list.querySelector(".top")?.textContent).toContain("3 of 6 done");
    expect(list.querySelector(".top")?.textContent).toContain("4 people");
  });

  test("a commission step is a square, both in the line and in the pill", async () => {
    const { Steps, StepsPill } = await import("../ui/Steps");
    const items = [
      { key: "new", label: "New", sub: "", state: "done" as const, kind: "step" as const },
      { key: "paid", label: "Paid", sub: "paid", state: "done" as const, kind: "paid" as const },
      { key: "cm", label: "Commission", sub: "+$40", state: "now" as const, kind: "commission" as const, tone: "owed" as const },
    ];
    render(
      <>
        <Steps items={items} />
        <StepsPill items={items} total="$400" />
      </>,
    );
    const li = document.querySelectorAll(".steps li")[2];
    expect(li.className).toContain("cm");
    expect(li.querySelector("small")?.className).toBe("owed");
    expect(document.querySelectorAll(".stp .md")[2].className).toBe("md n c");
    // an empty sub says nothing, not an empty line
    expect(document.querySelectorAll(".steps li")[0].querySelector("small")).toBeNull();
  });
});

describe("the booking tabs", () => {
  test("Chat is selected on <id>; the labels carry the counts", () => {
    show();
    const tabs = within(screen.getByRole("tablist", { name: "Booking" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Chat", "Lessons 2", "People 4", "Notes"]);
    expect(screen.getByRole("tab", { name: "Chat" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Lessons 2" }).getAttribute("aria-selected")).toBe("false");
    expect(screen.getAllByRole("tabpanel", { hidden: true }).length).toBe(4);
    expect(screen.getAllByRole("tabpanel").length).toBe(1);
  });

  test("a booking with nothing yet has bare tab names", () => {
    show(bare());
    const tabs = within(screen.getByRole("tablist", { name: "Booking" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Chat", "Lessons", "People 1", "Notes"]);
  });

  test("the Lessons, People and Notes tabs show the booking's page; Chat goes back", () => {
    const { go } = show();
    fireEvent.click(screen.getByRole("tab", { name: "Lessons 2" }));
    expect(go).toHaveBeenLastCalledWith("lessons");
    expect(screen.getByRole("tab", { name: "Lessons 2" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("region", { name: "Lessons" })).toBeTruthy();
    // its own top bar is gone: the booking header is the one top bar
    expect(screen.queryByText("Contact info")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "People 4" }));
    expect(go).toHaveBeenLastCalledWith("people");
    fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
    expect(go).toHaveBeenLastCalledWith("notes");
    expect(screen.getByRole("region", { name: "Notes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    expect(go).toHaveBeenLastCalledWith("chat");
    expect(screen.queryByRole("region", { name: "Notes" })).toBeNull();
  });

  test("the Chat panel stays mounted: typed text survives a trip to Lessons, and nothing is sent", () => {
    const { call } = show();
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "See you Thursday at 10" } });
    fireEvent.click(screen.getByRole("tab", { name: "Lessons 2" }));
    expect(box.isConnected).toBe(true);
    expect(box.closest("[role=tabpanel]")?.hasAttribute("hidden")).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    const again = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(again).toBe(box);
    expect(again.value).toBe("See you Thursday at 10");
    expect(call).not.toHaveBeenCalledWith("send_start", expect.anything());
  });
});

describe("your move", () => {
  test("shows the next move above the chat when there is one", () => {
    show(tom('draft: "Hi Tom!"\n'));
    const mv = document.querySelector(".mv") as HTMLElement;
    expect(mv.textContent).toBe("Your move: send the draft");
    expect(mv.closest("[role=tabpanel]")).toBe(screen.getByRole("tabpanel"));
  });

  test("none on a booked booking with no draft", () => {
    show();
    expect(document.querySelector(".mv")).toBeNull();
  });
});

describe("on the page", () => {
  async function page(subPath: string) {
    const app = await loadPluginApp(appModule);
    const panel = app.navPanels.find((p) => p.id === "lessons")!;
    const r = renderSlot(panel as never, { subPath } as never, {
      rpc: {
        bookings_list: () => ({ rules: TEST_RULES, blocked: null, rows: [tom("sample: true\n")], today: "2027-01-10", drafting: {}, daysOff: [] }),
        chat_read: () => ({ state: "sample", note: "x", mac: null, readAt: null, name: null, messages: [], total: 0 }),
      } as never,
    });
    await waitFor(() => expect(document.querySelector(".bline")).toBeTruthy());
    return () => r.navigateCalls.filter((c) => c.method === "toPluginPanel").map((c) => (c as { options?: { subPath?: string } }).options?.subPath);
  }

  test("Lessons routes to <id>/lessons and Agent to <id>/dispatch, keeping the board it was opened from", async () => {
    let navs = await page("tom-brandt-2027-01");
    fireEvent.click(screen.getByRole("tab", { name: "Lessons 2" }));
    fireEvent.click(within(head()).getByRole("button", { name: "Agent" }));
    expect(navs()).toEqual(["tom-brandt-2027-01/lessons", "tom-brandt-2027-01/dispatch"]);
    cleanup();
    navs = await page("timeline/2027-01-14/tom-brandt-2027-01");
    fireEvent.click(screen.getByRole("tab", { name: "People 4" }));
    expect(navs()).toEqual(["timeline/2027-01-14/tom-brandt-2027-01/people"]);
  });

  test('"<id>/lessons" selects the Lessons tab', async () => {
    await page("tom-brandt-2027-01/lessons");
    expect(screen.getByRole("tab", { name: "Lessons 2" }).getAttribute("aria-selected")).toBe("true");
  });
});
