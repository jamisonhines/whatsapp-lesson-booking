// The chat box of the open tab, like WhatsApp's: + on the left inside the box,
// the message (the booking's draft when it is for this chat), and a round Send
// button outside on the right. Send saves the box first, then asks the server
// to send exactly that draft from the Mac the send rules pick (useSend). The one
// draft belongs to one chat: on any other tab the box starts empty with "Draft
// waiting in ...", and typing there replaces it. A group tab has Send like a
// private tab, and Copy text in the + menu (and beside a refusal, since no link
// opens a group); a person with no chat yet has Send too (it starts the chat). Photo is grayed for now. Agent opens the Agent
// window (an assistant that never sends). Open in WhatsApp only opens the
// phone's WhatsApp with the text ready. With WhatsApp off (no Mac set) there is no Send: the line
// under the box has Open in WhatsApp and Copy text (Copy text is in the + menu on every tab then).
import { useEffect, useRef, useState } from "react";
import type { Booking, DraftJob } from "../server";
import type { Rpc } from "../app";
import { CHANGED_MEANWHILE, isSafeId } from "../src/booking";
import { isInstructorChat } from "../src/instructor-chat";
import { replyLabel, type ChatMessage } from "../src/chat";
import { GONE_CHAT_NAME, draftChatGone, type ChatTab } from "../src/chats";
import { waLink } from "../src/wa-link";
import { cn } from "@/lib/utils";
import { RobotIcon } from "./bits";
import { OffLine, SendLine, SendNotes, useSend } from "./useSend";

const MENU_ITEM = "flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left";
const ICON = "grid size-9 shrink-0 place-items-center rounded-full";

function Item({ icon, color, title, sub }: { icon: React.ReactNode; color: string; title: string; sub: string }) {
  return (
    <>
      <span className={cn(ICON, color)}>{icon}</span>
      <span className="min-w-0">
        <b className="block text-[15px] font-semibold">{title}</b>
        <small className="block text-xs text-muted-foreground">{sub}</small>
      </span>
    </>
  );
}

const svg = (d: React.ReactNode, fill = false) => (
  <svg aria-hidden viewBox="0 0 24 24" className="size-5" fill={fill ? "currentColor" : "none"} stroke={fill ? "none" : "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {d}
  </svg>
);

/** How often the box renews its hold on auto drafts while there is unsaved typing. */
const HOLD_EVERY_MS = 60_000;

const firstName = (name: string) => name.split(/\s+/)[0];

/**
 * The chat the saved draft is for, when that is not the open tab: its name, and its tab when it
 * has one (a lead with no number has none, so there is nowhere to go, but the draft still waits there).
 */
function draftElsewhere(row: Booking, tabs: ChatTab[], tab: ChatTab | null): { name: string; tab: ChatTab | null } | null {
  // No tab open (a sample, nobody with a number): the box is the only place the draft can show.
  if (row.draft === null || tab === null) return null;
  // A draft whose chat isn't on the booking belongs to no tab: it waits, never in the lead's box.
  if (draftChatGone(row)) return { name: GONE_CHAT_NAME, tab: null };
  const key = row.draft_chat ?? row.guests[0]?.id ?? null;
  if (key === tab.key) return null;
  const own = tabs.find((t) => t.key === key) ?? null;
  if (own !== null) return { name: own.name, tab: own };
  const person = [...row.guests, ...row.past_guests].find((g) => g.id === key);
  return { name: person?.name ?? row.groups.find((g) => g.id === key)?.name ?? "another chat", tab: null };
}

export function Composer({
  row,
  rpc,
  timeZone,
  job,
  report,
  refetch,
  onOpenDispatch,
  tabs = [],
  tab = null,
  members = null,
  onSendable,
  onPick,
  saveFirst,
  off = false,
  onSent,
  messages,
}: {
  row: Booking;
  rpc: Rpc;
  /** settings.md's time zone: the times in the send notes. */
  timeZone: string;
  job?: DraftJob;
  report: (e: unknown) => void;
  refetch: () => void;
  onOpenDispatch?: () => void;
  /** The booking's chats and the open one (none on a sample). */
  tabs?: ChatTab[];
  tab?: ChatTab | null;
  /** A group's members as WhatsApp names them, once read. */
  members?: string[] | null;
  /** Hears whether a Mac can send on this tab now (send_check: send or ask). */
  onSendable?: (ok: boolean) => void;
  onPick?: (key: string) => void;
  /** Set to "save the box now": a tab tap waits for it before switching, so typing is never lost. */
  saveFirst?: React.MutableRefObject<(() => Promise<boolean> | null) | null>;
  /** No Mac is set to read WhatsApp from: no Send and no Mac check; Copy text and Open in WhatsApp instead. */
  off?: boolean;
  /** Hears that a message was sent. */
  onSent?: () => void;
  /** The open chat as last read: a sent message is not shown twice. */
  messages?: ChatMessage[];
}) {
  const elsewhere = draftElsewhere(row, tabs, tab);
  /** What the box holds when the instructor isn't typing: the draft on its own chat's tab, else nothing. */
  const shown = elsewhere === null ? row.draft : null;
  const group = tab?.kind === "group";
  const [text, setText] = useState(shown ?? "");
  const [dirty, setDirty] = useState(false);
  // The draft the box held when the instructor started typing: a save is refused if the draft changed since.
  const [base, setBase] = useState<string | null>(row.draft ?? null);
  const [menu, setMenu] = useState(false);
  const [starting, setStarting] = useState(false);
  const running = starting || job?.running === true;
  const locked = !isSafeId(row.id) || row.legacy;

  // What the last save wrote, held until the list read brings it (or something newer).
  const [saved, setSaved] = useState<{ draft: string | null; updated: string | null } | null>(null);

  // A new draft from elsewhere (AI draft, an agent, a hand edit) shows up unless the instructor is mid-edit
  // or their own save has not come back from the list read yet.
  useEffect(() => {
    if (dirty) return;
    if (saved !== null) {
      // Caught up: the list holds their save, or a write from the same second or later (a draft written
      // by the Agent in the same second as their save has a different text and an equal time).
      const caughtUp = (row.draft ?? null) === saved.draft || (row.updated !== null && saved.updated !== null && row.updated >= saved.updated);
      if (!caughtUp) return;
      setSaved(null);
    }
    setText(shown ?? "");
  }, [shown, row.draft, row.updated, dirty, saved]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);

  // Unsaved typing holds auto drafts off this booking; saving, clearing or leaving lets go.
  const hold = useRef((typing: boolean) => {});
  hold.current = (typing) => void Promise.resolve(rpc.call("auto_hold", { id: row.id, typing })).catch(() => {});
  useEffect(() => {
    if (!dirty || row.sample) return;
    hold.current(true);
    const every = setInterval(() => hold.current(true), HOLD_EVERY_MS);
    return () => {
      clearInterval(every);
      hold.current(false);
    };
  }, [dirty, row.id, row.sample]);

  // A save already on its way (leaving the box) is the one Send waits for: never a second save.
  const saving = useRef<Promise<{ ok: boolean; value: string | null }> | null>(null);
  /** Saves the box as the draft; says whether it worked and what the draft now is. */
  const save = (): Promise<{ ok: boolean; value: string | null }> => {
    if (saving.current !== null) return saving.current;
    const p = saveNow().finally(() => {
      saving.current = null;
    });
    saving.current = p;
    return p;
  };
  const saveNow = async (): Promise<{ ok: boolean; value: string | null }> => {
    const value = text.trim() === "" ? null : text.trim();
    if (value === ((shown ?? "").trim() || null)) {
      setDirty(false);
      return { ok: true, value: shown ?? null };
    }
    try {
      // A saved draft names the chat it is for: the tab open on the page.
      const patch = value === null || tab === null ? { draft: value } : { draft: value, draft_chat: tab.key };
      const out = (await rpc.call("booking_patch", { id: row.id, patch, baseDraft: base })) as Booking | null;
      setSaved({ draft: value, updated: out?.updated ?? null });
      setText(value ?? "");
      setDirty(false);
      refetch();
      return { ok: true, value };
    } catch (cause) {
      report(cause);
      // A newer draft landed while they typed: the box shows it (their save was refused, in plain words).
      if (cause instanceof Error && cause.message === CHANGED_MEANWHILE) {
        setDirty(false);
        refetch();
      }
      return { ok: false, value: null };
    }
  };

  // Leaving this tab: a save already on its way is awaited; typing not saved yet is saved now.
  // Nothing to save: null, so the tab changes at once.
  const leaving = (): Promise<boolean> | null => {
    const pending = saving.current ?? (dirty ? save() : null);
    return pending === null ? null : pending.then((r) => r.ok);
  };
  useEffect(() => {
    if (saveFirst === undefined) return;
    saveFirst.current = leaving;
    return () => {
      if (saveFirst.current === leaving) saveFirst.current = null;
    };
  });

  const s = useSend(row, rpc, refetch, !row.sample && !locked && !off, tab, onSent);
  const sendable = s.check?.available?.kind === "send" || s.check?.available?.kind === "ask";
  const heardSendable = useRef(onSendable);
  heardSendable.current = onSendable;
  useEffect(() => heardSendable.current?.(sendable), [sendable]);
  const canSend = !row.sample && !locked && !running && text.trim() !== "" && !s.busy && !s.sending && s.check !== null && s.check.locked === null && (s.check.available?.kind === "send" || s.check.available?.kind === "ask");
  const doSend = (confirm?: string) => {
    // Edited text is saved first; then exactly the saved draft is sent.
    const prepare = dirty
      ? async () => {
          const r = await save();
          return { ok: r.ok && r.value !== null, text: r.value ?? "", baseDraft: r.value };
        }
      : undefined;
    const current = saved?.draft ?? row.draft ?? null;
    void s.send(current ?? "", current, prepare, confirm);
  };

  const unreply = async () => {
    try {
      await rpc.call("booking_patch", { id: row.id, patch: { reply_to: null } });
      refetch();
    } catch (cause) {
      report(cause);
    }
  };

  const aiDraft = async () => {
    setMenu(false);
    setStarting(true);
    try {
      await rpc.call("draft_start", tab === null ? { id: row.id } : { id: row.id, chat: tab.key });
    } catch (cause) {
      report(cause);
    } finally {
      setStarting(false);
    }
  };

  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      report(new Error("Couldn't copy. Select the text in the box and copy it by hand."));
    }
  };

  const link = group ? null : waLink(s.target.whatsapp, text);
  const first = firstName(tab?.name ?? row.client);
  const lead = row.guests[0]?.id;
  // The tagged message shows on its own chat's tab only (no chat named: the lead's).
  // What auto drafts did here: not over unsaved or just saved typing, nor when the draft is elsewhere.
  const auto = dirty || saved !== null || elsewhere !== null ? null : (row.auto ?? null);
  const autoLines =
    auto === null
      ? []
      : [
          ...(auto.state === "ready" ? auto.lines : [`${auto.state === "no-reply" ? "No reply needed" : "Auto draft skipped"}: ${auto.reason}`]),
          ...(auto.leftForYou === null ? [] : [`Left for you: ${auto.leftForYou}`]),
        ];
  const quote = row.reply_to !== null && (tab === null || (row.reply_to.chat ?? lead) === tab.key) ? row.reply_to : null;
  const placeholder = running ? "" : tab === null ? "Message" : group ? "Message the group" : `Message ${first}`;

  return (
    <div className="relative shrink-0 border-t border-border bg-card px-2 pb-2.5 pt-2">
      {elsewhere === null ? null : dirty ? (
        <p role="note" className="mb-1.5 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
          This replaces the draft for {elsewhere.name}
        </p>
      ) : saved === null && elsewhere.tab === null ? (
        <p role="note" className="mb-1.5 rounded-md bg-muted px-2.5 py-1.5 text-xs font-medium text-foreground">
          Draft waiting in {elsewhere.name}
        </p>
      ) : saved === null ? (
        <button
          type="button"
          onClick={() => {
            if (elsewhere.tab !== null) onPick?.(elsewhere.tab.key);
          }}
          className="mb-1.5 flex min-h-10 w-full items-center rounded-md bg-muted px-2.5 text-left text-xs font-medium text-foreground hover:bg-secondary"
        >
          Draft waiting in {elsewhere.name}
        </button>
      ) : null}
      {row.draftWarning === null || dirty || elsewhere !== null ? null : (
        <p role="note" className="mb-1.5 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
          {row.draftWarning}
        </p>
      )}
      {row.otherClientWarning === null || row.otherClientWarning === undefined || dirty || elsewhere !== null ? null : (
        <p role="note" className="mb-1.5 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
          {row.otherClientWarning}
        </p>
      )}
      {job?.error ? (
        <p role="alert" className="mb-1.5 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          AI draft failed: {job.error}
        </p>
      ) : null}
      {running ? <p className="mb-1.5 px-1 text-xs text-muted-foreground">Writing a draft...</p> : null}
      {autoLines.length === 0 ? null : (
        <div className="mb-1.5 break-words px-1 text-xs text-muted-foreground">
          {autoLines.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </div>
      )}

      {menu ? (
        <div role="menu" aria-label="More" className="absolute bottom-[calc(100%+6px)] left-2 z-10 w-[min(300px,calc(100%-16px))] rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl">
          <button type="button" role="menuitem" className={cn(MENU_ITEM, "hover:bg-muted")} disabled={running || locked} onClick={aiDraft}>
            <Item
              color="bg-secondary"
              icon={svg(<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />)}
              title="AI draft"
              sub="Write a reply from this chat"
            />
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={onOpenDispatch === undefined}
            aria-disabled={onOpenDispatch === undefined ? "true" : undefined}
            className={cn(MENU_ITEM, onOpenDispatch === undefined ? "opacity-50" : "hover:bg-muted")}
            onClick={() => {
              setMenu(false);
              onOpenDispatch?.();
            }}
          >
            <Item
              color="bg-secondary"
              icon={<RobotIcon />}
              title="Agent"
              sub={isInstructorChat(row.id) ? "Ask about this chat or have it fill in the lessons" : "Ask about this client or tell it what changed"}
            />
          </button>
          {link === null ? (
            <span role="menuitem" aria-disabled="true" className={cn(MENU_ITEM, "opacity-50")}>
              <Item
                color="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                icon={svg(<path d="M21 12a8 8 0 0 1-11.8 7L3 21l2-6A8 8 0 1 1 21 12z" />)}
                title="Open in WhatsApp"
                sub={group ? "WhatsApp has no link that opens a group" : "no WhatsApp number"}
              />
            </span>
          ) : (
            <a role="menuitem" href={link} target="_blank" rel="noopener noreferrer" className={cn(MENU_ITEM, "hover:bg-muted")} onClick={() => setMenu(false)}>
              <Item
                color="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                icon={svg(<path d="M21 12a8 8 0 0 1-11.8 7L3 21l2-6A8 8 0 1 1 21 12z" />)}
                title="Open in WhatsApp"
                sub={`Chat with ${first}, with the text in the box`}
              />
            </a>
          )}
          {group || off ? (
            <button
              type="button"
              role="menuitem"
              disabled={text.trim() === ""}
              className={cn(MENU_ITEM, "hover:bg-muted disabled:opacity-50")}
              onClick={() => {
                setMenu(false);
                void copy();
              }}
            >
              <Item
                color="bg-muted text-foreground"
                icon={svg(
                  <>
                    <rect x="9" y="9" width="11" height="11" rx="2" />
                    <path d="M5 15V5a2 2 0 0 1 2-2h8" />
                  </>,
                )}
                title="Copy text"
                sub={group ? "Then paste it in the group in WhatsApp" : "Then paste it in WhatsApp"}
              />
            </button>
          ) : null}
          <button type="button" role="menuitem" disabled aria-disabled="true" className={cn(MENU_ITEM, "opacity-50")}>
            <Item color="bg-muted text-foreground" icon={svg(<path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l8-8" />)} title="Photo" sub="Coming later" />
          </button>
        </div>
      ) : null}

      {quote === null ? null : (
        <div role="group" aria-label="Replying to" className="mb-1.5 flex min-w-0 items-stretch gap-1 overflow-hidden rounded-lg bg-muted">
          <span aria-hidden className="w-1 shrink-0 bg-primary" />
          <span className="min-w-0 flex-1 py-1.5 pl-1.5 text-[13px] leading-snug">
            <b className="block font-semibold text-primary">{quote.from_me ? "You" : group ? tab?.name : first}</b>
            <span className="block truncate text-muted-foreground">{replyLabel(quote)}</span>
          </span>
          <button type="button" aria-label="Remove reply" onClick={unreply} className="grid size-9 shrink-0 place-items-center self-center rounded-full text-muted-foreground hover:bg-background">
            {svg(<path d="M6 6l12 12M18 6 6 18" />)}
          </button>
        </div>
      )}

      <SendNotes s={s} row={row} messages={messages} timeZone={timeZone} onChecked={(id) => void s.checked(id)} onConfirm={(hostId) => s.confirm(hostId)} onCopy={group || off ? () => void copy() : undefined} />

      <div className="flex items-end gap-2">
        <div className="flex min-w-0 flex-1 items-end gap-1 rounded-3xl border border-border bg-background py-1 pl-1 pr-1.5">
          <button
            type="button"
            aria-label={group ? "More: AI draft, Agent, Copy text, Photo" : off ? "More: AI draft, Agent, Open in WhatsApp, Copy text, Photo" : "More: AI draft, Agent, Open in WhatsApp, Photo"}
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
            className={cn("grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-transform", menu && "rotate-45 bg-muted text-foreground")}
          >
            {svg(<path d="M12 5v14M5 12h14" />)}
          </button>
          <textarea
            aria-label="Message"
            rows={1}
            value={text}
            disabled={running || locked}
            placeholder={placeholder}
            maxLength={4000}
            onChange={(e) => {
              if (!dirty) setBase(row.draft ?? null);
              setText(e.target.value);
              setDirty(true);
            }}
            onBlur={(e) => {
              // Tapping Send saves through Send itself, so the blur doesn't save twice.
              if ((e.relatedTarget as HTMLElement | null)?.getAttribute("aria-label") === "Send") return;
              if (dirty) void save();
            }}
            className="block max-h-[30vh] min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-2 text-base leading-snug text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground disabled:opacity-60 sm:text-[15px]"
          />
        </div>
        {off ? null : (
          <button
            type="button"
            aria-label="Send"
            disabled={!canSend}
            onClick={() => doSend()}
            className="grid size-11 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground disabled:cursor-not-allowed disabled:bg-primary/50"
          >
            {svg(<path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" />, true)}
          </button>
        )}
      </div>
      {off ? (
        <>
          {copied ? (
            <p role="status" className="mt-0.5 px-2 text-xs text-muted-foreground">
              Copied
            </p>
          ) : null}
          <OffLine s={s} row={row} text={text} onCopy={() => void copy()} />
        </>
      ) : group ? (
        <>
          <p className="mt-1 break-words px-2 text-xs font-medium text-orange-700 dark:text-orange-300">
            {members === null ? "Sends to the group." : `Sends to the group: you${members.map((m) => `, ${m}`).join("")}.`}
          </p>
          {copied ? (
            <p role="status" className="mt-0.5 px-2 text-xs text-muted-foreground">
              Copied
            </p>
          ) : null}
          <SendLine s={s} row={row} text={text} onCopy={() => void copy()} />
        </>
      ) : (
        <SendLine s={s} row={row} text={text} />
      )}
    </div>
  );
}
