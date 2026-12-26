import { describe, expect, test } from "vitest";
import { createWords, defaultGroupName, joinNames, notSentReason, SEND_REPLY_TEXT_ONLY, timeIn } from "../src/send-words";

describe("notSentReason", () => {
  test.each([
    ["user_active", "someone was using the MacBook Air."],
    ["user_input_during_send", "someone was using the MacBook Air."],
    ["idle_unreadable", "the MacBook Air couldn't tell if it was in use."],
    ["stale", "it waited too long on the MacBook Air."],
    ["no_process", "WhatsApp isn't open on the MacBook Air."],
    ["no_accessibility", "Lessons Sender isn't allowed to control the MacBook Air's screen."],
    ["chat_not_found", "WhatsApp on the MacBook Air couldn't find this chat."],
    ["not_allowed", "the MacBook Air isn't allowed to send to this chat yet."],
    ["version_unproven", "WhatsApp was updated on the MacBook Air and needs a test run first."],
    ["rate_day", "the sender's limit for today or this hour is reached."],
    ["rate_hour", "the sender's limit for today or this hour is reached."],
    ["reply_not_found", "WhatsApp on the MacBook Air couldn't find the message you tagged. Tap x on the tag to send it as a normal message."],
    ["reply_ambiguous", "two messages on the MacBook Air look like the one you tagged. Tap x on the tag to send it as a normal message, or reply on your phone."],
    ["reply_not_on_screen", "the message you tagged is too far back in the chat on the MacBook Air. Tap x on the tag to send it as a normal message, or reply on your phone."],
    ["reply_older_unsupported", "the MacBook Air can only reply to the newest message. Tap x on the tag to send it as a normal message, or reply on your phone."],
    ["reply_failed", "the MacBook Air couldn't start a reply to the message you tagged. Nothing was sent."],
    ["quote_lost", "the MacBook Air couldn't start a reply to the message you tagged. Nothing was sent."],
    ["chat_not_new", "this chat has messages on the MacBook Air now. Reload the page and try again."],
    ["quote_open", "a reply bar is open in WhatsApp on the MacBook Air. Close it there (the x on the quote above the typing box), then tap Send again."],
  ])("%s", (code, words) => {
    expect(notSentReason(code, "MacBook Air")).toBe(words);
  });
  test("any other code: the screen steps stopped, with the code for Claude", () => {
    expect(notSentReason("ax_blind", "MacBook Pro")).toBe("Lessons Sender stopped on the MacBook Pro before pressing Send (ax_blind).");
    expect(notSentReason(null, "MacBook Pro")).toBe("Lessons Sender stopped on the MacBook Pro before pressing Send.");
  });
});

describe("reply refusals", () => {
  test("only a text message can be replied to by Send", () => {
    expect(SEND_REPLY_TEXT_ONLY).toBe("Send can only reply to a text message. Tap x on the tag to send it as a normal message.");
  });
});

describe("timeIn", () => {
  test("hh:mm in the given zone", () => {
    expect(timeIn("2026-12-20T10:02:01.000Z", "Asia/Dubai")).toBe("14:02");
  });
});

describe("createWords (make-groups)", () => {
  test.each([
    ["create_off", "The MacBook Air isn't set up to make groups yet."],
    ["name_already_used", "You already have a WhatsApp group with that name. Pick another name."],
    ["number_not_found", "WhatsApp found no one with one of these numbers. Check the numbers on the booking."],
    ["member_is_own_number", "One of the numbers is your own."],
    ["own_number_unknown", "The MacBook Air doesn't know your own WhatsApp number yet, so nothing was made. Open WhatsApp on it and try again."],
    ["stale", "It waited too long on the MacBook Air, so nothing was made. Try again."],
    ["several_result_rows", "The MacBook Air's WhatsApp didn't look as expected, so nothing was made. Try again, or make it on your phone."],
    [null, "The MacBook Air's WhatsApp didn't look as expected, so nothing was made. Try again, or make it on your phone."],
  ])("%s", (code, words) => {
    expect(createWords(code, "MacBook Air")).toBe(words);
  });
  test("the default name is the lead's first name, then the place's lessons", () => {
    expect(defaultGroupName("Anna Smith", "Zermatt")).toBe("Anna, Zermatt lessons");
    expect(defaultGroupName("SNOWBOX.CO", "Zermatt")).toBe("SNOWBOX.CO, Zermatt lessons");
    expect(defaultGroupName("  ", "Zermatt")).toBe("Zermatt lessons");
  });
  test("names joined for the note", () => {
    expect(joinNames(["Anna"])).toBe("Anna");
    expect(joinNames(["Anna", "Ben"])).toBe("Anna and Ben");
    expect(joinNames(["Anna", "Ben", "Cy"])).toBe("Anna, Ben and Cy");
  });
});
