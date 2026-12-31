// @vitest-environment jsdom
// The booking's Lessons, People and Notes tabs (they replace the contact page). Every
// case is reached through the tabs of BookingDetail, with the route held in
// state as the page does: a tab tap changes the view. The lesson card's own
// cases are in lesson-card.test.tsx.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { type Booking, type Lesson } from "../src/booking";
import type { View } from "../src/route";
import type { FoundPerson } from "../src/people";
import { forgetPhotos } from "../ui/usePhoto";
import { CSS } from "../ui/style";
import { CHAT, GUESTS, SLOTS, Tabs, build, card, dayCards, dayName, head, openCard, panel, sections, setup, toTab } from "./booking-tabs-harness";
import { FRIEND_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
});

describe("layout", () => {
  test("each tab holds its own sections in order; there is no Booking section, no status select outside a lesson, no dates wanted", () => {
    // The header names the booking. Money and Lessons are the Lessons tab; the number and People the People tab; Notes its own tab.
    setup();
    expect(within(head()).getByText("Maya Torres")).toBeTruthy();
    const none = () => {
      expect(screen.queryByText(/Booking/)).toBeNull();
      expect(screen.queryByText(/Dates wanted/i)).toBeNull();
      expect(screen.queryAllByRole("combobox")).toHaveLength(0);
    };
    expect(sections()).toEqual(["Money", "Lessons"]);
    none();
    toTab(/^People/);
    expect(sections()).toEqual(["Contact", "People"]);
    none();
    toTab(/^Notes/);
    expect(sections()).toEqual(["Notes"]);
    none();
  });

  test("the People tab has the number and WhatsApp; the Chat tab goes back, the header's Agent opens the Agent", () => {
    const { go } = setup({ view: "people" });
    const contact = screen.getByRole("region", { name: "Contact" });
    expect(within(contact).getByText("+15550100101")).toBeTruthy();
    expect(within(contact).getByRole("link", { name: /WhatsApp/ }).getAttribute("href")).toBe("https://wa.me/15550100101");
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    expect(go).toHaveBeenLastCalledWith("chat");
    const dispatch = within(head()).getByRole("button", { name: /Agent/ }) as HTMLButtonElement;
    expect(dispatch.disabled).toBe(false);
    fireEvent.click(dispatch);
    expect(go).toHaveBeenLastCalledWith("dispatch");
  });

  test("a booking whose lessons are ski and snowboard shows both tags in the header", () => {
    setup();
    expect(within(head()).getByText("SKI")).toBeTruthy();
    expect(within(head()).getByText("SNB")).toBeTruthy();
  });
});

describe("look", () => {
  test("the WhatsApp photo shows in the header and on that person's card; others keep initials", async () => {
    setup({ view: "people" });
    await waitFor(() => expect(head().querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,/9j/MAYA"));
    const people = screen.getByRole("region", { name: "People" });
    await waitFor(() => expect(within(people).getByRole("button", { name: /^Maya Torres/ }).querySelector("img")).not.toBeNull());
    expect(within(people).getByRole("button", { name: /^Daniel Kim/ }).querySelector("img")).toBeNull();
  });

  test("sections are spaced by the tab body, not lines or margins of their own", () => {
    // Each section is a direct child of .tabp, whose gap spaces them; no section adds a margin or a line.
    setup();
    expect(CSS).toMatch(/\.lessons \.tabp\{display:flex;flex-direction:column;gap:14px;/);
    const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].split(",").map((x) => x.trim()), body: m[2] }));
    const check = () => {
      const all = Array.from(panel().querySelectorAll("section[aria-label]"));
      expect(all.length).toBeGreaterThan(0);
      for (const s of all) {
        expect((s.parentElement as HTMLElement).classList.contains("tabp")).toBe(true);
        expect(s.className).not.toMatch(/\b(m[tbxylr]?|border(-[tbyxlr])?)-/);
        for (const c of Array.from(s.classList)) {
          const own = rules.filter((r) => r.sel.some((x) => new RegExp(`(^|[ >])(section)?\\.${c}$`).test(x)));
          for (const r of own) expect(r.body).not.toMatch(/(^|;)\s*(margin(-\w+)?|border(-(top|bottom|left|right|block|inline))?)\s*:/);
        }
      }
    };
    check();
    toTab(/^People/);
    check();
    toTab(/^Notes/);
    check();
  });

  test("lesson and people cards are filled, not only outlined", () => {
    setup();
    expect(document.getElementById("lesson-l1")!.className).toBe("lc inday");
    expect(CSS).toMatch(/\.lessons \.lc\{[^}]*background:var\(--card\)/);
    toTab(/^People/);
    expect(screen.getByRole("button", { name: /^Sam/ }).closest(".pc")).not.toBeNull();
    expect(CSS).toMatch(/\.lessons \.pc\{[^}]*background:var\(--card\)/);
  });
});

describe("money", () => {
  test('Money is folded to "$280 / $410"; opening shows one line per lesson as "Jan 5 · 2ppl" and Total, Paid, Due', () => {
    setup();
    const fold = screen.getByRole("button", { name: /^Money/ });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(fold.textContent?.replace(/\s+/g, " ")).toContain("$280 / $410");
    fireEvent.click(fold);
    const money = screen.getByRole("region", { name: "Money" });
    const lines = within(money).getAllByRole("button", { name: /ppl/ });
    expect(lines.map((l) => l.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Jan 5 · 2ppl $130 ›", "Jan 6 · 2ppl $130 ›", "Jan 7 · 2ppl $150 ›"]);
    expect(within(money).getByText("Total").parentElement?.textContent).toContain("$410");
    expect(within(money).getByText(/^Paid/).parentElement?.textContent).toContain("$130");
    expect(within(money).getByText("Due").parentElement?.textContent).toContain("$280");
  });

  test("in another currency, the header, the fold and every line read in it, with no $", () => {
    setup({ focus: "money", rules: FRIEND_RULES });
    const money = screen.getByRole("region", { name: "Money" });
    expect(screen.getByRole("button", { name: /^Money/ }).textContent?.replace(/\s+/g, " ")).toMatch(/\d+ GEL \/ \d+ GEL/);
    expect(within(money).getAllByRole("button", { name: /ppl/ }).every((l) => / GEL /.test(l.textContent ?? ""))).toBe(true);
    expect(money.textContent).not.toContain("$");
    expect(document.querySelector(".bline .meta b")?.textContent).toMatch(/^\d+ GEL$/);
  });

  test("focus money opens it; a cancelled lesson is struck and not counted", () => {
    setup({ focus: "money", slots: [...SLOTS, { id: "l4", date: "2027-01-08", start: "10:00", status: "cancelled", sport: "ski", guests: ["g1"] }] });
    const money = screen.getByRole("region", { name: "Money" });
    const cancelled = within(money).getByRole("button", { name: /Jan 8/ });
    expect(cancelled.className).toContain("line-through");
    expect(within(money).getByText("Total").parentElement?.textContent).toContain("$410");
  });

  test("tapping a money line opens that lesson's card", () => {
    setup({ focus: "money" });
    fireEvent.click(within(screen.getByRole("region", { name: "Money" })).getByRole("button", { name: /Jan 6/ }));
    expect(card("Wed 6 Jan").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "Lesson Wed 6 Jan" })).toBeTruthy();
  });
});

describe("people", () => {
  test("People: tapping a card opens the form; Save sends the guest change; the main client has no Remove line; removing another takes them off every lesson", async () => {
    const { last } = setup({ view: "people" });
    const people = screen.getByRole("region", { name: "People" });
    const maya = within(people).getByRole("button", { name: /^Maya Torres/ });
    expect(maya.textContent).toContain("3 lessons");
    expect(within(people).getByRole("link", { name: "WhatsApp Maya Torres" }).getAttribute("href")).toBe("https://wa.me/15550100101");
    expect(within(people).getByRole("button", { name: /^Sam/ }).textContent).toContain("no WhatsApp number");
    // Orange is only money owed or due: a missing number is quiet.
    expect(within(people).getByRole("button", { name: /^Sam/ }).innerHTML).not.toMatch(/amber|warn/);
    fireEvent.click(maya);
    let form = screen.getByRole("form", { name: "Edit Maya Torres" });
    expect(within(form).queryByRole("button", { name: /Take off/ })).toBeNull();
    expect(within(form).queryByRole("button", { name: "Make lead" })).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "Edit Maya Torres" })).toBeNull();

    fireEvent.click(within(people).getByRole("button", { name: /^Daniel Kim/ }));
    form = screen.getByRole("form", { name: "Edit Daniel Kim" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Dan Kim" } });
    fireEvent.change(within(form).getByLabelText("Level"), { target: { value: "intermediate" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(last().patch.guests?.[1]).toEqual({ id: "g2", name: "Dan Kim", whatsapp: "+15550100177", level: "intermediate" }));

    fireEvent.click(within(screen.getByRole("region", { name: "People" })).getByRole("button", { name: /^Sam/ }));
    form = screen.getByRole("form", { name: "Edit Sam" });
    fireEvent.click(within(form).getByRole("button", { name: "Take off Sam" }));
    await waitFor(() => expect(last().patch.guests?.map((g) => g.id)).toEqual(["g1", "g2"]));
    expect(last().patch.slots?.find((s) => s.id === "l3")?.guests).toEqual(["g1"]);
  });

  test("I1: Save on an open person card sends only what was changed there, so a number added meanwhile is kept", async () => {
    const { last, landed } = setup({ view: "people" });
    fireEvent.click(within(screen.getByRole("region", { name: "People" })).getByRole("button", { name: /^Sam/ }));
    // While the card is open an agent adds Sam's number.
    landed(GUESTS.map((g) => (g.id === "g3" ? { ...g, whatsapp: "+999555000111" } : g)), SLOTS);
    const form = screen.getByRole("form", { name: "Edit Sam" });
    fireEvent.change(within(form).getByLabelText("Level"), { target: { value: "advanced" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(last().patch.guests?.[2]).toEqual({ id: "g3", name: "Sam", whatsapp: "+999555000111", level: "advanced" }));
  });

  test("+ Add in People takes a name or a number", async () => {
    const { last } = setup({ names: {}, view: "people" });
    const people = screen.getByRole("region", { name: "People" });
    fireEvent.click(within(people).getByRole("button", { name: "+ Add" }));
    fireEvent.change(await within(people).findByPlaceholderText("Name or WhatsApp number"), { target: { value: "Lia" } });
    fireEvent.click(within(people).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(last().patch.guests?.at(-1)).toEqual({ id: "g4", name: "Lia", whatsapp: null, level: null }));
    fireEvent.click(within(screen.getByRole("region", { name: "People" })).getByRole("button", { name: "+ Add" }));
    fireEvent.change(await within(screen.getByRole("region", { name: "People" })).findByPlaceholderText("Name or WhatsApp number"), { target: { value: "+999 555 00 00 00" } });
    fireEvent.click(within(screen.getByRole("region", { name: "People" })).getByRole("button", { name: "Add" }));
    // No Mac found a name: the number stands in for it until one is typed.
    await waitFor(() => expect(last().patch.guests?.at(-1)).toEqual({ id: "g5", name: "+999 555 00 00 00", whatsapp: "+999 555 00 00 00", level: null }));
  });
});

describe("lead and past people (2f)", () => {
  test("People tab: Make lead on non-leads, Take off on non-leads, past people faded with no buttons", async () => {
    const row = pb(
      "maya-torres-2027-01",
      `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: "+15550100101"\nsport: "snowboard"\nguests: ${JSON.stringify(GUESTS)}\nslots: ${JSON.stringify(SLOTS)}\npast_guests: [{"id":"g4","name":"Nino","whatsapp":"+999555000004"}]\n---\n\n## Notes\n`,
    );
    const call = vi.fn(async (method: string): Promise<unknown> => (method === "lead_set" ? row : method === "photo_get" ? { photo: null } : method === "chat_read" ? CHAT : null));
    const refetch = vi.fn();
    render(<Tabs row={row} call={call} report={vi.fn()} refetch={refetch} go={vi.fn()} start="people" />);
    const people = screen.getByRole("region", { name: "People" });
    expect(within(people).getByRole("button", { name: /^Maya Torres/ }).textContent).toContain("Lead");

    fireEvent.click(within(people).getByRole("button", { name: /^Maya Torres/ }));
    let form = screen.getByRole("form", { name: "Edit Maya Torres" });
    expect(within(form).queryByRole("button", { name: "Make lead" })).toBeNull();
    expect(within(form).queryByRole("button", { name: /Take off/ })).toBeNull();

    fireEvent.click(within(people).getByRole("button", { name: /^Daniel Kim/ }));
    form = screen.getByRole("form", { name: "Edit Daniel Kim" });
    expect(within(form).getByRole("button", { name: "Take off Daniel" })).toBeTruthy();
    fireEvent.click(within(form).getByRole("button", { name: "Make lead" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("lead_set", { id: "maya-torres-2027-01", guest: "g2" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());

    const past = within(people).getByRole("list", { name: "No longer on this booking" });
    const nino = within(past).getByRole("listitem");
    expect(nino.textContent).toContain("Nino");
    expect(nino.className).toMatch(/opacity/);
    expect(within(nino).queryByRole("button")).toBeNull();
    expect(within(nino).queryByRole("link")).toBeNull();
  });

  test("no past people, no past list", () => {
    setup({ view: "people" });
    expect(screen.queryByRole("list", { name: "No longer on this booking" })).toBeNull();
  });
});

describe("saving", () => {
  test("a refused save (stale baseHash) reports the message and refetches", async () => {
    const { report, refetch } = setup({ refuse: "This booking changed while you were editing. Your change was not saved; the page now shows the latest." });
    const body = openCard("Wed 6 Jan");
    fireEvent.change(within(body).getByRole("combobox", { name: "Status" }), { target: { value: "paid" } });
    await waitFor(() => expect(report).toHaveBeenCalled());
    expect(String(report.mock.calls[0][0].message)).toContain("changed while you were editing");
    expect(refetch).toHaveBeenCalled();
  });

  test("a note is added under Notes", async () => {
    const { call } = setup({ view: "notes" });
    const notes = screen.getByRole("region", { name: "Notes" });
    expect(within(notes).getByText("2026-12-17: Referred by Sam.")).toBeTruthy();
    fireEvent.change(within(notes).getByRole("textbox", { name: "Add a note" }), { target: { value: "Paid by PayPal" } });
    await act(async () => {
      fireEvent.click(within(notes).getByRole("button", { name: "Add" }));
    });
    expect(call).toHaveBeenCalledWith("booking_note", { id: "maya-torres-2027-01", note: "Paid by PayPal" });
  });
});

describe("the Lessons, People and Notes tabs", () => {
  const bare = () =>
    pb("nobody-2027-01", `---\nformat: 2\nclient: "Nobody"\nwhatsapp: null\nsport: null\nguests: [{"id":"g1","name":"Nobody","whatsapp":null,"level":null}]\nslots: []\n---\n`);
  const show = (row: Booking, start: View, money = false) => {
    const call = vi.fn(async (method: string): Promise<unknown> => (method === "chat_read" ? CHAT : method === "photo_get" ? { photo: null } : null));
    const report = vi.fn();
    const go = vi.fn();
    render(<Tabs row={row} call={call} report={report} refetch={vi.fn()} go={go} start={start} money={money} />);
    return { call, report, go };
  };

  test('Lessons: "Needs a look" with the problems comes first when there are any, and not otherwise', () => {
    show(pb("maya-torres-2027-01", `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: "0555 12 34"\nsport: "ski"\nguests: [{"id":"g1","name":"Maya Torres","whatsapp":null,"level":null}]\nslots: []\n---\n`), "lessons");
    const box = within(panel()).getByRole("note");
    expect(box.textContent).toContain("Needs a look");
    expect(box.textContent).toContain("The WhatsApp number has no country code.");
    expect(panel().querySelector(".tabp")!.firstElementChild).toBe(box);
    expect(within(head()).getByRole("img", { name: "Needs a look" })).toBeTruthy();
    cleanup();
    setup();
    expect(screen.queryByText("Needs a look")).toBeNull();
  });

  test("an old-format file: Needs a look says so, and an edit is refused with the same words as before", async () => {
    const old = pb("old-timer-2027-01", `---\nclient: "Old Timer"\nwhatsapp: "+15550100101"\nstatus: requested\n---\n\n## Notes\n`);
    expect(old.legacy).toBe(true);
    const { call, report } = show(old, "lessons");
    expect(within(panel()).getByRole("note").textContent).toContain("Old format: run bb lessons migrate");
    fireEvent.click(screen.getByRole("button", { name: "+ Add a lesson" }));
    await waitFor(() => expect(report).toHaveBeenCalled());
    expect(String(report.mock.calls[0][0].message)).toBe("This booking is in the old format. Run bb lessons migrate first.");
    expect(call).not.toHaveBeenCalledWith("booking_patch", expect.anything());
  });

  test("Lessons: Money is a card that opens downward, closed unless the route has money", () => {
    setup();
    const card = within(panel()).getByRole("region", { name: "Money" }).querySelector("details.card") as HTMLDetailsElement;
    expect(card.open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^Money/ }));
    expect(card.open).toBe(true);
    expect(card.querySelector(".opens")).not.toBeNull();
    cleanup();
    setup({ focus: "money" });
    expect((document.querySelector("details.card") as HTMLDetailsElement).open).toBe(true);
  });

  test('Lessons: the cards are in date order whatever the file order, then "+ Add a lesson"', () => {
    setup({ slots: [SLOTS[2], SLOTS[0], SLOTS[1]] });
    const lessons = screen.getByRole("region", { name: "Lessons" });
    const heads = within(lessons).getAllByRole("button", { expanded: false });
    expect(Array.from(lessons.querySelectorAll("[id^=lesson-]")).map((c) => c.id)).toEqual(["lesson-l1", "lesson-l2", "lesson-l3"]);
    expect(Array.from(lessons.querySelectorAll(".ldh"), dayName)).toEqual(["Tue 5 Jan", "Wed 6 Jan", "Thu 7 Jan"]);
    const plus = within(lessons).getByRole("button", { name: "+ Add a lesson" });
    expect(heads[2].compareDocumentPosition(plus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  const FOUR: Lesson[] = [
    { id: "a3", date: "2027-01-23", start: "10:00", status: "booked", sport: "ski", guests: ["g1"] },
    { id: "a1", date: "2027-01-22", start: "10:00", status: "booked", sport: "ski", guests: ["g1"] },
    { id: "a4", date: "2027-01-23", start: "12:00", status: "booked", sport: "ski", guests: ["g1"] },
    { id: "a2", date: "2027-01-22", start: "12:00", status: "booked", sport: "ski", guests: ["g1"] },
  ];
  const headings = () => Array.from(screen.getByRole("region", { name: "Lessons" }).querySelectorAll<HTMLElement>(".cards>.ldh"));
  const days = () => headings().map(dayName);
  const headText = (date: string) => Array.from(headings().find((h) => dayName(h) === date)!.children).map((c) => c.textContent);
  const ids = (date: string) => dayCards(date).map((c) => c.id);

  test("the Lessons tab draws a heading per day, its cards after it, all in one list", () => {
    setup({ slots: FOUR });
    expect(days()).toEqual(["Fri 22 Jan", "Sat 23 Jan"]);
    expect([ids("Fri 22 Jan"), ids("Sat 23 Jan")]).toEqual([["lesson-a1", "lesson-a2"], ["lesson-a3", "lesson-a4"]]);
    expect(headings().map((h) => [h.tagName, h.id])).toEqual([["H3", "day-2027-01-22"], ["H3", "day-2027-01-23"]]);
    expect(headText("Fri 22 Jan")).toEqual(["Fri 22 Jan", "10:00 to 14:00", "2 lessons"]);
    expect(document.querySelectorAll(".cards")).toHaveLength(1);
    for (const c of dayCards("Sat 23 Jan")) {
      expect(c.classList.contains("inday")).toBe(true);
      expect(c.querySelector(".lch")!.getAttribute("aria-describedby")).toBe("day-2027-01-23");
    }
    expect(headings()[0].querySelector("button")).toBeNull();
    expect(CSS).toContain(".lessons .cards>.ldh~.ldh{margin-top:10px}");
    expect(CSS).toContain(".lessons .lc.inday{border-left:3px solid var(--edge)}");
  });

  test('undated lessons come last under "No date yet", + Add a lesson after them', () => {
    setup({ slots: [{ id: "u1", date: null, start: null, status: "requested", sport: "ski", guests: ["g1"] }, FOUR[1]] });
    expect(days()).toEqual(["Fri 22 Jan", "No date yet"]);
    expect(headText("Fri 22 Jan")).toEqual(["Fri 22 Jan", "10:00 to 12:00", "1 lesson"]);
    expect(headText("No date yet")).toEqual(["No date yet", "1 lesson"]);
    const plus = screen.getByRole("button", { name: "+ Add a lesson" });
    expect(dayCards("No date yet")[0].compareDocumentPosition(plus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("a cancelled lesson stays in its day, struck through, and is left out of the day's hours and count", () => {
    setup({ slots: [FOUR[1], { ...FOUR[3], status: "cancelled" }] });
    expect(days()).toEqual(["Fri 22 Jan"]);
    expect(ids("Fri 22 Jan")).toEqual(["lesson-a1", "lesson-a2"]);
    expect(headText("Fri 22 Jan")).toEqual(["Fri 22 Jan", "10:00 to 12:00", "1 lesson"]);
    expect(document.querySelector("#lesson-a2 .tm")!.className).toContain("struck");
    expect(document.querySelector("#lesson-a1 .tm")!.className).not.toContain("struck");
  });

  test('a day whose lessons are all cancelled says "cancelled" in place of the hours and count', () => {
    setup({ slots: [{ ...FOUR[1], status: "cancelled" }, { ...FOUR[3], status: "cancelled" }] });
    expect(headText("Fri 22 Jan")).toEqual(["Fri 22 Jan", "cancelled"]);
  });

  test("a card that moves to another day is the same card: still open, typed text kept", async () => {
    const { last } = setup({ slots: [FOUR[1], FOUR[0]] });
    const node = document.getElementById("lesson-a1")!;
    fireEvent.click(node.querySelector(".lch")!);
    fireEvent.click(within(node).getByRole("button", { name: "Change meeting point" }));
    fireEvent.change(within(node).getByRole("textbox", { name: "Meeting point" }), { target: { value: "By the lift" } });
    const date = within(node).getByLabelText("Date");
    fireEvent.change(date, { target: { value: "2027-01-24" } });
    fireEvent.blur(date);
    // as when tabbing on to the start time while the date is being saved
    const time = within(node).getByRole("combobox", { name: "Start time" });
    time.focus();
    await waitFor(() => expect(days()).toEqual(["Sat 23 Jan", "Sun 24 Jan"]));
    expect(document.activeElement).toBe(time);
    expect(last().patch.slots?.find((s) => s.id === "a1")?.date).toBe("2027-01-24");
    expect(dayCards("Sun 24 Jan")[0]).toBe(node);
    expect(node.querySelector(".lch")!.getAttribute("aria-expanded")).toBe("true");
    expect((within(node).getByRole("textbox", { name: "Meeting point" }) as HTMLInputElement).value).toBe("By the lift");
  });

  test('People: the client\'s number and "Open in WhatsApp ↗"; with no number, "no WhatsApp number"; with no country code, the number and "number has no country code"', () => {
    setup({ view: "people" });
    const contact = screen.getByRole("region", { name: "Contact" });
    expect(contact.textContent).toContain("+15550100101");
    expect(within(contact).getByRole("link", { name: "Open in WhatsApp ↗" }).getAttribute("href")).toBe("https://wa.me/15550100101");
    cleanup();
    show(bare(), "people");
    const none = screen.getByRole("region", { name: "Contact" });
    expect(none.textContent).toContain("no WhatsApp number");
    expect(within(none).queryByRole("link")).toBeNull();    expect(none.querySelector(".owe")).toBeNull();
    cleanup();
    show(build([{ ...GUESTS[0], whatsapp: "0555 12 34" }, GUESTS[1]], SLOTS), "people");
    const local = screen.getByRole("region", { name: "Contact" });
    expect(local.textContent).toContain("0555 12 34");
    expect(within(local).getByText("number has no country code").className).toContain("quiet");
    expect(local.textContent).not.toContain("no WhatsApp number");
    expect(within(local).queryByRole("link")).toBeNull();
  });

  test("a booking with nothing yet: every tab says so quietly, with no null, undefined or NaN", () => {
    show(bare(), "lessons");
    const clean = () => {
      const text = document.body.textContent ?? "";
      for (const bad of ["null", "undefined", "NaN"]) expect(text).not.toContain(bad);
    };
    expect(within(panel()).getByText("No lessons yet.")).toBeTruthy();
    clean();
    toTab(/^People/);
    expect(within(panel()).getByRole("button", { name: /^Nobody/ })).toBeTruthy();
    clean();
    toTab(/^Notes/);
    expect(within(panel()).getByText("No notes.")).toBeTruthy();
    clean();
  });
});

describe("the lead's email", () => {
  const openCardOf = (name: RegExp) => fireEvent.click(within(screen.getByRole("region", { name: "People" })).getByRole("button", { name }));
  const save = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: "Save" })));
  const type = (value: string) => fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value } });

  test("only the lead's card has an Email field; it saves through booking_patch, and empty clears it", async () => {
    const { patches } = setup({ view: "people" });
    openCardOf(/^Daniel/);
    expect(screen.queryByRole("textbox", { name: "Email" })).toBeNull();
    openCardOf(/^Maya/);
    type(" maya@icloud.com ");
    await save();
    expect(patches()).toEqual([{ id: "maya-torres-2027-01", patch: { email: "maya@icloud.com" } }]);
    openCardOf(/^Maya/);
    expect((screen.getByRole("textbox", { name: "Email" }) as HTMLInputElement).value).toBe("maya@icloud.com");
    type("");
    await save();
    expect(patches().at(-1)!.patch).toEqual({ email: null });
  });

  test("an address without the shape is not saved, and a plain line says so", async () => {
    const { patches } = setup({ view: "people" });
    openCardOf(/^Maya/);
    type("maya at icloud");
    await save();
    expect(patches()).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe("That doesn't look like an email address.");
  });

  test("a name and an email changed together both save", async () => {
    const { patches } = setup({ view: "people" });
    openCardOf(/^Maya/);
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Maya T" } });
    type("maya@icloud.com");
    await save();
    expect(patches().map((p) => Object.keys(p.patch))).toEqual([["guests", "slots"], ["email"]]);
  });
});

describe("People tab: the WhatsApp picker", () => {
  const found = (over: Partial<FoundPerson>): FoundPerson => ({ name: "Lia Berg", nameKind: "saved", phone: "+999111222", lastAt: null, bookings: [], instructor: null, onThis: false, ...over });
  const people = () => within(screen.getByRole("region", { name: "People" }));
  const plus = () => people().getByRole("button", { name: "+ Add" });
  /** The picker itself: the people's cards under it have the same names. */
  const chats = () => within(screen.getByRole("region", { name: "People" }).querySelector(".ppk") as HTMLElement);
  const open = async (name: RegExp) => {
    fireEvent.click(plus());
    await people().findByRole("searchbox", { name: "Search WhatsApp" });
    fireEvent.click(chats().getByRole("button", { name }));
  };

  test("People tab: a pick adds the person with the number", async () => {
    const { call, last } = setup({ view: "people", people: [found({})] });
    await open(/Lia Berg/);
    expect(call).toHaveBeenCalledWith("people_find", { q: "", booking: "maya-torres-2027-01" });
    expect(people().queryByRole("button", { name: "Booking" })).toBeNull();
    fireEvent.click(people().getByRole("button", { name: "Add" }));
    await waitFor(() => expect(last().patch.guests?.at(-1)).toEqual({ id: "g4", name: "Lia Berg", whatsapp: "+999111222", level: null }));
    await waitFor(() => expect(people().queryByRole("searchbox", { name: "Search WhatsApp" })).toBeNull());
  });

  test("a person already on this booking is tagged and has no Add; addPicked refuses with the words", async () => {
    const tagged = found({ name: "Maya Torres", phone: "+15550100101", onThis: true });
    // A list read before the person was put on: no tag, so addPicked is what refuses.
    const late = found({ name: "Dan", phone: "+15550100177" });
    const { report, patches } = setup({ view: "people", people: [tagged, late] });
    await open(/Maya Torres/);
    expect(chats().getByRole("button", { name: /Maya Torres/ }).parentElement!.querySelector("form")!.textContent).toContain("On this booking");
    expect(people().queryByRole("button", { name: "Add" })).toBeNull();
    fireEvent.click(chats().getByRole("button", { name: /Dan/ }));
    await act(async () => {
      fireEvent.click(people().getByRole("button", { name: "Add" }));
    });
    expect(report).toHaveBeenCalledWith(new Error("Dan is already on this booking."));
    expect(patches()).toEqual([]);
    // The row stays open.
    expect((people().getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Dan");
  });

  test("the same number written another way is already on this booking", async () => {
    const guests = [{ ...GUESTS[0], whatsapp: "00 1 555 010 0101" }, GUESTS[2]];
    const { report, patches } = setup({ view: "people", guests, people: [found({ name: "Maya", phone: "+15550100101" })] });
    await open(/Maya/);
    await act(async () => {
      fireEvent.click(people().getByRole("button", { name: "Add" }));
    });
    expect(report).toHaveBeenCalledWith(new Error("Maya is already on this booking."));
    expect(patches()).toEqual([]);
  });

  test("typing a number by hand still looks up the name as today", async () => {
    const { last } = setup({ view: "people", people: [], names: { "+999 555 00 00 00": "Nino" } });
    fireEvent.click(plus());
    fireEvent.change(await people().findByRole("searchbox", { name: "Search WhatsApp" }), { target: { value: "+999 555 00 00 00" } });
    fireEvent.click(await people().findByRole("button", { name: 'Add "+999 555 00 00 00" by hand' }));
    // Opened by a tap in the picker: the field takes the focus, so the phone keyboard stays up.
    expect(document.activeElement).toBe(people().getByRole("textbox", { name: "Name or WhatsApp number" }));
    expect((people().getByRole("textbox", { name: "Name or WhatsApp number" }) as HTMLInputElement).value).toBe("+999 555 00 00 00");
    fireEvent.click(people().getByRole("button", { name: "Add" }));
    await waitFor(() => expect(last().patch.guests?.at(-1)).toEqual({ id: "g4", name: "Nino", whatsapp: "+999 555 00 00 00", level: null }));
  });

  test("Type a name instead focuses the field", async () => {
    setup({ view: "people", people: [] });
    fireEvent.click(plus());
    await people().findByRole("searchbox", { name: "Search WhatsApp" });
    fireEvent.click(people().getByRole("button", { name: "Type a name instead" }));
    expect(document.activeElement).toBe(people().getByRole("textbox", { name: "Name or WhatsApp number" }));
  });

  test("Escape closes the picker and goes back to + Add", async () => {
    setup({ view: "people", people: [] });
    fireEvent.click(plus());
    fireEvent.keyDown(await people().findByRole("searchbox", { name: "Search WhatsApp" }), { key: "Escape" });
    expect(people().queryByRole("searchbox", { name: "Search WhatsApp" })).toBeNull();
    expect(document.activeElement).toBe(plus());
  });

  test("no WhatsApp: People shows today's form exactly", async () => {
    setup({ view: "people" });
    fireEvent.click(plus());
    const box = (await people().findByRole("textbox", { name: "Name or WhatsApp number" })) as HTMLInputElement;
    expect(box.value).toBe("");
    expect(document.activeElement).not.toBe(box);
    expect(box.getAttribute("placeholder")).toBe("Name or WhatsApp number");
    expect(box.closest("form")!.className).toBe("pform");
    expect(document.querySelector("[role=tabpanel]:not([hidden]) .ppk")).toBeNull();
    // + Add closes it again.
    fireEvent.click(plus());
    expect(people().queryByRole("textbox", { name: "Name or WhatsApp number" })).toBeNull();
  });
});
