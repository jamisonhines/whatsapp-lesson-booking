// What the page says about a lesson request, and what else is on at that time.
import { describe, expect, test } from "vitest";
import { alsoOn, lastAbout, lengthOf, lessonTags, mineText, onStart, toAnswer } from "../src/request-view";
import type { RequestView } from "../src/requests";
import { pb } from "./helpers/rules";

const file = (client: string, slots: unknown[], sample = false) =>
  pb(`${client.toLowerCase()}-2027-01`, `---\nformat: 2\nclient: "${client}"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"${client}","whatsapp":null,"level":null}]\nslots: ${JSON.stringify(slots)}\nsample: ${sample}\ncreated: "2026-12-18T08:00:00Z"\n---\n\n## Notes\n`);
const slot = (start: string | null, over: object = {}) => ({ id: "l1", date: "2027-01-15", start, status: "booked", sport: "ski", guests: ["g1"], ...over });
const L = { date: "2027-01-15", start: "11:00", end: "13:00" };
const has = (rows: ReturnType<typeof pb>[], daysOff: { date: string; from: string | null; to: string | null; what: string }[] = []) => ({ rows, daysOff, calendarBusy: [], minutes: 120 });

describe("alsoOn", () => {
  test("a lesson that overlaps is said, one that only touches or is on another day is not", () => {
    expect(alsoOn(L, has([file("Pavel", [slot("10:00")])]), null)).toEqual(["Pavel, 10:00 to 12:00 (booked)"]);
    expect(alsoOn(L, has([file("Pavel", [slot("13:00")]), file("Tom", [slot("09:00")]), file("Eva", [slot("11:00", { date: "2027-01-16" })])]), null)).toEqual([]);
  });
  test("cancelled, handed out, a sample, no time and the request's own booking don't count", () => {
    const out = { way: "out", instructor: "nino", percent: 20 };
    const rows = [file("A", [slot("11:00", { status: "cancelled" })]), file("B", [slot("11:00", { handoff: out })]), file("C", [slot("11:00")], true), file("D", [slot(null, { status: "requested" })]), file("E", [slot("11:00")])];
    expect(alsoOn(L, has(rows), "e-2027-01")).toEqual([]);
  });
  test("days off: a whole day, or hours that overlap", () => {
    const off = (from: string | null, to: string | null, what: string) => ({ date: L.date, from, to, what });
    expect(alsoOn(L, has([], [off(null, null, "Family"), off("12:30", "14:00", "Dentist"), off("13:00", "14:00", "Lunch")]), null)).toEqual(["Family", "Dentist, 12:30 to 14:00"]);
  });
  test("a lesson past midnight ends with the day", () => {
    expect(lengthOf({ start: "23:00", end: "01:00" })).toBe(120);
    expect(alsoOn({ ...L, start: "23:00", end: "01:00" }, has([file("Late", [slot("23:00")])]), null)).toHaveLength(1);
  });
});

test("the buttons go on the newest message: any for mine, only theirs for the other way", () => {
  const m = (id: number, fromMe: boolean, text: string) => ({ id, fromMe, at: `2027-01-01T10:0${id}:00Z`, kind: "text" as const, text });
  const messages = [m(1, false, "Lesson request CDFGH: called off."), m(2, true, "yes CDFGH"), m(3, true, "Lesson request MNPQR: called off."), m(4, false, "yes MNPQR"), m(5, false, "Hello")];
  expect([...lastAbout(messages, (c) => c === "MNPQR")]).toEqual([["CDFGH", 1], ["MNPQR", 4]]);
});

test("one line for my own", () => {
  const at = (state: never, wrote: never = null as never, handed = false) => mineText({ state, wrote, handed }, "Nino");
  expect(at("asked" as never)).toBe("Asked Nino. No answer yet.");
  expect(at("yes" as never)).toBe("Nino is free.");
  expect(at("no" as never, null as never, true)).toBe("Nino can't after all.");
  expect(at(null as never, "request" as never)).toBe("The request to Nino isn't sent yet.");
});

const BOOK = { default_percent: 20, instructors: ["nino", "luka"].map((id) => ({ id, name: id === "nino" ? "Nino" : "Luka", percent: null, sample: false, whatsapp: null, google: null, their_calendar: null })) };
const T = (date: string, start = "11:00", end = "13:00") => ({ date, start, end, sport: "ski" as const, people: 2, levels: [null, null], price: 140 });
const req = (over: Partial<RequestView> = {}): RequestView => ({
  key: "in--nino--K7QM2", way: "in", instructor: "nino", code: "K7QM2", booking: null, lessons: [], terms: { code: "K7QM2", currency: "USD", percent: 20, lessons: [T("2027-01-22"), T("2027-01-15")] },
  state: "asked", at: "", wrote: null, handed: false, priced: [], added: false, createdAt: "", ...over,
});

describe("toAnswer", () => {
  test("one per lesson, in order, each knowing the others of its request", () => {
    const out = toAnswer([req()], BOOK, "2027-01-10");
    expect(out.map((a) => [a.date, a.others])).toEqual([["2027-01-15", [{ date: "2027-01-22", start: "11:00" }]], ["2027-01-22", [{ date: "2027-01-15", start: "11:00" }]]]);
    expect(out[0]).toMatchObject({ key: "in--nino--K7QM2 1", late: false, instructor: "nino", name: "Nino", code: "K7QM2", start: "11:00", end: "13:00", sport: "ski", people: 2, price: 140, currency: "USD", percent: 20 });
  });
  test("a day that is over is left out, today is not", () => {
    expect(toAnswer([req()], BOOK, "2027-01-22").map((a) => [a.date, a.late])).toEqual([["2027-01-22", true]]);
    expect(toAnswer([req()], BOOK, "2027-01-23")).toEqual([]);
  });
  test("answered, called off, kept as a booking, or mine: not there", () => {
    for (const over of [{ state: "yes" }, { state: "no" }, { state: "off" }, { state: "sent" }, { booking: "x-2027-01" }, { wrote: "no" }, { way: "out" }] as Partial<RequestView>[]) {
      expect(toAnswer([req(over)], BOOK, "2027-01-10"), JSON.stringify(over)).toEqual([]);
    }
  });
});

test("onStart: any shared minute counts, touching does not", () => {
  expect(onStart(L, "12:00", 120)).toBe(true);
  expect(onStart(L, "13:00", 120)).toBe(false);
  expect(onStart(L, "09:00", 120)).toBe(false);
  expect(onStart({ start: "23:00", end: "01:00" }, "22:00", 120)).toBe(true);
});

test("lessonTags: to, from, and asked while my request is open", () => {
  const h = (way: string) => ({ way, instructor: "luka", percent: 20 });
  const rows = [file("Olga", [slot("09:00", { handoff: h("out") }), slot("11:00", { id: "l2" }), slot("14:00", { id: "l3" })]), file("Hugo", [slot("09:00", { handoff: h("in") })])];
  const mine = (over: Partial<RequestView> = {}) => req({ way: "out", booking: "olga-2027-01", lessons: ["l1", "l2"], ...over });
  const tags = (...r: RequestView[]) => Object.fromEntries(lessonTags(rows, r, BOOK));
  const base = { "olga-2027-01/l1": ["to Luka"], "hugo-2027-01/l1": ["from Luka"] };
  expect(tags(mine())).toEqual({ ...base, "olga-2027-01/l2": ["asked Nino"] });
  expect(tags(mine({ state: "yes" }), mine({ instructor: "luka" }))).toEqual({ ...base, "olga-2027-01/l2": ["asked Nino", "asked Luka"] });
  for (const over of [{ state: null, wrote: "request" }, { state: "no" }, { state: "off" }, { wrote: "off" }, { handed: true }, { way: "in" }] as Partial<RequestView>[]) expect(tags(mine(over)), JSON.stringify(over)).toEqual(base);
});
