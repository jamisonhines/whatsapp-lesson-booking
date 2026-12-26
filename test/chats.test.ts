import { describe, expect, test } from "vitest";
import { bookingChats, chatName, currentChat, leadPins, nextGroupId } from "../src/chats";
import { pb } from "./helpers/rules";

const make = (extra: string, guests: unknown[], sample = false) =>
  pb(
    "t",
    `---
format: 2
client: "Luka"
whatsapp: "+999555000001"
sport: "ski"
guests: ${JSON.stringify(guests)}
slots: []
draft: null
email: null
sample: ${sample}
created: "2026-12-18T09:00:00Z"
updated: "2026-12-18T09:00:00Z"
${extra}---

## Notes
`,
  );

const LUKA = { id: "g1", name: "Luka", whatsapp: "+999555000001", level: null };
const NINO = { id: "g2", name: "Nino", whatsapp: "+999555000002", level: null };
const groups = `groups: [{"id":"c1","jid":"120363000001@g.us","name":"Old"},{"id":"c2","jid":"120363000002@g.us","name":"New"}]\n`;
const past = `past_guests: [{"id":"g3","name":"Ana","whatsapp":"+999555000003"}]\n`;

describe("bookingChats", () => {
  test("order: groups newest first, lead, others, past person last", () => {
    const tabs = bookingChats(make(groups + past, [LUKA, NINO]));
    expect(tabs.map((t) => [t.key, t.kind])).toEqual([["c2", "group"], ["c1", "group"], ["g1", "person"], ["g2", "person"], ["g3", "past"]]);
    expect(tabs[0].jid).toBe("120363000002@g.us");
    expect(tabs[2].phone).toBe("999555000001");
    expect(chatName(tabs[0])).toBe("New");
    expect(chatName(tabs[3])).toBe("Nino");
  });
  test("two people with the same number give one tab", () => {
    const tabs = bookingChats(make("", [LUKA, { ...NINO, whatsapp: "+999 555 000 001" }]));
    expect(tabs.map((t) => t.key)).toEqual(["g1"]);
  });
  test("a person without a number has no tab", () => {
    const tabs = bookingChats(make("", [LUKA, { ...NINO, whatsapp: null }]));
    expect(tabs.map((t) => t.key)).toEqual(["g1"]);
  });
  test("sample booking has no tabs", () => {
    expect(bookingChats(make(groups, [LUKA], true))).toEqual([]);
  });
  test("old booking gives exactly one tab, the lead", () => {
    const b = pb("old", `---\nclient: "Maya"\nwhatsapp: "+15550100101"\nsport: "ski"\nslots: []\n---\n`);
    const tabs = bookingChats(b);
    expect(tabs).toHaveLength(1);
    expect(tabs[0].kind).toBe("person");
  });
});

describe("currentChat", () => {
  test("the tab for chat, a past person counts", () => {
    expect(currentChat(make(groups + past + "chat: g3\n", [LUKA, NINO]))?.key).toBe("g3");
    expect(currentChat(make(groups + "chat: c1\n", [LUKA]))?.key).toBe("c1");
  });
  test("chat c1 unlinked falls back to the lead's tab", () => {
    expect(currentChat(make("chat: c1\n", [LUKA, NINO]))?.key).toBe("g1");
  });
  test("chat on a person without a number falls back to the lead", () => {
    expect(currentChat(make("chat: g2\n", [LUKA, { ...NINO, whatsapp: null }]))?.key).toBe("g1");
  });
  test("lead without a tab gives the first tab; none gives null", () => {
    expect(currentChat(make("", [{ ...LUKA, whatsapp: null }, NINO]))?.key).toBe("g2");
    expect(currentChat(make("", [{ ...LUKA, whatsapp: null }]))).toBeNull();
  });
});

describe("nextGroupId", () => {
  test("one past the highest, never reused", () => {
    expect(nextGroupId(make("", [LUKA]))).toBe("c1");
    expect(nextGroupId(make(`groups: [{"id":"c1","jid":"120363000001@g.us","name":"A"},{"id":"c4","jid":"120363000004@g.us","name":"B"}]\n`, [LUKA]))).toBe("c5");
  });
});

describe("leadPins", () => {
  test("a lead with no number: the open chat is pinned to the tab that was open, not the lead", () => {
    const b = make(groups, [{ ...LUKA, whatsapp: null }, NINO]);
    expect(leadPins(b)).toEqual({ chat: "c2" });
  });
  test("chat fields already set are left alone", () => {
    expect(leadPins(make('chat: "g2"\n', [LUKA, NINO]))).toEqual({});
  });
});
