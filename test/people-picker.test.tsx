// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { BookingList } from "../ui/BookingList";
import { chatWhen, PeoplePicker, type Pick } from "../ui/PeoplePicker";
import { forgetPhotos } from "../ui/usePhoto";
import { CSS } from "../ui/style";
import type { FoundPerson } from "../src/people";
import { pb } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
  vi.useRealTimers();
});

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const person = (over: Partial<FoundPerson>): FoundPerson => ({ name: null, nameKind: "number", phone: "+999000000", lastAt: ago(0), bookings: [], instructor: null, onThis: false, ...over });

const ana = person({ name: "Ana", nameKind: "push", phone: "+999111222", lastAt: ago(0) });
const bea = person({ name: "Bea Stone", nameKind: "saved", phone: "+999333444", lastAt: ago(3), bookings: [{ id: "bea-stone-2027-01", client: "Bea Stone" }], instructor: { id: "bea", name: "Bea Stone" } });
const num = person({ phone: "+999555666", lastAt: "2026-03-12T10:00:00Z" });
const RECENT = [ana, bea, num];

type Found = { whatsapp: "off" | "on"; rows: FoundPerson[]; note: string | null };
const on = (rows: FoundPerson[], note: string | null = null): Found => ({ whatsapp: "on", rows, note });

/** A fake rpc: people_find answers with `find(q)`, the adds with new ids. */
function fakeRpc(find: (q: string) => Found | Promise<Found> = () => on(RECENT), adds: { booking?: () => Promise<unknown> } = {}) {
  return vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
    if (method === "people_find") return find((input as { q: string }).q);
    if (method === "booking_add") return adds.booking ? adds.booking() : { id: "ana-2027-01" };
    if (method === "instructor_add") return { id: "ana", book: {} };
    return { photo: null };
  });
}

const ben = pb("ben-2027-01", `---\nformat: 2\nclient: "Ben"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Ben","whatsapp":null,"level":null}]\nslots: []\nsample: false\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`);

function list(call = fakeRpc()) {
  const fns = { onSelect: vi.fn(), onOverview: vi.fn(), onInstructor: vi.fn(), report: vi.fn(), refetch: vi.fn(async () => {}) };
  render(<BookingList rows={[ben]} today="2027-01-18" selected={null} rpc={{ call } as never} currency="USD" {...fns} />);
  return { call, ...fns };
}
const plus = () => screen.getByRole("button", { name: "Add someone" });
const rowOf = (name: string | RegExp) => screen.getByRole("button", { name });
const finds = (call: ReturnType<typeof fakeRpc>) => call.mock.calls.filter((c) => c[0] === "people_find").map((c) => c[1]);

function picker(props: { mode?: "list" | "booking" | "instructor"; booking?: string; call?: ReturnType<typeof fakeRpc>; onPick?: (p: Pick) => Promise<void> } = {}) {
  const call = props.call ?? fakeRpc();
  const fns = { onPick: vi.fn(props.onPick ?? (async () => {})), onClose: vi.fn(), onOpenBooking: vi.fn() };
  const view = render(
    <PeoplePicker rpc={{ call } as never} mode={props.mode ?? "list"} booking={props.booking} byHand={(text) => <form aria-label="By hand" data-text={text} />} {...fns} />,
  );
  return { call, ...fns, ...view };
}

describe("the list's +", () => {
  test("the + opens Search WhatsApp with recent chats", async () => {
    const { call } = list();
    expect(plus().getAttribute("title")).toBe("Add a booking or an instructor");
    fireEvent.click(plus());
    expect(screen.getByText("Reading WhatsApp on your Macs...")).toBeTruthy();
    const box = await screen.findByRole("searchbox", { name: "Search WhatsApp" });
    expect(box.getAttribute("placeholder")).toBe("Search WhatsApp");
    expect(document.activeElement).toBe(box);
    expect(screen.getByText("Recent chats")).toBeTruthy();
    expect(finds(call)).toEqual([{ q: "" }]);
    expect(document.querySelector(".sift")!.hasAttribute("data-keepnav")).toBe(true);
    // Initials, the name (~ for a name they set themselves), the number in grey, when, and the tags.
    const a = rowOf(/~ Ana/);
    expect(a.querySelector(".av")?.textContent).toBe("A");
    expect(a.querySelector(".pn")?.textContent).toBe("~ Ana");
    expect(a.querySelector(".pl")?.textContent).toContain("+999111222");
    expect(a.querySelector(".st")?.textContent).toBe("today");
    const b = rowOf(/Bea Stone/);
    expect(b.querySelector(".st")?.textContent).toBe("3 d");
    expect(within(b).getByText("On a booking").className).toContain("chip");
    expect(within(b).getByText("Instructor")).toBeTruthy();
    const n = rowOf(/\+999555666/);
    expect(n.querySelector(".pn")?.textContent).toBe("+999555666");
    expect(n.querySelector(".av")?.textContent).toBe("#");
    expect(n.querySelector(".st")?.textContent).toMatch(/^12 Mar( 2026)?$/);
    expect(screen.getByRole("button", { name: "Type a name instead" })).toBeTruthy();
  });

  test("typing narrows after 150 ms", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const call = fakeRpc((q) => on(q === "" ? RECENT : RECENT.filter((p) => (p.name ?? "").toLowerCase().startsWith(q.toLowerCase()))));
    picker({ call });
    await act(async () => {});
    const box = screen.getByRole("searchbox", { name: "Search WhatsApp" });
    fireEvent.change(box, { target: { value: "b" } });
    fireEvent.change(box, { target: { value: "be" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(149);
    });
    expect(finds(call)).toEqual([{ q: "" }]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(finds(call)).toEqual([{ q: "" }, { q: "be" }]);
    expect(screen.queryByText("Recent chats")).toBeNull();
    expect(rowOf(/Bea Stone/)).toBeTruthy();
    expect(screen.queryByText("~ Ana")).toBeNull();
  });

  test("a push name shows with ~ and fills the box without it; Booking makes a booking with +digits", async () => {
    const { call, onSelect, refetch } = list();
    fireEvent.click(plus());
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    const name = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
    expect(name.value).toBe("Ana");
    const sport = screen.getByRole("radiogroup", { name: "Lesson sport" });
    expect(within(sport).getAllByRole("radio").map((r) => r.parentElement?.textContent)).toEqual(["Ski", "Snowboard"]);
    expect((within(sport).getByRole("radio", { name: "Ski" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Booking" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("ana-2027-01"));
    expect(call).toHaveBeenCalledWith("booking_add", { client: "Ana", whatsapp: "+999111222", sport: "ski" });
    expect(refetch).toHaveBeenCalled();
    expect(screen.queryByRole("searchbox", { name: "Search WhatsApp" })).toBeNull();
  });

  test("a saved name that itself starts with ~ fills the box without it", async () => {
    picker({ call: fakeRpc(() => on([person({ name: "~ ~Cleo", nameKind: "saved", phone: "+999777888" })])) });
    fireEvent.click(await screen.findByRole("button", { name: /Cleo/ }));
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Cleo");
  });

  test("a number row leaves the name box empty and needs a name", async () => {
    const { onPick } = picker();
    fireEvent.click(await screen.findByRole("button", { name: /\+999555666/ }));
    const name = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
    expect(name.value).toBe("");
    expect((screen.getByRole("button", { name: "Booking" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: " Dov " } });
    fireEvent.click(screen.getByRole("radio", { name: "Snowboard" }));
    fireEvent.click(screen.getByRole("button", { name: "Booking" }));
    expect(onPick).toHaveBeenCalledWith({ name: "Dov", whatsapp: "+999555666", as: "booking", sport: "snowboard" });
  });

  test("Instructor makes an instructor with the number and opens the card", async () => {
    const { call, onInstructor, refetch, onSelect } = list();
    fireEvent.click(plus());
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    fireEvent.click(screen.getByRole("button", { name: "Instructor" }));
    await waitFor(() => expect(onInstructor).toHaveBeenCalledWith("ana"));
    expect(call).toHaveBeenCalledWith("instructor_add", { name: "Ana", whatsapp: "+999111222" });
    expect(refetch).toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("Booking twice quickly calls booking_add once", async () => {
    let done: (v: unknown) => void = () => {};
    const call = fakeRpc(undefined, { booking: () => new Promise((r) => (done = r)) });
    const { onSelect } = list(call);
    fireEvent.click(plus());
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    const go = screen.getByRole("button", { name: "Booking" });
    // One act, so the button is not yet drawn disabled for the second tap: only the guard stops it.
    act(() => {
      fireEvent.click(go);
      fireEvent.click(go);
    });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Instructor" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => done({ id: "ana-2027-01" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("ana-2027-01"));
    expect(call.mock.calls.filter((c) => c[0] === "booking_add")).toHaveLength(1);
  });

  test("a refusal is reported and the row stays open", async () => {
    const no = new Error("The client name must be at most 80 characters");
    const call = fakeRpc(undefined, { booking: () => Promise.reject(no) });
    const { report, onSelect } = list(call);
    fireEvent.click(plus());
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    fireEvent.click(screen.getByRole("button", { name: "Booking" }));
    await waitFor(() => expect(report).toHaveBeenCalledWith(no));
    expect(onSelect).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Booking" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("a row's bookings open the booking", async () => {
    const { onSelect } = list();
    fireEvent.click(plus());
    fireEvent.click(await screen.findByRole("button", { name: /Bea Stone/ }));
    fireEvent.click(screen.getByRole("button", { name: "Open Bea Stone" }));
    expect(onSelect).toHaveBeenCalledWith("bea-stone-2027-01");
    expect(screen.queryByRole("searchbox", { name: "Search WhatsApp" })).toBeNull();
  });

  test("WhatsApp off shows today's form exactly", async () => {
    const { container } = picker({ call: fakeRpc(() => ({ whatsapp: "off", rows: [], note: null })) });
    await waitFor(() => expect(container.innerHTML).toBe('<form aria-label="By hand" data-text=""></form>'));
    cleanup();
    list(fakeRpc(() => ({ whatsapp: "off", rows: [], note: null })));
    fireEvent.click(plus());
    const form = await screen.findByRole("form", { name: "Add a booking" });
    expect(within(form).getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(within(form).getByRole("textbox", { name: "WhatsApp number (optional)" })).toBeTruthy();
    expect(within(form).getByRole("combobox", { name: "Sport" })).toBeTruthy();
    expect(screen.queryByRole("searchbox", { name: "Search WhatsApp" })).toBeNull();
  });

  test("every Mac failed: the note and the form", async () => {
    const note = "Couldn't read WhatsApp on the Air or the Pro (locked).";
    picker({ call: fakeRpc(() => on([], note)) });
    expect(await screen.findByText(note)).toBeTruthy();
    expect(screen.getByRole("form", { name: "By hand" }).getAttribute("data-text")).toBe("");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByText(note).compareDocumentPosition(screen.getByRole("form", { name: "By hand" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("one Mac failed: the quiet line under the rows", async () => {
    const note = "Only the Air's chats are shown (the Pro couldn't be read).";
    picker({ call: fakeRpc(() => on(RECENT, note)) });
    const line = await screen.findByText(note);
    expect(line.className).toContain("pkq");
    expect(rowOf(/~ Ana/).compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("searchbox", { name: "Search WhatsApp" })).toBeTruthy();
  });

  test('no match offers Add "text" by hand, filled as a number when it looks like one', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const call = fakeRpc((q) => on(q === "" ? RECENT : []));
    const { onSelect } = list(call);
    fireEvent.click(plus());
    await act(async () => {});
    const type = async (text: string) => {
      fireEvent.change(screen.getByRole("searchbox", { name: "Search WhatsApp" }), { target: { value: text } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
    };
    await type("Zed Zee");
    expect(screen.getByText('No chat matches "Zed Zee".')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: 'Add "Zed Zee" by hand' }));
    let form = screen.getByRole("form", { name: "Add a booking" });
    expect((within(form).getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Zed Zee");
    expect((within(form).getByRole("textbox", { name: "WhatsApp number (optional)" }) as HTMLInputElement).value).toBe("");
    // Cancel, then a number.
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    fireEvent.click(plus());
    await act(async () => {});
    await type("+999 123 4567");
    fireEvent.click(screen.getByRole("button", { name: 'Add "+999 123 4567" by hand' }));
    form = screen.getByRole("form", { name: "Add a booking" });
    expect((within(form).getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("");
    expect((within(form).getByRole("textbox", { name: "WhatsApp number (optional)" }) as HTMLInputElement).value).toBe("+999 123 4567");
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("Add by hand fills a 6-digit text as a name, as the People tab reads it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    list(fakeRpc((q) => on(q === "" ? RECENT : [])));
    fireEvent.click(plus());
    await act(async () => {});
    fireEvent.change(screen.getByRole("searchbox", { name: "Search WhatsApp" }), { target: { value: "123456" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    fireEvent.click(screen.getByRole("button", { name: 'Add "123456" by hand' }));
    const form = screen.getByRole("form", { name: "Add a booking" });
    expect((within(form).getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("123456");
  });

  test("Type a name instead shows today's form", async () => {
    const { container } = picker();
    await screen.findByRole("searchbox", { name: "Search WhatsApp" });
    fireEvent.click(screen.getByRole("button", { name: "Type a name instead" }));
    expect(container.innerHTML).toBe('<form aria-label="By hand" data-text=""></form>');
  });

  test("while the first read runs, Type a name instead shows today's form", () => {
    const { container } = picker({ call: fakeRpc(() => new Promise<Found>(() => {})) });
    fireEvent.click(screen.getByRole("button", { name: "Type a name instead" }));
    expect(container.innerHTML).toBe('<form aria-label="By hand" data-text=""></form>');
  });

  test("while the first read runs, Escape closes the picker", () => {
    const { onClose } = picker({ call: fakeRpc(() => new Promise<Found>(() => {})) });
    const byHand = screen.getByRole("button", { name: "Type a name instead" });
    expect(document.activeElement).toBe(byHand);
    fireEvent.keyDown(byHand, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Escape closes the row, then the picker", async () => {
    list();
    fireEvent.click(plus());
    const a = await screen.findByRole("button", { name: /~ Ana/ });
    fireEvent.click(a);
    const name = screen.getByRole("textbox", { name: "Name" });
    fireEvent.keyDown(name, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search WhatsApp" })).toBeTruthy();
    expect(document.activeElement).toBe(rowOf(/~ Ana/));
    fireEvent.keyDown(rowOf(/~ Ana/), { key: "Escape" });
    expect(screen.queryByRole("searchbox", { name: "Search WhatsApp" })).toBeNull();
    expect(document.activeElement).toBe(plus());
  });

  test("ArrowDown and ArrowUp move between rows, Enter opens the active one", async () => {
    picker();
    const box = await screen.findByRole("searchbox", { name: "Search WhatsApp" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(rowOf(/Bea Stone/).className).toContain("on");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(rowOf(/~ Ana/).className).toContain("on");
    expect(rowOf(/Bea Stone/).className).not.toContain("on");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Bea Stone");
    expect(document.querySelector('.pr[aria-expanded="true"] .pn')?.textContent).toBe("Bea Stone");
  });
});

describe("phone fixes", () => {
  const slowFind = () => fakeRpc((q) => on(q === "" ? RECENT : RECENT.filter((p) => (p.name ?? "").toLowerCase().startsWith(q.toLowerCase()))));

  test("Enter during the 150 ms wait asks at once and opens no row of the older answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const call = slowFind();
    picker({ call });
    await act(async () => {});
    const box = screen.getByRole("searchbox", { name: "Search WhatsApp" });
    fireEvent.change(box, { target: { value: "be" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(finds(call)).toEqual([{ q: "" }, { q: "be" }]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    // The wait was cleared: no second ask.
    expect(finds(call)).toEqual([{ q: "" }, { q: "be" }]);
    fireEvent.keyDown(box, { key: "Enter" });
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Bea Stone");
  });

  test("a new answer closes an open row whose person is not in it, and keeps one that is", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    picker({ call: slowFind() });
    await act(async () => {});
    fireEvent.click(rowOf(/~ Ana/));
    const box = screen.getByRole("searchbox", { name: "Search WhatsApp" });
    fireEvent.change(box, { target: { value: "an" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Ana");
    fireEvent.change(box, { target: { value: "be" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(document.querySelector('.pr[aria-expanded="true"]')).toBeNull();
  });

  test("Enter in the Name box runs the mode's main button", async () => {
    const submitName = () => fireEvent.submit(screen.getByRole("textbox", { name: "Name" }).closest("form")!);
    let p = picker();
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Snowboard" }));
    submitName();
    expect(p.onPick).toHaveBeenCalledWith({ name: "Ana", whatsapp: "+999111222", as: "booking", sport: "snowboard" });
    cleanup();
    p = picker({ mode: "instructor" });
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    submitName();
    expect(p.onPick).toHaveBeenCalledWith({ name: "Ana", whatsapp: "+999111222", as: "instructor", sport: "ski" });
    cleanup();
    const here = person({ name: "Eve", nameKind: "saved", phone: "+999121212", onThis: true });
    p = picker({ mode: "booking", booking: "ben-2027-01", call: fakeRpc(() => on([ana, here])) });
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    submitName();
    expect(p.onPick).toHaveBeenCalledWith({ name: "Ana", whatsapp: "+999111222", as: "person", sport: "ski" });
    p.onPick.mockClear();
    // Already on this booking, or no name: Enter does nothing.
    fireEvent.click(rowOf(/Eve/));
    submitName();
    fireEvent.click(rowOf(/~ Ana/));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "  " } });
    submitName();
    expect(p.onPick).not.toHaveBeenCalled();
  });

  test("the tags sit beside the number, not inside its ellipsis", async () => {
    picker();
    const b = await screen.findByRole("button", { name: /Bea Stone/ });
    const tag = within(b).getByText("On a booking");
    expect(tag.closest(".pl")).toBeNull();
    expect(tag.parentElement!.className).toBe("pkt");
    expect(tag.parentElement!.parentElement!.className).toBe("pr2");
    expect(b.querySelector(".pl")?.textContent).toBe("+999333444");
    expect(CSS).toMatch(/\.lessons \.pkt\{[^}]*flex:none[^}]*flex-wrap:wrap/);
    expect(CSS).toMatch(/\.lessons \.ppk \.pr2\{[^}]*flex-wrap:wrap/);
  });

  test("the Ski and Snowboard choices are at least 44 px tall at every width", async () => {
    picker();
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    expect(screen.getByRole("radiogroup", { name: "Lesson sport" }).className).toBe("pks");
    expect(CSS).toMatch(/\.lessons \.pks label\{[^}]*min-height:44px;padding:[^}]+\}/);
    // No narrower rule makes them shorter.
    expect(CSS).not.toMatch(/\.pks label\{[^}]*min-height:(\d|[1-3]\d|4[0-3])px/);
  });
});

describe("the other modes", () => {
  test("booking: Add makes a person, asks with the booking, and none when they are on this booking", async () => {
    const here = person({ name: "Eve", nameKind: "saved", phone: "+999121212", onThis: true });
    const { call, onPick } = picker({ mode: "booking", booking: "ben-2027-01", call: fakeRpc(() => on([ana, here])) });
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    expect(finds(call)).toEqual([{ q: "", booking: "ben-2027-01" }]);
    expect(screen.queryByRole("radiogroup", { name: "Lesson sport" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Booking" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(onPick).toHaveBeenCalledWith({ name: "Ana", whatsapp: "+999111222", as: "person", sport: "ski" });
    fireEvent.click(rowOf(/Eve/));
    expect(within(rowOf(/Eve/)).getByText("On this booking")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  test("instructor: only Instructor", async () => {
    const { onPick } = picker({ mode: "instructor" });
    fireEvent.click(await screen.findByRole("button", { name: /~ Ana/ }));
    expect(screen.queryByRole("button", { name: "Booking" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Instructor" }));
    expect(onPick).toHaveBeenCalledWith({ name: "Ana", whatsapp: "+999111222", as: "instructor", sport: "ski" });
  });
});

describe("when a chat was", () => {
  test("today, days under a week, then a short date", () => {
    const now = new Date(2026, 11, 30, 9, 0);
    expect(chatWhen(new Date(2026, 11, 30, 1, 0).toISOString(), now)).toBe("today");
    expect(chatWhen(new Date(2026, 11, 29, 23, 0).toISOString(), now)).toBe("1 d");
    expect(chatWhen(new Date(2026, 11, 24, 12, 0).toISOString(), now)).toBe("6 d");
    expect(chatWhen(new Date(2026, 11, 12, 12, 0).toISOString(), now)).toBe("12 Dec");
    expect(chatWhen(null, now)).toBe("");
    expect(chatWhen(new Date(2025, 11, 12, 12, 0).toISOString(), now)).toBe("12 Dec 2025");
  });
});

describe("the picker's styles", () => {
  test("rows at least 40 px, the list scrolls inside the strip, nothing scrolls sideways", () => {
    expect(CSS).toMatch(/\.lessons \.ppk \.pr\{[^}]*min-height:4\dpx/);
    expect(CSS).toMatch(/\.lessons \.pkl\{[^}]*max-height:[^;]+;[^}]*overflow-y:auto/);
    expect(CSS).toMatch(/\.lessons \.ppk\{[^}]*min-width:0[^}]*overflow-x:hidden/);
    // The ring is drawn inside, so the clipped root and list cannot cut it off.
    expect(CSS).toContain(".lessons .ppk .pr:focus-visible,.lessons .ppk .srch:focus-visible{outline-offset:-2px}");
  });
});

test("the picker root has its own class, not the Facts column's pick (bold, dotted underline)", async () => {
  const { container } = picker();
  // Reading, then the chats: both roots.
  expect(container.firstElementChild!.className).toBe("ppk");
  await screen.findByRole("searchbox", { name: "Search WhatsApp" });
  expect(container.firstElementChild!.classList.contains("pick")).toBe(false);
  expect(container.firstElementChild!.className).toBe("ppk");
  cleanup();
  const failed = picker({ call: fakeRpc(() => on([], "Couldn't read WhatsApp.")) });
  await screen.findByText("Couldn't read WhatsApp.");
  expect(failed.container.firstElementChild!.className).toBe("ppk");
});
