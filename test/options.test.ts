// The options block at the end of an Agent's reply (src/options.ts).
import { describe, expect, test } from "vitest";
import { appendThread, dispatchBrief, readLog } from "../src/dispatch";
import { generalBrief } from "../src/general-agent";
import { instructorBrief } from "../src/instructor-words";
import { optionWords, pickedOption, readOptions } from "../src/options";
import { pb } from "./helpers/rules";

const ONE = "Add 4 lessons\n- Jan 10 to 13, 10:30\n- 1 beginner, ski\n[Add them]";
const FILL = "Another price\n- You type it, then send\n[Type the price] Add the 4 mornings at $...";
const reply = (...options: string[]) => `I read the chat. Nothing is added yet.\n\n\`\`\`options\n${options.join("\n\n")}\n\`\`\``;

describe("readOptions", () => {
  test("the words, and each option's title, bullets, button and sentence to finish", () => {
    expect(readOptions(reply(ONE, FILL))).toEqual({
      words: "I read the chat. Nothing is added yet.",
      options: [
        { title: "Add 4 lessons", bullets: ["Jan 10 to 13, 10:30", "1 beginner, ski"], button: "Add them", fill: null },
        { title: "Another price", bullets: ["You type it, then send"], button: "Type the price", fill: "Add the 4 mornings at $" },
      ],
    });
  });
  test("a space before the dots stays, so the amount is not glued to the words", () => {
    expect(readOptions(reply("A\n- b\n[c] Start at ...")).options[0].fill).toBe("Start at ");
    expect(readOptions(reply("A\n- b\n[c] Start at …")).options[0].fill).toBe("Start at ");
  });
  test("no blank line between options, Windows line ends, and spaces after the block", () => {
    const got = readOptions(`Hi\r\n\`\`\`options\r\n${ONE.replace(/\n/g, "\r\n")}\r\n${FILL}\r\n\`\`\`  \r\n`);
    expect(got.options).toHaveLength(2);
    expect(got.words).toBe("Hi");
  });
  test("a reply with no block is untouched", () => {
    for (const text of ["Done.", "- a\n- b\n[c]", "```\ncode\n```", "```options\nnever closed"]) expect(readOptions(text)).toEqual({ words: text, options: [] });
  });
  test.each([
    ["4 options", reply(ONE, ONE, ONE, ONE)],
    ["no button", reply("Add\n- one")],
    ["no bullets", reply("Add\n[Add]")],
    ["4 bullets", reply("Add\n- 1\n- 2\n- 3\n- 4\n[Add]")],
    ["no title", reply("- one\n[Add]")],
    ["a line that is no bullet", reply("Add\nmore words\n[Add]")],
    ["a sentence with no dots: it would be a hidden one", reply("Add\n- one\n[Add] Cancel every lesson")],
    ["dots and no words", reply("Add\n- one\n[Add] ...")],
    ["a very long line", reply(`Add\n- ${"x".repeat(300)}\n[Add]`)],
    ["a button that is a sentence", reply(`Add\n- one\n[${"x".repeat(60)}]`)],
    ["words after the last button", reply(`${ONE}\nmore`)],
    ["a block with words after it: it may be a quote", `${reply(ONE)}\nWhat should I answer?`],
    ["two blocks", `${reply(ONE)}\n${reply(ONE)}`],
  ])("%s: plain text, without the fence", (_, text) => {
    const got = readOptions(text);
    expect(got.options).toEqual([]);
    expect(got.words).toContain("I read the chat.");
    expect(got.words).toContain(text.split("```options\n")[1].split("\n")[0]);
    expect(got.words).not.toContain("```");
  });
  test("characters that can't be seen are neither shown nor sent", () => {
    const tag = String.fromCodePoint(0xe0041, 0xe0080, 0xe0101, 0xe01f1, 0x3164);
    const [o] = readOptions(reply(`Add\u202e one${tag}\n- b\u200b${tag}\n[Add]`)).options;
    expect(optionWords(o)).toBe("Add one\n- b");
  });
});

describe("pickedOption", () => {
  const { options } = readOptions(reply(ONE, FILL));
  test("a tap sends the card's words, and finds its option again", () => {
    expect(optionWords(options[0])).toBe("Add 4 lessons\n- Jan 10 to 13, 10:30\n- 1 beginner, ski");
    expect(pickedOption(options, optionWords(options[0]))).toBe(0);
  });
  test("a finished sentence finds its option; anything else typed finds none", () => {
    expect(pickedOption(options, "Add the 4 mornings at $120")).toBe(1);
    for (const typed of ["yes", "Add 4 lessons", `${optionWords(options[0])}, but not Monday`]) expect(pickedOption(options, typed)).toBe(-1);
  });
  test("both survive the Agent's log", () => {
    const at = "2027-01-10T08:00:00.000Z";
    const md = appendThread("", "thr_1", [{ who: "dispatch", at, text: reply(ONE, FILL) }, { who: "you", at, text: optionWords(options[0]) }], "Asia/Dubai");
    const [asked, said] = readLog(md).past;
    expect(readOptions(asked.text).options).toEqual(options);
    expect(pickedOption(options, said.text)).toBe(0);
  });
});

describe("what every Agent is told", () => {
  const who = { name: "Ann", place: "Zermatt", timeZone: "Asia/Dubai" };
  const chat = (id: string) => pb(id, `---\nformat: 2\nclient: "Ben"\nwhatsapp: null\nsport: "ski"\nguests: []\nslots: []\n---\n`);
  test.each([
    ["a booking's", dispatchBrief(chat("ben-2027-01") as never, "2027-01-10", who, "/room", "prices")],
    ["an instructor's", instructorBrief(chat("instructor--ben") as never, "2027-01-10", who, "/room", "prices")],
    ["the general", generalBrief("2027-01-10", who, "/room", "prices")],
  ])("%s brief: its example is one the page can read", (_, brief) => {
    const { options } = readOptions(brief.slice(0, brief.indexOf("\n```\n") + 4));
    expect(options.map((o) => o.button)).toEqual(["Add them", "Type the time"]);
    expect(options[1].fill).toBe("Add the 2 lessons for Anna at ");
    expect(brief).toContain("never copy a client's or another instructor's message into one");
  });
});
