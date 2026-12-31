import { describe, expect, test } from "vitest";
import { cleanWaName, looksEncoded, numberOnly, pickName, pushNameOk } from "../src/people-names";

describe("WhatsApp name rules", () => {
  test("a saved chat name wins", () => expect(pickName({ saved: " Ana  Ski ", book: "Ana B", pushes: ["Annie"] })).toEqual({ name: "Ana Ski", nameKind: "saved" }));
  test("a saved name that is only a number falls to the address book", () => expect(pickName({ saved: "+999 123 45", book: "Ana B", pushes: [] })).toEqual({ name: "Ana B", nameKind: "saved" }));
  test("an address book name that is only a number falls to the push names", () =>
    expect(pickName({ saved: null, book: "+999 800 002", pushes: ["Annie"] })).toEqual({ name: "Annie", nameKind: "push" }));
  test("then the first usable push name, without a tilde", () => expect(pickName({ saved: null, book: null, pushes: ["IAA=", "Annie"] })).toEqual({ name: "Annie", nameKind: "push" }));
  test("encoded junk, a replacement mark and a control-only name are refused", () => {
    for (const bad of ["IAA=", "QWxhZGRpbjpvcGVuU2VzYW1lMTIzNA", "A\ufffdB", " \u0000", "   "]) expect(pushNameOk(bad)).toBe(false);
  });
  test("short real names that are valid base64 pass", () => { for (const ok of ["Nika", "Anna", "😀"]) expect(pushNameOk(ok)).toBe(true); });
  test("nothing usable is a number row", () => expect(pickName({ saved: "", book: null, pushes: [null, 7] })).toEqual({ name: null, nameKind: "number" }));
  test("clean removes format characters, turns controls into spaces, cuts to the cap", () => {
    expect(cleanWaName("A\u200eB\nC")).toBe("AB C");
    expect(cleanWaName("x".repeat(200))).toHaveLength(120);
    expect(pickName({ saved: null, book: null, pushes: ["y".repeat(90)] }).name).toHaveLength(60);
  });
  test("clean turns line and paragraph separators into spaces, and gives null for nothing", () => {
    expect(cleanWaName("A\u2028B\u2029C")).toBe("A B C");
    for (const none of ["", " \n\u200e", null, 7, new Uint8Array([32, 0])]) expect(cleanWaName(none)).toBeNull();
  });
  test("the cap never cuts an emoji in half", () => expect(cleanWaName("ab😀cd", 3)).toBe("ab😀"));
  test("encoded means padded base64 or a long mixed token", () => {
    expect(looksEncoded(" IAA= ")).toBe(true);
    for (const name of ["Ana=", "Ana Ski=", "Nika", "abcdefghijklmnopqrstuvwxyz"]) expect(looksEncoded(name)).toBe(name === "Ana=");
  });
  test("a name with no letter, number or symbol is refused", () => expect(pushNameOk("...")).toBe(false));
  test("number only means digits and phone punctuation, or nothing", () => {
    for (const yes of [null, "", "+999 (12) 3-4.5"]) expect(numberOnly(yes)).toBe(true);
    expect(numberOnly("Ana 2")).toBe(false);
  });
});
