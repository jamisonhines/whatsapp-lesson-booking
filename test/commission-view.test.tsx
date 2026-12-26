// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import type { InstructorBook } from "../src/instructors";
import { CommissionView } from "../ui/CommissionView";
import { pb } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => cleanup());

const booking = (id: string, client: string, slots: unknown[], sample = false) =>
  pb(id, `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\n---\n\n## Notes\n`);
const L = (id: string, date: string, price: number, handoff?: object, status = "booked") => ({ id, date, start: "10:00", status, sport: "ski", guests: ["g1"], base: price, ...(handoff ? { handoff } : {}) });
const to = (instructor: string, extra: object = {}) => ({ way: "out", instructor, percent: 20, ...extra });
const from = (instructor: string) => ({ way: "in", instructor, percent: 20 });

const tom = booking("tom-brandt-2027-01", "Tom Brandt", [L("l1", "2027-01-14", 200), L("l2", "2027-01-15", 200, to("giorgi"))], true);
const sara = booking("sara-kim-2027-01", "Sara Kim", [L("l1", "2027-01-20", 140, from("nika")), L("l2", "2027-01-21", 140, from("nika"))]);
const book: InstructorBook = {
  default_percent: 20,
  instructors: [
    { id: "giorgi", name: "Giorgi", percent: null, sample: true },
    { id: "nika", name: "Nika", percent: 20, sample: false },
  ],
};

function show(rows = [tom, sara], b: InstructorBook = book, call = vi.fn(async (..._: unknown[]): Promise<unknown> => ({}))) {
  const report = vi.fn();
  const refetch = vi.fn();
  const onOpen = vi.fn();
  const r = render(<CommissionView rows={rows} currency="USD" book={b} rpc={{ call } as never} report={report} refetch={refetch} onOpen={onOpen} />);
  return { ...r, call, report, refetch, onOpen };
}
const card = (name: string) => screen.getByRole("region", { name });
const text = (el: Element) => el.textContent;

describe("summary and cards", () => {
  test("another currency: summaries, cards and buttons read in it", () => {
    const { container } = render(<CommissionView rows={[tom, sara]} currency="GEL" book={book} rpc={{ call: vi.fn() } as never} report={vi.fn()} refetch={vi.fn()} onOpen={vi.fn()} />);
    expect(container.querySelector(".csum .big.owed")!.textContent).toBe("40 GEL");
    expect(screen.getByRole("button", { name: "Mark 40 GEL received" })).toBeTruthy();
    expect(card("Giorgi").textContent).toContain("Your 20%40 GEL");
    expect(container.textContent).not.toContain("$");
  });

  test("two summary boxes", () => {
    const { container } = show();
    expect(Array.from(container.querySelectorAll(".csum .card")).map(text)).toEqual(["Owed to you$40Giorgi, 1 lesson", "You owe$56Nika, 2 lessons"]);
    expect(container.querySelector(".csum .big.owed")!.textContent).toBe("$40");
    expect(container.querySelector(".csum .big.owe")!.textContent).toBe("$56");
  });

  test("several people owing you share one box; nothing owed leaves the other box out", () => {
    const lou = booking("lou-2027-01", "Lou", [L("l1", "2027-01-22", 100, to("nika")), L("l2", "2027-01-23", 100, to("nika"))]);
    const { container } = show([tom, lou]);
    expect(Array.from(container.querySelectorAll(".csum .card")).map(text)).toEqual(["Owed to you$80Giorgi, Nika, 3 lessons"]);
  });

  test("a card per instructor: name, Sample, balance, what was sent, the total, the button", () => {
    show();
    const g = within(card("Giorgi"));
    expect(g.getByText("Sample")).toBeTruthy();
    expect(g.getByText("owes you $40").className).toBe("bal owed");
    expect(g.getByText("You sent")).toBeTruthy();
    expect(g.queryByText("Sent you")).toBeNull();
    expect(g.getByRole("button", { name: /Tom Brandt · Fri 15 Jan/ }).textContent).toBe("Tom Brandt · Fri 15 Jan$200");
    expect(card("Giorgi").textContent).toContain("Your 20%$40");
    expect(g.getByRole("button", { name: "Mark $40 received" })).toBeTruthy();
    const n = within(card("Nika"));
    expect(n.queryByText("Sample")).toBeNull();
    expect(n.getByText("you owe $56").className).toBe("bal owe");
    expect(n.getByText("Sent you")).toBeTruthy();
    expect(card("Nika").textContent).toContain("Nika's 20%$56");
    expect(n.getByRole("button", { name: "Mark $56 paid" })).toBeTruthy();
  });

  test("a row opens that booking", () => {
    const { onOpen } = show();
    fireEvent.click(screen.getByRole("button", { name: /Tom Brandt/ }));
    expect(onOpen).toHaveBeenCalledWith("tom-brandt-2027-01");
  });

  test("Mark received settles exactly the unsettled lessons shown", async () => {
    const more = booking("ann-2027-01", "Ann", [L("l1", "2027-01-02", 100, to("giorgi", { settled: "2027-01-03" }))]);
    const { call, refetch } = show([tom, sara, more]);
    fireEvent.click(screen.getByRole("button", { name: "Mark $40 received" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(call.mock.calls).toEqual([["commission_settle", { instructor: "giorgi", items: [{ id: "tom-brandt-2027-01", lesson: "l2" }] }]]);
  });

  test("both ways open: one Mark settled for all of them", async () => {
    const lou = booking("lou-2027-01", "Lou", [L("l1", "2027-01-22", 100, to("nika"))]);
    const { call } = show([sara, lou]);
    expect(within(card("Nika")).getByText("you owe $36")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark settled" }));
    await waitFor(() => expect(call).toHaveBeenCalled());
    expect(call.mock.calls[0][1]).toEqual({
      instructor: "nika",
      items: [
        { id: "lou-2027-01", lesson: "l1" },
        { id: "sara-kim-2027-01", lesson: "l1" },
        { id: "sara-kim-2027-01", lesson: "l2" },
      ],
    });
  });

  test("a refused settle is reported", async () => {
    const boom = new Error("no");
    const { report } = show([tom], book, vi.fn(async () => Promise.reject(boom)));
    fireEvent.click(screen.getByRole("button", { name: "Mark $40 received" }));
    await waitFor(() => expect(report).toHaveBeenCalledWith(boom));
  });

  test("a lesson the server skips is said on its card, and stays said after the list is read again", async () => {
    const lou = booking("lou-2027-01", "Lou", [L("l1", "2027-01-22", 100, to("nika"))]);
    const answers = [{ settled: 0, skipped: 1 }, { settled: 1, skipped: 2 }, { settled: 3, skipped: 0 }];
    const call = vi.fn(async (..._: unknown[]): Promise<unknown> => answers.shift());
    const { refetch, report, rerender } = show([tom, sara, lou], book, call);
    const tap = async (name: string, times: number) => {
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(refetch).toHaveBeenCalledTimes(times));
    };
    await tap("Mark $40 received", 1);
    expect(within(card("Giorgi")).getByRole("alert").textContent).toBe("1 lesson couldn't be marked. Open its booking to see why.");
    expect(within(card("Nika")).queryByRole("alert")).toBeNull();
    // The read that follows brings new rows; the words stay.
    rerender(<CommissionView rows={[tom, sara, lou]} currency="USD" book={book} rpc={{ call } as never} report={report} refetch={refetch} onOpen={vi.fn()} />);
    expect(within(card("Giorgi")).getByRole("alert")).toBeTruthy();
    await tap("Mark settled", 2);
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["2 lessons couldn't be marked. Open their bookings to see why."]);
    // A settle with nothing skipped clears it.
    await tap("Mark settled", 3);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a cancelled lesson never counts; a new price changes the cut; settled ones move to Settled", () => {
    const b = booking("mix-2027-01", "Mix", [
      L("l1", "2027-01-05", 500, to("giorgi"), "cancelled"),
      L("l2", "2027-01-06", 300, to("giorgi")),
      L("l3", "2027-01-07", 100, { way: "in", instructor: "nika", percent: 20, settled: "2027-01-08" }),
    ]);
    const { container } = show([b]);
    expect(container.querySelector(".csum")!.textContent).toBe("Owed to you$60Giorgi, 1 lesson");
    const settled = container.querySelector("details.settled") as HTMLDetailsElement;
    expect(settled.open).toBe(false);
    expect(settled.querySelector("summary")!.textContent).toBe("Settled 1");
    expect(within(settled).getByText("Nika")).toBeTruthy();
    expect(settled.textContent).toContain("Mix · Thu 7 Jan$100");
    expect(settled.textContent).toContain("Nika's 20%$20");
    expect(within(settled).queryByRole("button", { name: /^Mark/ })).toBeNull();
  });

  test("an instructor with no lessons has a quiet card after the open ones", async () => {
    const idle: InstructorBook = { default_percent: 20, instructors: [{ id: "ana", name: "Ana", percent: 30, sample: true }, ...book.instructors] };
    const { call } = show([tom], idle);
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Giorgi", "Ana", "Nika"]);
    const ana = within(card("Ana"));
    expect(ana.getByText("Sample")).toBeTruthy();
    expect(ana.getByText("30%")).toBeTruthy();
    expect(ana.getByText("No lessons yet")).toBeTruthy();
    // Only the pencil: no rows, no settle button.
    expect(ana.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Change Ana's cut"]);
    expect(card("Ana").querySelector(".bal, .kv, .ilab")).toBeNull();
    expect(document.querySelector("details.settled summary")!.textContent).toBe("Settled 0");
    fireEvent.click(ana.getByRole("button", { name: "Change Ana's cut" }));
    fireEvent.click(ana.getByRole("button", { name: "Use the usual" }));
    await waitFor(() => expect(call.mock.calls).toEqual([["instructor_set", { id: "ana", percent: null }]]));
  });

  test("the total names the percent the listed lessons share, else just the cut", () => {
    const stored = booking("old-2027-01", "Old", [L("l1", "2027-01-05", 100, { way: "out", instructor: "giorgi", percent: 15 })]);
    show([stored]);
    expect(card("Giorgi").textContent).toContain("Your 15%$15");
    cleanup();
    const mixedIn = booking("mix-2027-01", "Mix", [
      L("l1", "2027-01-05", 100, from("nika")),
      L("l2", "2027-01-06", 100, { way: "in", instructor: "nika", percent: 30 }),
    ]);
    show([stored, tom, mixedIn]);
    expect(card("Giorgi").textContent).toContain("Your cut$55");
    expect(card("Nika").textContent).toContain("Nika's cut$50");
  });

  test("no instructors and no handed lessons: the empty line, and adding still works", () => {
    show([], { default_percent: 20, instructors: [] });
    expect(screen.getByText("No lessons handed over yet. Pick who teaches on a lesson's card.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "+ Add an instructor" })).toBeTruthy();
  });
});

describe("percents and instructors", () => {
  test("the usual cut's pencil sets the default", async () => {
    const { call, refetch } = show();
    expect(screen.getByText("Usual cut 20%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change the usual cut" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Usual cut percent" }), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(call.mock.calls).toEqual([["default_percent_set", { percent: 25 }]]);
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  test("a percent over 100 is refused with no call", () => {
    const { call } = show();
    fireEvent.click(screen.getByRole("button", { name: "Change the usual cut" }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
  });

  test("a card's pencil sets that instructor's own; Use the usual clears it", async () => {
    const { call, refetch } = show();
    fireEvent.click(within(card("Giorgi")).getByRole("button", { name: "Change Giorgi's cut" }));
    expect(within(card("Giorgi")).queryByRole("button", { name: "Use the usual" })).toBeNull();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Giorgi's percent" }), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    fireEvent.click(within(card("Nika")).getByRole("button", { name: "Change Nika's cut" }));
    fireEvent.click(screen.getByRole("button", { name: "Use the usual" }));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2));
    expect(call.mock.calls).toEqual([
      ["instructor_set", { id: "giorgi", percent: 30 }],
      ["instructor_set", { id: "nika", percent: null }],
    ]);
  });

  test("+ Add an instructor asks a name and calls instructor_add", async () => {
    const { call, refetch } = show();
    fireEvent.click(screen.getByRole("button", { name: "+ Add an instructor" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New instructor's name" }), { target: { value: " Levan " } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(call.mock.calls).toEqual([["instructor_add", { name: "Levan", percent: 20 }]]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("+ Add an instructor asks their rate too, the usual filled in", async () => {
    const { call, refetch } = show();
    fireEvent.click(screen.getByRole("button", { name: "+ Add an instructor" }));
    const rate = screen.getByRole("spinbutton", { name: "New instructor's percent" }) as HTMLInputElement;
    expect(rate.value).toBe("20");
    fireEvent.change(screen.getByRole("textbox", { name: "New instructor's name" }), { target: { value: "Ivan" } });
    fireEvent.change(rate, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(call.mock.calls).toEqual([["instructor_add", { name: "Ivan", percent: 30 }]]);
  });

  test("a new instructor's rate over 100 is refused with no call", () => {
    const { call } = show();
    fireEvent.click(screen.getByRole("button", { name: "+ Add an instructor" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New instructor's name" }), { target: { value: "Ivan" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "New instructor's percent" }), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
  });
});
