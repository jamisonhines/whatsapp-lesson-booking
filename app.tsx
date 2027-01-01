// bb-plugin-lessons: the Lessons page in bb's sidebar.
//
// The Leads page's frame: the list of bookings on the left, the Overview or one
// booking on the right. When the page's own pane is narrow (a phone, or a
// squeezed window) CSS shows one of the two, with a back arrow on the right one.
// An instructor opens on their chat, with tabs of their own (ui/InstructorChat); the robot in the list opens
// the Agent over all of them (ui/GeneralAgent).
// A booking opens on its chat; the Lessons, People and Notes tabs sit beside it,
// and the Agent button opens the Agent window (the sub-paths are in
// src/route.ts). While the hand scrolls down, the headers and tabs fold away
// to give the page more room (ui/useHideNav). All data comes from server.ts over RPC; the
// server publishes "lessons-changed" whenever a booking file changes, so the
// page never goes stale, including after a hand edit. While settings.md's
// rules (prices, lesson length, starts) have a problem, one panel says what to
// fix in place of the list: nothing is priced on a guess.
import { useCallback, useEffect, useRef, useState } from "react";
import { definePluginApp, useBbNavigate, useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { AutoStatus, Booking, DraftJob, rpcContract } from "./server";
import type { HealthView } from "./src/health";
import type { CalendarView } from "./src/calsync";
import type { Block } from "./src/availability";
import type { DayOff } from "./src/daysoff";
import type { InstructorBook } from "./src/instructors";
import type { OneDayRule, PlaceSettings } from "./src/settings";
import type { Rules } from "./src/rules";
import type { ShareState } from "./src/share-rpc";
import { blockedLine, NO_FOLDER } from "./src/setup-words";
import { isGeneralAgent } from "./src/general-agent";
import { NO_CARD, instructorChatId, instructorOf, isInstructorChat } from "./src/instructor-chat";
import { BookingList } from "./ui/BookingList";
import { BookingDetail, NO_CALENDAR, NO_PLACE } from "./ui/BookingDetail";
import { GeneralAgent } from "./ui/GeneralAgent";
import { InstructorChat } from "./ui/InstructorChat";
import { RequestsContext, type RequestsHere } from "./ui/Requests";
import type { RequestView } from "./src/requests";
import { BackArrow, SnowflakeIcon } from "./ui/icons";
import { CSS } from "./ui/style";
import { THEME } from "./ui/theme";
import { boardPath, instructorFocus, instructorPath, parseRoute, routePath, type View } from "./src/route";
import { Overview } from "./ui/Overview";
import { SetUp } from "./ui/SetUp";
import { unknownShare } from "./ui/ShareBox";
import { readLastPage, reopenTarget, saveLastPage } from "./ui/lastPage";
import { useHideNav } from "./ui/useHideNav";
import { useShareCards } from "./ui/useShareCards";
import { toAnswer } from "./src/request-view";

export type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

function useBookings() {
  const rpc = useRpc<typeof rpcContract>();
  const [rows, setRows] = useState<Booking[] | null>(null);
  const [instructorChats, setInstructorChats] = useState<Booking[]>([]);
  const [requests, setRequests] = useState<RequestView[]>([]);
  const [today, setToday] = useState<string | null>(null);
  const [daysOff, setDaysOff] = useState<DayOff[]>([]);
  const [instructors, setInstructors] = useState<InstructorBook>({ default_percent: 20, instructors: [] });
  const [place, setPlace] = useState<PlaceSettings>();
  const [calendarBusy, setCalendarBusy] = useState<Block[]>([]);
  const [oneDay, setOneDay] = useState<OneDayRule | null>(null);
  const [calendar, setCalendar] = useState<CalendarView>(NO_CALENDAR);
  const [drafting, setDrafting] = useState<Record<string, DraftJob>>({});
  const [rules, setRules] = useState<Rules | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [whatsapp, setWhatsapp] = useState<"on" | "off">("on");
  const [auto, setAuto] = useState<AutoStatus | null>(null);
  const [health, setHealth] = useState<HealthView | null>(null);
  const [{ share, read: shareRead }, setShare] = useState<{ share: ShareState | null; read: number }>({ share: null, read: 0 });
  const [error, setError] = useState<string | null>(null);
  const report = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause));
  }, []);
  // Google may take a while, so the page never waits for this one. Two reads can overlap: an older answer never replaces a newer.
  const asked = useRef(0);
  const shown = useRef(0);
  const showShare = useCallback((read: number, next: (was: ShareState | null) => ShareState) => {
    if (read < shown.current) return;
    shown.current = read;
    setShare((was) => ({ share: next(was.share), read }));
  }, []);
  const refetch = useCallback(
    () => {
      const read = ++asked.current;
      return rpc.call("bookings_list").then((out) => {
        setRows(out.rows);
        setInstructorChats(out.instructorChats ?? []);
        setRequests(out.requests ?? []);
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
        setHealth(out.health ?? null);
        setError(null);
        if ((out.blocked ?? null) !== null) return;
        // A failed read has no toast: the cards say they can't check.
        rpc.call("share_state").then((state) => showShare(read, () => state), () => showShare(read, unknownShare));
      }, (cause) => {
        // No answer at all: what the cards said before may be wrong by now.
        showShare(read, unknownShare);
        report(cause);
      });
    },
    [rpc, report, showShare],
  );
  useEffect(() => {
    void refetch();
  }, [refetch]);
  useRealtime("lessons-changed", refetch);
  // A request an instructor sent shows without their chat being opened. The server looks at most every 2 minutes, and tells of what it finds.
  const working = rows !== null && rules !== null && blocked === null;
  useEffect(() => {
    if (!working) return;
    const look = () => {
      if (document.visibilityState !== "hidden") void Promise.resolve(rpc.call("request_look")).catch(() => undefined);
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [rpc, working]);
  // What changed while the connection was lost was never told.
  const connection = useRealtimeConnectionState();
  const last = useRef<"first" | "connected" | "lost">("first");
  useEffect(() => {
    if (connection !== "connected") {
      // Not there yet the first time is no loss.
      if (last.current === "connected") last.current = "lost";
      return;
    }
    if (last.current === "lost") void refetch();
    last.current = "connected";
  }, [connection, refetch]);
  const shareCards = useShareCards(rpc, refetch, share, { asked, shown: shareRead });
  return { rpc, rows, instructorChats, requests, today, daysOff, calendarBusy, oneDay, calendar, instructors, place, drafting, rules, blocked, whatsapp, auto, health, share, shareCards, error, report, refetch, clearError: () => setError(null) };
}

export function LessonsPage({ subPath }: { subPath: string }) {
  const { rpc, rows, instructorChats, requests, today, daysOff, calendarBusy, oneDay, calendar, instructors, place, drafting, rules, blocked, whatsapp, auto, health, share, shareCards, error, report, refetch, clearError } = useBookings();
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
  // Whose page is open now, for an answer that comes late; null once he has left Lessons.
  const openNow = useRef<string | null>(selected);
  useEffect(() => {
    openNow.current = selected;
    return () => void (openNow.current = null);
  }, [selected]);
  const row = (selected !== null && isInstructorChat(selected) ? instructorChats : rows)?.find((r) => r.id === selected) ?? null;
  const openFromBoard = (id: string, view: View) => go(routePath(id, view, board === "list" ? null : boardPath(board, day)));
  // Only a phone needs this: it hides the list while a booking or the Overview is shown.
  const open = selected !== null || board !== "list";
  // The navigation folds away on a scroll down (ui/useHideNav): each booking, tab and board starts with it shown; the list keeps its own.
  const mainNav = useHideNav(subPath);
  const sideNav = useHideNav("side");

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
      board={board}
      day={day}
      onBoard={(tab) => go(boardPath(tab))}
      onDay={(d) => go(boardPath("timeline", d))}
      onOpen={openFromBoard}
      onBack={() => go("")}
      focus={instructorFocus(subPath)}
      auto={auto}
      health={health}
      share={share}
    />
  );
  const right =
    selected === null ? (
      overview
    ) : isGeneralAgent(selected) && rows !== null && rules !== null ? (
      <GeneralAgent chats={[...rows, ...instructorChats]} rpc={rpc} timeZone={(place ?? NO_PLACE).timeZone} report={report} refetch={refetch} onBack={() => go(from ?? "")} onOpen={(id) => go(routePath(id, "chat"))} />
    ) : row === null || rules === null ? (
      <>
        <div className="ph">
          <BackArrow onClick={() => go(from ?? "")} />
        </div>
        <div className="empty">{rows === null ? "Loading..." : selected !== null && isInstructorChat(selected) ? NO_CARD : "No booking by that name."}</div>
      </>
    ) : isInstructorChat(row.id) ? (
      <InstructorChat
        key={row.id}
        row={row}
        rpc={rpc}
        report={report}
        refetch={refetch}
        job={drafting[row.id]}
        view={view}
        place={place}
        whatsapp={whatsapp}
        go={(v) => go(routePath(row.id, v, from))}
        onBack={() => go(from ?? "")}
        rows={rows ?? []}
        book={instructors}
        currency={rules.currency}
        today={today}
        share={share}
        shareCards={shareCards}
        onOpenBooking={(id) => go(routePath(id, "lessons", routePath(row.id, view, from)))}
        onDay={(d) => go(boardPath("timeline", d))}
        onDeleted={() => openNow.current === row.id && go(from ?? "")}
      />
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
        share={share}
        go={(v) => go(routePath(row.id, v, from))}
        onBack={() => go(from ?? "")}
        onOpenBooking={(id) => go(routePath(id, "lessons", from))}
      />
    );

  const asked: Record<string, number> = {};
  for (const a of today === null ? [] : toAnswer(requests, instructors, today)) asked[a.instructor] = (asked[a.instructor] ?? 0) + 1;

  const requestsHere: RequestsHere | null =
    rows === null || rules === null
      ? null
      : {
          rpc, refetch, requests, chats: instructorChats, book: instructors, rows, daysOff, calendarBusy, minutes: rules.lessonMinutes,
          // Only one step back is kept in the address: he can go back and forth between the two. From the Timeline, back to that day.
          openChat: (id) => go(routePath(instructorChatId(id), "chat", selected === null ? (board === "list" ? null : boardPath(board, day)) : isInstructorChat(selected) ? null : routePath(selected, "lessons"))),
          openBooking: (id) => go(routePath(id, "lessons", selected === null ? null : routePath(selected, "chat"))),
        };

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
            {blocked === NO_FOLDER ? <SetUp /> : <p className="needs">{blockedLine(blocked)}</p>}
          </div>
        ) : (
          <div className="body">
            <aside ref={sideNav.ref} className="side" data-nav={sideNav.hidden ? "hidden" : "shown"}>
              <BookingList rows={rows} today={today} selected={selected} onSelect={(id) => go(routePath(id, "chat"))} onOverview={() => go("overview")} onInstructor={(id) => go(instructors.instructors.some((i) => i.id === id) ? routePath(instructorChatId(id), "chat") : instructorPath(id))} onNewInstructor={(id) => go(routePath(instructorChatId(id), "commission"))} selectedInstructor={instructorFocus(subPath) ?? (selected === null ? null : instructorOf(selected))} asked={asked} rpc={rpc} report={report} refetch={refetch} instructors={instructors} currency={rules?.currency ?? null} />
            </aside>
            {/* key: each booking, and the Overview, starts at its own top. */}
            <main ref={mainNav.ref} className="main" key={selected ?? "overview"} data-nav={mainNav.hidden ? "hidden" : "shown"}>
              <div className="flex h-full min-h-0 flex-col"><RequestsContext.Provider value={requestsHere}>{right}</RequestsContext.Provider></div>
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
