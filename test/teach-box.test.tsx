// @vitest-environment jsdom
// Who teaches each lesson, and its commission (the mockup's section 2 Money
// card, section 4 phones 2 to 4, section 1 list chips). Under a lesson's Price:
// "You teach, your own client", "Giorgi teaches · Owes you 20%" (lime) or
// "Sent by Nika · You owe Nika 20%" (orange), with Mark received / Mark paid /
// Undo; a pencil opens the three choices. Money gets a commission line per
// handed lesson and a sentence; the facts' lessons say who teaches; the list
// rows get a chip.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { type Guest, type Lesson } from "../src/booking";
import type { InstructorBook } from "../src/instructors";
import type { ShareState } from "../src/share-rpc";
import { BookingList } from "../ui/BookingList";
import { forgetPhotos } from "../ui/usePhoto";
import { CSS } from "../ui/style";
import { openCard, setup, toTab } from "./booking-tabs-harness";
import { FRIEND_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
  vi.restoreAllMocks();
});

const TODAY = "2026-12-23";
const BOOK: InstructorBook = {
  default_percent: 20,
  instructors: [
    { id: "giorgi", name: "Giorgi", percent: null, sample: true, whatsapp: null, google: null, their_calendar: null },
    { id: "nika", name: "Nika", percent: 25, sample: true, whatsapp: null, google: null, their_calendar: null },
  ],
};
const TOM: Guest[] = [
  { id: "g1", name: "Tom Brandt", whatsapp: "+15550100101", level: "intermediate" },
  { id: "g2", name: "Anna Brandt", whatsapp: null, level: "beginner" },
  { id: "g3", name: "Ben Brandt", whatsapp: null, level: null },
  { id: "g4", name: "Mia Brandt", whatsapp: null, level: null },
];
const SARA: Guest[] = [
  { id: "g1", name: "Sara Kim", whatsapp: "+15550100177", level: "beginner" },
  { id: "g2", name: "Jun Park", whatsapp: null, level: null },
];
const four = ["g1", "g2", "g3", "g4"];
const tomSlots = (fri: Partial<Lesson> = {}): Lesson[] => [
  { id: "l1", date: "2027-01-14", start: "10:00", status: "booked", sport: "ski", guests: four },
  { id: "l2", date: "2027-01-15", start: "10:00", status: "booked", sport: "ski", guests: four, handoff: { way: "out", instructor: "giorgi", percent: 20 }, ...fri },
];
const saraSlots = (settled?: string): Lesson[] => [
  { id: "l1", date: "2027-01-20", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1", "g2"], handoff: { way: "in", instructor: "nika", percent: 20, ...(settled ? { settled } : {}) } },
  { id: "l2", date: "2027-01-21", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1", "g2"], handoff: { way: "in", instructor: "nika", percent: 20 } },
];

const tom = (fri: Partial<Lesson> = {}, view: "lessons" | "chat" = "lessons", focus?: "money") =>
  setup({ guests: TOM, slots: tomSlots(fri), instructors: BOOK, today: TODAY, view, focus });
const sara = (settled?: string, view: "lessons" | "chat" = "lessons", focus?: "money") =>
  setup({ guests: SARA, slots: saraSlots(settled), instructors: BOOK, today: TODAY, view, focus });

/** The commission box of an open lesson card. */
const box = (group: HTMLElement) => group.querySelector(".cl") as HTMLElement;
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const slot = (patch: { slots?: Lesson[] }, id: string) => patch.slots!.find((s) => s.id === id)!;
const calls = (call: ReturnType<typeof setup>["call"], method: string) => call.mock.calls.filter((c) => c[0] === method);

describe("the box under Price", () => {
  test("your own lesson: You teach, your own client · No commission, a pencil to change it", () => {
    tom();
    const g = openCard("Thu 14 Jan");
    const b = box(g);
    expect(b.className).toBe("cl none");
    expect(text(b.querySelector(".l"))).toBe("You teach, your own client No commission");
    expect(within(b).getByRole("button", { name: "Change who teaches" })).toBeTruthy();
    // it sits under the price, before the meeting point
    expect(g.querySelector(".price")!.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(b.nextElementSibling?.textContent).toBe("Meeting point");
  });

  test("handed out: Giorgi teaches · Owes you 20% · +$40 in lime, Not received yet and Mark received", () => {
    tom();
    const b = box(openCard("Fri 15 Jan"));
    expect(b.className).toBe("cl to");
    expect(text(b.querySelector(".l"))).toBe("Giorgi teaches Owes you 20%");
    const amount = b.querySelector("b.a")!;
    expect(amount.textContent).toBe("+$40");
    expect(amount.className).toContain("owed");
    expect(text(b.querySelector(".ln"))).toBe("Not received yet Mark received");
  });

  test("sent to you: Sent by Nika · You owe Nika 20% · −$28 in orange, Not paid yet and Mark paid", () => {
    sara();
    const b = box(openCard("Wed 20 Jan"));
    expect(b.className).toBe("cl from");
    expect(text(b.querySelector(".l"))).toBe("Sent by Nika You owe Nika 20%");
    const amount = b.querySelector("b.a")!;
    expect(amount.textContent).toBe("\u2212$28");
    expect(amount.className).toContain("owe");
    expect(text(b.querySelector(".ln"))).toBe("Not paid yet Mark paid");
  });

  test("Mark received saves today as settled, keeping way, instructor and percent", async () => {
    const { last } = tom();
    fireEvent.click(within(box(openCard("Fri 15 Jan"))).getByRole("button", { name: "Mark received" }));
    await waitFor(() => expect(slot(last().patch, "l2").handoff).toEqual({ way: "out", instructor: "giorgi", percent: 20, settled: TODAY }));
    expect(slot(last().patch, "l1").handoff).toBeUndefined();
  });

  test("Mark paid saves today as settled", async () => {
    const { last } = sara();
    fireEvent.click(within(box(openCard("Wed 20 Jan"))).getByRole("button", { name: "Mark paid" }));
    await waitFor(() => expect(slot(last().patch, "l1").handoff).toEqual({ way: "in", instructor: "nika", percent: 20, settled: TODAY }));
    expect(slot(last().patch, "l2").handoff).toEqual({ way: "in", instructor: "nika", percent: 20 });
  });

  test("settled: Received 16 Jan · Undo; Undo takes the date off", async () => {
    const { last } = tom({ handoff: { way: "out", instructor: "giorgi", percent: 20, settled: "2027-01-16" } });
    const b = box(openCard("Fri 15 Jan"));
    expect(text(b.querySelector(".ln"))).toBe("Received 16 Jan Undo");
    fireEvent.click(within(b).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(slot(last().patch, "l2").handoff).toEqual({ way: "out", instructor: "giorgi", percent: 20 }));
  });

  test("Mark received works from the lesson as saved, not as drawn: a change that landed meanwhile is kept", async () => {
    const { last, landed } = tom();
    const mark = within(box(openCard("Fri 15 Jan"))).getByRole("button", { name: "Mark received" });
    // the Agent changed the percent; the list read has not redrawn the card yet
    landed(TOM, tomSlots({ handoff: { way: "out", instructor: "giorgi", percent: 30 } }));
    fireEvent.click(mark);
    await waitFor(() => expect(slot(last().patch, "l2").handoff).toEqual({ way: "out", instructor: "giorgi", percent: 30, settled: TODAY }));
  });

  test("settled one sent to you: Paid 16 Jan · Undo", () => {
    sara("2027-01-16");
    expect(text(box(openCard("Wed 20 Jan")).querySelector(".ln"))).toBe("Paid 16 Jan Undo");
  });

  test("an instructor missing from the list shows their id", () => {
    tom({ handoff: { way: "out", instructor: "luka", percent: 15 } });
    expect(text(box(openCard("Fri 15 Jan")).querySelector(".l"))).toBe("luka teaches Owes you 15%");
  });

  test("a cancelled handed lesson owes nothing: no amount, no Mark received", () => {
    tom({ status: "cancelled" });
    const b = box(openCard("Fri 15 Jan"));
    expect(text(b.querySelector(".l"))).toBe("Giorgi teaches Cancelled: no commission");
    expect(b.querySelector("b.a")).toBeNull();
    expect(b.querySelector(".ln")).toBeNull();
  });

  test("a cut with cents shows them: 15% of $145 is $21.75", () => {
    tom({ handoff: { way: "out", instructor: "giorgi", percent: 15 }, base: 55 });
    expect(box(openCard("Fri 15 Jan")).querySelector("b.a")!.textContent).toBe("+$21.75");
  });
});

describe("the pencil: who teaches", () => {
  const editor = (g: HTMLElement) => {
    fireEvent.click(within(box(g)).getByRole("button", { name: "Change who teaches" }));
    return g.querySelector(".ced") as HTMLElement;
  };

  test("three choices, the current one picked, and the checkbox ticked", () => {
    tom();
    const ed = editor(openCard("Thu 14 Jan"));
    const radios = within(ed).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => text(r.closest("label")))).toEqual([
      "I teach it, my own client No commission.",
      "I hand it to another instructor They teach and owe you a cut.",
      "Someone sent me this client You teach and owe them a cut.",
    ]);
    expect(radios.map((r) => r.checked)).toEqual([true, false, false]);
    expect((within(ed).getByRole("checkbox", { name: "Same for this booking's other lessons" }) as HTMLInputElement).checked).toBe(true);
    expect(within(ed).queryByRole("combobox", { name: "Instructor" })).toBeNull();
  });

  test("hand it out: pick an instructor, the percent fills with theirs, Done saves this lesson and the others", async () => {
    const { last } = tom({ handoff: undefined });
    const ed = editor(openCard("Thu 14 Jan"));
    fireEvent.click(within(ed).getByRole("radio", { name: /I hand it to another instructor/ }));
    const pick = within(ed).getByRole("combobox", { name: "Instructor" }) as HTMLSelectElement;
    expect(Array.from(pick.options).map((o) => o.textContent)).toEqual(["Pick an instructor", "Giorgi", "Nika", "+ New instructor\u2026"]);
    fireEvent.change(pick, { target: { value: "nika" } });
    expect((within(ed).getByRole("spinbutton", { name: "Commission percent" }) as HTMLInputElement).value).toBe("25");
    fireEvent.change(pick, { target: { value: "giorgi" } });
    expect((within(ed).getByRole("spinbutton", { name: "Commission percent" }) as HTMLInputElement).value).toBe("20");
    fireEvent.click(within(ed).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(slot(last().patch, "l1").handoff).toEqual({ way: "out", instructor: "giorgi", percent: 20 }));
    expect(slot(last().patch, "l2").handoff).toEqual({ way: "out", instructor: "giorgi", percent: 20 });
    await waitFor(() => expect(document.querySelector(".ced")).toBeNull());
  });

  test("unticking the checkbox changes only this lesson", async () => {
    const { last } = tom({ handoff: undefined });
    const ed = editor(openCard("Thu 14 Jan"));
    fireEvent.click(within(ed).getByRole("radio", { name: /Someone sent me this client/ }));
    fireEvent.change(within(ed).getByRole("combobox", { name: "Instructor" }), { target: { value: "nika" } });
    fireEvent.change(within(ed).getByRole("spinbutton", { name: "Commission percent" }), { target: { value: "10" } });
    fireEvent.click(within(ed).getByRole("checkbox", { name: "Same for this booking's other lessons" }));
    fireEvent.click(within(ed).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(slot(last().patch, "l1").handoff).toEqual({ way: "in", instructor: "nika", percent: 10 }));
    expect(slot(last().patch, "l2").handoff).toBeUndefined();
  });

  test("same for the others leaves a lesson with someone else alone, and says so", async () => {
    const nika = { way: "out" as const, instructor: "nika", percent: 15 };
    const giorgi = { way: "out" as const, instructor: "giorgi", percent: 20 };
    const [a, b] = tomSlots();
    const { last } = setup({ guests: TOM, slots: [{ ...a, handoff: giorgi }, { ...b, handoff: nika }, { ...b, id: "l3", date: "2027-01-16" }], instructors: BOOK, today: TODAY });
    const ed = editor(openCard("Thu 14 Jan"));
    expect(text(ed.querySelector(".chk + .hint"))).toBe("Lessons with someone else stay as they are.");
    fireEvent.change(within(ed).getByRole("spinbutton", { name: "Commission percent" }), { target: { value: "10" } });
    fireEvent.click(within(ed).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(slot(last().patch, "l1").handoff).toEqual({ ...giorgi, percent: 10 }));
    expect(slot(last().patch, "l2").handoff).toEqual(nika);
    expect(slot(last().patch, "l3").handoff).toEqual({ ...giorgi, percent: 10 });
  });

  test("no line when every other lesson would follow", () => {
    tom({ handoff: undefined });
    expect(editor(openCard("Thu 14 Jan")).querySelector(".hint")).toBeNull();
  });

  test("Done on an unchanged lesson with the box ticked still copies to the others that match", async () => {
    const { last } = setup({
      guests: TOM,
      slots: [tomSlots({})[1], { ...tomSlots()[1], id: "l3", date: "2027-01-16", handoff: { way: "out", instructor: "giorgi", percent: 15 } }],
      instructors: BOOK,
      today: TODAY,
    });
    fireEvent.click(within(editor(openCard("Fri 15 Jan"))).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(slot(last().patch, "l3").handoff).toEqual({ way: "out", instructor: "giorgi", percent: 20 }));
    expect(slot(last().patch, "l2").handoff).toEqual({ way: "out", instructor: "giorgi", percent: 20 });
  });

  test("I teach it takes the handoff off", async () => {
    const { last } = tom();
    const ed = editor(openCard("Fri 15 Jan"));
    expect((within(ed).getByRole("radio", { name: /I hand it to another instructor/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(ed).getByRole("combobox", { name: "Instructor" }) as HTMLSelectElement).value).toBe("giorgi");
    expect((within(ed).getByRole("spinbutton", { name: "Commission percent" }) as HTMLInputElement).value).toBe("20");
    fireEvent.click(within(ed).getByRole("radio", { name: /I teach it, my own client/ }));
    fireEvent.click(within(ed).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(slot(last().patch, "l2").handoff).toBeUndefined());
    expect(slot(last().patch, "l1").handoff).toBeUndefined();
  });

  test("Done with nothing changed saves nothing, so the other lessons keep theirs", async () => {
    const { call } = tom();
    fireEvent.click(within(editor(openCard("Thu 14 Jan"))).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(document.querySelector(".ced")).toBeNull());
    fireEvent.click(within(editor(openCard("Fri 15 Jan"))).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(document.querySelector(".ced")).toBeNull());
    expect(calls(call, "booking_patch")).toHaveLength(0);
  });

  test("the checkbox shows only when another lesson is open to change (not cancelled, not settled)", () => {
    setup({ guests: TOM, slots: [tomSlots()[0], { ...tomSlots()[1], handoff: { way: "out", instructor: "giorgi", percent: 20, settled: "2027-01-16" } }], instructors: BOOK, today: TODAY });
    expect(within(editor(openCard("Thu 14 Jan"))).queryByRole("checkbox")).toBeNull();
    cleanup();
    setup({ guests: TOM, slots: [tomSlots()[0], { ...tomSlots()[1], status: "cancelled" }], instructors: BOOK, today: TODAY });
    expect(within(editor(openCard("Thu 14 Jan"))).queryByRole("checkbox")).toBeNull();
  });

  test("a double tap on Add asks for one new instructor", async () => {
    const { call } = tom();
    const ed = editor(openCard("Thu 14 Jan"));
    fireEvent.click(within(ed).getByRole("radio", { name: /I hand it to another instructor/ }));
    fireEvent.change(within(ed).getByRole("combobox", { name: "Instructor" }), { target: { value: "+new" } });
    fireEvent.change(within(ed).getByRole("textbox", { name: "New instructor's name" }), { target: { value: "Luka" } });
    const add = within(ed).getByRole("button", { name: "Add" });
    fireEvent.click(add);
    fireEvent.click(add);
    await waitFor(() => expect((within(ed).getByRole("combobox", { name: "Instructor" }) as HTMLSelectElement).value).toBe("luka"));
    expect(calls(call, "instructor_add")).toHaveLength(1);
  });

  test("a double tap on Done saves once", async () => {
    const { call, report } = tom();
    const ed = editor(openCard("Thu 14 Jan"));
    fireEvent.click(within(ed).getByRole("radio", { name: /I hand it to another instructor/ }));
    fireEvent.change(within(ed).getByRole("combobox", { name: "Instructor" }), { target: { value: "giorgi" } });
    const done = within(ed).getByRole("button", { name: "Done" });
    fireEvent.click(done);
    fireEvent.click(done);
    await waitFor(() => expect(document.querySelector(".ced")).toBeNull());
    expect(calls(call, "booking_patch")).toHaveLength(1);
    // the second tap never reached the save, so no "Wait a moment" either
    expect(report).not.toHaveBeenCalled();
  });

  test("a bad percent is refused in plain words and nothing is saved", async () => {
    const { call } = tom();
    const ed = editor(openCard("Fri 15 Jan"));
    for (const bad of ["140", "", "-5"]) {
      fireEvent.change(within(ed).getByRole("spinbutton", { name: "Commission percent" }), { target: { value: bad } });
      fireEvent.click(within(ed).getByRole("button", { name: "Done" }));
      expect(within(ed).getByRole("alert").textContent).toBe("Commission percent must be from 0 to 100");
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(calls(call, "booking_patch")).toHaveLength(0);
  });

  test("handing out with no instructor picked is refused", async () => {
    const { call } = tom();
    const ed = editor(openCard("Thu 14 Jan"));
    fireEvent.click(within(ed).getByRole("radio", { name: /I hand it to another instructor/ }));
    fireEvent.click(within(ed).getByRole("button", { name: "Done" }));
    expect(within(ed).getByRole("alert").textContent).toBe("Pick an instructor");
    await new Promise((r) => setTimeout(r, 0));
    expect(calls(call, "booking_patch")).toHaveLength(0);
  });

  test("+ New instructor… asks a name right there, adds them, and picks them", async () => {
    const prompt = vi.spyOn(window, "prompt");
    const { call, refetch } = tom();
    const ed = editor(openCard("Thu 14 Jan"));
    fireEvent.click(within(ed).getByRole("radio", { name: /I hand it to another instructor/ }));
    fireEvent.change(within(ed).getByRole("combobox", { name: "Instructor" }), { target: { value: "+new" } });
    const name = within(ed).getByRole("textbox", { name: "New instructor's name" });
    fireEvent.change(name, { target: { value: "Luka" } });
    fireEvent.click(within(ed).getByRole("button", { name: "Add" }));
    await waitFor(() => expect((within(ed).getByRole("combobox", { name: "Instructor" }) as HTMLSelectElement).value).toBe("luka"));
    expect(calls(call, "instructor_add")).toEqual([["instructor_add", { name: "Luka" }]]);
    expect(refetch).toHaveBeenCalled();
    expect((within(ed).getByRole("spinbutton", { name: "Commission percent" }) as HTMLInputElement).value).toBe("20");
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe("who looks open, in the list of who to hand it to", () => {
  const D = ["2027-01-14", "2027-01-15"];
  const share = (giorgi: string[], nika: string[], to = "2027-02-28"): ShareState => {
    const theirs = (open: string[]) => ({ state: "ok" as const, open: open.map((date) => ({ date, start: "10:00" })), from: TODAY, to });
    return { people: {}, others: [], old: null, needsOk: false, me: null, starts: ["10:00", "12:00", "15:00"], theirs: { giorgi: theirs(giorgi), nika: theirs(nika) }, offers: {}, calendar: null };
  };
  const names = (s: ShareState | undefined, slots = tomSlots({ handoff: undefined }), way = /I hand it to another instructor/) => {
    setup({ guests: TOM, slots, instructors: BOOK, today: TODAY, share: s });
    const g = openCard("Thu 14 Jan");
    fireEvent.click(within(box(g)).getByRole("button", { name: "Change who teaches" }));
    fireEvent.click(screen.getByRole("radio", { name: way }));
    return () => Array.from((screen.getByRole("combobox", { name: "Instructor" }) as HTMLSelectElement).options).slice(1, 3).map((o) => o.textContent);
  };
  const untick = () => fireEvent.click(screen.getByRole("checkbox", { name: "Same for this booking's other lessons" }));

  test("open only when all the lessons are, taken when any is; unticked, this lesson alone", () => {
    const now = names(share(D, [D[0]]));
    expect(now()).toEqual(["Giorgi, looks open", "Nika, taken"]);
    untick();
    expect(now()).toEqual(["Giorgi, looks open", "Nika, looks open"]);
  });

  test("one of them outside the days read: just the name, unless another is taken", () => {
    const now = names(share([D[0]], [], D[0]));
    expect(now()).toEqual(["Giorgi", "Nika, taken"]);
    untick();
    expect(now()).toEqual(["Giorgi, looks open", "Nika, taken"]);
  });

  test("no time, a time that is no lesson start, or nothing known: just the name", () => {
    for (const start of [null, "11:15"]) {
      expect(names(share(D, []), [{ ...tomSlots()[0], start }])()).toEqual(["Giorgi", "Nika"]);
      cleanup();
    }
    expect(names(share(D, []), [{ ...tomSlots()[0], minutes: 180 }])()).toEqual(["Giorgi", "Nika"]);
    cleanup();
    expect(names(undefined)()).toEqual(["Giorgi", "Nika"]);
    cleanup();
    const unasked = share(D, D);
    unasked.theirs = { giorgi: { state: "unchecked", open: [], from: TODAY, to: "2027-02-28" } };
    expect(names(unasked)()).toEqual(["Giorgi", "Nika"]);
  });

  test("a lesson that stays with someone else is left out of it", () => {
    expect(names(share([D[0]], [D[0]]), tomSlots())()).toEqual(["Giorgi, looks open", "Nika, looks open"]);
  });

  test("someone who sent the client: names only", () => {
    expect(names(share(D, []), undefined, /Someone sent me this client/)()).toEqual(["Giorgi", "Nika"]);
  });
});

test("a new lesson has no handoff: your own client", async () => {
  const { last } = tom();
  fireEvent.click(screen.getByRole("button", { name: "+ Add a lesson" }));
  await waitFor(() => expect(last().patch.slots).toHaveLength(3));
  expect(last().patch.slots![2].handoff).toBeUndefined();
  await waitFor(() => expect(document.querySelector(".lc.open .cl")?.className).toBe("cl none"));
});

describe("Money", () => {
  const money = () => screen.getAllByRole("region", { name: "Money" })[0];

  test("a commission line per handed lesson and who owes whom", () => {
    tom({}, "lessons", "money");
    const line = within(money()).getByText("Commission, 20% of Fri 15").parentElement!;
    expect(line.querySelector("b")!.textContent).toBe("+$40");
    expect(line.querySelector("b")!.className).toContain("owed");
    expect(text(money().querySelector(".hint"))).toBe("Giorgi collects the lesson's $200 from Tom and owes you $40.");
  });

  test("sent to you: you collect and owe them", () => {
    sara(undefined, "lessons", "money");
    expect(within(money()).getByText("Commission, 20% of Wed 20").parentElement!.querySelector("b")!.textContent).toBe("\u2212$28");
    expect(within(money()).getByText("Commission, 20% of Thu 21").parentElement!.querySelector("b")!.className).toContain("owe");
    expect(text(money().querySelector(".hint"))).toBe("You collect the 2 lessons' $280 from Sara and owe Nika $56.");
  });

  test("a settled one says so and leaves the sentence", () => {
    sara("2027-01-16", "lessons", "money");
    expect(text(within(money()).getByText("Commission, 20% of Wed 20").parentElement)).toContain("settled");
    expect(text(money().querySelector(".hint"))).toBe("You collect the lesson's $140 from Sara and owe Nika $28.");
  });

  test("no handed lesson: no commission line, no sentence", () => {
    setup({ guests: TOM, slots: tomSlots({ handoff: undefined }), instructors: BOOK, today: TODAY, focus: "money" });
    expect(money().textContent).not.toContain("Commission");
    expect(money().querySelector(".hint")).toBeNull();
  });
});

describe("the facts' lessons say who teaches", () => {
  const rows = () => Array.from(document.querySelectorAll("aside[aria-label=Facts] .lr .who")).map(text);

  test("Teaches: You / Teaches: Giorgi · owes you $40", () => {
    tom({}, "chat");
    expect(rows()).toEqual(["Teaches: You", "Teaches: Giorgi · owes you $40"]);
    expect(document.querySelector("aside[aria-label=Facts] .lr .who .owed")?.textContent).toBe("owes you $40");
  });

  test("sent to you: Teaches: You · you owe Nika $28; settled says so", () => {
    sara("2027-01-16", "chat");
    expect(rows()).toEqual(["Teaches: You · settled", "Teaches: You · you owe Nika $28"]);
    expect(document.querySelector("aside[aria-label=Facts] .lr .who .owe")?.textContent).toBe("you owe Nika $28");
  });
});

describe("another currency", () => {
  const gel = (view: "lessons" | "chat", focus?: "money") => setup({ guests: TOM, slots: tomSlots(), instructors: BOOK, today: TODAY, view, focus, rules: FRIEND_RULES });

  test("the box, the money sentence and the facts read in it", () => {
    gel("lessons", "money");
    expect(box(openCard("Fri 15 Jan")).querySelector("b.a")!.textContent).toBe("+130 GEL");
    expect(text(screen.getByRole("region", { name: "Money" }).querySelector(".hint"))).toBe("Giorgi collects the lesson's 650 GEL from Tom and owes you 130 GEL.");
  });

  test("the facts say what is owed in it", () => {
    gel("chat");
    expect(document.querySelector("aside[aria-label=Facts] .lr .who .owed")?.textContent).toBe("owes you 130 GEL");
  });
});

describe("steps", () => {
  test("a handed booking: lessons say who teaches, a square Commission step at the end", () => {
    tom();
    const items = Array.from(document.querySelectorAll(".sline li"));
    const parts = (el: Element) => Array.from(el.querySelectorAll("b, small, .r")).map(text).filter((t) => t !== "");
    expect(items.slice(3).map(parts)).toEqual([
      ["Thu 14", "you teach"],
      ["Fri 15", "Giorgi"],
      ["Paid", "$400 due"],
      ["Commission", "+$40"],
    ]);
    expect(items.at(-1)!.className).toContain("cm");
    expect(items.at(-1)!.querySelector("small")!.className).toBe("owed");
    expect(document.querySelectorAll(".stp .md.c")).toHaveLength(1);
    // the pill keeps the time on the right and says who teaches under the date
    const pill = Array.from(document.querySelectorAll(".stpp .vst"));
    expect(parts(pill[3])).toEqual(["Thu 14", "you teach", "10:00"]);
  });

  test("no handed lesson: no Commission step", () => {
    setup({ guests: TOM, slots: tomSlots({ handoff: undefined }), instructors: BOOK, today: TODAY });
    expect(document.querySelectorAll(".sline li.cm")).toHaveLength(0);
    expect(document.querySelectorAll(".stp .md.c")).toHaveLength(0);
  });

  test("the commission colors: a purple border either way, green owed to you, the step square", () => {
    expect(CSS).toMatch(/\.lessons \.cl\.to,\.lessons \.cl\.from\{box-shadow:[^}]*var\(--pur\)/);
    expect(CSS).toContain(".lessons .owed{color:var(--go-ink)}");
    expect(CSS).toContain(".lessons .steps li.cm i{border-radius:3px}");
  });
});

describe("list chips", () => {
  test("1 to Giorgi and from Nika", () => {
    const file = (id: string, guests: Guest[], slots: Lesson[]) =>
      pb(id, `---\nformat: 2\nclient: ${JSON.stringify(guests[0].name)}\nwhatsapp: ${JSON.stringify(guests[0].whatsapp)}\nsport: "ski"\nguests: ${JSON.stringify(guests)}\nslots: ${JSON.stringify(slots)}\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`);
    const rows = [file("tom-brandt-2027-01", TOM, tomSlots()), file("sara-kim-2027-01", SARA, saraSlots()), file("olga-2027-01", [{ ...SARA[0], name: "Olga Own" }], tomSlots({ handoff: undefined }).map((s) => ({ ...s, guests: ["g1"] })))];
    const call = vi.fn(async () => ({ photo: null }));
    render(<BookingList rows={rows} today="2026-12-23" selected={null} rpc={{ call } as never} onSelect={vi.fn()} onOverview={vi.fn()} report={vi.fn()} refetch={vi.fn()} instructors={BOOK} currency="USD" />);
    const chip = (name: string) => Array.from(screen.getByRole("button", { name: new RegExp(`^${name}`) }).querySelectorAll(".pl .chip")).map((c) => [c.className, c.textContent]);
    expect(chip("Tom Brandt")).toEqual([["chip hand", "1 to Giorgi"]]);
    expect(chip("Sara Kim")).toEqual([["chip from", "from Nika"]]);
    expect(document.querySelectorAll(".pl .chip")).toHaveLength(2);
  });
});

test("nothing says null, undefined or NaN with commission on", () => {
  tom({}, "chat");
  toTab(/Lessons/);
  openCard("Fri 15 Jan");
  for (const bad of ["null", "undefined", "NaN"]) expect(document.body.textContent).not.toContain(bad);
});
