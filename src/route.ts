// The Lessons page's sub-paths: "<id>" is the chat, and
// "<id>/lessons|people|notes|dispatch" are the booking's other tabs (dispatch
// is the Agent window). "" is the list; "timeline[/<yyyy-mm-dd>]" (also
// "overview"), "calendar" and "commission" are the boards of every lesson. A
// booking opened from one of them carries it in front
// ("timeline/2027-01-22/<id>/lessons"). Old links still open: "<id>/info" is
// the Lessons tab, "<id>/info/money" the same with Money open. Booking ids are
// a name slug plus -yyyy-mm (and -2, -3 for a repeat), so they never clash
// with the boards. Pure.
import { isDate } from "./booking";

/** A booking id: a slug ending in -yyyy-mm, or -yyyy-mm-2 and up. */
const BOOKING_ID = /-\d{4}-\d{2}(-\d+)?$/;

export type View = "chat" | "lessons" | "people" | "notes" | "dispatch";
export type Board = "list" | "timeline" | "calendar" | "commission";
/** `from`: the board a booking was opened from ("timeline/2027-01-22"), kept through all its tabs, so Back returns there. `money`: the Lessons tab with Money open. */
export type Route = { id: string | null; view: View; board: Board; day: string | null; from: string | null; money: boolean };

/** The first part of a board's path. */
const BOARDS = new Map<string, Board>([
  ["overview", "timeline"],
  ["timeline", "timeline"],
  ["calendar", "calendar"],
  ["commission", "commission"],
]);

export function parseRoute(subPath: string): Route {
  let parts = subPath.split("/").filter((p) => p !== "");
  let from: string | null = null;
  const board = BOARDS.get(parts[0]);
  if (board !== undefined) {
    const day = parts[0] === "timeline" && parts[1] !== undefined && isDate(parts[1]) ? parts[1] : null;
    const rest = parts.slice(day === null ? 1 : 2);
    if (rest.length === 0 || !BOOKING_ID.test(decodeURIComponent(rest[0]))) {
      return { id: null, view: "chat", board, day, from: null, money: false };
    }
    from = day === null ? parts[0] : `timeline/${day}`;
    parts = rest;
  }
  const none = { board: "list" as const, day: null, from, money: false };
  if (parts.length === 0) return { id: null, view: "chat", ...none };
  const id = decodeURIComponent(parts[0]);
  const tab = parts[1];
  if (tab === "info") return { id, view: "lessons", ...none, money: parts[2] === "money" };
  if (tab === "lessons" || tab === "people" || tab === "notes" || tab === "dispatch") return { id, view: tab, ...none };
  return { id, view: "chat", ...none };
}

/** `money` only means something on the Lessons tab. */
export function routePath(id: string, view: View, from: string | null = null, money = false): string {
  const base = encodeURIComponent(id);
  const path = view === "chat" ? base : view === "lessons" && money ? `${base}/info/money` : `${base}/${view}`;
  return from === null ? path : `${from}/${path}`;
}

/** "" (the list), "calendar", "commission", "timeline", or "timeline/<date>" (that day opened). */
export function boardPath(board: Board, day: string | null = null): string {
  if (board === "list") return "";
  return board === "timeline" && day !== null ? `timeline/${day}` : board;
}

/** "commission/<instructor id>": the Commission tab with that instructor's card picked out (the list's Instructors section opens it). */
export function instructorPath(id: string): string {
  return `commission/${encodeURIComponent(id)}`;
}

/** The instructor a "commission/<id>" path picks out, or null (any other path, or a booking opened from the Commission tab). */
export function instructorFocus(subPath: string): string | null {
  const parts = subPath.split("/").filter((p) => p !== "");
  if (parts[0] !== "commission" || parts.length !== 2) return null;
  const id = decodeURIComponent(parts[1]);
  return BOOKING_ID.test(id) ? null : id;
}
