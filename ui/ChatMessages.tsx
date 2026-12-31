// One of the booking's WhatsApp chats, read-only, laid out like WhatsApp:
// their messages left (in a group, under the writer's name in their color),
// the instructor's right, the time inside each bubble, a date chip between days, and
// a chip at the top naming the Mac it was read from.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChatView } from "../server";
import type { Rpc } from "../app";
import { KIND_LABEL, type ChatMessage } from "../src/chat";
import type { Special } from "./Requests";
import { CHAT_BG } from "./theme";
import { cn } from "@/lib/utils";

/** "3 Dec" and "18:05" in settings.md's time zone. */
const dayFmt = (timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" });
const timeFmt = (timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fmt = (f: Intl.DateTimeFormat, iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : f.format(d);
};

type Load = { state: "loading"; view: ChatView | null } | { state: "failed"; error: string } | { state: "done"; view: ChatView };

/** Writer-name colors, each readable on the light and the dark bubble. */
const WRITER_COLORS = [
  "text-sky-700 dark:text-sky-300",
  "text-orange-700 dark:text-orange-300",
  "text-violet-700 dark:text-violet-300",
  "text-emerald-700 dark:text-emerald-300",
  "text-rose-700 dark:text-rose-300",
  "text-amber-700 dark:text-amber-300",
  "text-teal-700 dark:text-teal-300",
  "text-fuchsia-700 dark:text-fuchsia-300",
];

/** The same writer always gets the same color (a hash of the name). */
export function writerColor(name: string): string {
  let h = 2166136261;
  for (let i = 0; i < name.length; i += 1) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return WRITER_COLORS[(h >>> 0) % WRITER_COLORS.length];
}

/**
 * Reads one chat: `chat` is the tab's key (g2, c1); without it, the booking's open chat. A read
 * belongs to the chat it was asked for: when the key changes the last chat's view goes at once,
 * and an answer for an earlier key is dropped.
 */
export function useChat(rpc: Rpc, id: string, chat?: string) {
  const [state, setState] = useState<{ load: Load; for: string | undefined }>({ load: { state: "loading", view: null }, for: chat });
  const seq = useRef(0);
  const read = useCallback(() => {
    const mine = ++seq.current;
    // Keep showing the last read of this same chat while a new one runs, so the page does not jump.
    setState((was) => ({ for: chat, load: { state: "loading", view: was.load.state === "failed" || was.for !== chat ? null : was.load.view } }));
    rpc.call("chat_read", chat === undefined ? { id } : { id, chat }).then(
      (view) => {
        if (mine === seq.current) setState({ for: chat, load: { state: "done", view: view as ChatView } });
      },
      (cause: unknown) => {
        if (mine === seq.current) setState({ for: chat, load: { state: "failed", error: cause instanceof Error ? cause.message : String(cause) } });
      },
    );
  }, [rpc, id, chat]);
  useEffect(() => {
    read();
    return () => {
      seq.current += 1;
    };
  }, [read]);
  // Before the new read starts, a view held for another chat is never shown.
  const load: Load = state.for === chat ? state.load : { state: "loading", view: null };
  return { load, read };
}

const TAP_BUTTON = "flex min-h-10 items-center gap-1.5 rounded-full border border-border bg-popover px-3.5 text-sm font-medium text-popover-foreground shadow-md";

function Bubble({ m, them, clock, open, onTap, onReply, onAiReply, under }: { under?: React.ReactNode; m: ChatMessage; them: string; clock: Intl.DateTimeFormat; open: boolean; onTap?: () => void; onReply?: () => void; onAiReply?: () => void }) {
  const label = m.kind === "text" ? null : KIND_LABEL[m.kind];
  return (
    <li data-kind={m.fromMe ? "mine" : "theirs"} className={cn("flex flex-col", m.fromMe ? "items-end" : "items-start")}>
      <div
        onClick={onTap}
        className={cn(
          "max-w-[82%] min-w-0 rounded-xl px-2.5 pb-1 pt-1.5 text-[15px] leading-snug text-foreground",
          m.fromMe ? "rounded-tr-sm bg-[var(--bubble-out)] shadow-sm" : "rounded-tl-sm bg-[var(--bubble-in)] shadow-sm",
          onTap !== undefined && "cursor-pointer",
          open && "ring-2 ring-primary/60",
        )}
      >
        <span className="sr-only">{m.fromMe ? "You: " : `${m.author || them}: `}</span>
        {m.fromMe || !m.author ? null : (
          <span data-author className={cn("block truncate text-[13px] font-semibold", writerColor(m.author))}>
            {m.author}
          </span>
        )}
        {label === null ? null : <span className="block italic text-muted-foreground">{label}</span>}
        {m.text === null ? null : <span className="block whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.text}</span>}
        <span className="mt-0.5 block text-right text-[11px] tabular-nums text-muted-foreground">{fmt(clock, m.at)}</span>
      </div>
      {open && onReply !== undefined ? (
        <div className={cn("mt-1 flex max-w-full flex-wrap gap-1.5", m.fromMe && "justify-end")}>
          <button type="button" onClick={onReply} className={TAP_BUTTON}>
            <svg aria-hidden viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 14 4 9l5-5" />
              <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
            </svg>
            Reply
          </button>
          {onAiReply === undefined ? null : (
            <button type="button" onClick={onAiReply} className={TAP_BUTTON}>
              <svg aria-hidden viewBox="0 0 24 24" className="size-4 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />
              </svg>
              AI reply
            </button>
          )}
        </div>
      ) : null}
      {under}
    </li>
  );
}

const Chip = ({ children, onClick, label }: { children: React.ReactNode; onClick?: () => void; label?: string }) =>
  onClick === undefined ? (
    <span className="self-center rounded-lg bg-muted px-2.5 py-1 text-center text-xs text-muted-foreground">{children}</span>
  ) : (
    <button type="button" aria-label={label} onClick={onClick} className="min-h-9 self-center rounded-lg bg-muted px-2.5 py-1 text-center text-xs text-muted-foreground">
      {children}
    </button>
  );

/**
 * The chat, scrolled to the newest message on open. Tapping a message offers Reply when `onReply` is given,
 * and AI reply beside it when `onAiReply` is given too (tag it, then write a draft that answers it).
 * `onView` hears each finished read (the page refreshes the other tabs' counts then).
 */
export function ChatMessages({
  rpc,
  timeZone,
  id,
  chat,
  group = false,
  startsChat = false,
  madeAt = null,
  them = "Client",
  onReply,
  onAiReply,
  onView,
  special,
  readAgain,
}: {
  /** Read out before a message with no writer's name on it. */
  them?: string;
  rpc: Rpc;
  /** settings.md's time zone: every time and day shown. */
  timeZone: string;
  id: string;
  chat?: string;
  group?: boolean;
  /** A Mac can send on this tab now: an empty chat says Send starts it. */
  startsChat?: boolean;
  /** This group was made from the page at this time: an empty chat says so. */
  madeAt?: string | null;
  onReply?: (m: ChatMessage) => void;
  onAiReply?: (m: ChatMessage) => void;
  onView?: (view: ChatView) => void;
  /** A lesson request between instructors: a card in place of the bubble, or a line under it. */
  special?: Special;
  /** Set to this chat's "read again", for after a send. */
  readAgain?: React.MutableRefObject<(() => void) | null>;
}) {
  const { load, read } = useChat(rpc, id, chat);
  useEffect(() => {
    if (readAgain === undefined) return;
    readAgain.current = read;
    return () => {
      if (readAgain.current === read) readAgain.current = null;
    };
  }, [readAgain, read]);
  const clock = useMemo(() => timeFmt(timeZone), [timeZone]);
  const days = useMemo(() => dayFmt(timeZone), [timeZone]);
  const heard = useRef(onView);
  heard.current = onView;
  useEffect(() => {
    if (load.state === "done") heard.current?.(load.view);
  }, [load]);
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    if (picked === null) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicked(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [picked]);
  const box = useRef<HTMLDivElement>(null);
  const view = load.state === "failed" ? null : load.view;
  useLayoutEffect(() => {
    const el = box.current;
    if (el === null) return;
    el.scrollTop = el.scrollHeight;
    // Read while another tab is open, it has no height yet: it goes to the newest message once it is shown.
    if (el.clientHeight > 0 || typeof ResizeObserver === "undefined") return;
    const shown = new ResizeObserver(() => {
      if (el.clientHeight === 0) return;
      el.scrollTop = el.scrollHeight;
      shown.disconnect();
    });
    shown.observe(el);
    return () => shown.disconnect();
  }, [view]);

  const items: React.ReactNode[] = [];
  if (view?.state === "ok") {
    let day = "";
    for (const m of view.messages) {
      const d = fmt(days, m.at);
      if (d !== day) {
        day = d;
        items.push(
          <li key={`day-${m.id}`} data-kind="day" className="my-1 self-center rounded-lg bg-muted px-2.5 py-1 text-xs text-muted-foreground">
            {d}
          </li>,
        );
      }
      const extra = special?.(m, view.messages, fmt(clock, m.at)) ?? null;
      if (extra?.card !== undefined) {
        items.push(
          <li key={m.id} data-kind={m.fromMe ? "mine" : "theirs"} className={cn("flex flex-col", m.fromMe ? "items-end" : "items-start")}>
            {extra.card}
          </li>,
        );
        continue;
      }
      items.push(
        <Bubble
          key={m.id}
          under={extra?.under}
          m={m}
          them={them}
          clock={clock}
          open={picked === m.id}
          onTap={onReply === undefined ? undefined : () => setPicked((p) => (p === m.id ? null : m.id))}
          onReply={
            onReply === undefined
              ? undefined
              : () => {
                  setPicked(null);
                  onReply(m);
                }
          }
          onAiReply={
            onReply === undefined || onAiReply === undefined
              ? undefined
              : () => {
                  setPicked(null);
                  onAiReply(m);
                }
          }
        />,
      );
    }
  }

  return (
    <div ref={box} aria-label="WhatsApp chat" className={cn("flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-2.5", CHAT_BG)}>
      {load.state === "loading" && view === null ? <Chip>Reading the chat from WhatsApp...</Chip> : null}
      {load.state === "failed" ? (
        <p className="self-center rounded-lg border border-amber-500/50 bg-amber-500/10 p-2 text-center text-xs text-amber-800 dark:text-amber-300">
          Couldn't read the chat: {load.error}{" "}
          <button type="button" className="underline" onClick={read}>
            Try again
          </button>
        </p>
      ) : null}
      {/* A person with a number every Mac read and found no chat with: Send starts the chat (a new chat), when a Mac can send. */}
      {view !== null && view.state === "not-found" && !group ? <Chip>{startsChat ? "No messages yet. Send starts the chat." : "No messages yet."}</Chip> : null}
      {view !== null && view.state === "not-found" && group && madeAt !== null ? <Chip>{`Group made ${fmt(clock, madeAt)}. No messages yet.`}</Chip> : null}
      {view !== null && view.state !== "ok" && !(view.state === "not-found" && !group) && !(view.state === "not-found" && group && madeAt !== null) ? <Chip>{view.note}</Chip> : null}
      {view !== null && view.state === "ok" ? (
        <>
          <Chip onClick={read} label="Read the chat again">
            {load.state === "loading" ? "Reading..." : `From the ${view.mac} · read ${view.readAt === null ? "" : fmt(clock, view.readAt)}`}
          </Chip>
          {view.note === null ? null : (
            <p className="self-center rounded-lg border border-amber-500/50 bg-amber-500/10 p-2 text-center text-xs text-amber-800 dark:text-amber-300">{view.note}</p>
          )}
          {view.total > view.messages.length ? <Chip>Last {view.messages.length} of {view.total} messages</Chip> : null}
          {view.messages.length === 0 ? (
            <Chip>{madeAt !== null && group ? `Group made ${fmt(clock, madeAt)}. No messages yet.` : "No messages in this chat yet."}</Chip>
          ) : (
            <ol aria-label="Messages" className="flex flex-col gap-1">
              {items}
            </ol>
          )}
        </>
      ) : null}
    </div>
  );
}
