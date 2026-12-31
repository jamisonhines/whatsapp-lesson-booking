// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { BookingList } from "../ui/BookingList";
import { CommissionView } from "../ui/CommissionView";
import { forgetPhotos } from "../ui/usePhoto";
import type { InstructorBook } from "../src/instructors";
import { pb } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
});

const file = (client: string, slots: unknown[]) =>
  `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: false\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`;
// Ana's lesson went out to Nika (Nika owes 20% of $110 = $22); Bo came in from Sopo (you owe Sopo 20%).
const ana = pb("ana-2027-01", file("Ana", [{ id: "l1", date: "2027-01-10", start: "10:00", status: "done", sport: "ski", guests: ["g1"], handoff: { way: "out", instructor: "nika", percent: 20 } }]));
const bo = pb("bo-2027-01", file("Bo", [{ id: "l1", date: "2027-01-11", start: "10:00", status: "done", sport: "ski", guests: ["g1"], handoff: { way: "in", instructor: "sopo", percent: 20 } }]));
const book: InstructorBook = {
  default_percent: 20,
  instructors: [
    { id: "nika", name: "Nika", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null },
    { id: "sopo", name: "Sopo", percent: 25, sample: false, whatsapp: null, google: null, their_calendar: null },
    { id: "lasha", name: "Lasha", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null },
  ],
};

function show(props: Record<string, unknown> = {}) {
  const call = vi.fn(async (): Promise<unknown> => ({ photo: null }));
  const fns = { onSelect: vi.fn(), onOverview: vi.fn(), onInstructor: vi.fn(), report: vi.fn(), refetch: vi.fn(async () => {}) };
  render(<BookingList rows={[ana, bo]} today="2027-01-18" selected={null} rpc={{ call } as never} currency="USD" instructors={book} {...fns} {...props} />);
  return { call, ...fns };
}
const section = () => within(screen.getByRole("region", { name: "Instructors" }));

describe("the list's Instructors section", () => {
  test("one row per instructor, by name, with their cut and what is owed either way", () => {
    show();
    const rows = section().getAllByRole("button", { name: /^(Lasha|Nika|Sopo)/ });
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Lasha"),
      expect.stringContaining("Nika"),
      expect.stringContaining("Sopo"),
    ]);
    expect(rows[0].textContent).toContain("20% cut");
    expect(rows[0].textContent).not.toMatch(/owe/);
    expect(rows[1].textContent).toContain("owes you $22");
    expect(rows[1].textContent).toContain("1 lesson");
    expect(rows[2].textContent).toContain("25% cut");
    expect(rows[2].textContent).toMatch(/you owe \$\d/);
    expect(section().getByText("3")).toBeTruthy();
  });

  test("tapping an instructor opens their card", () => {
    const { onInstructor } = show();
    fireEvent.click(section().getByRole("button", { name: /^Nika/ }));
    expect(onInstructor).toHaveBeenCalledWith("nika");
  });

  test("the picked instructor is marked", () => {
    show({ selectedInstructor: "sopo" });
    expect(section().getByRole("button", { name: /^Sopo/ }).getAttribute("aria-current")).toBe("true");
    expect(section().getByRole("button", { name: /^Nika/ }).getAttribute("aria-current")).toBe("false");
  });

  test("+ Add an instructor: a name, then Add saves it and opens their card", async () => {
    const { call, refetch, onInstructor } = show();
    call.mockImplementation(async (...a: unknown[]) => (a[0] === "people_find" ? { whatsapp: "off", rows: [], note: null } : { id: "dato" }));
    fireEvent.click(section().getByRole("button", { name: "Add an instructor" }));
    const form = within(await screen.findByRole("form", { name: "Add an instructor" }));
    expect((form.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(form.getByRole("textbox", { name: "Instructor's name" }), { target: { value: " Dato " } });
    fireEvent.click(form.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("instructor_add", { name: "Dato" }));
    await waitFor(() => expect(onInstructor).toHaveBeenCalledWith("dato"));
    expect(refetch).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("form", { name: "Add an instructor" })).toBeNull());
  });

  const lia = { name: "Lia Berg", nameKind: "saved", phone: "+999111222", lastAt: null, bookings: [], instructor: null, onThis: false };
  const answering = (call: ReturnType<typeof show>["call"], whatsapp: "on" | "off") =>
    call.mockImplementation(async (...a: unknown[]) => (a[0] === "people_find" ? { whatsapp, rows: whatsapp === "on" ? [lia] : [], note: null } : { id: "lia", photo: null }));

  test("Add an instructor: a pick shows only Instructor and saves the number", async () => {
    const { call, refetch, onInstructor } = show();
    answering(call, "on");
    fireEvent.click(section().getByRole("button", { name: "Add an instructor" }));
    fireEvent.click(await section().findByRole("button", { name: /Lia Berg/ }));
    expect(section().queryByRole("button", { name: "Booking" })).toBeNull();
    expect(section().queryByRole("button", { name: "Add" })).toBeNull();
    // The open row is a form of its own, never inside another.
    expect(document.querySelector("form form")).toBeNull();
    fireEvent.click(section().getByRole("button", { name: "Instructor" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("instructor_add", { name: "Lia Berg", whatsapp: "+999111222" }));
    await waitFor(() => expect(onInstructor).toHaveBeenCalledWith("lia"));
    expect(refetch).toHaveBeenCalled();
    await waitFor(() => expect(section().queryByRole("searchbox", { name: "Search WhatsApp" })).toBeNull());
  });

  test("Add an instructor: a refused pick is reported and the row stays open", async () => {
    const { call, report, onInstructor } = show();
    call.mockImplementation(async (...a: unknown[]) => {
      if (a[0] === "people_find") return { whatsapp: "on", rows: [lia], note: null };
      throw new Error("Nika has that number.");
    });
    fireEvent.click(section().getByRole("button", { name: "Add an instructor" }));
    fireEvent.click(await section().findByRole("button", { name: /Lia Berg/ }));
    fireEvent.click(section().getByRole("button", { name: "Instructor" }));
    await waitFor(() => expect(report).toHaveBeenCalledWith(new Error("Nika has that number.")));
    expect(section().getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(onInstructor).not.toHaveBeenCalled();
  });

  test("Add an instructor by hand: a typed name fills the form, a typed number does not become a name", async () => {
    const { call } = show();
    answering(call, "on");
    const typeByHand = async (text: string) => {
      fireEvent.click(section().getByRole("button", { name: "Add an instructor" }));
      fireEvent.change(await section().findByRole("searchbox", { name: "Search WhatsApp" }), { target: { value: text } });
      // The fake answers every search with Lia, so take the foot button.
      fireEvent.click(await section().findByRole("button", { name: "Type a name instead" }));
    };
    await typeByHand("");
    fireEvent.keyDown(section().getByRole("textbox", { name: "Instructor's name" }), { key: "Escape" });
    expect(section().queryByRole("form", { name: "Add an instructor" })).toBeNull();
    call.mockImplementation(async (...a: unknown[]) => (a[0] === "people_find" ? { whatsapp: "on", rows: [], note: null } : { photo: null }));
    for (const [typed, filled] of [["Dato", "Dato"], ["+999 555 000", ""]]) {
      fireEvent.click(section().getByRole("button", { name: "Add an instructor" }));
      fireEvent.change(await section().findByRole("searchbox", { name: "Search WhatsApp" }), { target: { value: typed } });
      fireEvent.click(await section().findByRole("button", { name: `Add "${typed}" by hand` }));
      expect((section().getByRole("textbox", { name: "Instructor's name" }) as HTMLInputElement).value).toBe(filled);
      fireEvent.click(section().getByRole("button", { name: "Cancel" }));
    }
  });

  test("Add an instructor: Escape closes the picker and goes back to the button", async () => {
    const { call } = show();
    answering(call, "on");
    fireEvent.click(section().getByRole("button", { name: "Add an instructor" }));
    fireEvent.keyDown(await section().findByRole("searchbox", { name: "Search WhatsApp" }), { key: "Escape" });
    expect(document.activeElement).toBe(section().getByRole("button", { name: "Add an instructor" }));
  });

  test("no WhatsApp: Add an instructor shows today's form exactly", async () => {
    const { call } = show();
    answering(call, "off");
    fireEvent.click(section().getByRole("button", { name: "Add an instructor" }));
    const form = await screen.findByRole("form", { name: "Add an instructor" });
    const box = within(form).getByRole("textbox", { name: "Instructor's name" }) as HTMLInputElement;
    expect(box.value).toBe("");
    expect(box.getAttribute("placeholder")).toBe("Their name");
    expect(document.activeElement).toBe(box);
    expect(within(form).getAllByRole("button").map((b) => b.textContent)).toEqual(["Add", "Cancel"]);
    expect(section().queryByRole("searchbox")).toBeNull();
  });

  test("a search shows only the instructors whose name matches", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Search bookings" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search bookings" }), { target: { value: "sop" } });
    expect(section().getAllByRole("button", { name: /^(Lasha|Nika|Sopo)/ }).map((b) => b.textContent)).toEqual([expect.stringContaining("Sopo")]);
  });

  test("no instructors yet: the section still offers + Add an instructor", () => {
    show({ instructors: { default_percent: 20, instructors: [] } });
    expect(section().getByRole("button", { name: "Add an instructor" })).toBeTruthy();
  });
});

describe("the Commission tab picks out the instructor opened from the list", () => {
  test("their card is marked and scrolled into view", () => {
    const seen: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this);
    };
    const call = vi.fn();
    render(<CommissionView onInstructor={vi.fn()} rows={[ana, bo]} currency="USD" book={book} rpc={{ call } as never} report={vi.fn()} refetch={vi.fn()} onOpen={vi.fn()} focus="nika" />);
    const card = screen.getByRole("region", { name: "Nika" });
    expect(card.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("region", { name: "Sopo" }).getAttribute("aria-current")).toBeNull();
    expect(seen).toContain(card);
  });
});
