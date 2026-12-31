// The slot colors (theme.ts and style.ts set the variables, light and dark): bars in the
// Calendar, rows in the Timeline. Only booked is filled; orange is a thin border and a word.
import type { SlotColor } from "../src/free";

const STRIPES = "bg-[repeating-linear-gradient(135deg,var(--slot-away-a)_0_4px,var(--slot-away-b)_4px_8px)]";

/** Somebody waits for an answer: his own offer or request, or what an instructor asks him. */
const ORANGE = "border-[1.5px] border-[var(--org)]";
/** Over a free or blocked bar that an instructor asks him about. */
export const ASKED = `opacity-100 bg-transparent ${ORANGE}`;

/** A Calendar bar. */
export const BAR: Record<SlotColor, string> = {
  free: "bg-[var(--slot-free)] opacity-40",
  away: STRIPES,
  requested: ORANGE,
  offered: ORANGE,
  booked: "bg-[var(--slot-booked)]",
  done: "bg-[var(--slot-done)]",
  paid: "bg-[var(--slot-paid)]",
};

/** Another instructor's times in the Calendar: green is open, as his own free times are too faint alone. */
export const LOOK = { open: "bg-[var(--go)]", taken: STRIPES };

/** A Timeline row. */
export const ROW: Record<SlotColor, string> = {
  free: "border border-dashed border-[var(--slot-free)] text-muted-foreground",
  away: `${STRIPES} text-muted-foreground`,
  requested: "border-[1.5px] border-[var(--org)]/70",
  offered: "border-[1.5px] border-[var(--org)]/70",
  booked: "bg-[var(--slot-booked)] text-[var(--slot-booked-fg)]",
  done: "border border-border",
  paid: "border border-border",
};

/** The status word at the end of a Timeline row. */
export const WORD: Record<Exclude<SlotColor, "free" | "away">, string> = {
  requested: "text-[var(--org)]",
  offered: "text-[var(--org)]",
  booked: "rounded-full bg-black/15 px-2 py-0.5",
  done: "text-[var(--go-ink)]",
  paid: "text-muted-foreground",
};

/** Screen-reader words for a slot. */
export const SAY: Record<SlotColor, string> = { free: "free", away: "day off", requested: "requested", offered: "offered", booked: "booked", done: "done", paid: "paid" };
