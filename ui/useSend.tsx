// Sending from the chat box: asks the server which Mac would send, starts a send,
// watches it while it is out, and shows where it stands: the pending bubble, sent,
// not sent (with Open in WhatsApp), maybe sent (with I checked), the question when
// only a Mac in use is left, and the one line under the box.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Booking, SendCheck, SendRow, SendStart } from "../server";
import type { Rpc } from "../app";
import type { ChatMessage } from "../src/chat";
import { currentChat, draftChatGone, type ChatTab } from "../src/chats";
import { noLinkBeside, notSentReason, timeIn } from "../src/send-words";
import { waLink } from "../src/wa-link";

const POLL_MS = 3000;
/** How long a maybe-sent job can still be pressed on its Mac (the server's SEND_WAIT_MS). */
const WAIT_MS = 6 * 60_000;
const SENT_SHOWN_MS = 60_000;
const FAILED_SHOWN_MS = 10 * 60_000;
const out = (r: SendRow | null) => r !== null && (r.state === "handing" || r.state === "handed");

export type Ask = { hostId: string; mac: string; question: string };

/**
 * The chat Send goes to (its tab key) and, for Open in WhatsApp, that chat's number; a group
 * has none. `tab` is the tab open on the page (it can be ahead of the file); by default the booking's open chat.
 */
export function sendTarget(row: Booking, tab: ChatTab | null = currentChat(row)): { key: string; whatsapp: string | null } {
  const key = tab?.key ?? row.guests[0]?.id ?? "g1";
  return { key, whatsapp: tab !== null && tab.kind !== "group" && tab.phone !== null ? `+${tab.phone}` : null };
}

export function useSend(row: Booking, rpc: Rpc, refetch: () => void, canAsk: boolean, tab?: ChatTab | null, onSent?: () => void) {
  const heardSent = useRef(onSent);
  heardSent.current = onSent;
  const target = sendTarget(row, tab === undefined ? currentChat(row) : tab);
  const [check, setCheck] = useState<SendCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // What the first tap sent (text and the draft it was saved as): the question's Send reuses
  // exactly that, so the server refuses it if the draft changed meanwhile.
  const asked = useRef<{ text: string; baseDraft: string | null } | null>(null);
  // Bumped when a poll fails, so the next poll still runs.
  const [tick, setTick] = useState(0);

  // A changed draft closes the question: the instructor confirms only the text they saw. The draft their
  // own tap just saved is the text they saw, so that one keeps it open.
  useEffect(() => {
    if (asked.current !== null && (row.draft ?? null) === asked.current.baseDraft) return;
    setAsk(null);
    asked.current = null;
  }, [row.draft]);

  const load = useCallback(async () => {
    if (!canAsk) return;
    try {
      setCheck(((await rpc.call("send_check", { id: row.id, chat: target.key })) as SendCheck | null) ?? null);
    } catch {
      setCheck({ available: { kind: "none", reason: "Couldn't ask the Macs." }, locked: null, latest: null });
    }
  }, [rpc, row.id, canAsk, target.key]);

  useEffect(() => {
    void load();
  }, [load]);

  // While a send is out, read its row every few seconds (no Mac calls); when it lands, refresh all.
  const latest = check?.latest ?? null;
  useEffect(() => {
    if (!out(latest)) return;
    const t = setTimeout(async () => {
      try {
        const next = (await rpc.call("send_check", { id: row.id, chat: target.key, rowsOnly: true })) as SendCheck;
        if (out(next.latest)) setCheck((c) => (c === null ? next : { ...c, latest: next.latest, locked: next.locked }));
        else {
          refetch();
          if (next.latest?.state === "sent") heardSent.current?.();
          await load();
        }
      } catch {
        // try again on the next tick
        setTick((n) => n + 1);
      }
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [latest, tick, rpc, row.id, refetch, load, target.key]);

  /** Starts a send of `text` (already the saved draft, `baseDraft`). One at a time. */
  const send = useCallback(
    async (text: string, baseDraft: string | null, prepare?: () => Promise<{ ok: boolean; text: string; baseDraft: string | null }>, confirm?: string) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setError(null);
      setAsk(null);
      try {
        let t = text;
        let b = baseDraft;
        if (prepare !== undefined) {
          const p = await prepare();
          if (!p.ok) return;
          t = p.text;
          b = p.baseDraft;
        }
        const input: { id: string; chat: string; text: string; baseDraft: string | null; confirm?: string } = { id: row.id, chat: target.key, text: t, baseDraft: b };
        if (confirm !== undefined) input.confirm = confirm;
        const r = (await rpc.call("send_start", input)) as SendStart;
        if ("ask" in r) {
          asked.current = { text: t, baseDraft: b };
          setAsk(r.ask);
        } else {
          asked.current = null;
          setCheck((c) => ({ available: c?.available ?? null, latest: r.row, locked: r.row.state === "unknown" ? r.row : (c?.locked ?? null) }));
          refetch();
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [rpc, row.id, refetch, target.key],
  );

  const checked = useCallback(
    async (sendId: string) => {
      try {
        await rpc.call("send_checked", { id: row.id, send_id: sendId });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
      await load();
    },
    [rpc, row.id, load],
  );

  /** Yes to the question: the same text and base as the first tap, for that Mac only. */
  const confirm = useCallback(
    (hostId: string) => {
      const a = asked.current;
      if (a === null) return;
      void send(a.text, a.baseDraft, undefined, hostId);
    },
    [send],
  );

  return { check, error, ask, setAsk, busy, send, confirm, checked, sending: out(latest), target };
}

const CLOCK = (
  <svg aria-hidden data-icon="clock" viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
);
const TICK = (
  <svg aria-hidden data-icon="tick" viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="m5 12 4 4 10-10" />
  </svg>
);

function Bubble({ label, text, foot }: { label: string; text: string; foot: React.ReactNode }) {
  return (
    <div role="status" aria-label={label} className="mb-1.5 flex justify-end">
      <div className="max-w-[85%] min-w-0 whitespace-pre-wrap break-words rounded-xl rounded-tr-sm bg-[var(--bubble-out)] px-2.5 py-1.5 text-[15px] leading-snug text-foreground shadow-sm [overflow-wrap:anywhere]">
        {text}
        <span className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-muted-foreground">{foot}</span>
      </div>
    </div>
  );
}

const WA_LINK = "inline-flex min-h-9 items-center rounded-md px-2 text-xs font-semibold text-emerald-700 underline dark:text-emerald-300";

/** Everything above the box about sending. */
export function SendNotes({ s, row, messages = [], timeZone, onChecked, onConfirm, onCopy }: { s: ReturnType<typeof useSend>; row: Booking; /** The open chat as last read. */ messages?: ChatMessage[]; /** settings.md's time zone. */ timeZone: string; onChecked: (sendId: string) => void; onConfirm: (hostId: string) => void; onCopy?: () => void }) {
  const latest = s.check?.latest ?? null;
  const locked = s.check?.locked ?? null;
  const now = Date.now();
  const recent = (r: SendRow, ms: number) => r.finishedAt !== null && now - Date.parse(r.finishedAt) < ms;
  /** The chat above shows it already. */
  const inChat = (r: SendRow) => messages.some((m) => m.fromMe && m.text?.trim() === r.text.trim() && Date.parse(m.at) >= Date.parse(r.createdAt) - 60_000);
  // A row with no chat is from before tabs: it went to the lead.
  const toThisChat = (r: SendRow) => (r.chat ?? row.guests[0]?.id) === s.target.key;
  return (
    <>
      {latest !== null && out(latest) ? <Bubble label="Send in progress" text={latest.text} foot={<>{CLOCK} Sending from the {latest.mac}</>} /> : null}
      {latest !== null && latest.state === "sent" && recent(latest, SENT_SHOWN_MS) && !inChat(latest) ? <Bubble label="Sent" text={latest.text} foot={<>{TICK} Sent from the {latest.mac}</>} /> : null}
      {latest !== null && latest.state === "failed" && recent(latest, FAILED_SHOWN_MS) && s.error === null ? (
        <p role="alert" className="mb-1.5 flex flex-wrap items-center gap-x-2 rounded-md bg-destructive/10 px-2.5 py-1 text-xs text-destructive">
          <span>Not sent: {notSentReason(latest.code, latest.mac)}</span>
          {toThisChat(latest) ? <WaLink whatsapp={s.target.whatsapp} text={latest.text} /> : null}
          {toThisChat(latest) ? <CopyText onCopy={onCopy} /> : null}
        </p>
      ) : null}
      {s.error === null ? null : (
        <p role="alert" className="mb-1.5 flex flex-wrap items-center gap-x-2 rounded-md bg-destructive/10 px-2.5 py-1 text-xs text-destructive">
          <span>Not sent: {s.error}</span>
          {noLinkBeside(s.error) ? null : <WaLink whatsapp={s.target.whatsapp} text={draftHere(row, s.target.key) ? (row.draft ?? "") : ""} />}
          <CopyText onCopy={onCopy} />
        </p>
      )}
      {locked === null ? null : (
        <div role="note" className="mb-1.5 flex flex-wrap items-center gap-2 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
          <span className="min-w-0 flex-1">
            Maybe sent from the {locked.mac} at {timeIn(locked.handedAt ?? locked.createdAt, timeZone)}.{" "}
            {now < Date.parse(locked.createdAt) + WAIT_MS
              ? `Wait until ${timeIn(new Date(Date.parse(locked.createdAt) + WAIT_MS).toISOString(), timeZone)}, then check WhatsApp and tap I checked.`
              : "Check WhatsApp, then tap I checked."}
          </span>
          <button type="button" onClick={() => onChecked(locked.send_id)} className="min-h-10 shrink-0 rounded-md border border-amber-600/40 px-3 font-semibold">
            I checked
          </button>
        </div>
      )}
      {s.ask === null ? null : (
        <div role="alertdialog" aria-label="Send from a Mac in use?" className="mb-1.5 rounded-md border border-border bg-muted px-2.5 py-2 text-sm">
          <p className="mb-2">{s.ask.question}</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => s.ask !== null && onConfirm(s.ask.hostId)} className="min-h-10 flex-1 rounded-md bg-primary px-3 font-semibold text-primary-foreground">
              Send from the {s.ask.mac}
            </button>
            <button type="button" onClick={() => s.setAsk(null)} className="min-h-10 flex-1 rounded-md border border-border px-3">
              Cancel
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * True when the saved draft is for the chat `key` (no chat named: the lead's). A draft written
 * meanwhile for another chat, or for a chat no longer on the booking, is never carried into this one.
 */
const draftHere = (row: Booking, key: string): boolean => !draftChatGone(row) && (row.draft_chat ?? row.guests[0]?.id) === key;

/** Opens the chat Send goes to (never the lead's by default) with the text ready. */
function WaLink({ whatsapp, text }: { whatsapp: string | null; text: string }) {
  const link = waLink(whatsapp, text);
  return link === null ? null : (
    <a href={link} target="_blank" rel="noopener noreferrer" className={WA_LINK}>
      Open in WhatsApp
    </a>
  );
}

/** On a group tab: copies the box's text, for pasting in the group in WhatsApp (no link opens a group). */
function CopyText({ onCopy }: { onCopy?: () => void }) {
  return onCopy === undefined ? null : (
    <button type="button" onClick={onCopy} className="inline-flex min-h-10 items-center rounded-md px-2 text-xs font-semibold text-foreground underline">
      Copy text
    </button>
  );
}

/**
 * WhatsApp off (no Mac set): the line under the box in place of Send's. Open in WhatsApp opens
 * the chat with the box's text (a person only); Copy text copies it, for pasting anywhere.
 */
export function OffLine({ s, row, text, onCopy }: { s: ReturnType<typeof useSend>; row: Booking; text: string; onCopy: () => void }) {
  if (row.sample) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 px-2 text-xs text-muted-foreground">
      <WaLink whatsapp={s.target.whatsapp} text={text} />
      <CopyText onCopy={onCopy} />
    </p>
  );
}

/** The one line under the box: where Send would send from, or why it can't. */
export function SendLine({ s, row, text, onCopy }: { s: ReturnType<typeof useSend>; row: Booking; text: string; onCopy?: () => void }) {
  const a = s.check?.available ?? null;
  if (row.sample) return null;
  let words: string;
  if (s.check === null) words = "Checking the Macs...";
  else if (a === null) return null;
  else if (a.kind === "send") words = `Sends from the ${a.mac}`;
  else if (a.kind === "ask") words = `The ${a.mac} is in use: Send will ask first.`;
  else words = a.reason;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 px-2 text-xs text-muted-foreground">
      <span>{words}</span>
      {a?.kind === "none" && !noLinkBeside(a.reason) ? <WaLink whatsapp={s.target.whatsapp} text={text} /> : null}
      {a?.kind === "none" ? <CopyText onCopy={onCopy} /> : null}
    </p>
  );
}
