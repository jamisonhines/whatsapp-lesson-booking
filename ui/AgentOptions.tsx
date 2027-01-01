// The options under an Agent's reply, one card: each has its title, bullets and button,
// the Agent's pick first and green. Once answered, only the picked one stays, without
// its button; the others fold away when it happens on screen.
import { useState } from "react";
import { type AgentOption } from "../src/options";
import { cn } from "@/lib/utils";

export function AgentOptions({ options, open, picked, disabled, onPick }: { options: AgentOption[]; /** Not answered yet: the buttons show. */ open: boolean; /** -1: none. */ picked: number; disabled: boolean; onPick: (i: number) => void }) {
  // Answered before this window opened: the others are never drawn, so nothing folds.
  const [folds] = useState(open);
  const none = !open && picked === -1;
  if (none && !folds) return null;
  return (
    <div
      inert={none}
      className={cn("w-full max-w-[420px] overflow-hidden rounded-[14px] border bg-[var(--bubble-in)] text-foreground transition-opacity duration-200 motion-reduce:transition-none", none ? "border-transparent opacity-0" : "border-border shadow-sm")}
    >
      {options.map((o, i) => {
        const shown = open || i === picked;
        if (!shown && !folds) return null;
        return (
          <div key={i} role="group" aria-label={o.title} tabIndex={-1} inert={!shown} className={cn("grid outline-none transition-[grid-template-rows,opacity] duration-200 motion-reduce:transition-none", shown ? "grid-rows-[1fr]" : "grid-rows-[0fr] opacity-0")}>
            <div className="min-h-0 overflow-hidden">
              <div className={cn("px-3.5 py-3 [overflow-wrap:anywhere]", open && i > 0 && "border-t border-border", !open && "text-muted-foreground")}>
                <p className="text-[15px] font-semibold leading-snug">{o.title}</p>
                <ul className="mt-1 list-disc pl-[18px] text-[13.5px] leading-snug text-muted-foreground">
                  {o.bullets.map((b, j) => (
                    <li key={j}>{b}</li>
                  ))}
                </ul>
                {open ? (
                  <button
                    type="button"
                    aria-label={`${o.button}: ${o.title}`}
                    disabled={disabled}
                    onClick={(e) => {
                      // The button goes away: the card it was on keeps the place for a keyboard or a screen reader.
                      if (o.fill === null) e.currentTarget.closest<HTMLElement>("[role=group]")?.focus({ preventScroll: true });
                      onPick(i);
                    }}
                    className={cn(
                      "mt-2.5 min-h-11 w-full rounded-[10px] border px-3 py-1.5 text-[15px] font-semibold active:opacity-80 disabled:cursor-not-allowed disabled:opacity-60",
                      i === 0 ? "border-primary bg-primary text-primary-foreground" : "border-input bg-transparent text-foreground",
                    )}
                  >
                    {o.button}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
