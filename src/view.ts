// Plain-words helpers for the page. Pure: no React, no files.
import { STATUSES, type Booking, type LessonStatus, type Sport, type Status } from "./booking";

export { peopleLessons } from "./booking";
export { whatsappDigits } from "./whatsapp";
export { LEVEL_LABEL, initials, lessonLength, money, shortDate, timeRange } from "./format";

export const STATUS_LABEL: Record<Status, string> = {
  new: "New",
  offered: "Offered",
  confirmed: "Confirmed",
  done: "Done",
  paid: "Paid",
  cancelled: "Cancelled",
};

/** Groups the page starts collapsed. */
export const COLLAPSED_BY_DEFAULT: readonly Status[] = ["paid", "cancelled"];

export function groupByStatus(rows: Booking[]): { status: Status; rows: Booking[] }[] {
  return STATUSES.map((status) => ({ status, rows: rows.filter((r) => r.status === status) })).filter((g) => g.rows.length > 0);
}

export const LESSON_STATUS_LABEL: Record<LessonStatus, string> = {
  requested: "Requested",
  offered: "Offered",
  booked: "Booked",
  done: "Done",
  paid: "Paid",
  cancelled: "Cancelled",
};

/** The dot beside a lesson, as .sd in ui/style.ts: orange ring, orange, green, dull green, dull green ring, gray. */
export const LESSON_DOT: Record<LessonStatus, string> = {
  requested: "border-2 border-[var(--org)]",
  offered: "bg-[var(--org)]",
  booked: "bg-[var(--go)]",
  done: "bg-[var(--done)]",
  paid: "border-2 border-[var(--done)]",
  cancelled: "bg-[var(--off)]",
};

export const SPORT_LABEL: Record<Sport, string> = { ski: "Ski", snowboard: "Snowboard" };

/** "SKI + SNB", for the list. */
export function sportsShort(sports: Sport[]): string {
  return sports.map((s) => (s === "ski" ? "SKI" : "SNB")).join(" + ");
}
