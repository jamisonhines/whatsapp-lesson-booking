// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Block } from "../src/availability";
import { calendarDays } from "../src/free";
import { monthBlocks } from "../src/calendar";
import { CalendarView } from "../ui/CalendarView";
import { TimelineView } from "../ui/TimelineView";
import { FRIEND_RULES, pb, TEST_RULES } from "./helpers/rules";

const scrolled: Element[] = [];
beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  } as never;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const booking = (id: string, client: string, slots: unknown[], guests = 1) =>
  pb(
    id,
    `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "snowboard"\nguests: ${JSON.stringify(Array.from({ length: guests }, (_, i) => ({ id: `g${i + 1}`, name: i === 0 ? client : `P${i + 1}`, whatsapp: null, level: null })))}\nslots: ${JSON.stringify(slots)}\nsample: false\n---\n`,
  );
const L = (id: string, date: string | null, start: string | null, status = "booked", sport = "snowboard") => ({ id, date, start, status, sport, guests: ["g1"] });
const tomas = booking("tomas-2026-12", "Tomas", [L("l1", "2027-01-22", "10:00")]);
const data = (bookings = [tomas], from = "2027-01-01", to = "2027-02-28") => calendarDays(bookings, [], from, to, TEST_RULES);

/** A booking with one lesson on Fri 22 Jan, at its own time and length. */
const own = (client: string, start: string, minutes: number) => booking(`${client.toLowerCase()}-2027-01`, client, [{ ...L("l1", "2027-01-22", start), minutes }]);

describe("CalendarView", () => {
  const show = (onDay = vi.fn()) => {
    const { days } = data();
    render(<CalendarView days={days} months={monthBlocks("2027-01-01", "2027-02-28")} today="2027-01-18" onDay={onDay} />);
    return onDay;
  };

  test("each day is a button that says its slots; no client names; tapping it opens that day", () => {
    const onDay = show();
    const fri = screen.getByRole("button", { name: "Fri 22 Jan: 10:00 booked, 12:00 free, 15:00 free" });
    expect(screen.queryByText(/Tomas/)).toBeNull();
    fireEvent.click(fri);
    expect(onDay).toHaveBeenCalledWith("2027-01-22");
  });

  test("today is marked, past days are dimmed, one title per month", () => {
    show();
    expect(screen.getByRole("button", { name: /^Mon 18 Jan/ }).getAttribute("aria-current")).toBe("date");
    expect(screen.getByRole("button", { name: /^Sun 17 Jan/ }).getAttribute("data-past")).toBe("true");
    expect(screen.getByRole("button", { name: /^Tue 19 Jan/ }).getAttribute("data-past")).toBe("false");
    expect(screen.getByRole("heading", { name: "January 2027" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "February 2027" })).toBeTruthy();
  });

  test("opens on the current month", () => {
    show();
    expect(scrolled).toContain(screen.getByRole("heading", { name: "January 2027" }).closest("section"));
  });
});

describe("TimelineView", () => {
  const show = (opts: { focus?: string | null; bookings?: ReturnType<typeof booking>[] } = {}) => {
    const onOpen = vi.fn();
    const { days } = data(opts.bookings ?? [tomas], "2027-01-17", "2027-01-31");
    render(<TimelineView days={days} today="2027-01-18" focus={opts.focus ?? null} onOpen={onOpen} minutes={TEST_RULES.lessonMinutes} starts={TEST_RULES.starts} />);
    return onOpen;
  };

  test("a lesson shows who, sport, people and status; the name opens the chat", () => {
    const onOpen = show();
    const card = screen.getByRole("article", { name: "Fri 22 Jan" });
    expect(within(card).getByText("Snowboard, 1 person")).toBeTruthy();
    expect(within(card).getByText("Booked")).toBeTruthy();
    expect(within(card).getAllByText("break")).toHaveLength(1);
    expect(within(card).getAllByText("Free")).toHaveLength(2);
    fireEvent.click(within(card).getByRole("button", { name: /Tomas/ }));
    expect(onOpen).toHaveBeenCalledWith("tomas-2026-12");
    expect(within(card).getAllByRole("button")).toHaveLength(2);
  });

  test("empty days fold into one line", () => {
    show();
    expect(screen.getByText("Sat 23 to Sun 31 Jan: all free")).toBeTruthy();
    expect(screen.getByText("Tue 19 to Thu 21 Jan: all free")).toBeTruthy();
  });

  test("a focused day scrolls into view and is highlighted; without one, today", () => {
    show({ focus: "2027-01-22" });
    const fri = screen.getByRole("article", { name: "Fri 22 Jan" });
    expect(fri.getAttribute("data-focus")).toBe("true");
    expect(scrolled).toContain(fri);
    cleanup();
    scrolled.length = 0;
    show();
    expect(scrolled).toContain(screen.getByRole("article", { name: "Today, Mon 18 Jan" }));
  });

  test("today is the server's today, not the device clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-19T01:00:00+04:00"));
    show();
    expect(screen.getByRole("article", { name: "Today, Mon 18 Jan" })).toBeTruthy();
  });

  test("two lessons in one slot: both names and a warning line", () => {
    show({ bookings: [tomas, booking("tom-2027-01", "Tom Brandt", [L("l1", "2027-01-22", "10:00", "offered", "ski")], 2)] });
    const card = screen.getByRole("article", { name: "Fri 22 Jan" });
    expect(within(card).getByRole("button", { name: /Tomas/ })).toBeTruthy();
    expect(within(card).getByRole("button", { name: /Tom Brandt/ })).toBeTruthy();
    expect(within(card).getByText("Two lessons at 10:00")).toBeTruthy();
  });

  const friday = () => screen.getByRole("article", { name: "Fri 22 Jan" });
  test("a lesson with its own time and length is one row with both, and the starts it takes are not there", () => {
    show({ bookings: [own("Vera", "10:30", 150)] });
    expect(within(friday()).getAllByRole("button", { name: /Vera/ })).toHaveLength(1);
    expect(friday().textContent).toMatch(/10:30to 13:00.*Vera.*break.*15:00/);
    expect(friday().textContent).not.toMatch(/10:00|12:00/);
    cleanup();
    show();
    expect(friday().textContent).not.toContain("to 12:00");
  });

  test("two lessons at once at other hours: the second says so; back to back it doesn't", () => {
    show({ bookings: [tomas, own("Vera", "11:00", 60), own("Ben", "13:00", 60)] });
    expect(within(friday()).getAllByText("Overlaps the one above")).toHaveLength(1);
    expect(friday().textContent).toMatch(/Tomas.*Overlaps the one above.*Vera.*break.*Ben/);
    cleanup();
    show({ bookings: [tomas, own("Vera", "12:00", 90)] });
    expect(within(friday()).queryByText("Overlaps the one above")).toBeNull();
  });

  test("a break shows only where one lesson ends before the next start, from settings.md", () => {
    const friend = calendarDays([], [], "2027-01-18", "2027-01-18", FRIEND_RULES).days;
    render(<TimelineView days={friend} today="2027-01-18" focus={null} onOpen={vi.fn()} minutes={FRIEND_RULES.lessonMinutes} starts={FRIEND_RULES.starts} />);
    const card = screen.getByRole("article", { name: /18 Jan/ });
    expect(within(card).getAllByText("break")).toHaveLength(1);
    expect(card.textContent).toMatch(/10:00.*break.*12:30.*14:30/);
    cleanup();
    const back = calendarDays([], [], "2027-01-18", "2027-01-18", { ...TEST_RULES, starts: ["10:00", "12:00", "14:00"] }).days;
    render(<TimelineView days={back} today="2027-01-18" focus={null} onOpen={vi.fn()} minutes={120} starts={TEST_RULES.starts} />);
    expect(screen.queryByText("break")).toBeNull();
  });

  test("a day off shows what it is; only its header can be tapped", () => {
    const onOpen = vi.fn();
    const { days } = calendarDays([], [{ date: "2027-01-20", from: null, to: null, what: "Mia's checkup" }], "2027-01-18", "2027-01-20", TEST_RULES);
    render(<TimelineView days={days} off={[{ date: "2027-01-20", from: null, to: null, what: "Mia's checkup" }]} today="2027-01-18" focus={null} onOpen={onOpen} minutes={TEST_RULES.lessonMinutes} starts={TEST_RULES.starts} />);
    const card = screen.getByRole("article", { name: "Wed 20 Jan" });
    expect(within(card).getByText("Mia's checkup")).toBeTruthy();
    expect(within(card).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Wed 20 Jan, busy"]);
  });
});

describe("the toggles", () => {
  const show = (off: Block[] = [], bookings: ReturnType<typeof booking>[] = []) => {
    const onChange = vi.fn();
    const { days } = calendarDays(bookings, off, "2027-01-17", "2027-01-24", TEST_RULES);
    render(<TimelineView days={days} off={off} onChange={onChange} today="2027-01-18" focus={null} onOpen={vi.fn()} minutes={120} starts={TEST_RULES.starts} />);
    return onChange;
  };
  const toggles = () => screen.queryAllByRole("switch").map((t) => `${t.getAttribute("aria-label")} ${t.getAttribute("aria-checked")}`);
  const off = (o: Partial<Block> = {}): Block => ({ date: "2027-01-20", from: "15:00", to: "17:00", what: "Blocked: Family", kind: "blocked", title: "Family", ...o });
  const head = (name: RegExp) => screen.getByRole("button", { name });

  test("a tap on a day shows them, another day takes over, a second tap hides them", () => {
    const onChange = show([off()]);
    expect(toggles()).toEqual([]);
    fireEvent.click(head(/^Wed 20 Jan, 2 free/));
    expect(toggles()).toEqual(["Wed 20 Jan free true", "Wed 20 Jan 10:00 free true", "Wed 20 Jan 12:00 free true", "Wed 20 Jan 15:00 free false"]);
    expect(screen.getByText("Family")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Wed 20 Jan 15:00 free" }));
    fireEvent.click(screen.getByRole("switch", { name: "Wed 20 Jan free" }));
    expect(onChange.mock.calls.map(([c]) => c)).toEqual([{ from: "2027-01-20", to: "2027-01-20", start: "15:00", open: true }, { from: "2027-01-20", to: "2027-01-20", start: null, open: false }]);
    fireEvent.click(head(/^Today/));
    expect(toggles()[0]).toBe("Today, Mon 18 Jan free true");
    fireEvent.click(head(/^Today/));
    expect(toggles()).toEqual([]);
  });

  test("a tap on a time shows them, and the next one switches it, but not a double tap", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const onChange = show([off()]);
    const at = (start: string) => within(screen.getByRole("article", { name: "Wed 20 Jan" })).getByText(start);
    fireEvent.click(at("12:00"));
    expect(toggles()).toHaveLength(4);
    fireEvent.click(at("12:00"));
    expect(onChange).not.toHaveBeenCalled();
    now.mockReturnValue(1500);
    fireEvent.click(at("12:00"));
    fireEvent.click(at("15:00"));
    // The toggle itself: once, not also by its row.
    fireEvent.click(screen.getByRole("switch", { name: "Wed 20 Jan 10:00 free" }));
    expect(onChange.mock.calls.map(([c]) => `${c.start} ${c.open}`)).toEqual(["12:00 false", "15:00 true", "10:00 false"]);
    now.mockRestore();
  });

  test("a lesson has none; a full day and one that is over can't be tapped", () => {
    const at = (date: string, ...starts: string[]) => starts.map((s, i) => L(`l${date.slice(8)}${i}`, date, s));
    show([], [booking("tomas-2026-12", "Tomas", [...at("2027-01-19", "10:00"), ...at("2027-01-21", "10:00", "12:00", "15:00"), ...at("2027-01-17", "10:00")])]);
    fireEvent.click(head(/^Tue 19 Jan/));
    expect(toggles()).toEqual(["Tue 19 Jan free true", "Tue 19 Jan 12:00 free true", "Tue 19 Jan 15:00 free true"]);
    expect(screen.queryByRole("button", { name: /^(Thu 21|Sun 17) Jan/ })).toBeNull();
  });

  test("what can't be opened here has none, and says where it is from", () => {
    show([off({ from: null, to: null, kind: "busy", title: "Dentist" })]);
    fireEvent.click(head(/^Wed 20 Jan, busy/));
    expect(toggles()).toEqual([]);
    expect(screen.getAllByText("In another calendar: Dentist. Change it there.")).toHaveLength(3);
  });

  test("a folded run unfolds to its days", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Tue 19 to Sun 24 Jan: all free" }));
    expect(screen.getAllByRole("article")).toHaveLength(7);
  });
});

describe("hold and slide in the Calendar", () => {
  afterEach(() => vi.useRealTimers());
  const show = (off: Block[] = []) => {
    vi.useFakeTimers();
    const [onDay, onChange] = [vi.fn(), vi.fn()];
    const { days } = calendarDays([], off, "2027-01-01", "2027-01-31", TEST_RULES);
    render(<CalendarView days={days} off={off} onChange={onChange} months={monthBlocks("2027-01-01", "2027-01-31")} today="2027-01-18" onDay={onDay} />);
    return { onDay, onChange };
  };
  const at = (d: number) => document.querySelector(`[data-day="2027-01-${d}"]`)!;
  const send = (type: string, el: Element, { isPrimary = true, ...o }: { isPrimary?: boolean; clientY?: number } = {}) => {
    document.elementFromPoint = () => el;
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1, ...o });
    act(() => void el.dispatchEvent(Object.assign(e, { pointerId: 1, pointerType: "touch", isPrimary })));
  };
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const slide = (a: number, b: number) => {
    send("pointerdown", at(a));
    wait(300);
    send("pointermove", at(b), { clientY: 50 });
    send("pointerup", at(b));
  };

  test("free days become busy, in either direction, and the days are not opened", () => {
    const { onDay, onChange } = show();
    slide(22, 20);
    send("click", at(22));
    expect(onChange.mock.calls).toEqual([[{ from: "2027-01-20", to: "2027-01-22", start: null, open: false }]]);
    expect(onDay).not.toHaveBeenCalled();
    expect(document.querySelector("[data-held]")).toBeNull();
  });
  test("from a busy day they open; from one blocked elsewhere they close", () => {
    const busy: Block = { date: "2027-01-20", from: null, to: null, what: "Trip" };
    const { onChange } = show([busy, { ...busy, date: "2027-01-25", kind: "rule" }]);
    slide(20, 21);
    slide(25, 26);
    expect(onChange.mock.calls.map(([c]) => c.open)).toEqual([true, false]);
  });
  test("a short tap opens the day; a scroll, a lost touch and a day that is over change nothing", () => {
    const { onDay, onChange } = show();
    send("pointerdown", at(20));
    wait(100);
    send("pointerup", at(20));
    send("click", at(20));
    expect(onDay).toHaveBeenCalledWith("2027-01-20");
    send("pointerdown", at(20));
    send("pointermove", at(27), { clientY: 30 });
    wait(400);
    send("pointerup", at(27));
    send("pointerdown", at(20));
    wait(300);
    send("pointercancel", at(20));
    send("pointerup", at(21));
    slide(15, 20);
    // A second finger, the first one on a heading: no hold.
    send("pointerdown", at(20), { isPrimary: false });
    wait(300);
    send("pointerup", at(20));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("another instructor's times", () => {
  const times = { state: "ok" as const, open: [{ date: "2027-01-22", start: "12:00" }], from: "2027-01-18", to: "2027-01-31" };
  const nino = { id: "nino", name: "Nino", times };
  const view = (over: Partial<Parameters<typeof CalendarView>[0]> = {}) => {
    cleanup();
    const onWho = vi.fn();
    render(<CalendarView days={data().days} months={monthBlocks("2027-01-01", "2027-02-28")} today="2027-01-18" onDay={vi.fn()} others={[nino]} onWho={onWho} starts={TEST_RULES.starts} {...over} />);
    return onWho;
  };

  test("nobody to show: no row", () => {
    view({ others: [] });
    expect(screen.queryByRole("group", { name: "Whose times" })).toBeNull();
  });

  test("his own first; a tap asks for theirs and back", () => {
    let onWho = view();
    expect(screen.getByRole("button", { name: "You" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Fri 22 Jan: 10:00 booked, 12:00 free, 15:00 free" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Nino" }));
    expect(onWho).toHaveBeenCalledWith("nino");
    onWho = view({ who: "nino" });
    fireEvent.click(screen.getByRole("button", { name: "You" }));
    expect(onWho).toHaveBeenCalledWith(null);
  });

  test("theirs: open or taken on the days read, nothing outside them, none of his lessons", () => {
    view({ who: "nino" });
    expect(screen.getByRole("button", { name: "Fri 22 Jan: 10:00 taken, 12:00 looks open, 15:00 taken" })).toBeTruthy();
    for (const day of ["Sun 17 Jan", "Mon 1 Feb"]) expect(screen.getByRole("button", { name: `${day}: not known` }).querySelectorAll("span")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("until Sun 31 Jan");
  });

  test("couldn't check: said, no bars; one who is gone gives way to his own", () => {
    view({ who: "nino", others: [{ ...nino, times: { ...times, state: "unchecked", open: [] } }] });
    expect(screen.getByRole("status").textContent).toBe("Couldn't check Nino's times with Google.");
    expect(screen.getByRole("button", { name: "Fri 22 Jan: not known" })).toBeTruthy();
    view({ who: "ben" });
    expect(screen.getByRole("button", { name: "You" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("the day opened from the Calendar says when they look open; no other day does", () => {
    const { days } = data([tomas], "2027-01-17", "2027-02-05");
    const at = (focus: string | null) => {
      cleanup();
      render(<TimelineView days={days} today="2027-01-18" focus={focus} onOpen={vi.fn()} minutes={120} starts={TEST_RULES.starts} others={[nino]} />);
    };
    at("2027-01-22");
    expect(within(screen.getByRole("article", { name: "Fri 22 Jan" })).getByText("Nino looks open: 12:00")).toBeTruthy();
    expect(screen.getAllByText(/Nino/)).toHaveLength(1);
    // His own starts, not the hours his lessons have that day.
    cleanup();
    render(<TimelineView days={data([own("Vera", "10:30", 90)]).days} today="2027-01-18" focus="2027-01-22" onOpen={vi.fn()} minutes={120} starts={TEST_RULES.starts} others={[nino]} />);
    expect(screen.getByText("Nino looks open: 12:00")).toBeTruthy();
    at("2027-01-25");
    expect(screen.getByText("Nino: nothing open")).toBeTruthy();
    for (const day of [null, "2027-02-03"]) {
      at(day);
      expect(screen.queryByText(/Nino/)).toBeNull();
    }
  });
});
