import { expect, test } from "vitest";
import type { ChatMessage } from "../src/chat";
import { EMAIL_SHAPE, emailsInChat, inviteDraft } from "../src/email-find";

const msg = (text: string | null, fromMe = false): ChatMessage => ({ id: 1, fromMe, at: "2026-12-20T10:00:00.000Z", kind: "text", text });
const from = (...texts: string[]) => emailsInChat(texts.map((t) => msg(t)));

test("only the client's own messages, lower-cased, the sentence's full stop dropped", () => {
  expect(emailsInChat([msg("my email is Anna@iCloud.com."), msg("mine is alex@x.com", true)])).toEqual({ found: ["anna@icloud.com"], unreadable: false });
  expect(emailsInChat([msg(null), msg("Ok see you")])).toEqual({ found: [], unreadable: false });
});

test("never a part of an address", () => {
  expect(from("tom&jerry@ex.com")).toEqual({ found: [], unreadable: true });
});

test("something meant as an address that can't be read says so", () => {
  expect(from("write to anna@ home")).toEqual({ found: [], unreadable: true });
  expect(from("see you @ 10, ping @ana.b or ana@home")).toEqual({ found: [], unreadable: false });
});

test("two different addresses both, in order; the same one twice once", () => {
  expect(from("b@ex.com", "or a@ex.com")).toEqual({ found: ["b@ex.com", "a@ex.com"], unreadable: false });
  expect(from("a@ex.com", "again: A@ex.com!")).toEqual({ found: ["a@ex.com"], unreadable: false });
});

test("the shape of an address", () => {
  expect(EMAIL_SHAPE.test("anna@icloud.com")).toBe(true);
  for (const bad of ["anna@home", "anna @icloud.com", "a@x.com,b@y.com", "anna", ""]) expect(EMAIL_SHAPE.test(bad)).toBe(false);
});

test("the draft, for one lesson and for more", () => {
  expect(inviteDraft("Anna", "anna@icloud.com", ["Fri 22 Jan, 10:00 to 12:00"])).toBe(
    "Hi Anna! I just sent a calendar invite to anna@icloud.com. Tap Yes in it to confirm your lesson on Fri 22 Jan, 10:00 to 12:00. Until you do, I can't promise the time.",
  );
  expect(inviteDraft("Anna", "anna@icloud.com", ["Fri 22 Jan, 10:00 to 12:00", "Sat 23 Jan, 12:00 to 14:00"])).toBe(
    "Hi Anna! I just sent a calendar invite to anna@icloud.com. Tap Yes in it to confirm your lessons on Fri 22 Jan, 10:00 to 12:00 and Sat 23 Jan, 12:00 to 14:00. Until you do, I can't promise the times.",
  );
});
