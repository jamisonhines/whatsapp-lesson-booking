// The row of a booking's chats under the Money strip: groups, people, past
// people (faded), then "+ Chat". The open tab is green; other tabs show how many
// messages came in after the instructor's last one there. The row scrolls sideways
// inside itself. On an open group, "..." at the row's end offers Unlink,
// confirmed here on the page.
import { useEffect, useRef, useState } from "react";
import { GROUP_HAS_DRAFT, type ChatTab } from "../src/chats";
import { cn } from "@/lib/utils";

// Slim pills (32 px) that still take a 40 px tap: an invisible ::after reaches 4 px above and below.
const HIT = "relative after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']";
const TAB = `${HIT} flex h-8 max-w-[13rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[13px] font-semibold`;
const BTN = "min-h-10 flex-1 rounded-full px-3 text-sm font-semibold";

const GroupIcon = () => (
  <svg aria-hidden viewBox="0 0 24 24" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="9" cy="8" r="3.2" />
    <path d="M3 19a6 6 0 0 1 12 0" />
    <path d="M16 5.2a3 3 0 0 1 0 5.6M18 19a6 6 0 0 0-2.5-4.9" />
  </svg>
);

type Confirm = { key: string; name: string; error: string | null; busy: boolean };

export function ChatTabs({
  tabs,
  current,
  counts,
  onPick,
  onAdd,
  onUnlink,
}: {
  tabs: ChatTab[];
  /** The open tab's key. */
  current: string | null;
  counts: Record<string, number>;
  onPick: (key: string) => void;
  onAdd: () => void;
  /** Unlinks a group; throws the server's refusal. `force` also deletes a draft written for it. */
  onUnlink: (key: string, force: boolean) => Promise<void>;
}) {
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const open = tabs.find((t) => t.key === current) ?? null;
  const row = useRef<HTMLDivElement>(null);

  // A new tab closes the menu and any question about the last one, and scrolls the open tab into sight.
  useEffect(() => {
    setMenu(false);
    setConfirm(null);
    row.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);

  const unlink = async (force: boolean) => {
    if (confirm === null || confirm.busy) return;
    setConfirm({ ...confirm, busy: true, error: null });
    try {
      await onUnlink(confirm.key, force);
      setConfirm(null);
    } catch (cause) {
      setConfirm({ ...confirm, busy: false, error: cause instanceof Error ? cause.message : String(cause) });
    }
  };

  return (
    // navi: the strip folds away with the booking's header (ui/useHideNav); the Unlink question holds it shown.
    <div className="ctabs navi relative shrink-0 border-b border-border bg-card/60" data-keepnav={confirm === null ? undefined : ""}>
      <div className="flex items-center">
        <div ref={row} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-2.5 py-[5.5px] [scrollbar-width:none]">
          <div role="tablist" aria-label="Chats" className="flex shrink-0 items-center gap-1.5">
            {tabs.map((t) => {
              const on = t.key === current;
              const n = on ? 0 : (counts[t.key] ?? 0);
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => {
                    if (!on) onPick(t.key);
                  }}
                  className={cn(TAB, on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground", t.kind === "past" && !on && "opacity-60")}
                >
                  {t.kind === "group" ? <GroupIcon /> : null}
                  <span className="truncate">{t.name}</span>
                  {n > 0 ? (
                    <span className="shrink-0 rounded-full bg-[var(--slot-requested)] px-1.5 text-[11px] font-bold leading-4 text-[#1f1a12]">
                      {n}
                      <span className="sr-only"> new</span>
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <button type="button" onClick={onAdd} className={cn(TAB, "border border-dashed border-foreground/25 text-muted-foreground hover:text-foreground")}>
            + Chat
          </button>
        </div>
        {open?.kind === "group" ? (
          <button
            type="button"
            aria-label="More for this group"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
            className="relative mr-1.5 grid size-8 shrink-0 place-items-center rounded-full text-base font-bold leading-none text-muted-foreground after:absolute after:-inset-1 after:content-[''] hover:bg-muted"
          >
            <span aria-hidden>&#8943;</span>
          </button>
        ) : null}
      </div>

      {menu && open !== null ? (
        <div role="menu" aria-label={open.name} className="absolute right-2 top-[calc(100%-4px)] z-10 w-max max-w-[calc(100%-16px)] rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(false);
              setConfirm({ key: open.key, name: open.name, error: null, busy: false });
            }}
            className="flex min-h-10 w-full items-center rounded-lg px-3 text-left text-sm font-medium text-red-600 hover:bg-muted dark:text-red-400"
          >
            Unlink this group
          </button>
        </div>
      ) : null}

      {confirm === null ? null : (
        <div role="alertdialog" aria-label={`Unlink ${confirm.name}?`} className="border-t border-border bg-muted px-3 py-2.5 text-sm">
          <p className="mb-2">
            <b className="font-semibold">Unlink {confirm.name}?</b> <span className="text-muted-foreground">The tab goes. The chat stays in WhatsApp.</span>
          </p>
          {confirm.error === null ? null : (
            <p role="alert" className="mb-2 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
              {confirm.error}
            </p>
          )}
          <div className="flex gap-2">
            {confirm.error === GROUP_HAS_DRAFT ? (
              <button type="button" disabled={confirm.busy} onClick={() => void unlink(true)} className={cn(BTN, "bg-destructive text-white disabled:opacity-60")}>
                Unlink and delete the draft
              </button>
            ) : (
              <button type="button" disabled={confirm.busy} onClick={() => void unlink(false)} className={cn(BTN, "bg-destructive text-white disabled:opacity-60")}>
                Unlink
              </button>
            )}
            <button type="button" onClick={() => setConfirm(null)} className={cn(BTN, "border border-border bg-background")}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
