// "New WhatsApp group": the name (the lead's first name, then "<place> lessons"), who's in it
// (You, then each of the booking's people with a number, ticked; no number: grayed, no box), and
// Make group. A Mac makes it in WhatsApp; nothing is sent to anyone.
import { useState } from "react";
import type { Booking } from "../server";
import { createWords, defaultGroupName } from "../src/send-words";
import { whatsappDigits } from "../src/whatsapp";
import { cn } from "@/lib/utils";
import { isRunning, type CreateApi } from "./useCreate";

const hasNumber = (w: string | null) => {
  const d = whatsappDigits(w);
  return d !== null && /^[1-9]\d{7,14}$/.test(d);
};

export function MakeGroup({ row, place, create, onClose }: { row: Booking; /** settings.md's place, for the default name. */ place: string | null; create: CreateApi; onClose: () => void }) {
  const [name, setName] = useState(() => defaultGroupName(row.guests[0]?.name ?? row.client, place));
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(row.guests.filter((g) => hasNumber(g.whatsapp)).map((g) => g.id)));
  const r = create.row;
  const working = isRunning(r);
  // Only this tap's failure is shown; an older one is history.
  const failed = r !== null && r.create_id === create.mine && r.state === "failed" ? createWords(r.code, r.mac) : null;
  const error = create.error ?? failed;
  const can = ticked.size > 0 && name.trim() !== "" && !create.busy && !working;

  const toggle = (id: string) =>
    setTicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const make = () => {
    if (!can) return;
    // In the booking's order, the lead first.
    void create.start(name.trim(), row.guests.filter((g) => ticked.has(g.id)).map((g) => g.id));
  };

  return (
    <section aria-label="New WhatsApp group" className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-card">
      <div className="flex items-center gap-2 border-b border-border py-1 pl-4 pr-1.5">
        <h2 className="min-w-0 flex-1 text-base font-semibold">New WhatsApp group</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="grid size-10 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
          <svg aria-hidden viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div className="flex flex-col gap-3 px-4 py-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted-foreground">Group name</span>
          <input
            value={name}
            maxLength={100}
            disabled={working}
            onChange={(e) => {
              setName(e.target.value);
              create.clearError();
            }}
            className="min-h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base"
          />
        </label>
        <fieldset className="flex min-w-0 flex-col">
          <legend className="mb-1 text-xs font-semibold text-muted-foreground">Who's in it</legend>
          <div className="flex min-h-10 items-center gap-2.5 border-t border-border py-1.5">
            <span aria-hidden className="size-5 shrink-0" />
            <span className="font-semibold">You</span>
          </div>
          {row.guests.map((g) =>
            hasNumber(g.whatsapp) ? (
              <label key={g.id} className="flex min-h-10 cursor-pointer items-center gap-2.5 border-t border-border py-1.5">
                <input type="checkbox" aria-label={g.name} checked={ticked.has(g.id)} disabled={working} onChange={() => toggle(g.id)} className="size-5 shrink-0 accent-primary" />
                <span className="min-w-0 flex-1 truncate">{g.name}</span>
                <small className="shrink-0 text-xs text-muted-foreground">{g.whatsapp}</small>
              </label>
            ) : (
              <div key={g.id} className="flex min-h-10 items-center gap-2.5 border-t border-border py-1.5 text-muted-foreground opacity-60">
                <span aria-hidden className="size-5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{g.name}</span>
                <small className="shrink-0 text-xs">no number</small>
              </div>
            ),
          )}
        </fieldset>
        {error === null ? null : (
          <p role="alert" className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
            {error}
          </p>
        )}
        {create.ask === null ? null : (
          <div role="alertdialog" aria-label={create.ask.question} className="flex flex-col gap-2 rounded-lg border border-border bg-muted px-3 py-2.5">
            <p>{create.ask.question}</p>
            <div className="flex gap-2">
              <button type="button" onClick={create.confirm} disabled={create.busy} className="min-h-10 rounded-full bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-60">
                Make it
              </button>
              <button type="button" onClick={create.cancelAsk} className="min-h-10 rounded-full px-4 font-semibold hover:bg-background">
                Cancel
              </button>
            </div>
          </div>
        )}
        {working ? (
          <p role="status" className="text-muted-foreground">
            Making the group, about 30 seconds
          </p>
        ) : (
          <>
            <button type="button" disabled={!can} onClick={make} className={cn("min-h-11 w-full rounded-full bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-50")}>
              Make group
            </button>
            <p className="text-xs text-muted-foreground">Your Mac makes it in WhatsApp. Nothing is sent to anyone.</p>
          </>
        )}
      </div>
    </section>
  );
}
