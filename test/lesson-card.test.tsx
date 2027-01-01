// @vitest-environment jsdom
// One lesson's card on the Lessons tab (the approved mockup's section 5).
// Closed, in its day block on the Lessons tab: status dot, the time range, a
// person icon per person, the sport. Open, stacked: status and sport, date and time, who is on it,
// the price (a pencil opens one box for the whole lesson), the meeting point (a
// pencil opens a box), another lesson the same day, delete (two taps). Every
// edit still saves through `save` with the same Part. Most cases are reached
// through the booking's tabs, as the page shows them; the slots for
// commission and the calendar render the card on its own.
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import type { Guest, Lesson } from "../src/booking";
import { partHash } from "../src/lessons";
import type { Rules } from "../src/rules";
import { FRIEND_RULES, TEST_RULES } from "./helpers/rules";
import { forgetPhotos } from "../ui/usePhoto";
import { LessonCard } from "../ui/LessonCard";
import { CSS } from "../ui/style";
import { GUESTS, SLOTS, build, card, dayCards, openCard, setup } from "./booking-tabs-harness";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
});

/** Tailwind's look-alike class names; the card is styled by ui/style.ts only. */
const TAILWIND = /^(text|bg|flex-|grid-|p[xytrbl]?-|m[xytrbl]?-|rounded|border-|size-|w-|h-|min-|max-|gap-|items-|justify-|shrink|truncate|sr-only|font-|tracking|leading|dark:|hover:)/;

describe("closed", () => {
  test("the row: status dot, the time range under its day, a person icon per person, the sport, and no $ amount", () => {
    setup();
    const lessons = screen.getByRole("region", { name: "Lessons" });
    const heads = within(lessons).getAllByRole("button", { expanded: false });
    expect(heads).toHaveLength(3);
    expect(heads[0].className).toBe("lch");
    expect(heads[0].querySelector(".sd")?.getAttribute("data-st")).toBe("paid");
    expect(heads[1].querySelector(".sd")?.getAttribute("data-st")).toBe("booked");
    expect(heads[0].closest(".lc")).toBe(dayCards("Tue 5 Jan")[0]);
    const time = heads[0].querySelector(".tm")!;
    expect(time.textContent).toBe("10:00 to 12:00");
    expect(heads[0].textContent).not.toContain("Tue 5 Jan");
    expect(within(heads[0]).getByRole("img", { name: "2 people" }).querySelectorAll("svg")).toHaveLength(2);
    expect(within(heads[0]).getByText("SNB").className).toBe("chip");
    expect(heads[1].textContent).toContain("SKI");
    expect(heads[1].textContent).toContain("Booked");
    expect(lessons.textContent).not.toMatch(/\$\d/);
  });

  test("inside a day the closed card shows the time range, not the date", () => {
    const row = build(GUESTS, SLOTS);
    const draw = (start: string | null, inDay: boolean) => {
      cleanup();
      render(<LessonCard lesson={{ ...row.slots[0], start }} money={row.money.lessons[0]} row={row as never} rules={TEST_RULES} open={false} inDay={inDay} onToggle={vi.fn()} save={vi.fn()} addPerson={vi.fn()} onAdded={vi.fn()} />);
      return document.querySelector(".lch") as HTMLElement;
    };
    let head = draw("10:00", true);
    expect(head.querySelector(".tm")!.textContent).toBe("10:00 to 12:00");
    expect(head.textContent).not.toContain("Tue 5 Jan");
    expect(head.querySelector("b")).toBeNull();
    expect(draw(null, true).querySelector(".tm")!.textContent).toBe("time not set");
    head = draw("10:00", false);
    expect(within(head).getByText("Tue 5 Jan").tagName).toBe("B");
    expect(head.querySelector(".tm")!.textContent).toBe("10:00");
    // without the date the header has one column fewer
    expect(CSS).toContain(".lessons .lc.inday .lch{grid-template-columns:11px minmax(0,1fr) auto auto}");
  });

  test("a requested lesson with no date or time says so", () => {
    setup({ slots: [{ id: "l1", date: null, start: null, status: "requested", sport: "ski", guests: ["g1"] }] });
    expect(card("date not set").textContent).toContain("time not set");
    expect(screen.getByRole("heading", { level: 3, name: /No date yet/ })).toBeTruthy();
  });

  test("a cancelled lesson's time is struck", () => {
    setup({ slots: [{ ...SLOTS[1], status: "cancelled" }] });
    const head = card("Wed 6 Jan");
    expect(head.querySelector(".tm")!.className).toContain("struck");
    expect(head.querySelector(".sd")?.getAttribute("data-st")).toBe("cancelled");
  });

  test("each status has its dot: orange ring, orange, green, dull green, dull green ring, gray", () => {
    const want = { requested: "border:2.5px solid var(--org)", offered: "background:var(--org)", booked: "background:var(--go)", done: "background:var(--done)", paid: "border:2.5px solid var(--done)", cancelled: "background:var(--off)" };
    for (const [st, look] of Object.entries(want)) expect(CSS).toContain(`.lessons .sd[data-st=${st}]{${look}`);
  });

  test("the card is styled by the stylesheet, not Tailwind classes", () => {
    setup();
    openCard("Wed 6 Jan");
    const all = Array.from(document.querySelectorAll(".lc, .lc *"));
    expect(all.length).toBeGreaterThan(20);
    for (const el of all) for (const c of Array.from(el.classList)) expect(c).not.toMatch(TAILWIND);
    expect(CSS).toMatch(/\.lessons \.lc\{[^}]*background:var\(--card\)/);
  });
});

describe("status, sport, date and time", () => {
  test('"Status and sport": two selects; changing status sends slots with the new status and the baseHash', async () => {
    const { first, last } = setup();
    const body = openCard("Wed 6 Jan");
    expect(within(body).getByText("Status and sport").className).toBe("lab");
    const status = within(body).getByRole("combobox", { name: "Status" }) as HTMLSelectElement;
    const sport = within(body).getByRole("combobox", { name: "Sport" }) as HTMLSelectElement;
    expect(status.tagName).toBe("SELECT");
    expect(status.closest(".sel")?.querySelector(".sd")?.getAttribute("data-st")).toBe("booked");
    expect(status.value).toBe("booked");
    expect(Array.from(status.options).map((o) => o.text)).toEqual(["Requested", "Offered", "Booked", "Done", "Paid", "Cancelled"]);
    expect(sport.value).toBe("ski");
    expect(Array.from(sport.options).map((o) => o.text)).toEqual(["Ski", "Snowboard"]);
    fireEvent.change(status, { target: { value: "done" } });
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")?.status).toBe("done"));
    expect(last().baseHash).toBe(partHash(first));
    expect(last().patch.guests).toEqual(first.guests);
  });

  test("changing the sport saves it", async () => {
    const { last } = setup();
    fireEvent.change(within(openCard("Wed 6 Jan")).getByRole("combobox", { name: "Sport" }), { target: { value: "snowboard" } });
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")?.sport).toBe("snowboard"));
  });

  test("status and date boxes share the row's room; the sport and time boxes are the same fixed width", () => {
    setup();
    const body = openCard("Wed 6 Jan");
    const box = (name: string) => within(body).getByRole("combobox", { name }).closest(".two > *")!;
    expect(box("Sport").className).toContain("w");
    expect(box("Start time").className).toContain("w");
    expect(box("Status").classList.contains("w")).toBe(false);
    expect(within(body).getByLabelText("Date").classList.contains("w")).toBe(false);
    expect(CSS).toContain(".lessons .two>.w{flex:0 0 136px}");
  });

  test("no box has bb's own class `dark`: it would turn its words pale in light mode", () => {
    setup();
    expect(openCard("Wed 6 Jan").querySelector(".dark")).toBeNull();
    expect(CSS).toContain(".lessons .inp.fld");
  });

  test("date and time can be changed in the open card; each saves when the box is left", async () => {
    const { last } = setup();
    const body = openCard("Wed 6 Jan");
    const date = within(body).getByLabelText("Date");
    expect(date.getAttribute("type")).toBe("date");
    fireEvent.change(date, { target: { value: "2027-01-09" } });
    fireEvent.blur(date);
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")?.date).toBe("2027-01-09"));
    const time = within(screen.getByRole("group", { name: "Lesson Sat 9 Jan" })).getByLabelText("Start time");
    fireEvent.change(time, { target: { value: "12:00" } });
    fireEvent.blur(time);
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")?.start).toBe("12:00"));
  });

  test('the time select offers the three lessons, as "10:00 to 12:00", and another time; picking one saves it', async () => {
    const { last } = setup();
    const time = within(openCard("Wed 6 Jan")).getByRole("combobox", { name: "Start time" }) as HTMLSelectElement;
    expect(time.tagName).toBe("SELECT");
    const options = Array.from(time.options).map((o) => o.textContent);
    expect(options).toEqual(["Time not set", "10:00 to 12:00", "12:00 to 14:00", "15:00 to 17:00", "Another time"]);
    fireEvent.change(time, { target: { value: "15:00" } });
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")?.start).toBe("15:00"));
  });

  const own = (over: Partial<Lesson> = {}) => [...SLOTS, { id: "l4", date: "2027-01-08", start: "10:30", minutes: 150, status: "booked" as const, sport: "ski" as const, guests: ["g1"], ...over }];
  const timeOf = (body: HTMLElement) => within(body).getByRole("combobox", { name: "Start time" }) as HTMLSelectElement;
  const labels = (el: HTMLSelectElement) => Array.from(el.options, (o) => o.textContent);

  test("a lesson at its own time lists it, and has it picked", () => {
    for (const [slots, label] of [[own(), "10:30 to 13:00"], [own({ start: "10:22", minutes: undefined }), "10:22 to 12:22"], [own({ start: "10:00", minutes: 90 }), "10:00 to 11:30"]] as const) {
      cleanup();
      setup({ slots });
      const time = timeOf(openCard("Fri 8 Jan"));
      expect(labels(time)).toEqual(["Time not set", "10:00 to 12:00", "12:00 to 14:00", "15:00 to 17:00", label, "Another time"]);
      expect(time.selectedOptions[0].textContent).toBe(label);
    }
  });

  test("a length that is the usual one is a usual lesson", () => {
    setup({ slots: own({ start: "10:00", minutes: 120 }) });
    const time = timeOf(openCard("Fri 8 Jan"));
    expect([labels(time).length, time.value]).toEqual([5, "10:00"]);
  });

  test("Another time: a from and a to, saved together", async () => {
    const { last, patches } = setup();
    const body = openCard("Wed 6 Jan");
    fireEvent.change(timeOf(body), { target: { value: "another" } });
    expect(patches()).toHaveLength(0);
    const form = within(body).getByRole("form", { name: "Another time" });
    const [from, to] = ["From", "To"].map((name) => within(form).getByLabelText(name) as HTMLInputElement);
    // It starts from the time it has.
    expect([from.value, to.value]).toEqual(["10:00", "12:00"]);
    fireEvent.change(from, { target: { value: "10:30" } });
    fireEvent.change(to, { target: { value: "10:00" } });
    fireEvent.submit(form);
    expect(within(form).getByRole("alert").textContent).toBe("A lesson must end after it starts");
    fireEvent.change(to, { target: { value: "" } });
    fireEvent.submit(form);
    expect(within(form).getByRole("alert").textContent).toBe("Fill in both times.");
    expect(patches()).toHaveLength(0);
    fireEvent.change(to, { target: { value: "13:00" } });
    fireEvent.submit(form);
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")).toMatchObject({ start: "10:30", minutes: 150 }));
    await waitFor(() => expect(within(body).queryByRole("form", { name: "Another time" })).toBeNull());
    expect(timeOf(body).selectedOptions[0].textContent).toBe("10:30 to 13:00");
  });

  test("Cancel leaves the time as it was", () => {
    const { patches } = setup();
    const body = openCard("Wed 6 Jan");
    fireEvent.change(timeOf(body), { target: { value: "another" } });
    fireEvent.click(within(within(body).getByRole("form", { name: "Another time" })).getByRole("button", { name: "Cancel" }));
    expect(within(body).queryByRole("form", { name: "Another time" })).toBeNull();
    expect([timeOf(body).value, patches().length]).toEqual(["10:00", 0]);
  });

  test("picking a usual start makes it a usual lesson again", async () => {
    const { last } = setup({ slots: own() });
    fireEvent.change(timeOf(openCard("Fri 8 Jan")), { target: { value: "12:00" } });
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l4")?.start).toBe("12:00"));
    expect(last().patch.slots?.find((s) => s.id === "l4")).not.toHaveProperty("minutes");
  });

  test("a lesson with no time offers one Time not set, no Pick...", () => {
    setup({ slots: [...SLOTS, { id: "l4", date: null, start: null, status: "requested", sport: "ski", guests: ["g1"] }] });
    const body = openCard("date not set");
    const options = Array.from((within(body).getByRole("combobox", { name: "Start time" }) as HTMLSelectElement).options).map((o) => o.textContent);
    expect(options.filter((o) => o === "Time not set")).toHaveLength(1);
    expect(options).not.toContain("Pick...");
  });

  test("I3: typing a date fires a change per digit; only the date in the box when it is left is saved, with no wait message", async () => {
    const { patches, report } = setup();
    const date = within(openCard("Wed 6 Jan")).getByLabelText("Date") as HTMLInputElement;
    fireEvent.change(date, { target: { value: "2027-01-01" } });
    fireEvent.change(date, { target: { value: "2027-01-12" } });
    expect(patches()).toHaveLength(0);
    expect(date.value).toBe("2027-01-12");
    fireEvent.blur(date);
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0].patch.slots?.find((s) => s.id === "l2")?.date).toBe("2027-01-12");
    expect(report).not.toHaveBeenCalled();
    // Leaving the box with nothing changed saves nothing.
    fireEvent.blur(within(screen.getByRole("group", { name: "Lesson Tue 12 Jan" })).getByLabelText("Start time"));
    await act(async () => {});
    expect(patches()).toHaveLength(1);
  });
});

describe("who's on this lesson", () => {
  test("one row per person: initials, name, level (or Level not set), a remove x; no WhatsApp numbers", () => {
    setup();
    const body = openCard("Wed 6 Jan");
    const label = within(body).getByText("Who's on this lesson").closest(".lab")!;
    expect(within(label as HTMLElement).getByRole("button", { name: "+ Add" }).className).toBe("plus");
    const rows = Array.from(body.querySelectorAll(".lcp"));
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector(".av")?.textContent).toBe("MT");
    expect(rows[0].querySelector(".pn")?.textContent).toBe("Maya TorresBeginner");
    expect(rows[1].querySelector(".pn")?.textContent).toBe("Daniel KimLevel not set");
    expect(within(rows[1] as HTMLElement).getByRole("button", { name: "Take Daniel Kim off this lesson" }).className).toBe("xb");
    expect(body.textContent).not.toContain("+1555");
    expect(body.textContent).not.toContain("WhatsApp");
  });

  test("a long name wraps inside its own row", () => {
    const long: Guest[] = [GUESTS[0], { id: "g2", name: "Benedikt Oberhollenzer-Wattenberg", whatsapp: null, level: "first-time" }];
    setup({ guests: long, slots: [{ ...SLOTS[1], guests: ["g1", "g2"] }] });
    const row = within(openCard("Wed 6 Jan")).getByText("Benedikt Oberhollenzer-Wattenberg").closest(".lcp")!;
    expect(row.querySelector(".av")?.textContent).toBe("BO");
    expect(row.textContent).toContain("First time");
    expect(CSS).toMatch(/\.lessons \.lcp \.pn\{[^}]*white-space:normal;overflow-wrap:anywhere/);
  });

  test("x takes a person off; + Add lists the others; adding a number looks up the name", async () => {
    const { last, call } = setup({ names: { "+999 555 12 34 56": "Anna Smith" } });
    let body = openCard("Wed 6 Jan");
    expect(within(body).getByText("Beginner")).toBeTruthy();
    fireEvent.click(within(body).getByRole("button", { name: "Take Daniel Kim off this lesson" }));
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")?.guests).toEqual(["g1"]));
    body = screen.getByRole("group", { name: "Lesson Wed 6 Jan" });
    fireEvent.click(within(body).getByRole("button", { name: "+ Add" }));
    expect(within(body).getByRole("button", { name: "Done" })).toBeTruthy();
    expect(within(body).getByRole("button", { name: "Put Daniel Kim on this lesson" })).toBeTruthy();
    expect(within(body).getByRole("button", { name: "Put Sam on this lesson" })).toBeTruthy();
    fireEvent.change(within(body).getByPlaceholderText("New: name or number"), { target: { value: "+999 555 12 34 56" } });
    fireEvent.click(within(body).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("name_lookup", { phone: "+999 555 12 34 56" }));
    await waitFor(() => expect(last().patch.guests?.at(-1)).toEqual({ id: "g4", name: "Anna Smith", whatsapp: "+999 555 12 34 56", level: null }));
    expect(last().patch.slots?.find((s) => s.id === "l2")?.guests).toEqual(["g1", "g4"]);
  });

  test("putting someone already on the booking on this lesson saves it", async () => {
    const { last } = setup();
    const body = openCard("Wed 6 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "+ Add" }));
    fireEvent.click(within(body).getByRole("button", { name: "Put Sam on this lesson" }));
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")?.guests).toEqual(["g1", "g2", "g3"]));
  });

  test('a 4th person is the last: + Add becomes "4 max"', () => {
    const four = [...GUESTS, { id: "g4", name: "Ana", whatsapp: null, level: null }];
    setup({ guests: four, slots: [{ ...SLOTS[0], guests: ["g1", "g2", "g3", "g4"] }] });
    const body = openCard("Tue 5 Jan");
    expect(within(body).queryByRole("button", { name: "+ Add" })).toBeNull();
    expect(within(body).getByText("4 max")).toBeTruthy();
  });

  test('with a 2-column price table, the 2nd person is the last: "2 max"', () => {
    const two: Rules = { ...TEST_RULES, tiers: TEST_RULES.tiers.map((t) => ({ ...t, byPeople: t.byPeople.slice(0, 2) })), maxPeople: 2 };
    setup({ rules: two });
    const body = openCard("Wed 6 Jan");
    expect(within(body).queryByRole("button", { name: "+ Add" })).toBeNull();
    expect(within(body).getByText("2 max")).toBeTruthy();
  });
});

describe("price", () => {
  const row = (body: HTMLElement) => body.querySelector(".price") as HTMLElement;
  const box = (body: HTMLElement) => within(body).getByRole("textbox", { name: "Price" }) as HTMLInputElement;
  const type = (body: HTMLElement, text: string) => {
    fireEvent.change(box(body), { target: { value: text } });
    fireEvent.blur(box(body));
  };
  const lesson = () => screen.getByRole("group", { name: "Lesson Wed 6 Jan" });

  test('closed: "This lesson", "price list, 2 people", the amount and a "Change price" pencil; no box until it is tapped', () => {
    setup();
    const body = openCard("Wed 6 Jan");
    expect(within(body).getByText("Price").className).toBe("lab");
    expect(row(body).textContent).toBe("This lessonprice list, 2 people$130");
    expect(row(body).classList.contains("own")).toBe(false);
    const pen = within(body).getByRole("button", { name: "Change price" });
    expect(pen.className).toBe("pb");
    expect(pen.getAttribute("aria-expanded")).toBe("false");
    expect(within(body).queryByRole("textbox", { name: "Price" })).toBeNull();
  });

  test("another currency: the amount, the box and the list price read in it; its code sits after the box", () => {
    setup({ rules: FRIEND_RULES });
    const body = openCard("Wed 6 Jan");
    expect(row(body).querySelector(".amt")?.textContent).toMatch(/^\d+ GEL$/);
    fireEvent.click(within(body).getByRole("button", { name: "Change price" }));
    const pin = box(body).closest("label") as HTMLElement;
    expect(pin.lastElementChild?.textContent).toBe("GEL");
    expect(pin.textContent).not.toContain("$");
    expect(within(body).getByText(/^price list says \d+ GEL$/)).toBeTruthy();
  });

  test("USD: the $ sits before the box", () => {
    setup();
    const body = openCard("Wed 6 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "Change price" }));
    expect((box(body).closest("label") as HTMLElement).firstElementChild?.textContent).toBe("$");
  });

  test('the pencil opens one Price box for the whole lesson, "price list says $130" and Done; Done closes it', () => {
    setup();
    const body = openCard("Wed 6 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "Change price" }));
    expect(within(body).getByRole("button", { name: "Change price" }).getAttribute("aria-expanded")).toBe("true");
    expect(box(body).value).toBe("130");
    expect(within(body).getAllByRole("textbox", { name: /price/i })).toHaveLength(1);
    expect(within(body).getByText("3+ lessons rate")).toBeTruthy();
    expect(within(body).getByText("price list says $130")).toBeTruthy();
    expect(within(body).queryByRole("button", { name: "reset" })).toBeNull();
    fireEvent.click(within(body).getByRole("button", { name: "Done" }));
    expect(within(body).queryByRole("textbox", { name: "Price" })).toBeNull();
  });

  test('typing 120 saves price 120; the box and row turn "own" with "price list says $130 · reset"; reset clears it; "abc" shows the error and keeps 130', async () => {
    const { last, patches } = setup();
    let body = openCard("Wed 6 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "Change price" }));
    type(body, "120");
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")?.price).toBe(120));
    body = lesson();
    await waitFor(() => expect(row(body).classList.contains("own")).toBe(true));
    expect(row(body).textContent).toBe("This lessonyour own price$120");
    expect(box(body).closest(".pin")!.classList.contains("own")).toBe(true);
    expect(within(body).getByText(/price list says \$130/).textContent).toBe("price list says $130 · reset");
    fireEvent.click(within(body).getByRole("button", { name: "reset" }));
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")).not.toHaveProperty("price"));
    await waitFor(() => expect(row(lesson()).classList.contains("own")).toBe(false));
    const before = patches().length;
    body = lesson();
    type(body, "abc");
    expect(within(body).getByRole("alert").textContent).toBe("Type a price from 0 to 100000");
    expect(box(body).value).toBe("130");
    expect(patches()).toHaveLength(before);
  });

  test("typing the list price over your own price goes back to the list", async () => {
    const { last } = setup({ slots: [SLOTS[0], { ...SLOTS[1], price: 90 }, SLOTS[2]] });
    const body = openCard("Wed 6 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "Change price" }));
    expect(box(body).value).toBe("90");
    type(body, "130");
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l2")).not.toHaveProperty("price"));
  });

  test("an old file's base price shows as your own price; a new price replaces it", async () => {
    const { last } = setup();
    const body = openCard("Thu 7 Jan");
    expect(row(body).classList.contains("own")).toBe(true);
    expect(row(body).textContent).toBe("This lessonyour own price$150");
    fireEvent.click(within(body).getByRole("button", { name: "Change price" }));
    type(body, "140");
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l3")).toMatchObject({ price: 140 }));
    expect(last().patch.slots?.find((s) => s.id === "l3")).not.toHaveProperty("base");
  });

  test("with one person: price list, 1 person, the 1 person price in the box", () => {
    setup({ slots: [{ ...SLOTS[1], guests: ["g1"] }] });
    const body = openCard("Wed 6 Jan");
    expect(row(body).textContent).toBe("This lessonprice list, 1 person$110");
    fireEvent.click(within(body).getByRole("button", { name: "Change price" }));
    expect(within(body).getByText("standard rate")).toBeTruthy();
    expect(box(body).value).toBe("110");
  });

  test("with no one on it: the price asks who is on it and has no pencil", () => {
    setup({ slots: [{ ...SLOTS[1], guests: [] }] });
    const body = openCard("Wed 6 Jan");
    expect(within(body).getByText("Add who is on this lesson.")).toBeTruthy();
    expect(within(body).queryByRole("button", { name: "Change price" })).toBeNull();
  });
});

describe("meeting point and the rest", () => {
  test('the meeting point shows with a "Change meeting point" pencil that opens a box, and saves', async () => {
    const { last } = setup();
    const body = openCard("Tue 5 Jan");
    expect(within(body).getByText("Meeting point").className).toBe("lab");
    expect(within(body).getByText("Gondola 1, bottom station")).toBeTruthy();
    const pen = within(body).getByRole("button", { name: "Change meeting point" });
    expect(pen.className).toBe("pb");
    fireEvent.click(pen);
    fireEvent.change(within(body).getByRole("textbox", { name: "Meeting point" }), { target: { value: "Top station" } });
    fireEvent.click(within(body).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(last().patch.slots?.find((s) => s.id === "l1")?.meeting_point).toBe("Top station"));
  });

  test("no meeting point says Not set; Cancel closes the box without saving", () => {
    const { patches } = setup();
    const body = openCard("Wed 6 Jan");
    expect(within(body).getByText("Not set").className).toBe("quiet");
    fireEvent.click(within(body).getByRole("button", { name: "Change meeting point" }));
    fireEvent.click(within(body).getByRole("button", { name: "Cancel" }));
    expect(within(body).queryByRole("textbox", { name: "Meeting point" })).toBeNull();
    expect(patches()).toHaveLength(0);
  });

  test("+ Another lesson this day adds one 2 hours later with the same people", async () => {
    const { last } = setup();
    const body = openCard("Tue 5 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "+ Another lesson this day" }));
    await waitFor(() => expect(last().patch.slots).toHaveLength(4));
    expect(last().patch.slots?.[3]).toMatchObject({ id: "l4", date: "2027-01-05", start: "12:00", sport: "snowboard", guests: ["g1", "g2"], meeting_point: "Gondola 1, bottom station" });
  });

  test("+ Add in Lessons adds a Requested lesson with no date and opens it", async () => {
    const { last } = setup();
    fireEvent.click(within(screen.getByRole("region", { name: "Lessons" })).getByRole("button", { name: "+ Add a lesson" }));
    await waitFor(() => expect(last().patch.slots?.[3]).toMatchObject({ id: "l4", date: null, start: null, status: "requested", sport: "snowboard", guests: ["g1"] }));
    await waitFor(() => expect(screen.getByRole("group", { name: "Lesson date not set" })).toBeTruthy());
  });

  test("Delete lesson needs two taps", async () => {
    const { patches, last } = setup();
    const body = openCard("Wed 6 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "Delete lesson" }));
    expect(patches()).toHaveLength(0);
    fireEvent.click(within(body).getByRole("button", { name: "Tap again to delete this lesson" }));
    await waitFor(() => expect(last().patch.slots?.map((s) => s.id)).toEqual(["l1", "l3"]));
  });

  test("closing the card resets the delete confirmation", () => {
    setup();
    const body = openCard("Wed 6 Jan");
    fireEvent.click(within(body).getByRole("button", { name: "Delete lesson" }));
    fireEvent.click(card("Wed 6 Jan"));
    fireEvent.click(card("Wed 6 Jan"));
    expect(within(screen.getByRole("group", { name: "Lesson Wed 6 Jan" })).getByRole("button", { name: "Delete lesson" })).toBeTruthy();
  });
});

describe("slots for commission and the calendar", () => {
  const show = (extra: { underPrice?: ReactNode; underMeet?: ReactNode }) => {
    const row = build(GUESTS, SLOTS);
    render(<LessonCard lesson={row.slots[1]} money={row.money.lessons[1]} row={row} rules={TEST_RULES} open onToggle={vi.fn()} save={vi.fn(async () => true)} addPerson={vi.fn(async () => true)} onAdded={vi.fn()} {...extra} />);
    return screen.getByRole("group", { name: "Lesson Wed 6 Jan" });
  };
  const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  test("underPrice sits under the price, before the meeting point; underMeet under the meeting point, before the footer", () => {
    const body = show({ underPrice: <p data-testid="cut">cut</p>, underMeet: <p data-testid="cal">cal</p> });
    const cut = screen.getByTestId("cut");
    const cal = screen.getByTestId("cal");
    expect(after(body.querySelector(".price")!, cut)).toBe(true);
    expect(after(cut, within(body).getByText("Meeting point"))).toBe(true);
    expect(after(body.querySelector(".mp")!, cal)).toBe(true);
    expect(after(cal, body.querySelector(".lcf")!)).toBe(true);
  });

  test("with no slots given, nothing is drawn for them", () => {
    const body = show({});
    const meet = within(body).getByText("Meeting point");
    expect(meet.previousElementSibling?.classList.contains("price")).toBe(true);
    expect(body.querySelector(".mp")!.nextElementSibling?.classList.contains("lcf")).toBe(true);
  });
});

describe("the heads-up lines", () => {
  test("the card lists the lesson's heads-up lines, without the calendar-unread line", () => {
    const row = build(GUESTS, SLOTS);
    row.headsUp = {
      l2: [
        { kind: "same-time", text: "Anna Berg, 10:00 (1 lesson, offered)", bookingId: "anna" },
        { kind: "blocked", text: "Weekend" },
        { kind: "unchecked", text: "Couldn't check your calendar" },
      ],
    };
    render(<LessonCard lesson={row.slots[1]} money={row.money.lessons[1]} row={row} rules={TEST_RULES} open onToggle={() => undefined} save={async () => true} addPerson={async () => true} onAdded={() => undefined} />);
    const body = screen.getByRole("group", { name: "Lesson Wed 6 Jan" });
    const first = within(body).getByText("Same time: Anna Berg, 10:00 (1 lesson, offered)");
    for (const line of [first, within(body).getByText("Blocked: Weekend")]) expect(line.className).toBe("quiet calwhy");
    expect(within(body).queryByText(/Couldn't check/)).toBeNull();
    expect(within(body).getByLabelText("Date").compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
