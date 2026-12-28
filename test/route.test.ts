import { describe, expect, test } from "vitest";
import { boardPath, instructorFocus, instructorPath, parseRoute, routePath, type View } from "../src/route";

const VIEWS: View[] = ["chat", "lessons", "people", "notes", "dispatch"];
const booking = { board: "list", day: null, from: null, money: false };
const board = { id: null, view: "chat", day: null, from: null, money: false };

describe("routes", () => {
  test('"" is the list; "<id>" is the chat; "<id>/lessons|people|notes|dispatch" are the booking\'s tabs', () => {
    expect(parseRoute("")).toEqual({ ...board, board: "list" });
    expect(boardPath("list")).toBe("");
    expect(parseRoute("maya-torres-2027-01")).toEqual({ id: "maya-torres-2027-01", view: "chat", ...booking });
    expect(parseRoute("maya-torres-2027-01/whatever")).toEqual({ id: "maya-torres-2027-01", view: "chat", ...booking });
    for (const view of VIEWS) {
      const path = view === "chat" ? "a-2027-01" : `a-2027-01/${view}`;
      expect(parseRoute(path)).toEqual({ id: "a-2027-01", view, ...booking });
      expect(routePath("a-2027-01", view)).toBe(path);
    }
    expect(parseRoute("abc/dispatch")).toEqual({ id: "abc", view: "dispatch", ...booking });
    expect(routePath("abc", "dispatch")).toBe("abc/dispatch");
  });

  test('old links still open: "<id>/info" is the Lessons tab, "<id>/info/money" with Money open', () => {
    expect(parseRoute("x-2027-01/info")).toEqual({ id: "x-2027-01", view: "lessons", ...booking });
    expect(parseRoute("x-2027-01/info/money")).toEqual({ id: "x-2027-01", view: "lessons", ...booking, money: true });
    expect(routePath("x-2027-01", "lessons", null, true)).toBe("x-2027-01/info/money");
    expect(routePath("x-2027-01", "lessons", "calendar", true)).toBe("calendar/x-2027-01/info/money");
  });

  test('"calendar", "timeline[/<date>]" and "commission" are the boards; "overview" is the Timeline', () => {
    expect(parseRoute("calendar")).toEqual({ ...board, board: "calendar" });
    expect(parseRoute("timeline")).toEqual({ ...board, board: "timeline" });
    expect(parseRoute("overview")).toEqual({ ...board, board: "timeline" });
    expect(parseRoute("commission")).toEqual({ ...board, board: "commission" });
    expect(parseRoute("timeline/2027-01-22")).toEqual({ ...board, board: "timeline", day: "2027-01-22" });
    expect(parseRoute("timeline/garbage")).toEqual({ ...board, board: "timeline" });
    expect(boardPath("calendar")).toBe("calendar");
    expect(boardPath("timeline")).toBe("timeline");
    expect(boardPath("commission")).toBe("commission");
    expect(boardPath("timeline", "2027-01-22")).toBe("timeline/2027-01-22");
    expect(parseRoute(boardPath("timeline", "2027-01-22")).day).toBe("2027-01-22");
  });

  test("a booking opened from a view carries that view in its address, through every page of the booking (review I2)", () => {
    expect(parseRoute("timeline/2027-01-22/tomas-2026-12")).toEqual({ id: "tomas-2026-12", view: "chat", ...booking, from: "timeline/2027-01-22" });
    expect(parseRoute("timeline/tomas-2026-12/info")).toEqual({ id: "tomas-2026-12", view: "lessons", ...booking, from: "timeline" });
    expect(parseRoute("calendar/tomas-2026-12/dispatch")).toEqual({ id: "tomas-2026-12", view: "dispatch", ...booking, from: "calendar" });
    expect(parseRoute("commission/x-2027-01/people")).toEqual({ id: "x-2027-01", view: "people", ...booking, from: "commission" });
    expect(parseRoute("overview/x-2027-01/notes")).toEqual({ id: "x-2027-01", view: "notes", ...booking, from: "overview" });
    expect(routePath("tomas-2026-12", "lessons", "timeline/2027-01-22")).toBe("timeline/2027-01-22/tomas-2026-12/lessons");
    for (const view of VIEWS) expect(parseRoute(routePath("a-2027-01", view, "timeline/2027-01-22"))).toMatchObject({ id: "a-2027-01", view, from: "timeline/2027-01-22" });
  });
});

describe("an instructor on the Commission tab", () => {
  test('"commission/<instructor id>" is the Commission tab with that instructor\'s card picked out', () => {
    expect(parseRoute("commission/nika")).toEqual({ ...board, board: "commission" });
    expect(instructorFocus("commission/nika")).toBe("nika");
    expect(instructorFocus("commission/n%C3%A9na")).toBe("néna");
    expect(instructorPath("nika")).toBe("commission/nika");
  });
  test("anything else has no instructor picked out", () => {
    for (const p of ["", "commission", "calendar/nika", "nika", "commission/x-2027-01/people", "commission/x-2027-01"]) expect(instructorFocus(p), p).toBeNull();
  });
});
