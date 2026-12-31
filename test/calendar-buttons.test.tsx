// @vitest-environment jsdom
// The calendar choices for one lesson: under Meeting point on its card, and as
// a small menu on its compact row in the facts column.
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { type Booking } from "../src/booking";
import { calendarLink } from "../src/callink";
import type { CalendarView, LessonCal } from "../src/calsync";
import type { View } from "../src/route";
import { BookingDetail } from "../ui/BookingDetail";
import { CalendarButtons } from "../ui/CalendarButtons";
import { forgetPhotos } from "../ui/usePhoto";
import { pb, TEST_RULES } from "./helpers/rules";
import { card as dayCard } from "./booking-tabs-harness";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => undefined;

const writeText = vi.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  forgetPhotos();
  vi.useRealTimers();
});

const GUESTS = [
  { id: "g1", name: "Maya Torres", whatsapp: null, level: null },
  { id: "g2", name: "Tom Brandt", whatsapp: null, level: null },
];
type Slot = { id: string; date: string | null; start: string | null; status: string; sport: string; guests: string[] };
const slot = (over: Partial<Slot> = {}): Slot => ({ id: "l1", date: "2027-01-05", start: "10:00", status: "booked", sport: "ski", guests: ["g2", "g1"], ...over });
const booking = (slots: Slot[] = [slot()]) =>
  pb("maya-torres-2027-01", `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: null\nsport: "ski"\nguests: ${JSON.stringify(GUESTS)}\nslots: ${JSON.stringify(slots)}\n---\n\n## Notes\n`);

const PLACE = { name: "Ann", place: "Zermatt", timeZone: "Europe/Zurich" };
const OFF: CalendarView = { on: false, why: "Calendar sync is off (settings.md)", lastRun: null, error: null, confirmHours: 24, lessons: {} };
const on = (lesson: LessonCal): CalendarView => ({ ...OFF, on: true, why: null, lessons: { "maya-torres-2027-01/l1": lesson } });
const TODAY = "2027-01-01";
type Call = (method: string, input?: unknown) => Promise<unknown>;
const noCall: Call = async () => null;
const show = (row: Booking = booking(), calendar: CalendarView = OFF, call: Call = noCall) =>
  render(<CalendarButtons row={row} lesson={row.slots[0]} place={PLACE} calendar={calendar} rpc={{ call } as never} today={TODAY} minutes={TEST_RULES.lessonMinutes} />);
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (el: Element) => act(async () => void fireEvent.click(el));

describe("a dated, timed lesson", () => {
  test('"Copy link for Tom" copies the lesson\'s calendar link and shows "Copied" for 2 seconds', async () => {
    vi.useFakeTimers();
    const row = booking();
    show(row);
    await click(button("Copy link for Tom"));
    expect(writeText).toHaveBeenCalledWith(calendarLink(row, "l1", PLACE, TEST_RULES.lessonMinutes));
    expect(button("Copied")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1999));
    expect(button("Copied")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1));
    expect(button("Copy link for Tom")).toBeTruthy();
  });

  test("with no one on the lesson it names the client", () => {
    show(booking([slot({ guests: [] })]));
    expect(button("Copy link for Maya")).toBeTruthy();
  });

  test("leaving while it says Copied clears the timer", async () => {
    vi.useFakeTimers();
    const view = show();
    await click(button("Copy link for Tom"));
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('"Add to my calendar" opens the same link in a new tab', () => {
    const row = booking();
    show(row);
    const a = screen.getByRole("link", { name: "Add to my calendar" });
    expect(a.getAttribute("href")).toBe(calendarLink(row, "l1", PLACE, TEST_RULES.lessonMinutes));
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  });

  test("sync off: the two choices as before, plus the quiet off line", () => {
    show();
    expect(button("Copy link for Tom").disabled).toBe(false);
    expect(screen.getByRole("link", { name: "Add to my calendar" })).toBeTruthy();
    expect(screen.getByText("Calendar sync is off (settings.md)").className).toBe("quiet calwhy");
  });

  test("a refused clipboard says what to do instead", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    show();
    await click(button("Copy link for Tom"));
    expect(screen.getByRole("alert").textContent).toBe("Couldn't copy. Long-press Add to my calendar and copy its link.");
    expect(button("Copy link for Tom")).toBeTruthy();
  });
});

describe("a lesson with no link to give", () => {
  test.each([
    ["no date", { date: null }],
    ["no time", { start: null }],
    ["a date in some other shape", { date: "early January" }],
  ])("%s: both choices are off, with the reason", (_, over) => {
    show(booking([slot(over)]));
    expect(button("Copy link for Tom").disabled).toBe(true);
    expect(button("Add to my calendar").disabled).toBe(true);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Set the date and time first.")).toBeTruthy();
  });

  test("cancelled: nothing at all", () => {
    expect(show(booking([slot({ status: "cancelled" })])).container.innerHTML).toBe("");
  });
});

function Routed({ row, start }: { row: Booking; start: View }) {
  const [view, setView] = useState<View>(start);
  const call = async (method: string): Promise<unknown> =>
    method === "chat_read" ? { state: "ok", note: null, mac: "MacBook Air", readAt: "", name: null, total: 0, messages: [] } : method === "photo_get" ? { photo: null } : null;
  return <BookingDetail rules={TEST_RULES} place={PLACE} row={row as never} rpc={{ call } as never} report={vi.fn()} refetch={vi.fn()} view={view} go={setView} onBack={() => undefined} />;
}

describe("with the sync on", () => {
  const inCalendar: LessonCal = { state: "in", link: "https://calendar.google.com/ev", guests: [], invitedAt: null, confirmed: false };

  test('in the calendar: "In your calendar" opens the event, and there is no "Add to my calendar"', () => {
    show(booking(), on(inCalendar));
    const a = screen.getByRole("link", { name: "In your calendar" });
    expect(a.getAttribute("href")).toBe("https://calendar.google.com/ev");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.queryByText("Add to my calendar")).toBeNull();
    expect(button("Copy link for Tom").disabled).toBe(false);
  });

  test.each<[string, LessonCal]>([
    ["waiting", { state: "waiting" }],
    ["failed", { state: "failed", why: "Google answered 403." }],
    ["frozen", { state: "frozen", why: "This booking file has a problem", event: null }],
    ["not wanted", { state: "none", why: "Goes in your calendar once it's booked" }],
  ])('%s: no "Add to my calendar" either, a hand-made event would sit beside the synced one', (_, lesson) => {
    show(booking(), on(lesson));
    expect(screen.queryByText("Add to my calendar")).toBeNull();
    expect(button("Copy link for Tom").disabled).toBe(false);
  });

  test('a lesson the last run did not see has no "Add to my calendar" either', () => {
    show(booking(), { ...OFF, on: true, why: null });
    expect(screen.queryByText("Add to my calendar")).toBeNull();
    expect(button("Copy link for Tom")).toBeTruthy();
  });

  test("a refused clipboard does not point at a button that is not there", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    show(booking(), on(inCalendar));
    await click(button("Copy link for Tom"));
    expect(screen.getByRole("alert").textContent).toBe("Couldn't copy the link.");
  });

  test("not wanted: the reason once, not twice", () => {
    show(booking([slot({ date: null })]), on({ state: "none", why: "Set the date and time first" }));
    expect(screen.getAllByText(/Set the date and time first/)).toHaveLength(1);
  });

  test.each([
    ["off", OFF],
    ["in the calendar", on(inCalendar)],
    ["not wanted", on({ state: "none", why: "Goes in your calendar once it's booked" })],
    ["failed", on({ state: "failed", why: "Google answered 403." })],
  ])("%s: Copy link is there, and nothing about keeping in sync by itself", (_, view) => {
    show(booking(), view);
    expect(button("Copy link for Tom")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Keep in sync by itself" })).toBeNull();
    expect(screen.queryByText("Needs the Google Calendar sign-in.")).toBeNull();
  });
});

describe("on the lesson card", () => {
  test("Calendar sits after Meeting point", () => {
    render(<Routed row={booking()} start="lessons" />);
    fireEvent.click(dayCard("Tue 5 Jan"));
    const card = screen.getByRole("group", { name: "Lesson Tue 5 Jan" });
    const labels = Array.from(card.querySelectorAll(".lab"), (l) => l.textContent);
    expect(labels.indexOf("Calendar")).toBe(labels.indexOf("Meeting point") + 1);
    expect(within(card).getByRole("button", { name: "Copy link for Tom" })).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Add to my calendar" }).getAttribute("href")).toBe(calendarLink(booking(), "l1", PLACE, TEST_RULES.lessonMinutes));
  });
});

describe("on the compact rows in the facts", () => {
  const rows = () => booking([slot(), slot({ id: "l2", date: "2027-01-06" }), slot({ id: "l3", date: "2027-01-07", status: "cancelled" })]);
  const facts = () => {
    render(<Routed row={rows()} start="chat" />);
    return screen.getByRole("complementary", { name: "Facts" });
  };
  const first = () => screen.getByRole("button", { name: "Calendar for Tue 5 Jan 10:00" });
  const second = () => screen.getByRole("button", { name: "Calendar for Wed 6 Jan 10:00" });
  const menus = () => screen.queryAllByRole("group", { name: /^Calendar, / });

  test("a button per lesson that is not cancelled opens the same choices", () => {
    const f = facts();
    expect(within(f).getAllByRole("button", { name: /^Calendar for/ })).toHaveLength(2);
    expect(menus()).toHaveLength(0);
    fireEvent.click(first());
    expect(first().getAttribute("aria-expanded")).toBe("true");
    const [menu] = menus();
    expect(within(menu).getByRole("button", { name: "Copy link for Tom" })).toBeTruthy();
    expect(within(menu).getByRole("link", { name: "Add to my calendar" })).toBeTruthy();
    expect(within(menu).queryByRole("button", { name: "Keep in sync by itself" })).toBeNull();
    fireEvent.click(first());
    expect(menus()).toHaveLength(0);
  });

  test("one menu at a time", () => {
    facts();
    fireEvent.click(first());
    fireEvent.pointerDown(second());
    fireEvent.click(second());
    expect(menus().map((m) => m.getAttribute("aria-label"))).toEqual(["Calendar, Wed 6 Jan 10:00"]);
  });

  test("Escape closes it and returns to its button; a click inside does not close it, one outside does", () => {
    facts();
    fireEvent.click(first());
    fireEvent.pointerDown(menus()[0]);
    expect(menus()).toHaveLength(1);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menus()).toHaveLength(0);
    expect(document.activeElement).toBe(first());
    fireEvent.click(first());
    fireEvent.pointerDown(document.body);
    expect(menus()).toHaveLength(0);
  });
});

describe("invite by email", () => {
  const EMAIL = "Anna.K@icloud.com";
  const ON: CalendarView = { ...OFF, on: true, why: null };
  const anna = (over: { email?: string | null; slots?: Slot[]; sample?: boolean; handoff?: string } = {}) => {
    const slots = over.slots ?? [slot({ guests: ["g1"] })];
    const email = over.email === undefined ? EMAIL : over.email;
    const written = slots.map((s) => (over.handoff === undefined ? s : { ...s, handoff: { way: over.handoff, instructor: "nika", percent: 20, settled: null } }));
    return pb(
      "anna-2027-01",
      `---\nformat: 2\nclient: "Anna Kern"\nwhatsapp: null\nemail: ${JSON.stringify(email)}\nsport: "ski"\nguests: [{"id":"g1","name":"Anna Kern","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(written)}\nsample: ${over.sample === true}\n---\n\n## Notes\n`,
    );
  };
  const lessons = (...more: Partial<Slot>[]) => [slot({ date: "2027-01-22", guests: ["g1"] }), ...more.map((m, i) => slot({ id: `l${i + 2}`, guests: ["g1"], ...m }))];
  const one = () => anna({ slots: lessons() });
  const invitedTo = (...emails: string[]): LessonCal => ({ state: "in", link: null, guests: emails.map((email) => ({ email, answer: "needsAction" as const })), invitedAt: "2027-01-01T08:00:00.000Z", confirmed: false });
  const view = (cals: Record<string, LessonCal>): CalendarView => ({ ...ON, lessons: Object.fromEntries(Object.entries(cals).map(([id, c]) => [`anna-2027-01/${id}`, c])) });
  type Out = { invited: string[]; already: string[]; failed: { lesson: string; why: string }[]; draft: "saved" | "kept-yours"; draftText: string };
  const out = (over: Partial<Out> = {}): Out => ({ invited: ["l1"], already: [], failed: [], draft: "saved", draftText: "Hi Anna!", ...over });
  const rpc = (answers: { invite?: () => unknown; find?: () => unknown } = {}) =>
    vi.fn(async (method: string, _input?: unknown): Promise<unknown> => (method === "calendar_invite" ? (answers.invite ?? (() => out()))() : method === "calendar_email_find" ? answers.find?.() : null));
  const inviteButton = () => screen.queryByRole("button", { name: /^(Invite Anna by email|Invite again)$/ });
  const all = () => screen.queryByRole("button", { name: "Invite to all their lessons" });
  const found = (f: string[], over: { unreadable?: boolean; note?: string | null } = {}) => () => ({ found: f, unreadable: false, note: null, ...over });

  test.each(["booked", "offered"])("%s lesson, sync on, booking has an email: the button with the exact address beside it", (status) => {
    show(anna({ slots: [slot({ status, guests: ["g1"] })] }), ON);
    expect(inviteButton()?.textContent).toBe("Invite Anna by email");
    expect(screen.getByText(EMAIL)).toBeTruthy();
    expect(all()).toBeNull();
  });

  test("the button names the lead, not whoever is on the lesson", () => {
    show(booking([slot({ guests: ["g2"] })]), ON);
    expect(screen.getByText("Add their email to invite them")).toBeTruthy();
    cleanup();
    const row = booking([slot({ guests: ["g2"] })]);
    show({ ...row, email: "m@x.com" }, ON);
    expect(button("Invite Maya by email")).toBeTruthy();
  });

  test("pressing it asks once in the card, never a browser dialog; Cancel sends nothing", async () => {
    const dialog = vi.fn();
    vi.stubGlobal("confirm", dialog);
    vi.stubGlobal("alert", dialog);
    vi.stubGlobal("prompt", dialog);
    const call = rpc();
    show(one(), ON, call);
    await click(button("Invite Anna by email"));
    expect(screen.getByText(`Google will email ${EMAIL} an invite to Fri 22 Jan, 10:00 to 12:00. Send?`)).toBeTruthy();
    expect(button("Send")).toBeTruthy();
    await click(button("Cancel"));
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(call).not.toHaveBeenCalled();
    expect(dialog).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  test("Send calls calendar_invite with the lesson, the email and source booking, then says it went", async () => {
    const call = rpc();
    show(one(), ON, call);
    await click(button("Invite Anna by email"));
    await click(button("Send"));
    expect(call.mock.calls).toEqual([["calendar_invite", { id: "anna-2027-01", lessons: ["l1"], email: EMAIL, source: "booking" }]]);
    expect(screen.getByText(`Calendar invite sent to ${EMAIL}.`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByText("Your draft was kept. The invite message:")).toBeNull();
  });

  test("the question closes if the email or the time changes under it", async () => {
    const call = rpc();
    const props = { place: PLACE, calendar: ON, rpc: { call } as never, today: TODAY, minutes: TEST_RULES.lessonMinutes };
    const first = one();
    const page = render(<CalendarButtons row={first} lesson={first.slots[0]} {...props} />);
    await click(button("Invite Anna by email"));
    const mailed = anna({ email: "new@x.com", slots: lessons() });
    page.rerender(<CalendarButtons row={mailed} lesson={mailed.slots[0]} {...props} />);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    await click(button("Invite Anna by email"));
    const moved = anna({ email: "new@x.com", slots: [slot({ date: "2027-01-23", guests: ["g1"] })] });
    page.rerender(<CalendarButtons row={moved} lesson={moved.slots[0]} {...props} />);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  test("kept-yours: the invite message is shown with Copy", async () => {
    show(one(), ON, rpc({ invite: () => out({ draft: "kept-yours", draftText: "Hi Anna! I just sent a calendar invite." }) }));
    await click(button("Invite Anna by email"));
    await click(button("Send"));
    expect(screen.getByText("Your draft was kept. The invite message:")).toBeTruthy();
    expect(screen.getByText("Hi Anna! I just sent a calendar invite.")).toBeTruthy();
    await click(button("Copy"));
    expect(writeText).toHaveBeenCalledWith("Hi Anna! I just sent a calendar invite.");
    expect(button("Copied")).toBeTruthy();
  });

  test("a refused clipboard on the invite message says so", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    show(one(), ON, rpc({ invite: () => out({ draft: "kept-yours" }) }));
    await click(button("Invite Anna by email"));
    await click(button("Send"));
    await click(button("Copy"));
    expect(screen.getByRole("alert").textContent).toBe("Couldn't copy. Select the message and copy it.");
  });

  test("failed lessons get an amber line each, and nothing says it was sent", async () => {
    show(one(), ON, rpc({ invite: () => out({ invited: [], draft: "kept-yours", draftText: "", failed: [{ lesson: "l1", why: "Google answered 403." }] }) }));
    await click(button("Invite Anna by email"));
    await click(button("Send"));
    expect(screen.getByText("Google answered 403.").className).toBe("warn calwhy");
    expect(screen.queryByText(/Calendar invite sent/)).toBeNull();
    expect(screen.queryByText("Your draft was kept. The invite message:")).toBeNull();
    expect(screen.queryByText("Already invited.")).toBeNull();
  });

  test('only already invited: "Already invited."', async () => {
    show(one(), ON, rpc({ invite: () => out({ invited: [], already: ["l1"], draft: "kept-yours", draftText: "" }) }));
    await click(button("Invite Anna by email"));
    await click(button("Send"));
    expect(screen.getByText("Already invited.")).toBeTruthy();
    expect(screen.queryByText(/Calendar invite sent/)).toBeNull();
  });

  test("buttons are disabled while a press runs; a refusal shows its words in an amber line", async () => {
    let refuse: (cause: Error) => void = () => undefined;
    const call = rpc({ invite: () => new Promise((_, reject) => (refuse = reject)) });
    show(anna({ slots: lessons({ date: "2027-01-23" }) }), ON, call);
    await click(button("Invite Anna by email"));
    await click(button("Send"));
    for (const name of ["Invite Anna by email", "Invite to all their lessons", "Send", "Cancel"]) expect(button(name).disabled).toBe(true);
    await click(button("Send"));
    expect(call).toHaveBeenCalledTimes(1);
    await act(async () => refuse(new Error("Sample booking: no invite is ever sent.")));
    expect(screen.getByText("Sample booking: no invite is ever sent.").className).toBe("warn calwhy");
    expect(button("Invite Anna by email").disabled).toBe(false);
  });

  test("Invite to all their lessons: only the lessons that can be and are not yet invited, in date order, one call", async () => {
    const call = rpc();
    const row = anna({
      slots: lessons(
        { date: "2027-01-23", start: "12:00", status: "offered" },
        { date: "2027-01-05" },
        { date: "2027-01-24" },
        { date: "2027-01-25", status: "requested" },
        { date: "2026-12-30" },
        { date: null },
      ),
    });
    show(row, view({ l4: invitedTo(EMAIL.toLowerCase()) }), call);
    await click(button("Invite to all their lessons"));
    expect(screen.getByText(`Google will email ${EMAIL} an invite to Tue 5 Jan, 10:00 to 12:00 and Fri 22 Jan, 10:00 to 12:00 and Sat 23 Jan, 12:00 to 14:00. Send?`)).toBeTruthy();
    await click(button("Send"));
    expect(call.mock.calls).toEqual([["calendar_invite", { id: "anna-2027-01", lessons: ["l3", "l1", "l2"], email: EMAIL, source: "booking" }]]);
  });

  test("Invite to all leaves out a lesson too far ahead for the calendar, and it has no button of its own", async () => {
    const call = rpc();
    const row = anna({ slots: lessons({ date: "2027-01-23" }, { date: "2028-03-01" }) });
    show(row, ON, call);
    await click(button("Invite to all their lessons"));
    await click(button("Send"));
    expect(call.mock.calls).toEqual([["calendar_invite", { id: "anna-2027-01", lessons: ["l1", "l2"], email: EMAIL, source: "booking" }]]);
    cleanup();
    render(<CalendarButtons row={row} lesson={row.slots[2]} place={PLACE} calendar={ON} rpc={{ call } as never} today={TODAY} minutes={TEST_RULES.lessonMinutes} />);
    expect(inviteButton()).toBeNull();
  });

  test("no 'all' button with one lesson left to invite", () => {
    show(anna({ slots: lessons({ date: "2027-01-23" }) }), view({ l2: invitedTo(EMAIL) }));
    expect(inviteButton()).toBeTruthy();
    expect(all()).toBeNull();
  });

  test.each<[string, Parameters<typeof anna>[0], CalendarView]>([
    ["a sample booking", { sample: true }, ON],
    ["a handed-out lesson", { handoff: "out" }, ON],
    ["a requested lesson", { slots: [slot({ status: "requested" })] }, ON],
    ["a done lesson", { slots: [slot({ status: "done" })] }, ON],
    ["a past lesson", { slots: [slot({ date: "2026-12-31" })] }, ON],
    ["no date", { slots: [slot({ date: null })] }, ON],
    ["no time", { slots: [slot({ start: null })] }, ON],
    ["a frozen lesson", {}, view({ l1: { state: "frozen", why: "This booking file has a problem", event: null } })],
    ["sync off", {}, OFF],
  ])("no invite buttons on %s, with or without an email", (_, over, calendar) => {
    for (const email of [EMAIL, null]) {
      show(anna({ ...over, email }), calendar);
      expect(screen.queryByRole("button", { name: /invite|Look in their chat/i })).toBeNull();
      expect(screen.queryByText("Add their email to invite them")).toBeNull();
      cleanup();
    }
  });

  test("a lesson today, and one someone handed to him, can be invited", () => {
    show(anna({ slots: [slot({ date: TODAY })], handoff: "in" }), ON);
    expect(inviteButton()).toBeTruthy();
  });

  test("already invited with this address, whatever its case: no invite button", () => {
    show(one(), view({ l1: invitedTo("other@x.com", EMAIL.toUpperCase()) }));
    expect(inviteButton()).toBeNull();
    expect(screen.queryByText(EMAIL)).toBeNull();
  });

  test('invited only at another address: "Invite again"', () => {
    show(one(), view({ l1: invitedTo("old@x.com") }));
    expect(inviteButton()?.textContent).toBe("Invite again");
  });

  test("no email, one address in their chat: shown with Invite, sent with source chat", async () => {
    const call = rpc({ find: found(["anna@icloud.com"]) });
    show(anna({ email: null, slots: lessons() }), ON, call);
    expect(screen.getByText("Add their email to invite them")).toBeTruthy();
    expect(inviteButton()).toBeNull();
    await click(button("Look in their chat"));
    expect(screen.getByText("anna@icloud.com")).toBeTruthy();
    await click(button("Invite Anna by email"));
    await click(button("Send"));
    expect(call.mock.calls).toEqual([
      ["calendar_email_find", { id: "anna-2027-01" }],
      ["calendar_invite", { id: "anna-2027-01", lessons: ["l1"], email: "anna@icloud.com", source: "chat" }],
    ]);
    expect(screen.getByText("Calendar invite sent to anna@icloud.com.")).toBeTruthy();
  });

  test("two addresses: none is picked for him; the chosen one goes", async () => {
    const call = rpc({ find: found(["a@x.com", "b@x.com"]) });
    show(anna({ email: null }), ON, call);
    await click(button("Look in their chat"));
    expect(inviteButton()).toBeNull();
    await click(button("b@x.com"));
    expect(button("b@x.com").getAttribute("aria-pressed")).toBe("true");
    expect(button("a@x.com").getAttribute("aria-pressed")).toBe("false");
    await click(button("Invite Anna by email"));
    await click(button("Send"));
    expect(call.mock.calls[1][1]).toMatchObject({ email: "b@x.com", source: "chat" });
  });

  test.each([
    ["none", found([]), "No email in their messages. Add it on People."],
    ["unreadable", found([], { unreadable: true }), "Something in their messages looks like an email but can't be read. Add it on People."],
  ])("%s found: says so", async (_, find, words) => {
    show(anna({ email: null }), ON, rpc({ find }));
    await click(button("Look in their chat"));
    expect(screen.getByText(words)).toBeTruthy();
    expect(inviteButton()).toBeNull();
  });

  test("a note from the chat read is shown, and a refusal too", async () => {
    show(anna({ email: null }), ON, rpc({ find: found([], { note: "Couldn't read WhatsApp on the MacBook Air (asleep)." }) }));
    await click(button("Look in their chat"));
    expect(screen.getByText("Couldn't read WhatsApp on the MacBook Air (asleep).")).toBeTruthy();
    expect(screen.getByText("No email in their messages. Add it on People.")).toBeTruthy();
    cleanup();
    show(anna({ email: null }), ON, rpc({ find: () => Promise.reject(new Error("No such booking.")) }));
    await click(button("Look in their chat"));
    expect(screen.getByText("No such booking.").className).toBe("warn calwhy");
  });
});
