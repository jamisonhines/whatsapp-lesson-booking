// @vitest-environment jsdom
// Sharing: an instructor's Calendar tab (the address, the switch and its pop-up, when they look open),
// the warnings on top of it, and who else is on his times (in Settings). Made-up people; no Google.
import { useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime, loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import appModule from "../app";
import { NEEDS_OK as SERVER_NEEDS_OK } from "../src/gws-share";
import type { Instructor, InstructorBook } from "../src/instructors";
import type { PersonShare } from "../src/share";
import type { ShareState } from "../src/share-rpc";
import { ADDRESS_CHANGED as SERVER_ADDRESS_CHANGED } from "../src/share-rpc";
import { NO_ACCOUNT as SERVER_NO_ACCOUNT } from "../src/share-record";
import { ADDRESS_CHANGED, InstructorCalendar, NEEDS_OK, NO_ACCOUNT, OthersOn, unknownShare } from "../ui/ShareBox";
import { useShareCards } from "../ui/useShareCards";
import { TEST_RULES, pb } from "./helpers/rules";

installTestPluginRuntime();
Element.prototype.scrollIntoView = () => {};

const TODAY = "2027-01-10";
const CANT = "Can't check with Google right now.";
const OFF_TIP = " Tap to turn off.";
const WAITING = "Your first request to share is still unanswered.";
const TOP = "See the note at the top.";
const nino: Instructor = { id: "nino", name: "Nino", percent: null, sample: false, whatsapp: null, google: "nino@example.com", their_calendar: null };
const bookOf = (...instructors: Instructor[]): InstructorBook => ({ default_percent: 20, instructors });
const state = (person: Partial<PersonShare> = {}, more: Partial<ShareState> = {}): ShareState => ({
  people: { nino: { state: "off", why: null, ...person } },
  others: [],
  old: null,
  needsOk: false,
  theirs: {},
  offers: {},
  calendar: null,
  me: "me@example.com",
  starts: ["10:00", "12:00", "15:00"],
  ...more,
});

// Taps are a second apart, unless a test makes them a double tap.
let clock = 0;
beforeEach(() => {
  clock = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const tap = (el: HTMLElement) => {
  clock += 1000;
  fireEvent.click(el);
};

const ann = pb("ann-2027-01", `---\nformat: 2\nclient: "Ann"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Ann","whatsapp":null,"level":null}]\nslots: []\nsample: false\n---\n\n## Notes\n`);

type Answers = Record<string, (input: never) => unknown>;
function show(share: ShareState | null, { book = bookOf(nino), answers = {} }: { book?: InstructorBook; answers?: Answers } = {}) {
  const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => (answers[method] ?? (() => (method === "settings_calendars" ? { calendars: [], error: null, chosen: { bookings: null, daysOff: [] } } : { ok: true })))(input as never));
  const refetch = vi.fn();
  const onDay = vi.fn();
  const rpc = { call } as never;
  const Tabs = ({ s, b }: { s: ShareState | null; b: InstructorBook }) => {
    const cards = useShareCards(rpc, refetch, s);
    return (
      <>
        {b.instructors.map((i) => (
          <div key={i.id} role="tabpanel" aria-label={i.name}>
            <InstructorCalendar instructor={i} book={b} share={s} rpc={rpc} refetch={refetch} cards={cards} today={TODAY} onDay={onDay} />
          </div>
        ))}
        <OthersOn share={s} rpc={rpc} refetch={refetch} />
      </>
    );
  };
  const r = render(<Tabs s={share} b={book} />);
  /** All but the list of his calendars, which the tab asks for as it opens. */
  const calls = () => call.mock.calls.filter(([method]) => method !== "settings_calendars");
  return { call, calls, refetch, onDay, again: (s: ShareState | null, b = book) => r.rerender(<Tabs s={s} b={b} />), container: r.container };
}
const card = (name = /Nino|Calendar/ as string | RegExp) => within(screen.getByRole("tabpanel", { name }));
const toggle = () => card().getByRole("button", { name: "They can see when you are open" });
const knob = () => card().getByRole("switch", { name: "They can see when you are open" });
const line = () => card().getByRole("status").textContent;
const pop = () => within(screen.getByRole("dialog"));
const refusal = (why: string) => () => Promise.reject(new Error(why));
const held = () => {
  let done!: (v: unknown) => void;
  const wait = new Promise((resolve) => (done = resolve));
  return { wait, done: () => act(async () => done({ ok: true })) };
};

describe("the line under the switch", () => {
  test.each([
    [{ state: "off" }, "false", "Off"],
    [{ state: "off", why: "Google didn't add Nino. Try again." }, "false", "Google didn't add Nino. Try again."],
    [{ state: "starting" }, "true", "Setting up..."],
    [{ state: "on" }, "true", "On"],
  ] as [Partial<PersonShare>, string, string][])("%o", (person, checked, words) => {
    show(state(person));
    expect(knob().getAttribute("aria-checked")).toBe(checked);
    expect(line()).toBe(words);
  });

  test("failed, or can't check: never off", () => {
    for (const [share, words] of [
      [unknownShare(null), CANT + OFF_TIP],
      [unknownShare(state({ state: "on" })), CANT + OFF_TIP],
      [state({ state: "cant-check" }), CANT + OFF_TIP],
      [state({ state: "cant-check", why: "Two of them" }), "Two of them." + OFF_TIP],
      [state({ state: "cant-check", why: NEEDS_OK }, { needsOk: true }), TOP + OFF_TIP],
      // Nothing can be turned off from here before that.
      [state({ state: "cant-check", why: NO_ACCOUNT }), NO_ACCOUNT],
    ] as [ShareState | null, string][]) {
      show(share);
      expect(card().queryByRole("switch")).toBeNull();
      expect(line()).toBe(words);
      cleanup();
    }
  });

  test("the page's words are the server's", () => {
    expect([NO_ACCOUNT, ADDRESS_CHANGED]).toEqual([SERVER_NO_ACCOUNT, SERVER_ADDRESS_CHANGED]);
  });

  test("the first answer still out: says so, and a tap does nothing", async () => {
    const { calls } = show(null);
    expect(card().queryByRole("switch")).toBeNull();
    expect(line()).toBe("Still checking with Google.");
    await act(async () => tap(toggle()));
    expect(calls()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(line()).toBe("Still checking with Google.");
  });

  test("no address: off, can't be tapped, and says what to do first", () => {
    show(state(), { book: bookOf({ ...nino, google: null }) });
    expect((knob() as HTMLButtonElement).disabled).toBe(true);
    expect(line()).toBe("Add their Google address first.");
  });

  test("the address gone from the file while they are shared with: still on, and can be turned off", async () => {
    const { calls } = show(state({ state: "on" }), { book: bookOf({ ...nino, google: null }) });
    expect(line()).toBe("On");
    tap(knob());
    await waitFor(() => expect(calls()).toEqual([["share_off", { id: "nino" }]]));
  });

  test("a sample has nothing to share, and Google is not asked", () => {
    const { call } = show(state(), { book: bookOf({ ...nino, sample: true }) });
    expect(card().getByText("A sample has no Google Calendar to share.")).toBeTruthy();
    expect(card().queryByRole("switch")).toBeNull();
    expect(card().queryByText("Google address")).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
});

describe("turning on", () => {
  test("asks first and sends nothing until Share", async () => {
    const { calls, refetch } = show(state());
    tap(knob());
    expect(pop().getByRole("heading").textContent).toBe("Share with Nino?");
    expect(Array.from(screen.getByRole("dialog").querySelectorAll("p")).map((p) => p.textContent)).toEqual([
      "Google emails nino@example.com a link. They see blocks that say only Open or Taken, for the next 60 days. No names, prices, chats or places.",
    ]);
    expect(pop().getAllByRole("button").map((b) => b.textContent)).toEqual(["Share", "Cancel"]);
    expect(calls()).toEqual([]);
    tap(pop().getByRole("button", { name: "Share" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls()).toEqual([["share_on", { id: "nino", email: "nino@example.com" }]]);
    expect(refetch).toHaveBeenCalledTimes(1);
    // Before the next read has come.
    expect(line()).toBe("Setting up...");
  });

  test("Cancel and Escape send nothing", () => {
    const { calls } = show(state());
    tap(knob());
    tap(pop().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    tap(knob());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls()).toEqual([]);
  });

  test("a double tap on Share sends once", async () => {
    const wait = held();
    const { calls } = show(state(), { answers: { share_on: () => wait.wait } });
    tap(knob());
    const share = pop().getByRole("button", { name: "Share" });
    tap(share);
    tap(share);
    await wait.done();
    expect(calls()).toHaveLength(1);
  });

  test("a double tap on the switch does not answer the pop-up, nor one on Share turn it off again", async () => {
    const { calls } = show(state());
    tap(knob());
    clock += 100;
    fireEvent.click(pop().getByRole("button", { name: "Share" }));
    expect(calls()).toEqual([]);
    tap(pop().getByRole("button", { name: "Share" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    clock += 100;
    fireEvent.click(knob());
    expect(calls()).toEqual([["share_on", { id: "nino", email: "nino@example.com" }]]);
  });

  test("refused: the words on the card, and the switch can be tapped again", async () => {
    const { again } = show(state(), { answers: { share_on: refusal("Ben already has that address.") } });
    tap(knob());
    tap(pop().getByRole("button", { name: "Share" }));
    await waitFor(() => expect(card().getByRole("alert").textContent).toBe("Ben already has that address."));
    // It may have got through: not off before Google was read anew.
    expect(line()).toBe(CANT + OFF_TIP);
    again(state());
    expect(line()).toBe("Off");
    expect(card().getByRole("alert").textContent).toBe("Ben already has that address.");
    tap(knob());
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("the address changed while the pop-up was open: it sends the one it showed, closes, and the card says why not", async () => {
    const { calls, again } = show(state(), { answers: { share_on: refusal("The address changed. Look again.") } });
    tap(knob());
    again(state(), bookOf({ ...nino, google: "other@example.com" }));
    expect(screen.getByRole("dialog").textContent).toContain("Google emails nino@example.com a link.");
    tap(pop().getByRole("button", { name: "Share" }));
    await waitFor(() => expect(card().getByRole("alert").textContent).toBe("The address changed. Look again."));
    expect(calls()).toEqual([["share_on", { id: "nino", email: "nino@example.com" }]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    again(state(), bookOf({ ...nino, google: "third@example.com" }));
    expect(card().getByRole("alert").textContent).toBe("The address changed. Look again.");
    again(state(), bookOf({ ...nino, google: "other@example.com" }));
    // Looking again shows the new one, and is the answer to those words.
    tap(knob());
    expect(card().queryByRole("alert")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("Google emails other@example.com a link.");
  });

  test("the address changed on another page: the words stay when the read brings the new one, until he saves one", async () => {
    const { again } = show(state(), { answers: { share_on: refusal("The address changed. Look again.") } });
    tap(knob());
    tap(pop().getByRole("button", { name: "Share" }));
    await waitFor(() => expect(card().getByRole("alert").textContent).toBe("The address changed. Look again."));
    again(state(), bookOf({ ...nino, google: "other@example.com" }));
    expect(card().getByRole("alert").textContent).toBe("The address changed. Look again.");
    tap(card().getByRole("button", { name: "Change Nino's Google address" }));
    fireEvent.change(card().getByRole("textbox"), { target: { value: "third@example.com" } });
    tap(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(card().queryByRole("alert")).toBeNull());
  });

  test("any other refusal is about the address that was sent: gone with another one on the card", async () => {
    const { again } = show(state(), { answers: { share_on: refusal("Ben has the same Google address.") } });
    tap(knob());
    again(state(), bookOf({ ...nino, google: "other@example.com" }));
    tap(pop().getByRole("button", { name: "Share" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(card().queryByRole("alert")).toBeNull();
  });

  test("while it is on its way the pop-up says so and can be closed; the card goes on saying it, never off", async () => {
    const wait = held();
    const { calls, again } = show(state(), { answers: { share_on: () => wait.wait } });
    tap(knob());
    tap(pop().getByRole("button", { name: "Share" }));
    expect(pop().getByRole("status").textContent).toBe("Setting up...");
    expect((pop().getByRole("button", { name: "Share" }) as HTMLButtonElement).disabled).toBe(true);
    tap(pop().getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(line()).toBe("Setting up...");
    // A read from before the server began.
    again(state());
    expect(line()).toBe("Setting up...");
    await wait.done();
    expect(line()).toBe("Setting up...");
    expect(calls()).toHaveLength(1);
    again(state({ state: "on" }));
    expect(line()).toBe("On");
  });

  test("Escape closes it on its way too", async () => {
    const wait = held();
    show(state(), { answers: { share_on: () => wait.wait } });
    tap(knob());
    tap(pop().getByRole("button", { name: "Share" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(line()).toBe("Setting up...");
    await wait.done();
  });

  test("still on its way, it can be turned off; the late answer to Share does not undo that", async () => {
    const wait = held();
    const { calls, again } = show(state(), { answers: { share_on: () => wait.wait } });
    tap(knob());
    tap(pop().getByRole("button", { name: "Share" }));
    tap(pop().getByRole("button", { name: "Close" }));
    tap(knob());
    // Share may still reach the server after the turning off.
    await waitFor(() => expect(line()).toBe(WAITING + OFF_TIP));
    expect(calls().map((c) => c[0])).toEqual(["share_on", "share_off"]);
    again(state());
    expect(line()).toBe(WAITING + OFF_TIP);
    // A tap turns off again: no pop-up whose Share would do nothing.
    tap(toggle());
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(calls().map((c) => c[0])).toEqual(["share_on", "share_off", "share_off"]));
    await waitFor(() => expect(line()).toBe(WAITING + OFF_TIP));
    await wait.done();
    // Which of the two Google saw last is for the next read to say.
    expect(line()).toBe(CANT + OFF_TIP);
    again(state());
    expect(line()).toBe("Off");
  });

  test("no Google Calendar set up: refused with that, and never asked to turn it off", async () => {
    const { again } = show(state({ why: NO_ACCOUNT }), { answers: { share_on: refusal(NO_ACCOUNT) } });
    expect(knob().getAttribute("aria-checked")).toBe("false");
    tap(knob());
    tap(pop().getByRole("button", { name: "Share" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(line()).toBe(NO_ACCOUNT);
    expect(card().queryByRole("alert")).toBeNull();
    again(state({ why: NO_ACCOUNT }));
    expect(line()).toBe(NO_ACCOUNT);
  });

  test("a second share before the first is answered is not sent, and says so", async () => {
    const wait = held();
    const call = vi.fn(() => wait.wait);
    const { result } = renderHook(() => useShareCards({ call } as never, vi.fn(), state()));
    act(() => void result.current.send("nino", "nino@example.com"));
    await act(() => result.current.send("nino", "other@example.com"));
    expect(call).toHaveBeenCalledTimes(1);
    expect(result.current.of("nino").failed).toEqual({ turning: "on", why: WAITING, google: "other@example.com" });
    expect(result.current.of("nino").going).toBe("on");
    await wait.done();
  });

  test("Google's OK missing: the switch still works", () => {
    show(state({ why: NEEDS_OK }, { needsOk: true }));
    tap(knob());
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("turning off", () => {
  test.each(["on", "starting", "cant-check"] as const)("from %s: at once, with no question", async (from) => {
    const { calls, refetch } = show(state({ state: from }));
    tap(toggle2());
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(calls()).toEqual([["share_off", { id: "nino" }]]);
    expect(line()).toBe("Off");
  });
  /** A switch, or a plain button while it can't be checked. */
  const toggle2 = () => card().queryByRole("switch") ?? toggle();

  test("failing keeps it on, says so on the card, and the next tap works", async () => {
    const words = "Couldn't reach Google, so Nino can still see your times. Try again.";
    let ok = false;
    const { calls, again } = show(state({ state: "on" }), { answers: { share_off: () => (ok ? { ok: true } : Promise.reject(new Error(words))) } });
    tap(knob());
    await waitFor(() => expect(card().getByRole("alert").textContent).toBe(words));
    expect(line()).toBe(CANT + OFF_TIP);
    again(state({ state: "on" }));
    expect(knob().getAttribute("aria-checked")).toBe("true");
    expect(line()).toBe("On");
    expect(card().getByRole("alert").textContent).toBe(words);
    // A read that can't check either; the words stay.
    again(state({ state: "cant-check", why: CANT }));
    expect(card().getByRole("alert").textContent).toBe(words);
    ok = true;
    tap(toggle());
    await waitFor(() => expect(line()).toBe("Off"));
    expect(card().queryByRole("alert")).toBeNull();
    expect(calls()).toHaveLength(2);
  });

  test("a double tap sends once, and it stays on until Google has answered", async () => {
    const wait = held();
    const { calls } = show(state({ state: "on" }), { answers: { share_off: () => wait.wait } });
    tap(knob());
    tap(knob());
    expect(line()).toBe("Turning off...");
    expect(knob().getAttribute("aria-checked")).toBe("true");
    await wait.done();
    expect(calls()).toHaveLength(1);
    expect(line()).toBe("Off");
  });

  test("what the next read says wins over the tap", async () => {
    const { again } = show(state({ state: "on" }));
    tap(knob());
    await waitFor(() => expect(line()).toBe("Off"));
    again(state({ state: "on" }));
    expect(line()).toBe("On");
  });
});

describe("the Google address", () => {
  test("add: a bad one is refused here, a good one is saved", async () => {
    const { calls, refetch } = show(state(), { book: bookOf({ ...nino, google: null }, { ...nino, id: "ben", name: "Ben", google: "ben@example.com" }) });
    tap(card().getByRole("button", { name: "Add Nino's Google address" }));
    const box = card().getByRole("textbox", { name: "Nino's Google address" });
    const save = (text: string) => {
      fireEvent.change(box, { target: { value: text } });
      tap(card().getByRole("button", { name: "Save" }));
    };
    save("nino");
    await waitFor(() => expect(card().getByRole("alert").textContent).toBe("That isn't an email address."));
    save("ben@example.com");
    await waitFor(() => expect(card().getByRole("alert").textContent).toBe("Ben already has that address."));
    expect(calls()).toEqual([]);
    save(" Nino@Example.com ");
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(calls()).toEqual([["instructor_set", { id: "nino", google: "nino@example.com" }]]);
    expect(card().queryByRole("textbox")).toBeNull();
  });

  test("saved as it was: nothing is sent", async () => {
    const { calls } = show(state({ state: "on" }));
    tap(card().getByRole("button", { name: "Change Nino's Google address" }));
    tap(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(card().queryByRole("textbox")).toBeNull());
    expect(calls()).toEqual([]);
  });

  test("changed while shared with: the server's words on the card, and what he typed stays", async () => {
    show(state({ state: "on" }), { answers: { instructor_set: refusal("Turn sharing off first.") } });
    expect(card().getByText(/nino@example\.com/)).toBeTruthy();
    tap(card().getByRole("button", { name: "Change Nino's Google address" }));
    fireEvent.change(card().getByRole("textbox"), { target: { value: "" } });
    tap(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(card().getByRole("alert").textContent).toBe("Turn sharing off first."));
    expect((card().getByRole("textbox") as HTMLInputElement).value).toBe("");
  });

  test("while it is being saved the box is read-only", async () => {
    const wait = held();
    show(state(), { answers: { instructor_set: () => wait.wait } });
    tap(card().getByRole("button", { name: "Change Nino's Google address" }));
    const box = card().getByRole("textbox") as HTMLInputElement;
    expect(box.readOnly).toBe(false);
    fireEvent.change(box, { target: { value: "new@example.com" } });
    tap(card().getByRole("button", { name: "Save" }));
    expect(box.readOnly).toBe(true);
    await wait.done();
    expect(card().queryByRole("textbox")).toBeNull();
  });

  test("a second tap on Change closes the box and keeps the text", () => {
    show(state());
    const change = () => tap(card().getByRole("button", { name: "Change Nino's Google address" }));
    change();
    fireEvent.change(card().getByRole("textbox"), { target: { value: "half@typ" } });
    change();
    expect(card().queryByRole("textbox")).toBeNull();
    change();
    expect((card().getByRole("textbox") as HTMLInputElement).value).toBe("half@typ");
  });

  test("typed text survives a refresh", () => {
    const { again } = show(state());
    tap(card().getByRole("button", { name: "Change Nino's Google address" }));
    fireEvent.change(card().getByRole("textbox"), { target: { value: "half@typ" } });
    again(state(), bookOf({ ...nino }));
    expect((card().getByRole("textbox") as HTMLInputElement).value).toBe("half@typ");
  });
});

describe("when they look open", () => {
  const theirs = (t: Partial<ShareState["theirs"][string]>) => state({}, { theirs: { nino: { state: "ok", open: [], from: TODAY, to: "2027-03-11", ...t } } });
  const fold = () => within(card().getByRole("region", { name: "When they look open" }));
  const says = () => card().getByRole("region", { name: "When they look open" }).querySelector("p")!.textContent;
  /** His calendars have been read. */
  const read = () => act(async () => undefined);

  test("the months up to the last day read, open and taken at his starts; a tap opens his own day", () => {
    const { onDay } = show(theirs({ open: [{ date: "2027-01-11", start: "10:00" }, { date: "2027-01-11", start: "15:00" }] }));
    expect(fold().getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["January 2027", "February 2027", "March 2027"]);
    expect(says()).toContain("until Thu 11 Mar");
    expect(fold().getByRole("button", { name: "Tue 12 Jan: 10:00 taken, 12:00 taken, 15:00 taken" })).toBeTruthy();
    expect(fold().getByRole("button", { name: "Sat 9 Jan: not known" })).toBeTruthy();
    // Weeks that are over are left out.
    expect(fold().queryByRole("button", { name: /^Sun 3 Jan/ })).toBeNull();
    // Their tab is about them alone: nobody else to pick.
    expect(fold().queryByRole("button", { name: "You" })).toBeNull();
    tap(fold().getByRole("button", { name: "Mon 11 Jan: 10:00 looks open, 12:00 taken, 15:00 looks open" }));
    expect(onDay.mock.calls).toEqual([["2027-01-11"]]);
  });

  test("not shared, couldn't check, not known yet: says so, with no empty months", () => {
    const asks: [ShareState | null, string, boolean][] = [
      [theirs({ state: "not-shared" }), "Nino hasn't shared their calendar with you yet.", true],
      [theirs({ state: "unchecked" }), "Couldn't check with Google.", true],
      [unknownShare(null), "Couldn't check with Google.", true],
      [state(), "Still checking with Google.", false],
      [null, "Still checking with Google.", false],
    ];
    for (const [share, words, copy] of asks) {
      show(share);
      expect(says()).toBe(words);
      expect(fold().queryByRole("heading", { level: 3 }), words).toBeNull();
      expect(fold().queryByText("Copy what to ask") !== null, words).toBe(copy);
      cleanup();
    }
  });

  test("Copy what to ask copies the text", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    show(theirs({ state: "not-shared" }));
    await act(async () => tap(fold().getByText("Copy what to ask")));
    expect(writeText.mock.calls).toEqual([
      [`Hi! Can we see each other's open times, so we can pass on lessons? In Google Calendar on a computer: Settings, your calendar, Shared with, Add people, put in me@example.com, and pick "See only free/busy".`],
    ]);
    expect(fold().getByText("Copied")).toBeTruthy();
    cleanup();
    show({ ...theirs({ state: "not-shared" }), me: null, starts: [] });
    await act(async () => tap(fold().getByText("Copy what to ask")));
    expect(writeText.mock.lastCall).toEqual([
      `Hi! Can we see each other's open times, so we can pass on lessons? In Google Calendar on a computer: Settings, your calendar, Shared with, Add people, put in my Google address (ask me for it), and pick "See only free/busy".`,
    ]);
    vi.unstubAllGlobals();
  });

  test("copying refused: the text to select by hand", async () => {
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText: refusal("no") } }));
    show(theirs({ state: "not-shared" }));
    await act(async () => tap(fold().getByText("Copy what to ask")));
    expect(card().getByRole("alert").textContent).toBe("Couldn't copy. Select this and copy it:");
    expect(card().getByText(/^Hi! Can we see/)).toBeTruthy();
    vi.unstubAllGlobals();
  });

  const cal = (id: string, name: string, canWrite: boolean) => ({ id, name, canWrite });
  const found = (calendars: unknown, error: string | null = null) => ({ calendars, error, chosen: { bookings: null, daysOff: [] } });
  const picker = () => card().getByRole("combobox", { name: "Their times come from" }) as HTMLSelectElement;
  const options = () => Array.from(picker().options).map((o) => o.textContent);

  test("their times come from: asked of Google once, as the tab opens; those he can't write to; saved as picked", async () => {
    const { call, refetch } = show(theirs({}), { answers: { settings_calendars: () => found([cal("me@example.com", "Mine", true), cal("n@group.calendar.google.com", "Nino: open or taken", false)]) } });
    await read();
    expect(options()).toEqual(["Their Google address", "Nino: open or taken"]);
    await act(async () => void fireEvent.change(picker(), { target: { value: "n@group.calendar.google.com" } }));
    expect(call.mock.calls).toEqual([["settings_calendars"], ["instructor_set", { id: "nino", their_calendar: "n@group.calendar.google.com" }]]);
    expect(refetch).toHaveBeenCalled();
    expect(picker().value).toBe("n@group.calendar.google.com");
  });

  test("the list can't be read: their address and the one already chosen, and why", async () => {
    const chosen = { ...nino, their_calendar: "n@group.calendar.google.com" };
    for (const answer of [() => found(null, "Google said no."), refusal("Google said no.")]) {
      const { calls } = show(theirs({}), { book: bookOf(chosen), answers: { settings_calendars: answer } });
      await read();
      expect(options()).toEqual(["Their Google address", "n@group.calendar.google.com"]);
      expect(picker().value).toBe("n@group.calendar.google.com");
      expect(card().getByText("Google said no.")).toBeTruthy();
      await act(async () => void fireEvent.change(picker(), { target: { value: "" } }));
      expect(calls().at(-1)).toEqual(["instructor_set", { id: "nino", their_calendar: null }]);
      cleanup();
    }
  });

  test("found by itself: named, first in the list, and their main calendar is there to pick", async () => {
    const it = { id: "n@group.calendar.google.com", name: "Nino: open or taken" };
    const { calls } = show(theirs({ found: it }), { answers: { settings_calendars: () => found([cal(it.id, it.name, false), cal("c@x.example", "Club", false)]) } });
    expect(card().getByText('From their calendar "Nino: open or taken".')).toBeTruthy();
    await read();
    expect(options()).toEqual(["Nino: open or taken", "Club", "Their main calendar"]);
    await act(async () => void fireEvent.change(picker(), { target: { value: "nino@example.com" } }));
    expect(calls().at(-1)).toEqual(["instructor_set", { id: "nino", their_calendar: "nino@example.com" }]);
  });

  test("offered: named, no times, and Use it saves it", async () => {
    const { calls } = show(state({}, { offers: { nino: { id: "n@group.calendar.google.com", name: "Nino: open or taken" } } }));
    expect(says()).toBe('"Nino: open or taken" is in your Google calendars.');
    expect(fold().queryByText("Copy what to ask")).toBeNull();
    await act(async () => tap(fold().getByText("Use it")));
    expect(calls()).toEqual([["instructor_set", { id: "nino", their_calendar: "n@group.calendar.google.com" }]]);
  });

  test("an offer that isn't theirs can be passed over; two that may be: he picks", async () => {
    const list = { answers: { settings_calendars: () => found([cal("n@group.calendar.google.com", "Nino: open or taken", false)]) } };
    const cases: [ShareState, string][] = [
      [state({}, { offers: { nino: { id: "n@group.calendar.google.com", name: "Nino: open or taken" } } }), '"Nino: open or taken" is in your Google calendars.'],
      [theirs({ state: "unchecked", several: true }), "Two calendars may be theirs. Pick one."],
    ];
    for (const [share, words] of cases) {
      const { calls } = show(share, list);
      expect(says()).toBe(words);
      await read();
      expect(options()).toEqual(["Not picked yet", "Nino: open or taken", "Their main calendar"]);
      await act(async () => void fireEvent.change(picker(), { target: { value: "nino@example.com" } }));
      expect(calls().at(-1)).toEqual(["instructor_set", { id: "nino", their_calendar: "nino@example.com" }]);
      cleanup();
    }
  });

  test("not shared yet: the email from Google is named", () => {
    show(theirs({ state: "not-shared" }));
    expect(card().getByText("If Google emailed you about it, open that email and add the calendar.")).toBeTruthy();
  });

  test("a refused pick goes back, with the words", async () => {
    show(theirs({}), { answers: { settings_calendars: () => found([cal("n@x.example", "Nino", false)]), instructor_set: refusal("That isn't one of your Google calendars.") } });
    await read();
    await act(async () => void fireEvent.change(picker(), { target: { value: "n@x.example" } }));
    expect(picker().value).toBe("");
    expect(card().getByRole("alert").textContent).toBe("That isn't one of your Google calendars.");
  });
});

describe("who else, and what is wrong", () => {
  test("others on his times: each with Remove, a wide one with what is wrong", async () => {
    const others = [{ rule: "user:ben@example.com", who: "ben@example.com", wide: false }, { rule: "default", who: "Anyone", wide: true }];
    const { calls, refetch } = show(state({}, { others }), { book: bookOf() });
    const list = within(screen.getByRole("region", { name: "Also on your shared times" }));
    expect(list.getByText("Also on your shared times:")).toBeTruthy();
    expect(list.getAllByRole("listitem").map((li) => li.querySelector("span")!.textContent)).toEqual(["ben@example.com", "Anyone has more access than Lessons gives."]);
    tap(list.getByRole("button", { name: "Remove Anyone" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(calls()).toEqual([["share_off", { rule: "default" }]]);
  });

  test("Remove failing says so there", async () => {
    show(state({}, { others: [{ rule: "r", who: "ben@example.com", wide: false }] }), { answers: { share_off: refusal("Couldn't reach Google.") } });
    tap(screen.getByRole("button", { name: "Remove ben@example.com" }));
    await waitFor(() => expect(screen.getByRole("alert").closest("li")!.textContent).toContain("ben@example.com"));
  });

  test("Remove says it is working", async () => {
    const wait = held();
    show(state({}, { others: [{ rule: "r", who: "ben@example.com", wide: false }, { rule: "s", who: "ana@example.com", wide: false }] }), { answers: { share_off: () => wait.wait } });
    tap(screen.getByRole("button", { name: "Remove ben@example.com" }));
    expect(within(screen.getByRole("region", { name: "Also on your shared times" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["Removing...", "Remove"]);
    await wait.done();
    expect(screen.getByRole("button", { name: "Remove ben@example.com" }).textContent).toBe("Remove");
  });

  test("no others, nothing wrong: nothing there", () => {
    const { container } = show(state());
    expect(screen.queryByText(/Also on your shared times/)).toBeNull();
    expect(container.querySelector(".needs")).toBeNull();
  });

  test("a failed read keeps whoever was listed", () => {
    show(unknownShare(state({}, { others: [{ rule: "r", who: "ben@example.com", wide: false }] })));
    expect(screen.getByText("ben@example.com")).toBeTruthy();
  });

  test("times that may be old, and why", () => {
    show(state({}, { old: "days-off.md is missing." }));
    expect(screen.getByText("Your shared times may be out of date: days-off.md is missing.")).toBeTruthy();
  });

  test("Google's OK is asked for once, whatever the cards and the old line say", () => {
    expect(NEEDS_OK).toBe(SERVER_NEEDS_OK);
    const ben = { ...nino, id: "ben", name: "Ben", google: "ben@example.com" };
    const people = { nino: { state: "off" as const, why: NEEDS_OK }, ben: { state: "cant-check" as const, why: NEEDS_OK } };
    for (const old of [null, NEEDS_OK]) {
      const { container } = show(state({}, { needsOk: true, people, old }), { book: bookOf(nino) });
      expect(container.textContent!.split(NEEDS_OK)).toHaveLength(2);
      expect(line()).toBe(TOP);
      cleanup();
      show(state({}, { needsOk: true, people, old }), { book: bookOf(ben) });
      expect(card("Ben").getByRole("status").textContent).toBe(TOP + OFF_TIP);
      cleanup();
    }
  });
});

describe("the page's read", () => {
  const TAB = "instructor--nino/calendar";
  const chat = pb("instructor--nino", `---\nformat: 2\nclient: "Nino"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Nino","whatsapp":null,"level":null}]\nslots: []\nsample: false\n---\n\n## Notes\n`);
  type Call = (input?: unknown) => unknown;
  async function page(share: Call, more: Record<string, Call> = {}, realtimeConnectionState: "connected" | "connecting" = "connected") {
    const app = await loadPluginApp(appModule);
    const panel = app.navPanels.find((p) => p.id === "lessons")!;
    const Page = panel.component as (props: { subPath: string }) => ReactNode;
    let go!: (sub: string) => void;
    // bb changes the address on the page as it stands.
    const Routed = () => {
      const [subPath, set] = useState(TAB);
      go = set;
      return <Page subPath={subPath} />;
    };
    const asked: string[] = [];
    const answers: Record<string, Call> = {
      bookings_list: list,
      share_state: share,
      share_on: () => ({ ok: true }),
      settings_calendars: () => ({ calendars: [], error: null, chosen: { bookings: null, daysOff: [] } }),
      ...more,
    };
    const slot = renderSlot({ ...panel, component: Routed } as never, { subPath: TAB } as never, {
      realtimeConnectionState,
      rpc: Object.fromEntries(Object.entries(answers).map(([method, answer]) => [method, (input: unknown) => (asked.push(method), answer(input))])) as never,
    });
    const count = (method: string) => asked.filter((m) => m === method).length;
    return { count, changed: () => slot.behavior.emitRealtime("lessons-changed", null), connection: slot.behavior.setRealtimeConnectionState, go: (sub: string) => act(async () => go(sub)) };
  }
  const list = () => ({ rows: [ann], instructorChats: [chat], today: TODAY, drafting: {}, daysOff: [], rules: TEST_RULES, blocked: null, instructors: bookOf(nino) });

  test("one share_state per read of the page, and the last answer shows", async () => {
    let now = state({ state: "on" });
    const { count, changed } = await page(() => now);
    await waitFor(() => expect(line()).toBe("On"));
    await waitFor(() => expect([count("bookings_list"), count("share_state"), count("settings_calendars")]).toEqual([1, 1, 1]));
    now = state();
    await changed();
    await waitFor(() => expect(line()).toBe("Off"));
    expect([count("bookings_list"), count("share_state")]).toEqual([2, 2]);
  });

  test("it fails after it said off: can't check, with no error line", async () => {
    let fail = false;
    const { changed } = await page(() => {
      if (fail) throw new Error("no");
      return state();
    });
    await waitFor(() => expect(line()).toBe("Off"));
    fail = true;
    await changed();
    await waitFor(() => expect(line()).toBe(CANT + OFF_TIP));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("an older answer that comes late does not replace a newer one", async () => {
    const waiting: ((s: ShareState) => void)[] = [];
    const { changed } = await page(() => new Promise((resolve) => waiting.push(resolve)));
    await waitFor(() => expect(waiting).toHaveLength(1));
    expect(line()).toBe("Still checking with Google.");
    await changed();
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => waiting[1](state({ state: "on" })));
    await act(async () => waiting[0](state()));
    expect(line()).toBe("On");
  });

  test.each([["share", state(), "Setting up..."], ["turn off, lost", state({ state: "starting" }), CANT + OFF_TIP]])("a read asked for before the tap (%s) and answered after it is passed over", async (what, first, words) => {
    const waiting: ((s: ShareState) => void)[] = [];
    let slow = false;
    const { changed } = await page(() => (slow ? new Promise((resolve) => waiting.push(resolve)) : first), { share_off: () => Promise.reject(new Error("no connection")) });
    await waitFor(() => expect(line()).not.toBe("Still checking with Google."));
    slow = true;
    await changed();
    await waitFor(() => expect(waiting).toHaveLength(1));
    tap(knob());
    if (what === "share") tap(pop().getByRole("button", { name: "Share" }));
    // The read the tap itself asks for.
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => waiting[0](state()));
    expect(line()).toBe(words);
    await act(async () => waiting[1](state({ state: "on" })));
    expect(line()).toBe("On");
  });

  test("the list can't be read after an Off: can't check, also when an answer from before it comes late", async () => {
    let fail = false;
    const late: ((s: ShareState) => void)[] = [];
    let slow = false;
    const { changed } = await page(() => (slow ? new Promise((resolve) => late.push(resolve)) : state()), {
      bookings_list: () => {
        if (fail) throw new Error("no connection");
        return list();
      },
    });
    await waitFor(() => expect(line()).toBe("Off"));
    slow = true;
    await changed();
    await waitFor(() => expect(late).toHaveLength(1));
    fail = true;
    await changed();
    await waitFor(() => expect(line()).toBe(CANT + OFF_TIP));
    await act(async () => late[0](state()));
    expect(line()).toBe(CANT + OFF_TIP);
  });

  test("the connection is lost while he shares: can't check, not Off; back again, the page is read anew", async () => {
    let lost = false;
    const orLost = (answer: () => unknown) => () => {
      if (lost) throw new Error("no connection");
      return answer();
    };
    let now = state();
    const { count, connection } = await page(orLost(() => now), {
      bookings_list: orLost(list),
      share_on: () => {
        lost = true;
        throw new Error("no connection");
      },
    });
    await waitFor(() => expect(line()).toBe("Off"));
    tap(knob());
    tap(pop().getByRole("button", { name: "Share" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(count("bookings_list")).toBe(2));
    expect(line()).toBe(CANT + OFF_TIP);
    await connection("reconnecting");
    expect(count("bookings_list")).toBe(2);
    lost = false;
    now = state({ state: "on" });
    await connection("connected");
    await waitFor(() => expect(line()).toBe("On"));
    expect(count("bookings_list")).toBe(3);
  });

  test("the first connection is no reason to read twice", async () => {
    const { count, connection } = await page(() => state(), {}, "connecting");
    await waitFor(() => expect(line()).toBe("Off"));
    await connection("connected");
    expect(count("bookings_list")).toBe(1);
    await connection("connecting");
    await connection("connected");
    await waitFor(() => expect(count("bookings_list")).toBe(2));
  });

  test("another tab or a booking and back: what he typed is still there", async () => {
    const { go } = await page(() => state());
    await waitFor(() => expect(line()).toBe("Off"));
    tap(card().getByRole("button", { name: "Change Nino's Google address" }));
    fireEvent.change(card().getByRole("textbox"), { target: { value: "half@typ" } });
    for (const sub of ["calendar", "instructor--nino/commission", "ann-2027-01/lessons"]) {
      await go(sub);
      expect(screen.queryByRole("region", { name: "Your times" })).toBeNull();
      await go(TAB);
      expect((card().getByRole("textbox") as HTMLInputElement).value).toBe("half@typ");
    }
  });

  test("another tab and back while Share is on its way: still setting up, and the answer is not lost", async () => {
    let answer!: (v: unknown) => void;
    const { go } = await page(() => state(), { share_on: () => new Promise((_, reject) => (answer = () => reject(new Error("Ben already has that address.")))) });
    await waitFor(() => expect(line()).toBe("Off"));
    tap(knob());
    tap(pop().getByRole("button", { name: "Share" }));
    tap(pop().getByRole("button", { name: "Close" }));
    await go("calendar");
    await go(TAB);
    expect(line()).toBe("Setting up...");
    await go("calendar");
    await act(async () => answer(null));
    await go(TAB);
    expect(card().getByRole("alert").textContent).toBe("Ben already has that address.");
  });
});
