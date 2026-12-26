// Plain-words helpers for the page. Pure: no React, no files.
import { STATUSES, type Booking, type LessonStatus, type Sport, type Status } from "./booking";

export { peopleLessons } from "./booking";
export { whatsappDigits } from "./whatsapp";
export { LEVEL_LABEL, initials, money, shortDate, timeRange } from "./format";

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

/** The dot beside a lesson: gray, amber, blue, teal, green, red. */
export const LESSON_DOT: Record<LessonStatus, string> = {
  requested: "bg-zinc-400",
  offered: "bg-amber-500",
  booked: "bg-blue-500",
  done: "bg-teal-500",
  paid: "bg-green-500",
  cancelled: "bg-red-500",
};

export const SPORT_LABEL: Record<Sport, string> = { ski: "Ski", snowboard: "Snowboard" };

/** "SKI + SNB", for the list. */
export function sportsShort(sports: Sport[]): string {
  return sports.map((s) => (s === "ski" ? "SKI" : "SNB")).join(" + ");
}
