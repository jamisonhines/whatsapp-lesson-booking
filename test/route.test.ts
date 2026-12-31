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

  test('"calendar", "timeline[/<date>]", "commission" and "settings" are the boards; "overview" is the Timeline', () => {
    expect(parseRoute("calendar")).toEqual({ ...board, board: "calendar" });
    expect(parseRoute("timeline")).toEqual({ ...board, board: "timeline" });
    expect(parseRoute("overview")).toEqual({ ...board, board: "timeline" });
    expect(parseRoute("commission")).toEqual({ ...board, board: "commission" });
    expect(parseRoute("settings")).toEqual({ ...board, board: "settings" });
    expect(boardPath("settings")).toBe("settings");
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
    expect(parseRoute("settings/x-2027-01")).toEqual({ id: "x-2027-01", view: "chat", ...booking, from: "settings" });
    expect(routePath("x-2027-01", "lessons", "settings")).toBe("settings/x-2027-01/lessons");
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
  test("an instructor's chat opens like a booking, from the list and from a board, and picks out no card", () => {
    const id = "instructor--nika";
    expect(parseRoute(id)).toMatchObject({ id, view: "chat", board: "list", from: null });
    expect(parseRoute(`commission/${id}`)).toMatchObject({ id, view: "chat", from: "commission" });
    expect(parseRoute(routePath(id, "dispatch", "commission"))).toMatchObject({ id, view: "dispatch", from: "commission" });
    expect(instructorFocus(`commission/${id}`)).toBeNull();
  });
  test("an instructor has tabs of their own; a booking's other views are the chat, and a booking has none of theirs", () => {
    const id = "instructor--nika";
    for (const view of ["chat", "lessons", "commission", "calendar", "dispatch"] as const) {
      expect(parseRoute(routePath(id, view))).toMatchObject({ id, view, from: null });
      expect(parseRoute(routePath(id, view, "settings"))).toMatchObject({ id, view, from: "settings" });
    }
    for (const tab of ["people", "notes", "info", "x"]) expect(parseRoute(`${id}/${tab}`)).toMatchObject({ id, view: "chat" });
    for (const tab of ["commission", "calendar"]) expect(parseRoute(`x-2027-01/${tab}`)).toMatchObject({ id: "x-2027-01", view: "chat" });
  });
  test("a booking opened from an instructor's tab carries that tab, so Back returns there", () => {
    const tab = "instructor--nika/lessons";
    expect(parseRoute(routePath("x-2027-01", "lessons", tab))).toMatchObject({ id: "x-2027-01", view: "lessons", from: tab });
    expect(parseRoute(routePath("x-2027-01", "chat", `commission/${tab}`))).toMatchObject({ id: "x-2027-01", view: "chat", from: `commission/${tab}` });
    expect(parseRoute(`commission/${tab}`)).toMatchObject({ id: "instructor--nika", view: "lessons", from: "commission" });
    expect(parseRoute(`${tab}/nobody`)).toMatchObject({ id: "instructor--nika", view: "lessons" });
  });
});

test("a chat opened from a lesson's card, and a booking opened from a chat, know the way back", () => {
  expect(parseRoute("tom-2027-01/lessons/instructor--nino")).toMatchObject({ id: "instructor--nino", view: "chat", from: "tom-2027-01/lessons" });
  expect(parseRoute("tom-2027-01/lessons/instructor--nino/lessons")).toMatchObject({ id: "instructor--nino", view: "lessons", from: "tom-2027-01/lessons" });
  expect(parseRoute("instructor--nino/tom-2027-01/lessons")).toMatchObject({ id: "tom-2027-01", view: "lessons", from: "instructor--nino" });
  expect(parseRoute("tom-2027-01/lessons")).toMatchObject({ id: "tom-2027-01", view: "lessons", from: null });
});

test("a booking opened from a chat that was opened from another booking keeps its own tabs", () => {
  const from = "anna-2027-01/lessons/instructor--nino/lessons";
  expect(parseRoute(`${from}/tom-2027-01/people`)).toMatchObject({ id: "tom-2027-01", view: "people", from });
  expect(parseRoute(routePath("tom-2027-01", "people", from))).toMatchObject({ id: "tom-2027-01", view: "people", from });
  expect(parseRoute(`calendar/anna-2027-01/lessons/instructor--nino/tom-2027-01/notes`)).toMatchObject({ id: "tom-2027-01", view: "notes", from: "calendar/anna-2027-01/lessons/instructor--nino" });
});
