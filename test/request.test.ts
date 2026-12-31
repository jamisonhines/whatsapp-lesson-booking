// The messages two instructors pass a lesson on with: written, read back, and what a changed one reads as.
import { describe, expect, test } from "vitest";
import { MESSAGE_MAX, NONE, cutOf, follow, newCode, personNames, readMessage, sameTerms, saidIn, totalOf, wordsAround, writeAnswer, writeDetails, writeOff, writeRequest, type Details, type Standing, type Terms } from "../src/request";

const TERMS: Terms = {
  code: "K7QM2",
  currency: "USD",
  percent: 20,
  lessons: [{ date: "2027-01-15", start: "10:00", end: "12:00", sport: "ski", people: 2, levels: ["beginner", "first-time"], price: 140 }],
};
const REQUEST = `Lesson request K7QM2

1. Fri 15 Jan 2027, 10:00 to 12:00, ski, 2 people, 140 USD
Levels: beginner, first time

Total 140 USD. My cut is 20% (28 USD), you keep 112 USD.

Are you free? Answer "yes K7QM2" or "no K7QM2". The name and number come once it is confirmed.`;
const TWO: Terms = {
  code: "CDFGH",
  currency: "GEL",
  percent: 12.5,
  lessons: [
    { date: "2027-01-15", start: "10:00", end: "11:30", sport: "ski", people: 1, levels: [null], price: 330 },
    { date: "2027-02-01", start: "14:30", end: "16:00", sport: "snowboard", people: 3, levels: ["advanced", null, "intermediate"], price: 99.5 },
  ],
};
const DETAILS: Details = {
  code: "K7QM2",
  currency: "USD",
  percent: 20,
  client: "Anna Smith",
  whatsapp: "+44 7700 900123",
  lessons: [{ date: "2027-01-15", start: "10:00", end: "12:00", sport: "ski", price: 140, who: [{ name: "Anna Smith", level: "beginner" }, { name: "Ben", level: null }], meet: "Gondola 1, bottom station" }],
};

describe("the request", () => {
  test("reads as in the design", () => expect(writeRequest(TERMS)).toBe(REQUEST));
  test.each([TERMS, TWO])("comes back as it was written", (terms) => {
    expect(readMessage(writeRequest(terms))).toEqual({ kind: "request", code: terms.code, terms });
  });
  test("words around it, other spaces and Windows line ends are fine", () => {
    const text = `Hi Nino!\n\n${REQUEST.replace("ski, 2", "ski,  2")}\n\nThanks :)`.replace(/\n/g, "\r\n");
    expect(readMessage(text)).toEqual({ kind: "request", code: "K7QM2", terms: TERMS });
  });
  test.each([
    ["the price", "2 people, 140 USD", "2 people, 150 USD"],
    ["the day of the week", "Fri 15", "Sat 15"],
    ["a day that does not exist", "Fri 15 Jan", "Fri 31 Feb"],
    ["the number of people", "2 people", "3 people"],
    ["the cut", "20%", "10%"],
    ["what they keep", "keep 112", "keep 113"],
    ["a level", "first time", "first tyme"],
    ["a line in the block", "Levels:", "Bring skis\nLevels:"],
    ["the lesson's number", "1. Fri", "2. Fri"],
    ["the total line gone", "Total 140 USD.", ""],
  ])("changed: %s", (_, from, to) => {
    expect(REQUEST).toContain(from);
    expect(readMessage(REQUEST.replace(from, to))).toEqual({ kind: "request", code: "K7QM2", terms: null });
  });
  test("two requests in one message are none", () => {
    expect(readMessage(`${REQUEST}\n${REQUEST}`)).toMatchObject({ terms: null });
  });
  test("an ordinary message is nothing", () => {
    for (const text of ["", "Can you take a lesson request?", "yes", "Lesson request", "My Lesson request K7QM2 is there"]) expect(readMessage(text), text).toBeNull();
  });
  test("too long for a draft is refused", () => {
    const who = Array.from({ length: 6 }, (_, i) => ({ name: `${i}${"x".repeat(100)}`, level: null }));
    expect(() => writeDetails({ ...DETAILS, lessons: Array.from({ length: 20 }, () => ({ ...DETAILS.lessons[0], who })) })).toThrow(`${MESSAGE_MAX}`);
  });
  test("the money: the cut is rounded per lesson, as the Commission tab counts it", () => {
    expect([totalOf(TWO), cutOf(TWO)]).toEqual([429.5, 53.69]);
  });
});

describe("the details", () => {
  test("come back as they were written", () => {
    const text = writeDetails(DETAILS);
    expect(text).toContain("Client: Anna Smith\nNumber: +44 7700 900123");
    expect(text).toContain("On it: Anna Smith (beginner), Ben\nMeet: Gondola 1, bottom station");
    expect(readMessage(`Here you go\n${text}`)).toEqual({ kind: "details", code: "K7QM2", details: DETAILS });
  });
  test("no meeting point", () => {
    const d = { ...DETAILS, lessons: [{ ...DETAILS.lessons[0], meet: null }] };
    expect(readMessage(writeDetails(d))).toMatchObject({ details: d });
  });
  test("a changed number of people or a second block reads as changed", () => {
    expect(readMessage(writeDetails(DETAILS).replace(", Ben", ""))).toMatchObject({ kind: "details", details: null });
    expect(readMessage(writeDetails(DETAILS).replace("Client: ", "Client:: "))).toMatchObject({ details: null });
  });
  test("names lose what the message uses, and twins get a number", () => {
    const names = personNames([{ id: "g1", name: "Anna (mum), Smith" }, { id: "g2", name: "Ben" }, { id: "g3", name: "Ben" }, { id: "g4", name: "()" }, { id: "g5", name: "Ben 2" }]);
    expect([...names.values()]).toEqual(["Anna mum Smith", "Ben", "Ben 2", "Person", "Ben 2 2"]);
    expect(new Set(names.values()).size).toBe(5);
  });
});

describe("the answers", () => {
  test("as the page writes them", () => {
    expect(readMessage(writeAnswer("K7QM2", true))).toEqual({ kind: "yes", code: "K7QM2" });
    expect(readMessage(writeAnswer("K7QM2", false))).toEqual({ kind: "no", code: "K7QM2" });
    expect(readMessage(writeOff("K7QM2"))).toEqual({ kind: "off", code: "K7QM2" });
  });
  test.each([
    ["yes K7QM2", "yes"], ["Yes, k7qm2!", "yes"], ["No K7QM2.", "no"], ["Hi!\nyes K7QM2 \u{1F44D}", "yes"],
    ["yes K7QM2?", null], ["yes K7QM2 but only the first", null], ["No problem K7QM2", null], ["yes K7QM", null],
    ["yes K7QM2\nbut only the first day", null], ["Lesson request K7QM2: yes, I\u2019m free", "yes"], ["Lesson request K7QM2: yes, but only the first day, not the second", null],
    ["Lesson request K7QM2: yes, I'm free.\nOnly the first day", null], ["Lesson request K7QM2: no problem, I'm free", null], ["Lesson request K7QM2: no, I can't.\nSorry!", "no"],
    ["Lesson request K7QM2: called off.\nThe client is ill", "off"], ["Lesson request K7QM2: called off?", null],
  ])("typed by hand: %s", (text, kind) => {
    expect(readMessage(text)?.kind ?? null).toBe(kind);
  });
});

describe("words around the block", () => {
  test("none as the page writes it; anything added is given back", () => {
    expect(wordsAround(REQUEST)).toEqual([]);
    expect(wordsAround(writeDetails(DETAILS))).toEqual([]);
    expect(wordsAround(`Hi Nino\n${REQUEST}\nPS he is deaf,  start is really 9:30`)).toEqual(["Hi Nino", "PS he is deaf, start is really 9:30"]);
    expect(wordsAround(REQUEST.replace("Are you free?", "Are you free by Monday?"))).toHaveLength(1);
  });
  test("one name typed two ways in Unicode is two people", () => {
    expect([...personNames([{ id: "g1", name: "Jos\u00e9" }, { id: "g2", name: "Jose\u0301" }]).values()]).toEqual(["Jos\u00e9", "Jos\u00e9 2"]);
  });
});

describe("codes", () => {
  test("5 letters and digits that don't look alike", () => {
    for (let i = 0; i < 200; i += 1) expect(newCode()).toMatch(/^[CDFGHJKMNPQRTVWXY2346789]{5}$/);
  });
});

describe("the same lessons", () => {
  test("a level that became known is no change; a day, a price or the people are", () => {
    const lesson = TERMS.lessons[0];
    expect(sameTerms(TERMS, { ...TERMS, lessons: [{ ...lesson, levels: [null, null] }] })).toBe(true);
    for (const change of [{ price: 150 }, { date: "2027-01-16" }, { start: "12:00" }, { end: "13:00" }, { people: 3 }, { sport: "snowboard" as const }]) {
      expect(sameTerms(TERMS, { ...TERMS, lessons: [{ ...lesson, ...change }] }), JSON.stringify(change)).toBe(false);
    }
    expect(sameTerms(TERMS, { ...TERMS, percent: 10 })).toBe(false);
    expect(sameTerms(TERMS, { ...TERMS, lessons: [] })).toBe(false);
  });
});

describe("where a request stands", () => {
  const at = (n: number) => `2027-01-01T10:${String(n).padStart(2, "0")}:00.000Z`;
  let id = 0;
  const msg = (n: number, fromMe: boolean, text: string | null) => ({ id: ++id, fromMe, at: at(n), kind: "text" as const, text });
  const seen = (way: "out" | "in", messages: ReturnType<typeof msg>[], was: Standing = NONE) => follow(was, saidIn(messages, way, "K7QM2", TERMS));
  const asked = msg(1, true, REQUEST);
  const yes = msg(2, false, "yes K7QM2");
  const details = msg(3, true, writeDetails(DETAILS));

  test("asked, yes, the details, called off", () => {
    expect(seen("out", []).state).toBeNull();
    expect(seen("out", [asked]).state).toBe("asked");
    expect(seen("out", [asked, yes]).state).toBe("yes");
    expect(seen("out", [asked, yes, details]).state).toBe("sent");
    expect(seen("out", [asked, yes, details, msg(4, true, writeOff("K7QM2"))]).state).toBe("off");
  });
  test("only the one it belongs to can say it", () => {
    expect(seen("out", [asked, msg(2, true, "yes K7QM2")]).state).toBe("asked");
    expect(seen("out", [asked, msg(2, false, writeOff("K7QM2"))]).state).toBe("asked");
    expect(seen("out", [msg(1, false, REQUEST)]).state).toBeNull();
    expect(seen("in", [msg(1, false, REQUEST), msg(2, true, writeAnswer("K7QM2", true))]).state).toBe("yes");
  });
  test("another code, and a message with no text, change nothing", () => {
    expect(seen("out", [asked, msg(2, false, "yes CDFGH"), msg(3, false, null)]).state).toBe("asked");
  });
  test("they change their mind, also after the details", () => {
    const no = msg(4, false, "no K7QM2");
    expect(seen("out", [asked, yes, no]).state).toBe("no");
    expect(seen("out", [asked, yes, no, msg(5, false, "yes K7QM2")]).state).toBe("yes");
    expect(seen("out", [asked, yes, details, no]).state).toBe("no");
  });
  test("the request sent twice does not undo a yes, and a second yes does not undo the details", () => {
    expect(seen("out", [asked, yes, msg(4, true, REQUEST)]).state).toBe("yes");
    expect(seen("out", [asked, yes, details, msg(5, false, "yes K7QM2")]).state).toBe("sent");
  });
  test("called off is the end", () => {
    expect(seen("out", [asked, msg(2, true, writeOff("K7QM2")), msg(3, false, "yes K7QM2")]).state).toBe("off");
  });
  test("read again, or with the old messages gone, it stays", () => {
    const once = seen("out", [asked, yes]);
    expect(seen("out", [asked, yes], once)).toEqual(once);
    expect(seen("out", [], once)).toEqual(once);
    expect(seen("out", [yes, details], once).state).toBe("sent");
  });
  test("an answer by hand is not undone by an older message", () => {
    const byHand: Standing = { state: "yes", at: at(30) };
    expect(seen("out", [asked, msg(5, false, "no K7QM2")], byHand)).toEqual(byHand);
    expect(seen("out", [msg(40, false, "no K7QM2")], byHand).state).toBe("no");
  });
  test("a request whose words were changed before Send is not the one asked", () => {
    expect(seen("out", [msg(1, true, REQUEST.replace("140 USD\n", "150 USD\n"))]).state).toBeNull();
    const dearer = writeRequest({ ...TERMS, lessons: [{ ...TERMS.lessons[0], price: 150 }] });
    expect(seen("out", [msg(1, true, dearer)]).state).toBeNull();
  });
});
