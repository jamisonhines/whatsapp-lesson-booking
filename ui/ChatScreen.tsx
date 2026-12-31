// The booking's Chat tab, laid out like a WhatsApp chat: the row of the
// booking's chats, the open chat, the box. The booking header (BookingHead)
// sits above it.
// Tapping a tab saves the box first (when the instructor typed), then shows that chat and saves it as the booking's chat.
// With WhatsApp off (no Mac set) the chat says so, no other tab is counted, + Chat has no Make group,
// and the box has Copy text and Open in WhatsApp in place of Send.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Booking, ChatView, DraftJob } from "../server";
import type { Rpc } from "../app";
import { ChatMessages } from "./ChatMessages";
import { Composer } from "./Composer";
import { replyToFrom, type ChatMessage } from "../src/chat";
import { isSafeId } from "../src/booking";
import { bookingChats, currentChat } from "../src/chats";
import { isInstructorChat } from "../src/instructor-chat";
import { ChatTabs } from "./ChatTabs";
import type { Special } from "./Requests";
import { LinkChat } from "./LinkChat";
import { MakeGroup } from "./MakeGroup";
import { CREATE_WAIT_MS, isRunning, useCreate } from "./useCreate";
import { timeIn } from "../src/send-words";
import type { PlaceSettings } from "../src/settings";

export function ChatScreen({
  row,
  rpc,
  place,
  job,
  report,
  refetch,
  onOpenDispatch,
  whatsapp = "on",
  special,
}: {
  row: Booking;
  rpc: Rpc;
  /** settings.md's name, place and time zone: the clocks and the new group's name. */
  place: PlaceSettings;
  job?: DraftJob;
  report: (e: unknown) => void;
  refetch: () => void;
  onOpenDispatch?: () => void;
  /** off: no Mac is set to read WhatsApp from (bookings_list). */
  whatsapp?: "on" | "off";
  /** Lesson requests in an instructor's private chat (never in a group). */
  special?: Special;
}) {
  const off = whatsapp === "off";
  const tabs = useMemo(() => bookingChats(row), [row]);
  // The tab tapped, shown at once, until the file says the same.
  const [picked, setPicked] = useState<string | null>(null);
  const fileTab = currentChat(row);
  const current = (picked === null ? undefined : tabs.find((t) => t.key === picked)) ?? fileTab;
  useEffect(() => {
    if (picked !== null && (fileTab?.key === picked || !tabs.some((t) => t.key === picked))) setPicked(null);
  }, [picked, fileTab?.key, tabs]);
  const showTabs = !row.sample && !row.legacy && isSafeId(row.id);
  const [adding, setAdding] = useState(false);
  const [making, setMaking] = useState(false);
  // A group is made on a booking only.
  const instructor = isInstructorChat(row.id);
  const create = useCreate(rpc, row.id, refetch, showTabs && !off && !instructor);
  const cr = create.row;
  // This tap's group was made: the sheet closes (the server opened the group's tab); a Maybe made closes it too, to show the lock.
  useEffect(() => {
    if (!making || cr === null || cr.create_id !== create.mine) return;
    if (cr.state === "made" || cr.state === "unknown") {
      setMaking(false);
      setAdding(false);
    }
  }, [making, cr, create.mine]);
  // I checked opens once the job's time on the Mac is over.
  const checkAt = cr?.state === "unknown" ? Date.parse(cr.createdAt) + CREATE_WAIT_MS : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (checkAt === null || Date.now() >= checkAt) return;
    const t = setTimeout(() => setNow(Date.now()), checkAt - Date.now() + 50);
    return () => clearTimeout(t);
  }, [checkAt, now]);
  const madeAt = cr !== null && cr.state === "made" && current?.kind === "group" && current.jid === cr.group_jid ? (cr.finishedAt ?? cr.createdAt) : null;

  // The open chat's last read (the group's members for the line under the box, whether a person has a chat).
  const [view, setView] = useState<ChatView | null>(null);
  const shown = view !== null && view.chat === current?.key ? view : null;
  // Whether a Mac can send on the open tab (the box's send_check): only then does an empty chat promise that Send starts it.
  const [sendable, setSendable] = useState<{ key: string | undefined; ok: boolean } | null>(null);
  const canSendHere = sendable !== null && sendable.key === current?.key && sendable.ok;

  // A message that was sent shows in the chat, and what the page knows from the chat moves on.
  const readAgain = useRef<(() => void) | null>(null);
  const onSent = useCallback(() => readAgain.current?.(), []);

  // The other tabs' counts, read again after each read of the open chat.
  const [counts, setCounts] = useState<Record<string, number>>({});
  const countSeq = useRef(0);
  // No counts with WhatsApp off: there is no Mac to read the other chats from.
  const many = showTabs && tabs.length > 1 && !off;
  const loadCounts = useCallback(() => {
    if (!many) return;
    const mine = ++countSeq.current;
    rpc.call("chat_counts", { id: row.id }).then(
      (out) => {
        if (mine === countSeq.current) setCounts(out?.counts ?? {});
      },
      () => undefined, // counts are a hint; the next read tries again
    );
  }, [rpc, row.id, many]);
  const onView = useCallback(
    (v: ChatView) => {
      setView(v);
      loadCounts();
    },
    [loadCounts],
  );

  // The open box's "save now": typing is saved before its tab goes (a phone fires the box's
  // blur and the tap together, and the server takes one write at a time, so it never loses it).
  const saveFirst = useRef<(() => Promise<boolean> | null) | null>(null);
  const pick = async (key: string) => {
    if (key === current?.key) return;
    // A save that fails (it says why) keeps the tab, so the typing stays in the box.
    const pending = saveFirst.current?.() ?? null;
    if (pending !== null && !(await pending)) return;
    setPicked(key);
    try {
      await rpc.call("chat_use", { id: row.id, chat: key });
      refetch();
    } catch (cause) {
      report(cause);
      setPicked((p) => (p === key ? null : p));
      refetch();
    }
  };

  const unlink = async (key: string, force: boolean) => {
    await rpc.call("group_unlink", force ? { id: row.id, chat: key, force: true } : { id: row.id, chat: key });
    setPicked((p) => (p === key ? null : p));
    refetch();
  };

  /** Tags the message; says whether the tag was saved. */
  const reply = async (m: ChatMessage): Promise<boolean> => {
    const tag = current === null ? replyToFrom(m) : { ...replyToFrom(m), chat: current.key };
    try {
      await rpc.call("booking_patch", { id: row.id, patch: { reply_to: tag } });
      refetch();
      return true;
    } catch (cause) {
      report(cause);
      return false;
    }
  };
  // AI reply: tag the message, then write a draft for the open chat, as the + menu's AI draft does
  // (the draft answers the tagged message). Hidden on a sample and while a draft is being written.
  const [aiStarting, setAiStarting] = useState(false);
  const aiReply = async (m: ChatMessage) => {
    setAiStarting(true);
    try {
      if (!(await reply(m))) return;
      await rpc.call("draft_start", current == null ? { id: row.id } : { id: row.id, chat: current.key });
    } catch (cause) {
      report(cause);
    } finally {
      setAiStarting(false);
    }
  };
  const canAiReply = !row.legacy && !row.sample && isSafeId(row.id) && job?.running !== true && !aiStarting;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {showTabs ? (
        <ChatTabs tabs={tabs} current={current?.key ?? null} counts={counts} onPick={(key) => void pick(key)} onAdd={() => setAdding(true)} onUnlink={unlink} />
      ) : null}
      {showTabs && !off && !making && isRunning(cr) ? (
        <p role="status" className="border-b border-border bg-card px-4 py-2 text-sm text-muted-foreground">
          Making the group, about 30 seconds
        </p>
      ) : null}
      {showTabs && !off && !making && cr?.state === "unknown" ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-900 dark:text-amber-200">
          <p className="min-w-0 flex-1">
            {`Maybe made from the ${cr.mac} at ${timeIn(cr.createdAt, place.timeZone)}. Check WhatsApp, then tap I checked.`}
            {cr.left_open ? <span className="block">{`Close the WhatsApp window left open on the ${cr.mac}.`}</span> : null}
            {create.error === null ? null : <span className="block text-destructive">{create.error}</span>}
          </p>
          <button
            type="button"
            disabled={checkAt !== null && now < checkAt}
            onClick={async () => {
              if (await create.checked()) setAdding(true);
            }}
            className="min-h-10 shrink-0 rounded-full bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-50"
          >
            I checked
          </button>
        </div>
      ) : null}
      {making && !off ? (
        <MakeGroup
          row={row}
          place={place.place}
          create={create}
          onClose={() => {
            setMaking(false);
            create.cancelAsk();
            create.clearError();
          }}
        />
      ) : adding ? (
        <LinkChat
          rpc={rpc}
          timeZone={place.timeZone}
          id={row.id}
          instructor={instructor ? row.client : null}
          off={off}
          onMake={off || instructor || cr?.state === "unknown" ? undefined : () => setMaking(true)}
          onDone={(linked) => {
            setAdding(false);
            if (linked) refetch();
          }}
        />
      ) : (
        // Each tab gets a fresh chat and box. Their keys differ, so React never mixes them up when the tab changes.
        <>
          <ChatMessages
            key={`chat-${current?.key ?? "none"}`}
            rpc={rpc}
            timeZone={place.timeZone}
            id={row.id}
            chat={current?.key}
            group={current?.kind === "group"}
            them={!instructor ? undefined : current?.kind === "group" ? "Someone" : row.client}
            startsChat={canSendHere}
            madeAt={madeAt}
            onReply={row.legacy ? undefined : (m) => void reply(m)}
            onAiReply={canAiReply ? (m) => void aiReply(m) : undefined}
            onView={onView}
            special={current?.kind === "group" ? undefined : special}
            readAgain={readAgain}
          />
          <Composer
            key={`box-${current?.key ?? "none"}`}
            row={row}
            rpc={rpc}
            timeZone={place.timeZone}
            job={job}
            report={report}
            refetch={refetch}
            onOpenDispatch={onOpenDispatch}
            tabs={tabs}
            tab={current}
            members={current?.kind === "group" && shown !== null && shown.state === "ok" ? shown.members : null}
            off={off}
            onSendable={(ok) => setSendable({ key: current?.key, ok })}
            onPick={(key) => void pick(key)}
            saveFirst={saveFirst}
            onSent={onSent}
            messages={shown?.messages}
          />
        </>
      )}
    </div>
  );
}
