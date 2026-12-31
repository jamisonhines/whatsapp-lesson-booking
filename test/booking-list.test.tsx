// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { BookingList } from "../ui/BookingList";
import { forgetPhotos } from "../ui/usePhoto";
import { CSS } from "../ui/style";
import { pb } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
});

const file = (client: string, { guests = [client], slots = [] as unknown[], sport = "ski", sample = false, phone = null as string | null } = {}) =>
  `---\nformat: 2\nclient: "${client}"\nwhatsapp: ${JSON.stringify(phone)}\nsport: "${sport}"\nguests: ${JSON.stringify(guests.map((name, i) => ({ id: `g${i + 1}`, name, whatsapp: i === 0 ? phone : null, level: null })))}\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`;
const lesson = (id: string, date: string, status: string, sport = "ski", guests = ["g1", "g2"]) => ({ id, date, start: "10:00", status, sport, guests });

const maya = pb(
  "maya-torres-2027-01",
  file("Maya Torres", {
    guests: ["Maya Torres", "Dan"],
    sport: "snowboard",
    phone: "+15550100101",
    slots: [lesson("l1", "2027-01-05", "paid", "snowboard"), lesson("l2", "2027-01-06", "booked"), { ...lesson("l3", "2027-01-07", "booked", "snowboard", ["g1"]), base: 120 }],
  }),
);
const ben = pb("ben-2027-01", file("Ben"));
const lena = pb("lena-fischer-2027-01", file("Lena Fischer", { guests: ["Lena Fischer", "Otto"], sample: true, slots: [lesson("l1", "2027-01-14", "booked"), lesson("l2", "2027-01-15", "booked"), lesson("l3", "2027-01-16", "booked")] }));
const paid = pb("pat-2027-01", file("Pat", { slots: [lesson("l1", "2027-01-03", "paid", "ski", ["g1"])] }));
const gone = pb("cy-2027-01", file("Cy", { slots: [lesson("l1", "2027-01-04", "cancelled", "ski", ["g1"])] }));
const next = pb("nora-2027-12", file("Nora Next", { slots: [lesson("l1", "2027-12-20", "booked", "snowboard", ["g1"])], sport: "snowboard" }));
const broken = { ...pb("odd-2027-01", file("Odd One")), problems: ["something is wrong"] };

const NO_CHATS = { whatsapp: "on", rows: [], note: null };

function show(rows = [ben, maya, lena, paid, next], props: Record<string, unknown> = {}) {
  const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => (method === "booking_add" ? { id: "zed-2027-01" } : method === "people_find" ? NO_CHATS : { photo: null, input }));
  const fns = { onSelect: vi.fn(), onOverview: vi.fn(), report: vi.fn(), refetch: vi.fn(async () => {}) };
  render(<BookingList rows={rows} today="2027-01-18" selected={null} rpc={{ call } as never} currency="USD" {...fns} {...props} />);
  return { call, ...fns };
}
const headers = () => Array.from(document.querySelectorAll(".gh")).map((h) => h.textContent);
const row = (name: RegExp | string) => screen.getByRole("button", { name });
const options = (label: string) => Array.from((screen.getByRole("combobox", { name: label }) as HTMLSelectElement).options).map((o) => o.textContent);

describe("the list's first row and dropdowns", () => {
  test("Overview comes first with the number of requests, then the Agent, search and add", () => {
    const { onOverview } = show();
    const buttons = screen.getAllByRole("button").slice(0, 4);
    expect(buttons[0].textContent).toBe("Overview1");
    expect(buttons[0].querySelector(".count")?.textContent).toBe("1");
    expect(buttons[0].getAttribute("aria-current")).toBe("true");
    expect(buttons.slice(1).map((b) => b.getAttribute("aria-label"))).toEqual(["Agent for all lessons", "Search bookings", "Add someone"]);
    expect(buttons[3].className).toContain("plus");
    fireEvent.click(buttons[0]);
    expect(onOverview).toHaveBeenCalled();
  });

  test("Sport and Season, this season first; the Overview count ignores them", () => {
    show();
    expect(options("Sport")).toEqual(["All sports", "Ski", "Snowboard"]);
    expect(options("Season")).toEqual(["Season 2027", "Season 2028", "All seasons"]);
    expect((screen.getByRole("combobox", { name: "Season" }) as HTMLSelectElement).value).toBe("2027");
    expect(screen.queryByRole("button", { name: /Nora Next/ })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Season" }), { target: { value: "all" } });
    expect(row(/Nora Next/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Sport" }), { target: { value: "snowboard" } });
    expect(screen.queryByText("Ben")).toBeNull();
    expect(row(/Maya Torres/)).toBeTruthy();
    expect(document.querySelector(".count")?.textContent).toBe("1");
  });
});

describe("groups and rows", () => {
  test("Requests then Booked then Paid, folded until tapped; Cancelled only when there is one", () => {
    show();
    expect(headers()).toEqual(["Requests1", "Booked2", "Paid1"]);
    expect(document.querySelector(".gh")!.className).toBe("gh requests");
    expect(screen.queryByText("Pat")).toBeNull();
    fireEvent.click(row(/^Paid/));
    expect(screen.getByText("Pat")).toBeTruthy();
    cleanup();
    show([ben, gone]);
    expect(headers()).toEqual(["Requests1", "Cancelled1"]);
    expect(screen.queryByText("Cy")).toBeNull();
  });

  test("a row: initials, name, Sample tag, what comes next on the right, sports, people, lessons and the total", () => {
    const { onSelect } = show([lena, ben, maya]);
    const r = row(/Lena Fischer/);
    expect(r.querySelector(".av")?.textContent).toBe("LF");
    expect(r.querySelector(".pn")?.textContent).toBe("Lena Fischer");
    expect(within(r).getByText("Sample")).toBeTruthy();
    expect(r.querySelector(".st")?.textContent).toBe("Jan 14 to Jan 16");
    expect(r.querySelector(".pl")?.textContent).toBe("Ski · 2 people · 3 lessons");
    expect(r.querySelector(".sc")?.textContent).toBe(`$${lena.money.total}`);
    expect(row(/Ben/).querySelector(".st")?.textContent).toBe("Reply");
    expect(row(/Maya Torres/).querySelector(".pl")?.textContent).toBe("Ski + Snowboard · 2 people · 3 lessons");
    expect(row(/Maya Torres/).querySelector(".sc")?.textContent).toBe("$380");
    expect(within(r).queryByRole("img", { name: "Needs a look" })).toBeNull();
    fireEvent.click(r);
    expect(onSelect).toHaveBeenCalledWith("lena-fischer-2027-01");
  });

  test("the total is in settings.md's currency", () => {
    show([maya], { currency: "GEL" });
    expect(row(/Maya Torres/).querySelector(".sc")?.textContent).toBe("380 GEL");
  });

  test("a booking with no lessons says not set yet, not 0 people · 0 lessons", () => {
    show([ben]);
    expect(row(/Ben/).querySelector(".pl")?.textContent).toBe("Ski · not set yet");
  });

  test("a booking with problems has the amber dot; an empty one shows no null or undefined", () => {
    show([broken]);
    expect(within(row(/Odd One/)).getByRole("img", { name: "Needs a look" })).toBeTruthy();
    cleanup();
    show([ben]);
    expect(row(/Ben/).textContent).not.toMatch(/null|undefined|NaN/);
  });

  test("each row shows the client's WhatsApp photo, or initials; samples never ask", async () => {
    const PIC = "data:image/jpeg;base64,/9j/MAYA";
    const call = vi.fn(async (m: string, input: unknown) => (m === "photo_get" ? { photo: (input as { phone: string }).phone === maya.whatsapp ? PIC : null } : null));
    const sample = pb("sam-2027-01", file("Sam Sample", { sample: true, phone: "+15550100999" }));
    show([sample, maya], { rpc: { call } });
    await waitFor(() => expect(row(/Maya Torres/).querySelector("img")?.getAttribute("src")).toBe(PIC));
    expect(row(/Sam Sample/).querySelector("img")).toBeNull();
    expect(call.mock.calls.map((c) => (c[1] as { phone: string }).phone)).toEqual([maya.whatsapp]);
  });

  test("no rows yet, no bookings, and nothing matching each say so", () => {
    show(null as never);
    expect(screen.getByText("Loading...")).toBeTruthy();
    cleanup();
    show([]);
    expect(screen.getByText(/No bookings yet/)).toBeTruthy();
    cleanup();
    show([ben]);
    fireEvent.change(screen.getByRole("combobox", { name: "Sport" }), { target: { value: "snowboard" } });
    expect(screen.getByText("No bookings match.")).toBeTruthy();
  });
});

describe("search", () => {
  test("finds a booking by a guest's name, inside folded groups too; closing clears it", () => {
    show();
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(row("Search bookings"));
    const box = screen.getByRole("searchbox", { name: "Search bookings" });
    fireEvent.change(box, { target: { value: "otto" } });
    expect(row(/Lena Fischer/)).toBeTruthy();
    expect(screen.queryByText("Ben")).toBeNull();
    fireEvent.change(box, { target: { value: "pat" } });
    expect(screen.getByText("Pat")).toBeTruthy();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByText("Ben")).toBeTruthy();
  });
});

describe("add a booking by hand", () => {
  // The + opens the WhatsApp picker; today's form is behind "Type a name instead".
  const open = async () => {
    fireEvent.click(row("Add someone"));
    await screen.findByRole("searchbox", { name: "Search WhatsApp" });
    fireEvent.click(screen.getByRole("button", { name: "Type a name instead" }));
    const form = screen.getByRole("form", { name: "Add a booking" });
    return {
      form,
      name: within(form).getByRole("textbox", { name: "Name" }),
      phone: within(form).getByRole("textbox", { name: "WhatsApp number (optional)" }),
      sport: within(form).getByRole("combobox", { name: "Sport" }),
    };
  };

  test("calls booking_add, waits for the list, then opens the new booking", async () => {
    const { call, onSelect, refetch } = show();
    const f = await open();
    fireEvent.change(f.name, { target: { value: " Zed " } });
    fireEvent.change(f.phone, { target: { value: "+999 555 000 111" } });
    fireEvent.change(f.sport, { target: { value: "snowboard" } });
    fireEvent.click(within(f.form).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("zed-2027-01"));
    expect(call).toHaveBeenCalledWith("booking_add", { client: "Zed", whatsapp: "+999 555 000 111", sport: "snowboard" });
    expect(refetch).toHaveBeenCalled();
    expect(screen.queryByRole("form")).toBeNull();
  });

  test("no number is null and ski is the default", async () => {
    const { call, onSelect } = show();
    const f = await open();
    fireEvent.change(f.name, { target: { value: "Zed" } });
    fireEvent.submit(f.form);
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
    expect(call).toHaveBeenCalledWith("booking_add", { client: "Zed", whatsapp: null, sport: "ski" });
  });

  test("a blank name does nothing", async () => {
    const { call, onSelect } = show();
    const f = await open();
    fireEvent.change(f.name, { target: { value: "   " } });
    fireEvent.submit(f.form);
    expect(call.mock.calls.filter((c) => c[0] === "booking_add")).toEqual([]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("a refusal is reported and the form keeps the words", async () => {
    const no = new Error("The client name must be at most 80 characters");
    const { report, onSelect } = show([ben], { rpc: { call: vi.fn(async (m: string) => (m === "booking_add" ? Promise.reject(no) : m === "people_find" ? NO_CHATS : { photo: null })) } });
    const f = await open();
    fireEvent.change(f.name, { target: { value: "Zed" } });
    fireEvent.submit(f.form);
    await waitFor(() => expect(report).toHaveBeenCalledWith(no));
    expect((f.name as HTMLInputElement).value).toBe("Zed");
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("auto drafts on a row", () => {
  const line = (state: "ready" | "no-reply" | "skipped", reason: string | null = null) => ({ state, lines: [], leftForYou: null, reason });

  test("Draft ready tag shows for an auto draft, not for yours", () => {
    // The server sets `auto` only for an untouched auto draft; your own draft has none.
    show([{ ...ben, draft: "Hi", auto: line("ready") }, { ...maya, draft: "My words", auto: null }]);
    const tag = within(row(/Ben/)).getByText("Draft ready");
    expect(tag.className).toBe("chip q");
    expect(within(row(/Maya Torres/)).queryByText("Draft ready")).toBeNull();
  });

  test("No reply needed shows grey on the row", () => {
    show([{ ...ben, auto: line("no-reply", "They only said thanks.") }]);
    expect(within(row(/Ben/)).getByText("No reply needed").className).toBe("noreply");
    expect(CSS).toContain(".lessons .noreply{");
    expect(CSS).toMatch(/\.lessons \.noreply\{[^}]*color:var\(--quiet\)/);
    cleanup();
    // A skipped run says nothing on the list.
    show([{ ...ben, auto: line("skipped", "draft is yours") }]);
    expect(row(/Ben/).textContent).not.toMatch(/No reply|Draft ready|skipped/);
  });

  test("no count anywhere", () => {
    show([{ ...ben, draft: "Hi", auto: line("ready") }, { ...maya, draft: "Yo", auto: line("ready") }]);
    const text = document.querySelector(".people")!.textContent!;
    expect(text).toContain("Draft ready");
    expect(text).not.toMatch(/\d\s*Draft ready|Draft ready\s*\d|\d+\s*drafts?\b/i);
    for (const tag of screen.getAllByText("Draft ready")) expect(tag.textContent).toBe("Draft ready");
  });
});
