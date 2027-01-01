// The Agent window: the instructor talks to an Agent thread here, a booking's
// (DispatchScreen) or the general one (ui/GeneralAgent), never in bb's sidebar. Old days come from the Agent's log (dispatch/), today
// from the live thread, each day under a divider. The Agent can change bookings and
// write drafts; it can't send anything, and neither can this window.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Booking, DispatchTurn } from "../server";
import type { Rpc } from "../app";
import { shortDate, todayIn } from "../src/format";
import { isInstructorChat } from "../src/instructor-chat";
import { optionWords, pickedOption, readOptions, type AgentOption } from "../src/options";
import { AgentOptions } from "./AgentOptions";
import { CHAT_BG } from "./theme";
import { cn } from "@/lib/utils";

type Read = { past: DispatchTurn[]; live: DispatchTurn[]; running: boolean; error: string | null };

const POLL_MS = 2000;
/** A turn's day in `timeZone`: a saved turn holds just the day; a live one a full time. */
const dayOf = (at: string, timeZone: string) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return at;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : todayIn(timeZone, d);
};

/** A chat with a draft to look at; `label`: the words on the button that opens it. */
export type DraftPlace = { id: string; label: string; open: () => void };

type Shared = { rpc: Rpc; /** settings.md's time zone: each turn's day. */ timeZone: string; report: (e: unknown) => void; refetch: () => void; onBack: () => void };

/** A booking's Agent, or the one on an instructor's chat. */
export function DispatchScreen({ row, onBack, ...rest }: Shared & { row: Booking }) {
  const [opened] = useState(row.draft);
  return (
    <AgentWindow
      {...rest}
      id={row.id}
      title={`${row.client} · Agent`}
      hint={
        isInstructorChat(row.id)
          ? "Ask about this chat, or tell the Agent to read it and fill in the lessons. It can update bookings, check your free days and write a draft. It never sends anything."
          : "Ask about this client, or tell the Agent what changed. It can update the booking, check your free days and write a draft. It never sends anything."
      }
      backLabel="Back to the chat"
      onBack={onBack}
      drafts={row.draft !== null && row.draft !== opened ? [{ id: row.id, label: "See draft in chat", open: onBack }] : []}
    />
  );
}

export function AgentWindow({ id, title, hint, backLabel, drafts, rpc, timeZone, report, refetch, onBack }: Shared & { id: string; title: string; hint: string; backLabel: string; drafts: DraftPlace[] }) {
  const [read, setRead] = useState<Read | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  /** The option just tapped, until the chat shows it as the user's message. */
  const [tapped, setTapped] = useState<number | null>(null);
  const wasRunning = useRef(false);
  const seq = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = (await rpc.call("dispatch_read", { id })) as Read;
      if (mine !== seq.current) return;
      setRead(r);
      // A turn just ended: the Agent may have changed the booking or its draft.
      if (wasRunning.current && !r.running) refetch();
      wasRunning.current = r.running;
    } catch (cause) {
      if (mine === seq.current) report(cause);
    }
  }, [rpc, id, refetch, report]);

  useEffect(() => {
    void load();
    return () => {
      seq.current += 1;
    };
  }, [load]);

  const running = read?.running === true;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  const turns = read === null ? [] : [...read.past, ...read.live];
  useLayoutEffect(() => {
    if (box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [turns.length, running]);

  /** Sends one message. `tap`: it is an option's; runs before it and can call it off. */
  const say = async (value: string, tap?: () => Promise<boolean>): Promise<boolean> => {
    setSending(true);
    setSendError(null);
    try {
      if (tap !== undefined && !(await tap())) return false;
      await rpc.call("dispatch_send", tap === undefined ? { id, text: value } : { id, text: value, tap: true });
      wasRunning.current = true;
      await load();
      return true;
    } catch (cause) {
      setSendError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setSending(false);
    }
  };

  const send = async () => {
    const value = text.trim();
    if (value === "" || sending) return;
    if (await say(value)) setText("");
  };

  /** Another open page may have answered since this one last looked: then show that, and send nothing. */
  const stillNewest = async () => {
    const r = (await rpc.call("dispatch_read", { id })) as Read;
    const now = [...r.past, ...r.live].at(-1);
    const here = turns.at(-1);
    if (!r.running && now?.who === here?.who && now?.text === here?.text) return true;
    await load();
    return false;
  };

  const pick = async (options: AgentOption[], i: number) => {
    const o = options[i];
    if (sending) return;
    if (o.fill !== null) {
      // What is typed already stays, after the sentence; another option's sentence goes.
      const old = options.find((x) => x.fill !== null && text.startsWith(x.fill))?.fill ?? "";
      setText(o.fill + text.slice(old.length));
      input.current?.focus();
      return;
    }
    setTapped(i);
    // A sentence left unfinished belonged to this question.
    if ((await say(optionWords(o), stillNewest)) && options.some((x) => x.fill === text)) setText("");
    setTapped(null);
  };

  const busy = running || sending;
  const items: React.ReactNode[] = [];
  let day = "";
  const last = turns.length - 1;
  // The turn whose options can be tapped: the newest, or the one before the answers that failed.
  let asking = last;
  if (read?.error != null) while (asking > 0 && turns[asking].who === "you") asking -= 1;
  let took: AgentOption | null = null;
  turns.forEach((t, i) => {
    const d = dayOf(t.at, timeZone);
    if (d !== day) {
      day = d;
      items.push(
        <li key={`day-${i}`} data-kind="day" className="my-1 self-center rounded-lg bg-muted px-2.5 py-1 text-xs text-muted-foreground">
          {shortDate(d)}
        </li>,
      );
    }
    const mine = t.who === "you";
    const { words, options } = mine ? { words: t.text, options: [] } : readOptions(t.text);
    const next = turns[i + 1];
    const picked = i === asking && tapped !== null && tapped < options.length ? tapped : next?.who === "you" ? pickedOption(options, next.text) : -1;
    // A tapped option is on its card, just above: the user's bubble says its title.
    const shown = mine && took !== null ? took.title : words;
    took = picked !== -1 && options[picked].fill === null ? options[picked] : null;
    items.push(
      <li key={i} data-kind={t.who} className={cn("flex", mine ? "justify-end" : "flex-col items-start gap-1")}>
        {shown === "" ? null : (
          <div
            className={cn(
              "max-w-[85%] min-w-0 whitespace-pre-wrap break-words rounded-xl px-2.5 py-1.5 text-[15px] leading-snug text-foreground shadow-sm [overflow-wrap:anywhere]",
              mine ? "rounded-tr-sm bg-[var(--bubble-out)]" : "rounded-tl-sm bg-[var(--bubble-in)]",
            )}
          >
            <span className="sr-only">{mine ? "You: " : "Agent: "}</span>
            {shown}
          </div>
        )}
        {options.length === 0 ? null : <AgentOptions options={options} open={i === asking && tapped === null} picked={picked} disabled={busy} onPick={(n) => void pick(options, n)} />}
      </li>,
    );
  });

  const error = sendError ?? read?.error ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[60px] shrink-0 items-center gap-1 border-b border-border bg-card px-1.5 py-1.5">
        <button type="button" aria-label={backLabel} onClick={onBack} className="grid size-10 shrink-0 place-items-center rounded-full text-xl hover:bg-muted">
          <span aria-hidden>&#8592;</span>
        </button>
        <h2 className="min-w-0 flex-1 truncate font-semibold">
          {title}
        </h2>
      </div>

      <div ref={box} className={cn("flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-2.5", CHAT_BG)}>
        {read !== null && turns.length === 0 && !running ? (
          <p className="self-center rounded-lg bg-muted px-3 py-2 text-center text-xs text-muted-foreground">
            {hint}
          </p>
        ) : null}
        <ol aria-label="Agent conversation" className="flex flex-col gap-1">
          {items}
        </ol>
        {running || tapped !== null ? <p role="status" className="self-start rounded-lg bg-[var(--bubble-in)] px-2.5 py-1.5 text-sm italic text-muted-foreground shadow-sm">The Agent is thinking...</p> : null}
      </div>

      <div className="shrink-0 border-t border-border bg-card px-2 pb-2.5 pt-2">
        {error === null ? null : (
          <p role="alert" className="mb-1.5 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
            {error}
          </p>
        )}
        {drafts.length === 0 ? null : (
          <div className="mb-1.5 flex max-h-32 flex-col gap-1.5 overflow-y-auto">
            {drafts.map((d) => (
              <button key={d.id} type="button" onClick={d.open} className="flex min-h-9 w-full shrink-0 items-center justify-center rounded-md bg-primary/10 px-2.5 text-sm font-medium text-primary [overflow-wrap:anywhere]">
                {d.label}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2">
          <div className="flex min-w-0 flex-1 items-end rounded-3xl border border-border bg-background py-1 pl-3 pr-1.5">
            <textarea
              ref={input}
              aria-label="Message to Agent"
              rows={1}
              value={text}
              disabled={busy}
              placeholder={busy ? "" : "Ask the Agent"}
              maxLength={4000}
              onChange={(e) => setText(e.target.value)}
              className="block max-h-[30vh] min-h-9 min-w-0 flex-1 resize-none bg-transparent px-0.5 py-2 text-base leading-snug text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground disabled:opacity-60 sm:text-[15px]"
            />
          </div>
          <button
            type="button"
            aria-label="Send to Agent"
            disabled={busy || text.trim() === ""}
            onClick={() => void send()}
            className="grid size-11 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground disabled:cursor-not-allowed disabled:bg-primary/50"
          >
            <svg aria-hidden viewBox="0 0 24 24" className="size-5" fill="currentColor">
              <path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
