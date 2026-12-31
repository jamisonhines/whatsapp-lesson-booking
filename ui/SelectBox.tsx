// A dropdown with room on the right for its arrow, on phone and desktop.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** appearance-none hides the browser's arrow, which sits against the edge, and bg-none the one ui/style.ts draws; ours sits 12px in, and pr-9 keeps the text clear of it. */
export const SELECT_CLASS =
  "h-11 w-full min-w-0 appearance-none rounded-md border border-border bg-background bg-none pl-3 pr-9 text-sm text-foreground disabled:opacity-50";

export function SelectBox({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
  placeholder,
  compact,
  lead,
}: {
  label: string;
  value: string;
  /** `disabled`: in the list, but it can't be picked; the label says why. */
  options: { value: string; label: string; disabled?: boolean }[];
  onChange: (v: string) => void;
  disabled?: boolean;
  className?: string;
  placeholder?: ReactNode;
  /** 36 px tall, label read by screen readers only (inside a lesson card). */
  compact?: boolean;
  /** Something shown inside the box on the left, such as a status dot. */
  lead?: ReactNode;
}) {
  return (
    <label className={cn("flex min-w-0 flex-col gap-1 text-xs text-muted-foreground", className)}>
      <span className={compact ? "sr-only" : undefined}>{label}</span>
      <span className="relative block">
        {lead === undefined ? null : <span className="pointer-events-none absolute left-3 top-1/2 flex -translate-y-1/2">{lead}</span>}
        <select
          aria-label={compact ? label : undefined}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={cn(SELECT_CLASS, compact && "h-9 pr-7 font-semibold", lead !== undefined && (compact ? "pl-7" : "pl-8"))}
        >
          {value === "" && !options.some((o) => o.value === "") ? <option value="">{placeholder ?? "Pick..."}</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
        <svg aria-hidden viewBox="0 0 16 16" className={cn("pointer-events-none absolute top-1/2", compact ? "right-2" : "right-3", "size-4 -translate-y-1/2 text-muted-foreground")} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 6l4 4 4-4" />
        </svg>
      </span>
    </label>
  );
}
