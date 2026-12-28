// buildPrompt's whole output, pinned: the auto drafter shares pieces of it, and the AI draft
// button's prompt must stay byte for byte what it was.
import { describe, expect, test } from "vitest";
import { buildPrompt } from "../src/draft";
import type { ChatTab } from "../src/chats";
import type { ChatMessage } from "../src/chat";
import { pb, TEST_RULES } from "./helpers/rules";

const WHO = { name: "Ann", place: "Zermatt", timeZone: "Asia/Dubai" };
const FILE = `---\nformat: 2\nclient: "Anna Smith"\nwhatsapp: "+999 555 000 101"\nsport: "ski"\nguests: [{"id":"g1","name":"Anna Smith","whatsapp":"+999 555 000 101","level":"beginner"},{"id":"g2","name":"Ben Jones","whatsapp":"+999 555 000 102","level":null}]\ngroups: [{"id":"c1","jid":"1203@g.us","name":"Snowpeak Jan"}]\nslots: [{"id":"l1","date":"2027-01-05","start":"10:00","status":"booked","sport":"ski","guests":["g1","g2"]},{"id":"l2","date":null,"start":null,"status":"requested","sport":"ski","guests":["g1"]},{"id":"l3","date":"2027-01-06","start":"12:00","status":"offered","sport":"snowboard","guests":["g2"],"meeting_point":"the lift"}]\n---\n\n## Notes\n\n- 2026-12-18: first time in the Alps\n`;
const booking = pb("anna-2027-01", FILE);
const LEAD: ChatTab = { key: "g1", kind: "person", name: "Anna Smith", phone: "999555000101", jid: null };
const GROUP: ChatTab = { key: "c1", kind: "group", name: "Snowpeak Jan", phone: null, jid: "1203@g.us" };
const msg = (id: number, fromMe: boolean, text: string, author?: string): ChatMessage => ({ id, fromMe, at: `2026-12-18T0${id}:00:00.000Z`, kind: "text", text, ...(author === undefined ? {} : { author }) });
const chats = [
  { tab: GROUP, messages: [msg(3, false, "Can we do Sunday?", "Ben Jones")], members: ["Anna Smith", "Ben Jones"] },
  { tab: LEAD, messages: [msg(1, false, "Hi, how much for two?\nWe are beginners"), msg(2, true, "Hi Anna!")] },
];

describe("buildPrompt, byte for byte", () => {
  test("private target, no reply_to, with the instructor's notes", () => {
    expect(buildPrompt({ booking, today: "2026-12-18", who: WHO, rules: TEST_RULES, chats, target: LEAD, instructorNotes: "The price includes the lift pass.\n" })).toMatchSnapshot();
  });
  test("group target with reply_to, no notes", () => {
    const replyTo = { from_me: false, at: "2026-12-18T03:00:00.000Z", kind: "text" as const, text: "Can we do Sunday?" };
    expect(buildPrompt({ booking, today: "2026-12-18", who: WHO, rules: TEST_RULES, chats, target: GROUP, replyTo })).toMatchSnapshot();
  });
  test("WhatsApp off, no name or place in settings.md", () => {
    expect(buildPrompt({ booking, today: "2026-12-18", who: { name: null, place: null, timeZone: "Asia/Dubai" }, rules: TEST_RULES, chats: [], target: LEAD, chatOff: true })).toMatchSnapshot();
  });
});
