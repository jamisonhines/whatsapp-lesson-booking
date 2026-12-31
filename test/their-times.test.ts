import { describe, expect, test } from "vitest";
import type { Span } from "../src/share-types";
import { lookAt, openStarts, type TheirTimes } from "../src/their-times";
import { dayLooks, pickCalendar, type MadeByLessons } from "../src/their-times";
import { TEST_RULES } from "./helpers/rules";

const ZONE = "Asia/Dubai"; // UTC+4: 10:00 is 06:00Z
const DAY = "2027-01-11"; // a Monday
const EARLY = "2027-01-01T00:00:00Z";
const span = (from: string, to: string, date = DAY): Span => ({ startUtc: `${date}T${from}:00Z`, endUtc: `${date}T${to}:00Z` });
const open = (busy: Span[], now = EARLY, to = DAY) => openStarts(busy, TEST_RULES, ZONE, DAY, to, now).map((o) => `${o.date} ${o.start}`);

describe("openStarts", () => {
  test("nothing busy: every start of every day, both ends in", () => {
    expect(open([], EARLY, "2027-01-12")).toEqual(["2027-01-11 10:00", "2027-01-11 12:00", "2027-01-11 15:00", "2027-01-12 10:00", "2027-01-12 12:00", "2027-01-12 15:00"]);
  });
  test("a busy time that overlaps part of a lesson takes it", () => {
    expect(open([span("07:45", "08:15")])).toEqual([`${DAY} 15:00`]);
  });
  test("a busy time that only touches a lesson leaves it open", () => {
    expect(open([span("04:00", "06:00"), span("10:00", "11:00")])).toEqual([`${DAY} 10:00`, `${DAY} 12:00`, `${DAY} 15:00`]);
  });
  test("busy all day takes that day and not the next", () => {
    expect(open([{ startUtc: "2027-01-10T20:00:00Z", endUtc: "2027-01-11T20:00:00Z" }], EARLY, "2027-01-12")).toEqual(["2027-01-12 10:00", "2027-01-12 12:00", "2027-01-12 15:00"]);
  });
  test("a start that has begun is left out, at its very minute too", () => {
    expect(open([], "2027-01-11T05:59:00Z")).toHaveLength(3);
    expect(open([], "2027-01-11T06:00:00Z")).toEqual([`${DAY} 12:00`, `${DAY} 15:00`]);
  });
  test("a busy time that can't be read opens nothing", () => {
    expect(open([{ startUtc: "?", endUtc: "?" }])).toEqual([]);
  });
  test("the clock change: 10:00 in Zurich is 08:00Z from 28 March", () => {
    const busy = [span("08:00", "09:00", "2027-03-27"), span("08:00", "09:00", "2027-03-28")];
    const starts = openStarts(busy, TEST_RULES, "Europe/Zurich", "2027-03-27", "2027-03-28", EARLY).filter((o) => o.start === "10:00");
    expect(starts).toEqual([{ date: "2027-03-27", start: "10:00" }]);
  });
});

const times = (more: Partial<TheirTimes> = {}): TheirTimes => ({
  state: "ok",
  open: [{ date: DAY, start: "10:00" }, { date: DAY, start: "15:00" }, { date: "2027-01-12", start: "12:00" }],
  from: "2027-01-10",
  to: "2027-03-11",
  ...more,
});

describe("lookAt", () => {
  test("open and taken", () => {
    expect(lookAt(times(), DAY, "10:00")).toBe("open");
    expect(lookAt(times(), DAY, "12:00")).toBe("taken");
    expect(lookAt(times(), "2027-03-11", "10:00")).toBe("taken");
  });
  test("nothing known: no answer", () => {
    expect(lookAt(undefined, DAY, "10:00")).toBeNull();
    expect(lookAt(times({ state: "not-shared" }), DAY, "10:00")).toBeNull();
    expect(lookAt(times({ state: "unchecked" }), DAY, "10:00")).toBeNull();
    expect(lookAt(times(), null, "10:00")).toBeNull();
    expect(lookAt(times(), DAY, null)).toBeNull();
  });
  test("outside the days read: no answer", () => {
    expect(lookAt(times(), "2027-01-09", "10:00")).toBeNull();
    expect(lookAt(times(), "2027-03-12", "10:00")).toBeNull();
  });
  test("a time that isn't one of the starts: no answer", () => {
    expect(lookAt(times(), DAY, "09:30")).toBeNull();
    expect(lookAt(times(), DAY, "09:30", TEST_RULES.starts)).toBeNull();
  });
  test("given the starts, someone with nothing open is taken", () => {
    expect(lookAt(times({ open: [] }), DAY, "10:00", TEST_RULES.starts)).toBe("taken");
    expect(lookAt(times({ open: [] }), DAY, "10:00")).toBeNull();
  });
});

describe("which calendar their times come from", () => {
  const card = (over: Partial<Parameters<typeof pickCalendar>[0]> = {}) => ({ id: "nino", name: "Nino", google: "nino@example.com" as string | null, their_calendar: null as string | null, ...over });
  const made = (over: Partial<MadeByLessons> = {}): MadeByLessons => ({ id: "n@group", name: "Nino: open or taken", owner: "nino@example.com", ...over });
  const pick = (c: ReturnType<typeof card>, m: MadeByLessons[] | null, more: ReturnType<typeof card>[] = []) => pickCalendar(c, [c, ...more], m);
  const it = { id: "n@group", name: "Nino: open or taken" };

  test("his own pick wins, also when the list can't be read", () => {
    for (const m of [[made()], null]) expect(pick(card({ their_calendar: "club@group" }), m)).toEqual({ calendar: "club@group", found: null, offer: null, several: false, unsure: false });
  });
  test("the one their Lessons made, by its owner, whatever it is called", () => {
    expect(pick(card(), [made({ name: "Someone: open or taken" })])).toMatchObject({ calendar: "n@group", found: { id: "n@group" }, offer: null });
  });
  test("none: their address; no address: nothing", () => {
    expect(pick(card(), [])).toEqual({ calendar: "nino@example.com", found: null, offer: null, several: false, unsure: false });
    expect(pick(card({ google: null }), [])).toEqual({ calendar: null, found: null, offer: null, several: false, unsure: false });
  });
  test("the list can't be read: nothing is read on a guess", () => {
    expect(pick(card(), null)).toEqual({ calendar: null, found: null, offer: null, several: false, unsure: true });
  });
  test("no owner said, or another address of theirs: offered by its name, and nothing read until he says so", () => {
    const offered = { calendar: null, found: null, offer: it, several: false, unsure: false };
    expect(pick(card(), [made({ owner: null })])).toEqual(offered);
    expect(pick(card(), [made({ owner: "nino.b@example.com" })])).toEqual(offered);
    expect(pick(card({ name: "Nino Beridze", google: null }), [made({ owner: null })])).toEqual(offered);
    expect(pick(card(), [made({ name: "nino  Beridze: open or taken", owner: null })]).offer?.id).toBe("n@group");
  });
  test("another name, or two whole names that differ, is not theirs", () => {
    for (const name of ["Ben: open or taken", "Ninoslav: open or taken", "Open or taken"]) expect(pick(card(), [made({ name, owner: null })]).calendar).toBe("nino@example.com");
    expect(pick(card({ name: "Nino Beridze" }), [made({ name: "Nino Kapanadze: open or taken", owner: null })]).offer).toBeNull();
  });
  test("one that another card owns or uses is not offered", () => {
    expect(pick(card(), [made({ owner: "ben@example.com" })], [card({ id: "ben", name: "Nino B", google: "ben@example.com" })]).offer).toBeNull();
    expect(pick(card(), [made({ owner: null })], [card({ id: "ben", name: "Nino B", google: null, their_calendar: "n@group" })]).offer).toBeNull();
  });
  test("two that may be theirs: neither", () => {
    for (const owner of [null, "nino@example.com"]) expect(pick(card(), [made({ owner }), made({ id: "m@group", owner })])).toEqual({ calendar: null, found: null, offer: null, several: true, unsure: false });
  });
  test("a Gmail address is the same with its dots, a tag or capitals", () => {
    for (const owner of ["ninob@gmail.com", "Nino.B+ski@googlemail.com"]) expect(pick(card({ google: "nino.b@gmail.com" }), [made({ name: "Ninutsa: open or taken", owner })])).toMatchObject({ calendar: "n@group" });
  });
  test("one found before stays theirs while the address does", () => {
    const before = { google: "nino@example.com", ...it };
    for (const m of [[], null]) expect(pickCalendar(card(), [card()], m, before)).toMatchObject({ calendar: "n@group", found: it });
    expect(pickCalendar(card({ google: "new@example.com" }), [card()], [], before).calendar).toBe("new@example.com");
    expect(pickCalendar(card(), [card()], [made({ id: "new@group" })], before).calendar).toBe("new@group");
  });
});

test("dayLooks: every start on a day that was read, none on another", () => {
  const t = { state: "ok" as const, open: [{ date: "2027-01-11", start: "12:00" }], from: "2027-01-10", to: "2027-01-12" };
  const starts = ["10:00", "12:00"];
  expect(dayLooks(t, "2027-01-11", starts)).toEqual([{ start: "10:00", look: "taken" }, { start: "12:00", look: "open" }]);
  expect(dayLooks(t, "2027-01-12", starts).map((l) => l.look)).toEqual(["taken", "taken"]);
  for (const day of ["2027-01-09", "2027-01-13"]) expect(dayLooks(t, day, starts)).toEqual([]);
  expect(dayLooks({ ...t, state: "unchecked", open: [] }, "2027-01-11", starts)).toEqual([]);
});
