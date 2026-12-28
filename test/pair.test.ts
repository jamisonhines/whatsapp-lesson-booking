import { describe, expect, test } from "vitest";
import { classifyPair, EDITED_MIN, nextFromMe, similarity, wordDiff } from "../src/auto/pair";
import type { ChatMessage } from "../src/chat";

const words = Array.from({ length: 20 }, (_, i) => `word${i}`).join(" ");
const H = 3_600_000;
const T0 = Date.parse("2027-01-10T08:00:00Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
let n = 0;
const msg = (ms: number, fromMe: boolean, text: string | null): ChatMessage => ({ id: ++n, fromMe, at: at(ms), kind: "text", text });

describe("classifyPair", () => {
  test("same text after trimming is unchanged", () => {
    expect(classifyPair("Hi Anna,  see you\nat 10", "  hi anna, see you at 10 ")).toBe("unchanged");
  });
  test("one word changed in twenty is edited", () => {
    expect(similarity(words, words.replace("word7", "other"))).toBeCloseTo(0.95);
    expect(classifyPair(words, words.replace("word7", "other"))).toBe("edited");
  });
  test("a new text is replaced", () => {
    expect(EDITED_MIN).toBe(0.4);
    expect(classifyPair(words, "Sorry, I am away that week.")).toBe("replaced");
  });
  test("null is not used", () => {
    expect(classifyPair(words, null)).toBe("not-used");
  });
});

describe("nextFromMe", () => {
  test("nextFromMe within 24 h", () => {
    const chat = [msg(-H, true, "before"), msg(H, false, "Any time?"), msg(23 * H, true, "Yes, 10:00."), msg(23 * H + 4 * 60_000, true, "Bring gloves."), msg(23 * H + 20 * 60_000, true, "later")];
    expect(nextFromMe(chat, at(0))).toBe("Yes, 10:00.\nBring gloves.");
  });
  test("25 h later is null", () => {
    expect(nextFromMe([msg(25 * H, true, "Yes")], at(0))).toBeNull();
    expect(nextFromMe([msg(2 * H, true, "Yes")], at(0), 1)).toBeNull();
  });
  test("a client message between stops the join", () => {
    const chat = [msg(H, true, "Yes."), msg(H + 1000, false, "Great"), msg(H + 2000, true, "See you.")];
    expect(nextFromMe(chat, at(0))).toBe("Yes.");
  });
});

test("wordDiff shows -old +new", () => {
  expect(wordDiff("see you at 10 then", "see you at 11 then")).toBe("-10\n+11");
  expect(wordDiff("one two three", "one two three")).toBe("");
  expect(wordDiff(words, "nothing alike at all", 30).length).toBeLessThanOrEqual(30);
});
