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
    { id: "nika", name: "Nika", percent: null, sample: false },
    { id: "sopo", name: "Sopo", percent: 25, sample: false },
    { id: "lasha", name: "Lasha", percent: null, sample: false },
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
    call.mockImplementation(async () => ({ id: "dato" }));
    fireEvent.click(section().getByRole("button", { name: "Add an instructor" }));
    const form = within(screen.getByRole("form", { name: "Add an instructor" }));
    expect((form.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(form.getByRole("textbox", { name: "Instructor's name" }), { target: { value: " Dato " } });
    fireEvent.click(form.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("instructor_add", { name: "Dato" }));
    await waitFor(() => expect(onInstructor).toHaveBeenCalledWith("dato"));
    expect(refetch).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("form", { name: "Add an instructor" })).toBeNull());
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
    render(<CommissionView rows={[ana, bo]} currency="USD" book={book} rpc={{ call } as never} report={vi.fn()} refetch={vi.fn()} onOpen={vi.fn()} focus="nika" />);
    const card = screen.getByRole("region", { name: "Nika" });
    expect(card.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("region", { name: "Sopo" }).getAttribute("aria-current")).toBeNull();
    expect(seen).toContain(card);
  });
});
