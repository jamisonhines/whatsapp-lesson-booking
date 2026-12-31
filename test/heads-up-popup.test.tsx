// @vitest-environment jsdom
// The pop-up after a lesson lands on a date and time with heads-up lines:
// Keep it, Undo, or Open the other booking.
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import type { Booking, Lesson } from "../src/booking";
import type { CalendarView } from "../src/calsync";
import type { HeadsUpLine } from "../src/headsup";
import { partHash } from "../src/lessons";
import { forgetPhotos } from "../ui/usePhoto";
import { openCard, setup } from "./booking-tabs-harness";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
  vi.unstubAllGlobals();
});

const SLOTS: Lesson[] = [{ id: "l1", date: "2027-01-12", start: "12:00", status: "booked", sport: "ski", guests: ["g1"] }];

const LINES: HeadsUpLine[] = [
  { kind: "same-time", text: "Lena, 10:00 (1 lesson, booked)", bookingId: "lena-2026-12" },
  { kind: "same-day", text: "Pavel, 15:00 (2 lessons, requested)", bookingId: "pavel-2026-12" },
  { kind: "blocked", text: "Weekend" },
];

/** Every dated lesson with a start has these lines; `at` limits them to one start. */
const lines =
  (list: HeadsUpLine[], at?: string) =>
  (b: Booking): Booking["headsUp"] =>
    Object.fromEntries(b.slots.filter((s) => s.date !== null && s.start !== null && (at === undefined || s.start === at)).map((s) => [s.id, list]));

const invited: CalendarView = {
  on: true,
  why: null,
  lastRun: null,
  error: null,
  confirmHours: 24,
  lessons: { "maya-torres-2027-01/l1": { state: "in", link: null, guests: [{ email: "maya@example.com", answer: "needsAction" }], invitedAt: null, confirmed: false } },
};

const WARNING = "They were already emailed the new time. Undo emails them again.";

const start = (body: HTMLElement, value: string) => fireEvent.change(within(body).getByRole("combobox", { name: "Start time" }), { target: { value } });

/** Moves the lesson on Tue 12 Jan to 10:00 and waits for the pop-up. */
async function move(opts: Parameters<typeof setup>[0] = {}) {
  const page = setup({ slots: SLOTS, headsUp: lines(LINES), ...opts });
  start(openCard("Tue 12 Jan"), "10:00");
  const dialog = await screen.findByRole("dialog", { name: "Heads-up: Tue 12 Jan, 10:00" });
  return { ...page, dialog };
}

const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("the heads-up pop-up", () => {
  test("changing the time onto a taken slot shows the pop-up with each line in order", async () => {
    const { dialog } = await move();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector("b")?.textContent)).toEqual(["Same time", "Same day", "Blocked"]);
    rows.forEach((r, i) => expect(r.textContent).toContain(LINES[i].text));
    expect(rows.map((r) => within(r).queryAllByRole("button", { name: "Open" }).length)).toEqual([1, 1, 0]);
    // Keep it takes focus in an effect after the pop-up is drawn, and the find can see the pop-up first.
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it" })));
    expect(dialog.closest(".lessons")).not.toBeNull();
  });

  test("the pop-up root carries bb's portal markers, so bb counts it as inside the plugin", async () => {
    vi.stubGlobal("__BB_PLUGIN_ID__", "lessons");
    const { dialog } = await move();
    const root = dialog.closest(".huroot")!;
    expect(root.parentElement).toBe(document.body);
    expect(root.getAttribute("data-bb-portaled-overlay")).toBe("");
    expect(root.getAttribute("data-bb-plugin-root")).toBe("");
    expect(root.getAttribute("data-bb-plugin")).toBe("lessons");
  });

  test("no lines, no pop-up", async () => {
    const { patches, refetch } = setup({ slots: SLOTS });
    start(openCard("Tue 12 Jan"), "10:00");
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(patches()).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Keep it closes it and sends nothing more", async () => {
    const { dialog, patches } = await move();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
    await gone();
    expect(patches()).toHaveLength(1);
  });

  test("Undo after a move puts the old date and time back", async () => {
    const { dialog, patches, last, first } = await move();
    const saved = { ...first, slots: patches()[0].patch.slots! };
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    await gone();
    expect(patches()).toHaveLength(2);
    expect(last().patch.slots).toEqual(first.slots);
    expect(last().baseHash).toBe(partHash(saved));
  });

  test("Undo after + Another lesson this day removes the added lesson", async () => {
    const { last, patches } = setup({ slots: SLOTS, headsUp: lines(LINES) });
    const body = openCard("Tue 12 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "+ Another lesson this day" }));
    const dialog = await screen.findByRole("dialog", { name: "Heads-up: Tue 12 Jan, 15:00" });
    expect(patches()[0].patch.slots).toHaveLength(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    await gone();
    expect(last().patch.slots?.map((s) => s.id)).toEqual(["l1"]);
  });

  test("a moved lesson with a Google invite says Undo emails them again; a new lesson does not", async () => {
    const moved = await move({ calendar: invited });
    expect(within(moved.dialog).getByText(WARNING)).toBeTruthy();
    cleanup();

    // Added next to the invited one: the new lesson has no invite of its own.
    setup({ slots: SLOTS, headsUp: lines(LINES), calendar: invited });
    fireEvent.click(within(openCard("Tue 12 Jan")).getByRole("button", { name: "+ Another lesson this day" }));
    expect((await screen.findByRole("dialog")).textContent).not.toContain(WARNING);
    cleanup();

    // Added empty, then given its date and time: it counts as moved, but no one was invited.
    setup({ slots: SLOTS, headsUp: lines(LINES, "10:00"), calendar: invited });
    fireEvent.click(screen.getByRole("button", { name: "+ Add a lesson" }));
    const body = await screen.findByRole("group", { name: "Lesson date not set" });
    const date = within(body).getByLabelText("Date");
    fireEvent.change(date, { target: { value: "2027-01-13" } });
    fireEvent.blur(date);
    start(await screen.findByRole("group", { name: "Lesson Wed 13 Jan" }), "10:00");
    expect((await screen.findByRole("dialog", { name: "Heads-up: Wed 13 Jan, 10:00" })).textContent).not.toContain(WARNING);
  });

  test("Open goes to that booking", async () => {
    const { dialog, onOpenBooking, patches } = await move();
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Open" })[0]);
    expect(onOpenBooking).toHaveBeenCalledWith("lena-2026-12");
    await gone();
    expect(patches()).toHaveLength(1);
  });

  test("Couldn't check your calendar shows in the pop-up under the bookings", async () => {
    const { dialog } = await move({ headsUp: lines([...LINES, { kind: "unchecked", text: "Couldn't check your calendar" }]) });
    const note = within(dialog).getByText("Couldn't check your calendar");
    expect(note.tagName).toBe("P");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(3);
    expect(within(dialog).getByRole("list").compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("while Undo runs, Keep it, Undo, Open and Escape do nothing", async () => {
    const { dialog, patches, call, report, onOpenBooking } = await move();
    const answer = call.getMockImplementation()!;
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    call.mockImplementation(async (method, input) => {
      if (method === "booking_patch") await held;
      return answer(method, input);
    });
    const button = (name: string) => within(dialog).getAllByRole<HTMLButtonElement>("button", { name });
    fireEvent.click(button("Undo")[0]);
    const all = [...button("Keep it"), ...button("Undo"), ...button("Open")];
    await waitFor(() => expect(all.map((b) => b.disabled)).toEqual([true, true, true, true]));
    all.forEach((b) => fireEvent.click(b));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(onOpenBooking).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    finish();
    await gone();
    expect(patches()).toHaveLength(2);
  });

  test("Escape is Keep it", async () => {
    const { patches } = await move();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await gone();
    expect(patches()).toHaveLength(1);
  });
});
