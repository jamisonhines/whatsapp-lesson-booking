// The booking tabs as the page shows them, for the tab and lesson card tests:
// BookingDetail with the route held in state (a tab tap changes the view) and
// a fake server that keeps the saved booking.
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { parseBooking, type Booking, type Guest, type Lesson } from "../src/booking";
import type { Rules } from "../src/rules";
import { TEST_RULES } from "./helpers/rules";
import type { CalendarView } from "../src/calsync";
import type { InstructorBook } from "../src/instructors";
import type { View } from "../src/route";
import { BookingDetail } from "../ui/BookingDetail";

export const GUESTS: Guest[] = [
  { id: "g1", name: "Maya Torres", whatsapp: "+15550100101", level: "beginner" },
  { id: "g2", name: "Daniel Kim", whatsapp: "+15550100177", level: null },
  { id: "g3", name: "Sam", whatsapp: null, level: null },
];
export const SLOTS: Lesson[] = [
  { id: "l1", date: "2027-01-05", start: "10:00", status: "paid", sport: "snowboard", guests: ["g1", "g2"], meeting_point: "Gondola 1, bottom station" },
  { id: "l2", date: "2027-01-06", start: "10:00", status: "booked", sport: "ski", guests: ["g1", "g2"] },
  { id: "l3", date: "2027-01-07", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1", "g3"], base: 120 },
];
export const build = (guests: Guest[], slots: Lesson[], rules: Rules = TEST_RULES): Booking =>
  parseBooking(
    "maya-torres-2027-01",
    `---\nformat: 2\nclient: ${JSON.stringify(guests[0].name)}\nwhatsapp: ${JSON.stringify(guests[0].whatsapp)}\nsport: "snowboard"\nguests: ${JSON.stringify(guests)}\nslots: ${JSON.stringify(slots)}\n---\n\n## Notes\n\n- 2026-12-17: Referred by Sam.\n`,
    rules,
  );

type Patch = { id: string; patch: { guests?: Guest[]; slots?: Lesson[]; email?: string | null }; baseHash?: string };
type Call = (method: string, input?: unknown) => Promise<unknown>;
export const CHAT = { state: "ok", note: null, mac: "MacBook Air", readAt: "", name: null, total: 0, messages: [] };

/** BookingDetail with the route held in state: a tab tap changes the view. */
export function Tabs({
  row,
  call,
  report,
  refetch,
  go,
  start,
  money,
  instructors,
  today,
  calendar,
  rules = TEST_RULES,
  onOpenBooking = () => undefined,
}: {
  row: Booking;
  rules?: Rules;
  call: Call;
  report: (e: unknown) => void;
  refetch: () => void;
  go: (v: View) => void;
  start: View;
  money?: boolean;
  instructors?: InstructorBook;
  today?: string;
  calendar?: CalendarView;
  onOpenBooking?: (id: string) => void;
}) {
  const [view, setView] = useState<View>(start);
  return (
    <BookingDetail
      row={row as never}
      rules={rules}
      rpc={{ call } as never}
      report={report}
      refetch={refetch}
      view={view}
      money={money}
      instructors={instructors}
      today={today}
      calendar={calendar}
      onOpenBooking={onOpenBooking}
      go={(v) => {
        go(v);
        setView(v);
      }}
      onBack={() => undefined}
    />
  );
}

export function setup(
  opts: { guests?: Guest[]; slots?: Lesson[]; focus?: "money"; refuse?: string; names?: Record<string, string>; view?: View; instructors?: InstructorBook; today?: string; headsUp?: (b: Booking) => Booking["headsUp"]; calendar?: CalendarView; rules?: Rules } = {},
) {
  const rules = opts.rules ?? TEST_RULES;
  let current = build(opts.guests ?? GUESTS, opts.slots ?? SLOTS, rules);
  const first = current;
  const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
    if (method === "booking_patch") {
      if (opts.refuse !== undefined) throw new Error(opts.refuse);
      const { patch } = input as Patch;
      const email = "email" in patch ? patch.email! : current.email;
      current = { ...build(patch.guests ?? current.guests, patch.slots ?? current.slots, rules), email };
      if (opts.headsUp !== undefined) current.headsUp = opts.headsUp(current);
      return current;
    }
    if (method === "chat_read") return CHAT;
    if (method === "photo_get") return { photo: (input as { phone: string }).phone === "+15550100101" ? "data:image/jpeg;base64,/9j/MAYA" : null };
    if (method === "name_lookup") return { name: opts.names?.[(input as { phone: string }).phone] ?? null };
    if (method === "booking_note") return current;
    if (method === "instructor_add") {
      const name = (input as { name: string }).name;
      const id = name.toLowerCase();
      const book = opts.instructors ?? { default_percent: 20, instructors: [] };
      return { id, book: { ...book, instructors: [...book.instructors, { id, name, percent: null, sample: false }] } };
    }
    return null;
  });
  const report = vi.fn();
  const refetch = vi.fn();
  const go = vi.fn();
  const onOpenBooking = vi.fn();
  const page = (row: Booking) => <Tabs row={row} call={call} report={report} refetch={refetch} go={go} start={opts.view ?? "lessons"} money={opts.focus === "money"} instructors={opts.instructors} today={opts.today} calendar={opts.calendar} rules={rules} onOpenBooking={onOpenBooking} />;
  const r = render(page(first));
  const patches = () => call.mock.calls.filter((c) => c[0] === "booking_patch").map((c) => c[1] as Patch);
  const last = () => patches().at(-1)!;
  /** A change made elsewhere (an agent) lands: the list read brings the new booking. */
  const landed = (guests: Guest[], slots: Lesson[]) => {
    current = build(guests, slots, rules);
    r.rerender(page(current));
  };
  return { first, call, report, refetch, go, onOpenBooking, patches, last, landed };
}

export const head = () => document.querySelector(".bline") as HTMLElement;
/** The open tab's panel. */
export const panel = () => document.querySelector("[role=tabpanel]:not([hidden])") as HTMLElement;
export const sections = () => Array.from(panel().querySelectorAll("section[aria-label]")).map((s) => s.getAttribute("aria-label"));
export const toTab = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));

export const card = (date: RegExp | string) => screen.getByRole("button", { name: typeof date === "string" ? new RegExp(`^${date}(?! ·)`) : date });
export const openCard = (date: string) => {
  fireEvent.click(card(date));
  return screen.getByRole("group", { name: `Lesson ${date}` });
};
