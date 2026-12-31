// "+ Chat": the WhatsApp groups the instructor shares with this booking's people
// (newest first, at most 20, from both Macs), each with its members and its
// last message, and Link. Above them, Make a new WhatsApp group opens the New group sheet.
// With WhatsApp off (no Mac set) it looks for nothing and says WhatsApp reading is off.
import { useEffect, useState } from "react";
import type { FoundGroup } from "../server";
import type { Rpc } from "../app";
import { WHATSAPP_OFF } from "../src/chat";
import { cn } from "@/lib/utils";

/** "18:05" for today in `timeZone` (settings.md's), else "3 Dec". */
function lastWords(iso: string | null, timeZone: string): string | null {
  if (iso === null) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" });
  return dayFmt.format(d) === dayFmt.format(new Date()) ? `Last message ${timeFmt.format(d)}` : `Last ${dayFmt.format(d)}`;
}

/** "You, Nino, Luka", and "and 5 others" for members not named. */
function membersWords(g: FoundGroup): string {
  const others = g.memberCount - g.members.length;
  return `You, ${g.members.join(", ")}${others > 0 ? ` and ${others} ${others === 1 ? "other" : "others"}` : ""}`;
}

type Load = { state: "loading" } | { state: "failed"; error: string } | { state: "done"; groups: FoundGroup[]; note: string | null };

export function LinkChat({
  rpc,
  timeZone,
  id,
  instructor = null,
  onDone,
  onMake,
  off = false,
}: {
  rpc: Rpc;
  /** settings.md's time zone. */
  timeZone: string;
  id: string;
  /** The name on an instructor's chat, which is on no booking. */
  instructor?: string | null;
  onDone: (linked: boolean) => void;
  onMake?: () => void;
  /** No Mac is set to read WhatsApp from: no groups are looked for. */
  off?: boolean;
}) {
  const title = instructor === null ? "Add a chat to this booking" : `Add a chat with ${instructor}`;
  const who = instructor ?? "this booking's people";
  const [load, setLoad] = useState<Load>(off ? { state: "done", groups: [], note: WHATSAPP_OFF } : { state: "loading" });
  const [linking, setLinking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (off) return;
    let live = true;
    rpc.call("groups_find", { id }).then(
      (out) => {
        if (live) setLoad({ state: "done", groups: out.groups, note: out.note });
      },
      (cause: unknown) => {
        if (live) setLoad({ state: "failed", error: cause instanceof Error ? cause.message : String(cause) });
      },
    );
    return () => {
      live = false;
    };
  }, [rpc, id, off]);

  const link = async (g: FoundGroup) => {
    if (linking !== null) return;
    setLinking(g.jid);
    setError(null);
    try {
      await rpc.call("group_link", { id, jid: g.jid, name: g.name });
      onDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setLinking(null);
    }
  };

  return (
    <section aria-label={title} className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-card">
      <div className="flex items-center gap-2 border-b border-border py-1 pl-4 pr-1.5">
        <h2 className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
        <button type="button" aria-label="Close" onClick={() => onDone(false)} className="grid size-10 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
          <svg aria-hidden viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div className="px-4 py-3 text-sm">
        {onMake === undefined ? null : (
          <button type="button" onClick={onMake} className="mb-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-primary px-4 font-semibold text-primary hover:bg-primary/10">
            <span aria-hidden>+</span>
            Make a new WhatsApp group
          </button>
        )}
        <p className="mb-2 text-muted-foreground">WhatsApp groups with {who} in them.</p>
        {load.state === "loading" ? <p className="py-2 text-muted-foreground">Looking for groups on the Macs...</p> : null}
        {load.state === "failed" ? <p className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">Couldn't look for groups: {load.error}</p> : null}
        {load.state === "done" && load.note !== null ? (
          <p role="note" className="mb-2 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
            {load.note}
          </p>
        ) : null}
        {load.state === "done" && load.groups.length === 0 && !off ? <p className="py-2 text-muted-foreground">No WhatsApp groups with {who} yet.</p> : null}
        {error === null ? null : (
          <p role="alert" className="mb-2 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
            {error}
          </p>
        )}
        {load.state === "done" && load.groups.length > 0 ? (
          <ul className="flex flex-col">
            {load.groups.map((g) => {
              const name = g.name ?? "WhatsApp group";
              const last = lastWords(g.lastAt, timeZone);
              return (
                <li key={g.jid} className="flex items-center gap-2.5 border-t border-border py-2.5">
                  <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-secondary text-foreground">
                    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="9" cy="8" r="3.2" />
                      <path d="M3 19a6 6 0 0 1 12 0" />
                      <path d="M16 5.2a3 3 0 0 1 0 5.6M18 19a6 6 0 0 0-2.5-4.9" />
                    </svg>
                  </span>
                  <span className="min-w-0 flex-1">
                    <b className="block truncate font-semibold">{name}</b>
                    <small className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {membersWords(g)}
                      {last === null ? "" : `. ${last}`}
                    </small>
                  </span>
                  <button
                    type="button"
                    aria-label={`Link ${name}`}
                    disabled={linking !== null}
                    onClick={() => void link(g)}
                    className={cn("min-h-10 shrink-0 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60")}
                  >
                    {linking === g.jid ? "Linking..." : "Link"}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
