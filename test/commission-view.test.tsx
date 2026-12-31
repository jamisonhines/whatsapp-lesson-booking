// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import type { InstructorBook } from "../src/instructors";
import type { ShareState } from "../src/share-rpc";
import { CommissionView, InstructorCommission } from "../ui/CommissionView";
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
    { id: "giorgi", name: "Giorgi", percent: null, sample: true, whatsapp: null, google: null, their_calendar: null },
    { id: "nika", name: "Nika", percent: 20, sample: false, whatsapp: null, google: null, their_calendar: null },
  ],
};

function show(rows = [tom, sara], b: InstructorBook = book, call = vi.fn(async (..._: unknown[]): Promise<unknown> => ({}))) {
  const report = vi.fn();
  const refetch = vi.fn();
  const onOpen = vi.fn();
  const onInstructor = vi.fn();
  const r = render(<CommissionView rows={rows} currency="USD" book={b} rpc={{ call } as never} report={report} refetch={refetch} onOpen={onOpen} onInstructor={onInstructor} />);
  return { ...r, call, report, refetch, onOpen, onInstructor };
}
/** One instructor's own Commission tab. */
function own(id: string, rows = [tom, sara], b: InstructorBook = book, call = vi.fn(async (..._: unknown[]): Promise<unknown> => ({})), share: ShareState | null = null) {
  const fns = { report: vi.fn(), refetch: vi.fn(), onOpen: vi.fn(), onDeleted: vi.fn() };
  const r = render(<InstructorCommission instructor={b.instructors.find((i) => i.id === id)!} rows={rows} book={b} share={share} currency="USD" rpc={{ call } as never} {...fns} />);
  return { ...r, call, ...fns };
}
const card = (name: string) => screen.getByRole("region", { name });
const text = (el: Element) => el.textContent;

describe("summary and cards", () => {
  test("another currency: summaries, cards and buttons read in it", () => {
    const { container } = render(<CommissionView onInstructor={vi.fn()} rows={[tom, sara]} currency="GEL" book={book} rpc={{ call: vi.fn() } as never} report={vi.fn()} refetch={vi.fn()} onOpen={vi.fn()} />);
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
    rerender(<CommissionView rows={[tom, sara, lou]} currency="USD" book={book} rpc={{ call } as never} report={report} refetch={refetch} onOpen={vi.fn()} onInstructor={vi.fn()} />);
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
    const idle: InstructorBook = { default_percent: 20, instructors: [{ id: "ana", name: "Ana", percent: 30, sample: true, whatsapp: null, google: null, their_calendar: null }, ...book.instructors] };
    const { onInstructor } = show([tom], idle);
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Giorgi", "Ana", "Nika"]);
    const ana = within(card("Ana"));
    expect(ana.getByText("Sample")).toBeTruthy();
    expect(ana.getByText("30%")).toBeTruthy();
    expect(ana.getByText("No lessons yet")).toBeTruthy();
    // Only the name: the cut, the number and Delete are on their own tab.
    expect(ana.getAllByRole("button").map((b) => b.textContent)).toEqual(["Ana ›"]);
    expect(card("Ana").querySelector(".bal, .kv, .ilab")).toBeNull();
    expect(document.querySelector("details.settled summary")!.textContent).toBe("Settled 0");
    fireEvent.click(ana.getByRole("button", { name: "Ana" }));
    expect(onInstructor.mock.calls).toEqual([["ana"]]);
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

  test("their tab's pencil sets that instructor's own; Use the usual clears it", async () => {
    const giorgi = own("giorgi");
    expect(screen.getByText("Their cut 20%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change Giorgi's cut" }));
    expect(screen.queryByRole("button", { name: "Use the usual" })).toBeNull();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Giorgi's percent" }), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(giorgi.refetch).toHaveBeenCalledTimes(1));
    expect(giorgi.call.mock.calls).toEqual([["instructor_set", { id: "giorgi", percent: 30 }]]);
    cleanup();
    const nika = own("nika");
    fireEvent.click(screen.getByRole("button", { name: "Change Nika's cut" }));
    fireEvent.click(screen.getByRole("button", { name: "Use the usual" }));
    await waitFor(() => expect(nika.refetch).toHaveBeenCalledTimes(1));
    expect(nika.call.mock.calls).toEqual([["instructor_set", { id: "nika", percent: null }]]);
  });

  test("their tab: what is owed and the lessons, settled from there; all settled says so", async () => {
    const { call, onOpen, refetch } = own("nika", undefined, undefined, vi.fn(async () => ({ settled: 1, skipped: 1 })));
    expect(screen.getByText("you owe $56").className).toBe("bal owe");
    fireEvent.click(screen.getByRole("button", { name: /Sara Kim · Wed 20 Jan/ }));
    expect(onOpen).toHaveBeenCalledWith(sara.id);
    fireEvent.click(screen.getByRole("button", { name: "Mark $56 paid" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(call.mock.calls).toEqual([["commission_settle", { instructor: "nika", items: [{ id: sara.id, lesson: "l1" }, { id: sara.id, lesson: "l2" }] }]]);
    expect(screen.getByRole("alert").textContent).toBe("1 lesson couldn't be marked. Open its booking to see why.");
    cleanup();
    own("giorgi", [booking("t-2027-01", "Tom", [L("l1", "2027-01-15", 200, to("giorgi", { settled: "2027-01-16" }))])]);
    expect(screen.getByText("All settled")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Mark/ })).toBeNull();
    cleanup();
    own("giorgi", []);
    expect(screen.getByText("No lessons yet")).toBeTruthy();
    expect(screen.queryByText("All settled")).toBeNull();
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

describe("an instructor's WhatsApp number", () => {
  const numbered: InstructorBook = { default_percent: 20, instructors: [{ ...book.instructors[0], whatsapp: "+9995550101" }, book.instructors[1]] };

  test("their tab shows the number with Open in WhatsApp and can change it", async () => {
    own("nika", undefined, numbered);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: "Add number" })).toBeTruthy();
    cleanup();
    const { call, refetch } = own("giorgi", undefined, numbered);
    const g = screen;
    expect(g.getByText("+9995550101")).toBeTruthy();
    expect(g.getByRole("link", { name: "Open in WhatsApp ↗" }).getAttribute("href")).toBe("https://wa.me/9995550101");

    fireEvent.click(g.getByRole("button", { name: "Change number" }));
    const box = g.getByRole("textbox", { name: "Giorgi's WhatsApp number" }) as HTMLInputElement;
    expect(box.value).toBe("+9995550101");
    fireEvent.change(box, { target: { value: "0999 555 010" } });
    fireEvent.click(g.getByRole("button", { name: "Save" }));
    expect(g.getByRole("alert").textContent).toBe("The WhatsApp number has no country code. Add the country code (for example +44).");
    expect(call).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: "+12" } });
    fireEvent.click(g.getByRole("button", { name: "Save" }));
    expect(g.getByRole("alert").textContent).toContain("That isn't a full WhatsApp number.");
    expect(call).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: "+999 555 0102" } });
    fireEvent.click(g.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(g.queryByRole("textbox")).toBeNull());
    fireEvent.click(g.getByRole("button", { name: "Change number" }));
    fireEvent.change(g.getByRole("textbox"), { target: { value: " " } });
    fireEvent.click(g.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2));
    expect(call.mock.calls).toEqual([
      ["instructor_set", { id: "giorgi", whatsapp: "+999 555 0102" }],
      ["instructor_set", { id: "giorgi", whatsapp: null }],
    ]);
  });
});

describe("Delete instructor", () => {
  const settledTom = booking("tom-brandt-2027-01", "Tom Brandt", [L("l1", "2027-01-15", 200, to("giorgi", { settled: "2027-01-16" }))]);
  const share = (state: "on" | "off") => ({ people: { giorgi: { state, why: null } }, others: [], old: null, needsOk: false, theirs: {}, offers: {}, me: null, starts: [], calendar: null }) as never;

  test("an open cut: no Delete, only why", () => {
    const { call } = own("nika");
    fireEvent.click(screen.getByRole("button", { name: "Delete Nika" }));
    const box = within(screen.getByRole("dialog"));
    expect(box.getByText("Nika has 2 lessons with the cut still open. Mark them settled, or change who teaches them, first.")).toBeTruthy();
    expect(box.queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(box.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  test("asks first, deletes once, and a refusal is said in the box", async () => {
    let answer: (e: Error) => void = () => {};
    const call = vi.fn((..._: unknown[]) => new Promise((_ok, no) => (answer = no)));
    const { refetch, onDeleted } = own("giorgi", [settledTom], book, call as never);
    fireEvent.click(screen.getByRole("button", { name: "Delete Giorgi" }));
    expect(call).not.toHaveBeenCalled();
    const go = screen.getByRole("button", { name: "Delete" });
    // The second half of a double tap lands on the pop-up.
    fireEvent.click(go);
    expect(call).not.toHaveBeenCalled();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    fireEvent.click(go);
    fireEvent.click(go);
    vi.restoreAllMocks();
    expect(call.mock.calls).toEqual([["instructor_remove", { id: "giorgi" }]]);
    answer(new Error("Giorgi can still see your times."));
    expect((await screen.findByRole("alert")).textContent).toBe("Giorgi can still see your times.");
    expect(refetch).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("deleted: this page is left, then all is read anew", async () => {
    const { call, onDeleted, refetch } = own("giorgi", [settledTom]);
    fireEvent.click(screen.getByRole("button", { name: "Delete Giorgi" }));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    vi.restoreAllMocks();
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(call.mock.calls).toEqual([["instructor_remove", { id: "giorgi" }]]);
    expect(onDeleted.mock.invocationCallOrder[0]).toBeLessThan(refetch.mock.invocationCallOrder[0]!);
  });

  test("closed while it deletes: a refusal goes to the page's error line", async () => {
    const boom = new Error("Giorgi can still see your times.");
    let answer: (e: Error) => void = () => {};
    const { report } = own("giorgi", [settledTom], book, vi.fn(() => new Promise((_ok, no) => (answer = no))) as never);
    fireEvent.click(screen.getByRole("button", { name: "Delete Giorgi" }));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    vi.restoreAllMocks();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    answer(boom);
    await waitFor(() => expect(report).toHaveBeenCalledWith(boom));
  });

  test("says that they stop seeing his times, only when they may", () => {
    const real = { ...book, instructors: [{ ...book.instructors[0]!, sample: false, google: "g@example.com" }] };
    for (const state of ["on", "off"] as const) {
      own("giorgi", [], real, undefined, share(state));
      fireEvent.click(screen.getByRole("button", { name: "Delete Giorgi" }));
      expect(screen.queryByText("They stop seeing when you are open first.") !== null).toBe(state === "on");
      cleanup();
    }
  });

  test("deleted: no card for settled lessons; a cut opened again shows by name, with nothing to change", () => {
    const gone: InstructorBook = { default_percent: 20, instructors: [], past: [{ id: "giorgi", name: "Giorgi" }] };
    show([settledTom], gone);
    expect(screen.queryByRole("region", { name: "Giorgi" })).toBeNull();
    cleanup();
    show([tom], gone);
    const g = within(card("Giorgi"));
    expect(g.getByRole("button", { name: "Mark $40 received" })).toBeTruthy();
    expect(g.queryByRole("button", { name: /Giorgi/ })).toBeNull();
  });
});
