// bb-plugin-lessons: the Lessons page in bb's sidebar.
//
// The Leads page's frame: the list of bookings on the left, the Overview or one
// booking on the right. When the page's own pane is narrow (a phone, or a
// squeezed window) CSS shows one of the two, with a back arrow on the right one.
// A booking opens on its chat; the Lessons, People and Notes tabs sit beside it,
// and the Agent button opens the Agent window (the sub-paths are in
// src/route.ts). All data comes from server.ts over RPC; the
// server publishes "lessons-changed" whenever a booking file changes, so the
// page never goes stale, including after a hand edit. While settings.md's
// rules (prices, lesson length, starts) have a problem, one panel says what to
// fix in place of the list: nothing is priced on a guess.
import { useCallback, useEffect, useRef, useState } from "react";
import { definePluginApp, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { AutoStatus, Booking, DraftJob, rpcContract } from "./server";
import type { CalendarView } from "./src/calsync";
import type { DayOff } from "./src/daysoff";
import type { InstructorBook } from "./src/instructors";
import type { OneDayRule, PlaceSettings } from "./src/settings";
import type { Rules } from "./src/rules";
import { blockedLine } from "./src/setup-words";
import { BookingList } from "./ui/BookingList";
import { BookingDetail, NO_CALENDAR } from "./ui/BookingDetail";
import { BackArrow, SnowflakeIcon } from "./ui/icons";
import { CSS } from "./ui/style";
import { THEME } from "./ui/theme";
import { boardPath, instructorFocus, instructorPath, parseRoute, routePath, type View } from "./src/route";
import { Overview } from "./ui/Overview";
import { readLastPage, reopenTarget, saveLastPage } from "./ui/lastPage";

export type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

function useBookings() {
  const rpc = useRpc<typeof rpcContract>();
  const [rows, setRows] = useState<Booking[] | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const [daysOff, setDaysOff] = useState<DayOff[]>([]);
  const [instructors, setInstructors] = useState<InstructorBook>({ default_percent: 20, instructors: [] });
  const [place, setPlace] = useState<PlaceSettings>();
  const [calendarBusy, setCalendarBusy] = useState<DayOff[]>([]);
  const [oneDay, setOneDay] = useState<OneDayRule | null>(null);
  const [calendar, setCalendar] = useState<CalendarView>(NO_CALENDAR);
  const [drafting, setDrafting] = useState<Record<string, DraftJob>>({});
  const [rules, setRules] = useState<Rules | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [whatsapp, setWhatsapp] = useState<"on" | "off">("on");
  const [auto, setAuto] = useState<AutoStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const report = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause));
  }, []);
  const refetch = useCallback(
    () =>
      rpc.call("bookings_list").then((out) => {
        setRows(out.rows);
        setToday(out.today);
        setDaysOff(out.daysOff);
        if (out.instructors) setInstructors(out.instructors);
        setPlace(out.place);
        setDrafting(out.drafting);
        setCalendarBusy(out.calendarBusy ?? []);
        setOneDay(out.oneDay ?? null);
        setCalendar(out.calendar ?? NO_CALENDAR);
        setRules(out.rules ?? null);
        setBlocked(out.blocked ?? null);
        setWhatsapp(out.whatsapp === "off" ? "off" : "on");
        setAuto(out.auto ?? null);
        setError(null);
      }, report),
    [rpc, report],
  );
  useEffect(() => {
    void refetch();
  }, [refetch]);
  useRealtime("lessons-changed", refetch);
  return { rpc, rows, today, daysOff, calendarBusy, oneDay, calendar, instructors, place, drafting, rules, blocked, whatsapp, auto, error, report, refetch, clearError: () => setError(null) };
}

export function LessonsPage({ subPath }: { subPath: string }) {
  const { rpc, rows, today, daysOff, calendarBusy, oneDay, calendar, instructors, place, drafting, rules, blocked, whatsapp, auto, error, report, refetch, clearError } = useBookings();
  const nav = useBbNavigate();
  // `from`: the view this booking was opened from, kept in the address, so Back returns there (never history.back()).
  const { id: selected, view, board, day, from, money } = parseRoute(subPath);
  // ownGo: the last sub-path this page went to itself. bb opens the page at its top
  // every time he comes back; then it goes back to the page he was on (ui/lastPage).
  const ownGo = useRef<string | undefined>(undefined);
  const go = (sub: string) => {
    ownGo.current = sub;
    nav.toPluginPanel("lessons", { subPath: sub });
  };
  useEffect(() => {
    const back = reopenTarget(subPath, ownGo.current, readLastPage());
    if (back !== null) go(back);
    else saveLastPage(subPath);
    // go is a fresh function each render; subPath alone decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subPath]);
  const row = rows?.find((r) => r.id === selected) ?? null;
  const openFromBoard = (id: string, view: View) => go(routePath(id, view, board === "list" ? null : boardPath(board, day)));
  // Only a phone needs this: it hides the list while a booking or the Overview is shown.
  const open = selected !== null || board !== "list";

  const overview = (
    <Overview
      rows={rows}
      rules={rules}
      book={instructors}
      rpc={rpc}
      report={report}
      refetch={refetch}
      today={today}
      daysOff={daysOff}
      calendarBusy={calendarBusy}
      oneDay={oneDay}
      availability={calendar.on}
      board={board}
      day={day}
      onBoard={(tab) => go(boardPath(tab))}
      onDay={(d) => go(boardPath("timeline", d))}
      onOpen={openFromBoard}
      onBack={() => go("")}
      focus={instructorFocus(subPath)}
      auto={auto}
    />
  );
  const right =
    selected === null ? (
      overview
    ) : row === null || rules === null ? (
      <>
        <div className="ph">
          <BackArrow onClick={() => go(from ?? "")} />
        </div>
        <div className="empty">{rows === null ? "Loading..." : "No booking by that name."}</div>
      </>
    ) : (
      // key: a new booking gets a fresh chat box, so a half-typed draft never lands on the wrong one.
      <BookingDetail
        key={row.id}
        row={row}
        rules={rules}
        rpc={rpc}
        report={report}
        refetch={refetch}
        job={drafting[row.id]}
        view={view}
        money={money}
        instructors={instructors}
        today={today ?? undefined}
        place={place}
        whatsapp={whatsapp}
        calendar={calendar}
        go={(v) => go(routePath(row.id, v, from))}
        onBack={() => go(from ?? "")}
        onOpenBooking={(id) => go(routePath(id, "lessons", from))}
      />
    );

  return (
    // THEME: the chat parts are styled with Tailwind's color names.
    <div className={"lessons " + THEME}>
      <style>{CSS}</style>
      <div className={open ? "app open" : "app"}>
        <h1>Lessons</h1>
        {error === null ? null : (
          <div role="alert" className="toast err">
            <span>{error}</span>{" "}
            <button type="button" className="b ghost" onClick={clearError}>
              Dismiss
            </button>
          </div>
        )}
        {blocked !== null ? (
          <div className="blocked">
            <p className="needs">{blockedLine(blocked)}</p>
          </div>
        ) : (
          <div className="body">
            <aside className="side">
              <BookingList rows={rows} today={today} selected={selected} onSelect={(id) => go(routePath(id, "chat"))} onOverview={() => go("overview")} onInstructor={(id) => go(instructorPath(id))} selectedInstructor={instructorFocus(subPath)} rpc={rpc} report={report} refetch={refetch} instructors={instructors} currency={rules?.currency ?? null} />
            </aside>
            {/* key: each booking, and the Overview, starts at its own top. */}
            <main className="main" key={selected ?? "overview"}>
              <div className="flex h-full min-h-0 flex-col">{right}</div>
            </main>
          </div>
        )}
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: "lessons/snowflake", component: SnowflakeIcon });
  app.slots.navPanel({
    id: "lessons",
    title: "Lessons",
    icon: "lessons/snowflake",
    path: "lessons",
    component: LessonsPage,
  });
});
