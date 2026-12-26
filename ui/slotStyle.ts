// The slot colors (theme.ts sets the variables, light and dark): bars in the
// Calendar, rows in the Timeline.
import type { SlotColor } from "../src/free";

const STRIPES = "bg-[repeating-linear-gradient(135deg,var(--slot-away-a)_0_4px,var(--slot-away-b)_4px_8px)]";

/** A Calendar bar. */
export const BAR: Record<SlotColor, string> = {
  free: "bg-[var(--slot-free)] opacity-40",
  away: STRIPES,
  requested: "bg-[var(--slot-requested)]",
  offered: "bg-[var(--slot-offered)]",
  booked: "bg-[var(--slot-booked)]",
  done: "bg-[var(--slot-done)]",
  paid: "bg-[var(--slot-paid)]",
};

/** A Timeline row. */
export const ROW: Record<SlotColor, string> = {
  free: "border border-dashed border-[var(--slot-free)] text-muted-foreground",
  away: `${STRIPES} text-muted-foreground`,
  requested: "border border-[var(--slot-requested)]/40 bg-[var(--slot-requested-row)] text-[var(--slot-requested-ink)]",
  offered: "border border-[var(--slot-offered)]/40 bg-[var(--slot-offered-row)] text-[var(--slot-offered-ink)]",
  booked: "bg-[var(--slot-booked)] text-[var(--slot-booked-fg)]",
  done: "bg-[var(--slot-done-row)] text-[var(--slot-done-ink)]",
  paid: "bg-[var(--slot-paid-row)] text-[var(--slot-paid-ink)]",
};

/** Screen-reader words for a slot. */
export const SAY: Record<SlotColor, string> = { free: "free", away: "day off", requested: "requested", offered: "offered", booked: "booked", done: "done", paid: "paid" };
