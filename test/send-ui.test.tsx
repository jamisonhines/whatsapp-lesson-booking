// @vitest-environment jsdom
// The Send button on the chat: which Mac, the question, the pending bubble, sent, not sent,
// maybe sent and I checked. The server is faked.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { ChatScreen } from "../ui/ChatScreen";
import { forgetPhotos } from "../ui/usePhoto";
import type { SendCheck, SendRow } from "../server";
import { pb } from "./helpers/rules";

/** UTC+4 all year, the same clock these tests were written for. */
const PLACE = { name: "Ann", place: "Zermatt", timeZone: "Asia/Dubai" };

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
  vi.useRealTimers();
});

const DRAFT = "Hi! What time suits you?";
const row = (draft: string | null = DRAFT, sample = false) =>
  pb(
    "van-2026-12",
    `---\nformat: 2\nclient: "SNOWBOX.CO"\nwhatsapp: "+999555010559"\nsport: "ski"\nguests: [{"id":"g1","name":"SNOWBOX.CO","whatsapp":"+999555010559","level":null}]\nslots: []\ndraft: ${draft === null ? "null" : JSON.stringify(draft)}\nsample: ${sample}\n---\n\n## Notes\n`,
  );
const sendRow = (over: Partial<SendRow> = {}): SendRow => ({
  send_id: "sabcdefghijklmnopqrst",
  bookingId: "van-2026-12",
  hostId: "host_air",
  mac: "MacBook Air",
  chatJid: "999555010559@s.whatsapp.net",
  text: DRAFT,
  textHash: "x",
  dry: false,
  createdAt: "2026-12-20T10:02:00.000Z",
  handedAt: "2026-12-20T10:02:01.000Z",
  state: "handed",
  code: null,
  finishedAt: null,
  ...over,
});
const AIR_FREE: SendCheck = { available: { kind: "send", hostId: "host_air", mac: "MacBook Air" }, locked: null, latest: null };

function setup(opts: { b?: ReturnType<typeof row>; check?: () => SendCheck | null; start?: (input: unknown) => unknown; read?: () => unknown } = {}) {
  const b = opts.b ?? row();
  const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
    if (method === "chat_read") return opts.read ? opts.read() : { state: "ok", note: null, mac: "MacBook Air", readAt: "", name: null, total: 0, messages: [] };
    if (method === "photo_get") return { photo: null };
    if (method === "booking_patch") return { ...b, draft: (input as { patch: { draft: string } }).patch.draft, updated: "2026-12-20T10:01:00Z" };
    if (method === "send_check") return opts.check ? opts.check() : AIR_FREE;
    if (method === "send_start") return opts.start ? opts.start(input) : { row: sendRow() };
    if (method === "send_checked") return { ok: true };
    return null;
  });
  const report = vi.fn();
  const refetch = vi.fn();
  const r = render(<ChatScreen row={b as never} rpc={{ call } as never} place={PLACE} report={report} refetch={refetch} />);
  const again = (next: ReturnType<typeof row>) => r.rerender(<ChatScreen row={next as never} rpc={{ call } as never} place={PLACE} report={report} refetch={refetch} />);
  return { call, report, refetch, again };
}
const sendButton = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
const starts = (call: ReturnType<typeof vi.fn>) => call.mock.calls.filter((c) => c[0] === "send_start");

describe("Send", () => {
  test("with the Air free and text in the box, Send is on and the line says where it sends from", async () => {
    setup();
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(screen.getByText("Sends from the MacBook Air")).toBeTruthy();
  });

  test("Send sends the saved draft with the draft the page saw", async () => {
    const { call } = setup();
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    await waitFor(() => expect(starts(call)).toHaveLength(1));
    expect(starts(call)[0][1]).toEqual({ id: "van-2026-12", chat: "g1", text: DRAFT, baseDraft: DRAFT });
  });

  test("edited text is saved first, then that saved text is sent", async () => {
    const { call } = setup();
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "New words " } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(starts(call)).toHaveLength(1));
    const order = call.mock.calls.map((c) => c[0]).filter((m) => m === "booking_patch" || m === "send_start");
    expect(order).toEqual(["booking_patch", "send_start"]);
    expect(call.mock.calls.find((c) => c[0] === "booking_patch")?.[1]).toEqual({ id: "van-2026-12", patch: { draft: "New words", draft_chat: "g1" }, baseDraft: DRAFT });
    expect(starts(call)[0][1]).toEqual({ id: "van-2026-12", chat: "g1", text: "New words", baseDraft: "New words" });
  });

  test("on a phone, leaving the box (its save) and tapping Send at once: one save, then the send", async () => {
    const { call } = setup();
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    const box = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Phone words" } });
    fireEvent.blur(box);
    fireEvent.click(sendButton());
    await waitFor(() => expect(starts(call)).toHaveLength(1));
    expect(call.mock.calls.filter((c) => c[0] === "booking_patch")).toHaveLength(1);
    expect(starts(call)[0][1]).toEqual({ id: "van-2026-12", chat: "g1", text: "Phone words", baseDraft: "Phone words" });
  });

  test("Review Focus 2: two quick taps start one send", async () => {
    let release: (v: unknown) => void = () => undefined;
    const { call } = setup({ start: () => new Promise((r) => (release = r)) });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    await waitFor(() => expect(starts(call)).toHaveLength(1));
    release({ row: sendRow() });
    await new Promise((r) => setTimeout(r, 50));
    expect(starts(call)).toHaveLength(1);
  });

  test("while handed: a bubble with the text, a clock and the Mac", async () => {
    setup({ check: () => ({ ...AIR_FREE, latest: sendRow() }) });
    const bubble = await screen.findByRole("status", { name: "Send in progress" });
    expect(bubble.textContent).toContain(DRAFT);
    expect(bubble.textContent).toContain("Sending from the MacBook Air");
    expect(bubble.querySelector("[data-icon='clock']")).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
  });

  test("sent: a tick and the Mac", async () => {
    setup({ check: () => ({ ...AIR_FREE, latest: sendRow({ state: "sent", code: "ok", finishedAt: new Date().toISOString() }) }) });
    const bubble = await screen.findByRole("status", { name: "Sent" });
    expect(bubble.textContent).toContain("Sent from the MacBook Air");
    expect(bubble.querySelector("[data-icon='tick']")).toBeTruthy();
  });

  test("failed: Not sent in red, the reason, and Open in WhatsApp with the text", async () => {
    setup({ check: () => ({ ...AIR_FREE, latest: sendRow({ state: "failed", code: "user_active", finishedAt: new Date().toISOString() }) }) });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Not sent: someone was using the MacBook Air.");
    const link = screen.getByRole("link", { name: "Open in WhatsApp" });
    expect(link.getAttribute("href")).toBe(`https://wa.me/999555010559?text=${encodeURIComponent(DRAFT)}`);
  });

  test("a refused send shows Not sent and the server's words", async () => {
    setup({
      start: () => {
        throw new Error("The same message went to this chat less than 10 minutes ago.");
      },
    });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    expect((await screen.findByRole("alert")).textContent).toContain("Not sent: The same message went to this chat less than 10 minutes ago.");
  });

  test("only a Mac in use: the question; Send there sends with confirm; Cancel doesn't", async () => {
    const asked = { ask: { hostId: "host_air", mac: "MacBook Air", question: "Send from the MacBook Air? It takes over WhatsApp for a few seconds." } };
    const { call } = setup({ start: (input) => ((input as { confirm?: string }).confirm === "host_air" ? { row: sendRow() } : asked) });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    const q = await screen.findByRole("alertdialog");
    expect(q.textContent).toContain("Send from the MacBook Air? It takes over WhatsApp for a few seconds.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(sendButton());
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Send from the MacBook Air" }));
    await waitFor(() => expect(starts(call)).toHaveLength(3));
    expect(starts(call)[2][1]).toEqual({ id: "van-2026-12", chat: "g1", text: DRAFT, baseDraft: DRAFT, confirm: "host_air" });
  });

  test("review I5: the question closes when the draft changes while it is open, so a changed draft is never confirmed", async () => {
    const asked = { ask: { hostId: "host_air", mac: "MacBook Air", question: "Send from the MacBook Air? It takes over WhatsApp for a few seconds." } };
    const { call, again } = setup({ start: () => asked });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    await screen.findByRole("alertdialog");
    again({ ...row("The Agent's newer draft"), updated: "2026-12-20T10:05:00Z" } as never);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(starts(call)).toHaveLength(1);
  });

  test("review I5: the question stays open when the draft that changed is the one Send just saved", async () => {
    const asked = { ask: { hostId: "host_air", mac: "MacBook Air", question: "Send from the MacBook Air? It takes over WhatsApp for a few seconds." } };
    const { call, again } = setup({ start: (input) => ((input as { confirm?: string }).confirm === "host_air" ? { row: sendRow() } : asked) });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Edited words" } });
    fireEvent.click(sendButton());
    await screen.findByRole("alertdialog");
    again({ ...row("Edited words"), updated: "2026-12-20T10:05:00Z" } as never);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send from the MacBook Air" }));
    await waitFor(() => expect(starts(call)).toHaveLength(2));
    expect(starts(call)[1][1]).toEqual({ id: "van-2026-12", chat: "g1", text: "Edited words", baseDraft: "Edited words", confirm: "host_air" });
  });

  test("review: a maybe-sent, duplicate or busy refusal has no Open in WhatsApp link next to it", async () => {
    setup({
      start: () => {
        throw new Error("This chat has a send that may have gone out. Check WhatsApp, then tap I checked.");
      },
    });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("may have gone out");
    expect(alert.querySelector("a")).toBeNull();
  });

  test("review: one failed poll doesn't freeze the Sending bubble", async () => {
    let n = 0;
    const handed = sendRow();
    setup({
      check: () => {
        n += 1;
        if (n === 1) return { ...AIR_FREE, latest: handed };
        if (n === 2) throw new Error("network");
        return { ...AIR_FREE, latest: { ...handed, state: "sent", code: "ok", finishedAt: new Date().toISOString() } };
      },
    });
    await screen.findByRole("status", { name: "Send in progress" });
    expect(await screen.findByRole("status", { name: "Sent" }, { timeout: 9000 })).toBeTruthy();
  }, 15000);

  test("no Mac can send: Send off, the reason, and Open in WhatsApp", async () => {
    setup({ check: () => ({ available: { kind: "none", reason: "MacBook Air not connected, MacBook Pro locked." }, locked: null, latest: null }) });
    expect(await screen.findByText("MacBook Air not connected, MacBook Pro locked.")).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Open in WhatsApp" })).toBeTruthy();
  });

  test("maybe sent: amber line with the time in settings.md's zone, Send off, I checked unlocks", async () => {
    let locked = true;
    const maybe = sendRow({ state: "unknown", code: "no_result", handedAt: "2026-12-20T10:02:01.000Z" });
    const { call } = setup({ check: () => (locked ? { ...AIR_FREE, locked: maybe, latest: maybe } : { ...AIR_FREE, latest: { ...maybe, state: "checked" } }) });
    const note = await screen.findByText(/Maybe sent from the MacBook Air at 14:02\. Check WhatsApp, then tap I checked\./);
    expect(note).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    locked = false;
    fireEvent.click(screen.getByRole("button", { name: "I checked" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("send_checked", { id: "van-2026-12", send_id: maybe.send_id }));
    await waitFor(() => expect(sendButton().disabled).toBe(false));
  });

  test("a sample booking: Send off and the Macs are never asked", async () => {
    const { call } = setup({ b: row(DRAFT, true) });
    await new Promise((r) => setTimeout(r, 30));
    expect(sendButton().disabled).toBe(true);
    expect(call.mock.calls.some((c) => c[0] === "send_check")).toBe(false);
  });

  test("an empty box: Send off", async () => {
    setup({ b: row(null) });
    await new Promise((r) => setTimeout(r, 30));
    expect(sendButton().disabled).toBe(true);
  });
});

describe("Open in WhatsApp goes to the chat Send goes to (2f)", () => {
  const LUKA = "999599000002";
  const fam = (extra: string) =>
    pb(
      "van-2026-12",
      `---\nformat: 2\nclient: "SNOWBOX.CO"\nwhatsapp: "+999555010559"\nsport: "ski"\nguests: [{"id":"g1","name":"SNOWBOX.CO","whatsapp":"+999555010559","level":null},{"id":"g2","name":"Luka","whatsapp":"+${LUKA}","level":null}]\nslots: []\ngroups: [{"id":"c1","jid":"120363000001@g.us","name":"Zermatt Jan"}]\ndraft: ${JSON.stringify(DRAFT)}\n${extra}sample: false\n---\n\n## Notes\n`,
    );
  const noneCheck = (reason: string) => () => ({ available: { kind: "none" as const, reason }, locked: null, latest: null });

  test("a 'This draft is for' refusal has no Open in WhatsApp next to it", async () => {
    setup({
      start: () => {
        throw new Error("This draft is for Zermatt Jan. Nothing was sent.");
      },
    });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("This draft is for Zermatt Jan.");
    expect(alert.querySelector("a")).toBeNull();
  });

  test("'That chat isn't on this booking' has no Open in WhatsApp", async () => {
    for (const reason of ["That chat isn't on this booking. Nothing was sent."]) {
      setup({ check: noneCheck(reason) });
      expect(await screen.findByText(reason)).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Open in WhatsApp" })).toBeNull();
      cleanup();
    }
  });

  test("on Luka's open chat, Send goes to g2 and Open in WhatsApp opens Luka's number, not the lead's", async () => {
    const { call } = setup({
      b: fam('chat: "g2"\ndraft_chat: "g2"\n'),
      start: () => {
        throw new Error("MacBook Air not connected, MacBook Pro locked.");
      },
    });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    const alert = await screen.findByRole("alert");
    expect(starts(call)[0][1]).toMatchObject({ chat: "g2" });
    expect(alert.querySelector("a")?.getAttribute("href")).toBe(`https://wa.me/${LUKA}?text=${encodeURIComponent(DRAFT)}`);
  });

  test("a failed send to another chat offers no Open in WhatsApp here; one to this chat opens this chat's number", async () => {
    const failed = (chat: string | undefined) => sendRow({ state: "failed", code: "user_active", finishedAt: new Date().toISOString(), ...(chat === undefined ? {} : { chat }) });
    // An older row has no chat: it went to the lead.
    for (const chat of ["g1", undefined]) {
      setup({ b: fam('chat: "g2"\n'), check: () => ({ ...AIR_FREE, latest: failed(chat) }) });
      expect((await screen.findByRole("alert")).querySelector("a")).toBeNull();
      cleanup();
    }
    setup({ b: fam('chat: "g2"\n'), check: () => ({ ...AIR_FREE, latest: failed("g2") }) });
    expect((await screen.findByRole("alert")).querySelector("a")?.getAttribute("href")).toBe(`https://wa.me/${LUKA}?text=${encodeURIComponent(DRAFT)}`);
  });

  test("final review I2: beside a refusal, Open in WhatsApp carries the draft only while it is this chat's", async () => {
    const mine = fam('chat: "g2"\ndraft_chat: "g2"\n');
    const { again } = setup({
      b: mine,
      start: () => {
        throw new Error("This booking changed while you were editing. Your change was not saved; the page now shows the latest.");
      },
    });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    const alert = await screen.findByRole("alert");
    expect(alert.querySelector("a")?.getAttribute("href")).toBe(`https://wa.me/${LUKA}?text=${encodeURIComponent(DRAFT)}`);
    // The Agent wrote a new draft for the group meanwhile: Luka's link opens his chat with no text.
    again({ ...mine, draft: "Hi all, see you at 10", draft_chat: "c1" });
    await waitFor(() => expect(screen.getByRole("alert").querySelector("a")?.getAttribute("href")).toBe(`https://wa.me/${LUKA}`));
    // A draft whose chat is gone is no chat's either.
    again({ ...mine, draft: "Hi all, see you at 10", draft_chat: "c7" });
    await waitFor(() => expect(screen.getByRole("alert").querySelector("a")?.getAttribute("href")).toBe(`https://wa.me/${LUKA}`));
  });

  test("every send_check names the open tab, the polls too", async () => {
    const { call } = setup({ b: fam('chat: "g2"\ndraft_chat: "g2"\n'), check: () => ({ ...AIR_FREE, latest: sendRow({ chat: "g2" }) }) });
    await screen.findByRole("status", { name: "Send in progress" });
    await waitFor(() => expect(call.mock.calls.filter((c) => c[0] === "send_check").length).toBeGreaterThan(1), { timeout: 5000 });
    for (const c of call.mock.calls.filter((c) => c[0] === "send_check")) expect((c[1] as { chat?: string }).chat).toBe("g2");
  }, 10000);

  test("Send on Luka's tab is the only path there: the menu's Open in WhatsApp opens Luka's chat too", async () => {
    setup({ b: fam('chat: "g2"\ndraft_chat: "g2"\n') });
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    expect(screen.getByRole("menuitem", { name: /Open in WhatsApp/ }).getAttribute("href")).toBe(`https://wa.me/${LUKA}?text=${encodeURIComponent(DRAFT)}`);
  });
});

describe("Send on a group tab (2f part 2)", () => {
  const GROUP = (extra = "") =>
    pb(
      "van-2026-12",
      `---\nformat: 2\nclient: "SNOWBOX.CO"\nwhatsapp: "+999555010559"\nsport: "ski"\nguests: [{"id":"g1","name":"SNOWBOX.CO","whatsapp":"+999555010559","level":null}]\nslots: []\ngroups: [{"id":"c1","jid":"120363000001@g.us","name":"Zermatt Jan"}]\nchat: "c1"\ndraft: ${JSON.stringify(DRAFT)}\ndraft_chat: "c1"\n${extra}sample: false\n---\n\n## Notes\n`,
    );
  const NOT_SET_UP = "MacBook Air not set up to send in groups yet, MacBook Pro locked.";
  const none = () => ({ available: { kind: "none" as const, reason: NOT_SET_UP }, locked: null, latest: null });

  test("a group tab has the green Send and the orange line; the part 1 line is gone", async () => {
    const { call } = setup({ b: GROUP() });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(screen.queryByText(/Sending in groups comes next/)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" }).getAttribute("placeholder")).toBe("Message the group");
    expect(screen.getByText(/^Sends to the group/)).toBeTruthy();
    fireEvent.click(sendButton());
    await waitFor(() => expect(call).toHaveBeenCalledWith("send_start", expect.objectContaining({ chat: "c1", text: DRAFT })));
    // Copy text is not a button beside the box any more.
    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
  });

  test("Copy text is in the + menu on a group tab", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup({ b: GROUP() });
    fireEvent.click(screen.getByRole("button", { name: "More: AI draft, Agent, Copy text, Photo" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Copy text/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(DRAFT));
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  test("a private tab's menu has no Copy text", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "More: AI draft, Agent, Open in WhatsApp, Photo" }));
    expect(screen.queryByRole("menuitem", { name: /Copy text/ })).toBeNull();
  });

  test("when no Mac can send, the refusal has Copy text beside it, and no Open in WhatsApp", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup({ b: GROUP(), check: none });
    expect(await screen.findByText(NOT_SET_UP)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open in WhatsApp" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(DRAFT));
  });

  test("a failed group send shows its reason with Copy text, not Open in WhatsApp", async () => {
    setup({
      b: GROUP(),
      start: () => {
        throw new Error("Couldn't find this group on either Mac. Nothing was sent.");
      },
    });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't find this group on either Mac.");
    expect(alert.querySelector("a")).toBeNull();
    expect(alert.querySelector("button")?.textContent).toBe("Copy text");
  });

  test("phone widths (360 and 320 px): the rows wrap, shrink and keep 40 px taps", async () => {
    setup({ b: GROUP(), check: none });
    const line = (await screen.findByText(NOT_SET_UP)).parentElement as HTMLElement;
    expect(line.className).toContain("flex-wrap");
    const copy = screen.getByRole("button", { name: "Copy text" });
    expect(copy.className).toMatch(/min-h-10/);
    expect(sendButton().className).toMatch(/size-11/);
    const menuBtn = screen.getByRole("button", { name: "More: AI draft, Agent, Copy text, Photo" });
    fireEvent.click(menuBtn);
    const menu = await screen.findByRole("menu");
    expect(menu.className).toContain("w-[min(300px,calc(100%-16px))]");
    expect(screen.getByRole("menuitem", { name: /Copy text/ }).className).toContain("w-full");
    expect(document.body.innerHTML).not.toContain("\u2014");
  });
});

describe("Send starts a new private chat (2f part 2)", () => {
  const NOT_FOUND = () => ({ state: "not-found", note: "No WhatsApp chat with +999555010559 on the MacBook Air or the MacBook Pro.", mac: null, readAt: null, name: null, total: 0, messages: [], chat: "g1", members: [] });

  test("a person with a number and no messages: the chip, and the green Send sends", async () => {
    const { call } = setup({ read: NOT_FOUND });
    expect(await screen.findByText("No messages yet. Send starts the chat.")).toBeTruthy();
    expect(screen.queryByText(/No WhatsApp chat with/)).toBeNull();
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(screen.queryByText("Open in WhatsApp starts the chat.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open in WhatsApp" })).toBeNull();
    expect(screen.getByText("Sends from the MacBook Air")).toBeTruthy();
    fireEvent.click(sendButton());
    await waitFor(() => expect(starts(call)).toHaveLength(1));
    expect(starts(call)[0][1]).toEqual({ id: "van-2026-12", chat: "g1", text: DRAFT, baseDraft: DRAFT });
  });

  test("Open in WhatsApp stays in the + menu", async () => {
    setup({ read: NOT_FOUND });
    await screen.findByText("No messages yet. Send starts the chat.");
    fireEvent.click(screen.getByRole("button", { name: "More: AI draft, Agent, Open in WhatsApp, Photo" }));
    const item = await screen.findByRole("menuitem", { name: /Open in WhatsApp/ });
    expect(item.getAttribute("href")).toContain("https://wa.me/999555010559");
  });

  test("a chat that got messages meanwhile: the sender's words say to reload", async () => {
    setup({ read: NOT_FOUND, check: () => ({ ...AIR_FREE, latest: sendRow({ state: "failed", code: "chat_not_new", finishedAt: new Date().toISOString() }) }) });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Not sent: this chat has messages on the MacBook Air now. Reload the page and try again.");
  });

  test("no Mac can send: the chip promises nothing, only No messages yet.", async () => {
    setup({ read: NOT_FOUND, check: () => ({ available: { kind: "none", reason: "MacBook Air locked, MacBook Pro screen off." }, locked: null, latest: null }) });
    expect(await screen.findByText("No messages yet.")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/MacBook Air locked/)).toBeTruthy());
    expect(screen.queryByText("No messages yet. Send starts the chat.")).toBeNull();
    expect(sendButton().disabled).toBe(true);
  });

  test("the chip waits for the Macs' answer before promising Send", async () => {
    setup({ read: NOT_FOUND, check: () => null });
    expect(await screen.findByText("No messages yet.")).toBeTruthy();
    expect(screen.queryByText("No messages yet. Send starts the chat.")).toBeNull();
  });

  test("phone widths: the chip wraps inside the chat, Send keeps its 44 px tap; no em dash", async () => {
    setup({ read: NOT_FOUND });
    const chip = await screen.findByText("No messages yet. Send starts the chat.");
    expect(chip.className).toContain("text-center");
    expect(sendButton().className).toMatch(/size-11/);
    expect(document.body.innerHTML).not.toContain("\u2014");
  });
});

describe("WhatsApp off (no Mac set)", () => {
  test("no Send, no Mac check, and the line under the box is Copy text and Open in WhatsApp", async () => {
    const call = vi.fn(async (method: string): Promise<unknown> => {
      if (method === "chat_read") return { state: "off", note: "WhatsApp reading is off.", mac: null, readAt: null, name: null, total: 0, messages: [], chat: "g1", members: [] };
      if (method === "photo_get") return { photo: null };
      return null;
    });
    render(<ChatScreen row={row() as never} rpc={{ call } as never} place={PLACE} report={vi.fn()} refetch={vi.fn()} whatsapp="off" />);
    await waitFor(() => expect(call.mock.calls.some((c) => c[0] === "chat_read")).toBe(true));
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect((screen.getByRole("link", { name: "Open in WhatsApp" }) as HTMLAnchorElement).href).toContain("wa.me/999555010559");
    expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
    expect(call.mock.calls.map((c) => c[0])).not.toContain("send_check");
    expect(screen.queryByText(/Checking the Macs|Sends from the/)).toBeNull();
  });
});

describe("auto drafts in the chat box", () => {
  const ready = { state: "ready" as const, lines: ["Auto added: Jan 14, 10:00, Offered", "Auto changed l1: Jan 15, 12:00, Offered"], leftForYou: "They ask about a discount.", reason: null };
  const holds = (call: ReturnType<typeof vi.fn>) => call.mock.calls.filter((c) => c[0] === "auto_hold").map((c) => c[1]);
  const box = () => screen.getByRole("textbox", { name: "Message" });

  test("Auto added and Left for you lines above the box", () => {
    setup({ b: { ...row(), auto: ready } });
    const lines = [...ready.lines, "Left for you: They ask about a discount."].map((t) => screen.getByText(t));
    for (const el of lines) expect(el.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("with no draft it says why: no reply needed, or skipped", () => {
    setup({ b: { ...row(null), auto: { state: "no-reply", lines: [], leftForYou: null, reason: "They only said thanks." } } });
    expect(screen.getByText("No reply needed: They only said thanks.")).toBeTruthy();
    cleanup();
    setup({ b: { ...row(null), auto: { state: "skipped", lines: [], leftForYou: "A refund question.", reason: "the chat is no longer on this booking" } } });
    expect(screen.getByText("Auto draft skipped: the chat is no longer on this booking")).toBeTruthy();
    expect(screen.getByText("Left for you: A refund question.")).toBeTruthy();
  });

  test("lines hidden while typing", () => {
    setup({ b: { ...row(), auto: ready } });
    expect(screen.getByText(ready.lines[0])).toBeTruthy();
    fireEvent.change(box(), { target: { value: "My own words" } });
    expect(screen.queryByText(ready.lines[0])).toBeNull();
    expect(screen.queryByText(/Left for you/)).toBeNull();
  });

  test("lines hidden when the draft waits in another chat", () => {
    const two = pb(
      "van-2026-12",
      `---\nformat: 2\nclient: "Anna Smith"\nwhatsapp: "+999555010559"\nsport: "ski"\nguests: [{"id":"g1","name":"Anna Smith","whatsapp":"+999555010559","level":null},{"id":"g2","name":"Ben Jones","whatsapp":"+999555010560","level":null}]\nslots: []\ndraft: "Hi"\ndraft_chat: "g2"\nsample: false\n---\n\n## Notes\n`,
    );
    setup({ b: { ...two, auto: ready } });
    expect(screen.getByText(/Draft waiting in Ben Jones/)).toBeTruthy();
    expect(screen.queryByText(ready.lines[0])).toBeNull();
  });

  test("typing sends auto_hold, again every 60 s, and lets go after the save", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { call } = setup();
    expect(holds(call)).toEqual([]);
    fireEvent.change(box(), { target: { value: "My own" } });
    fireEvent.change(box(), { target: { value: "My own words" } });
    expect(holds(call)).toEqual([{ id: "van-2026-12", typing: true }]);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(holds(call)).toEqual([{ id: "van-2026-12", typing: true }, { id: "van-2026-12", typing: true }]);
    // The save, then the box lets go (no waitFor: its own timer is the faked one).
    await act(async () => void fireEvent.blur(box()));
    expect(holds(call).at(-1)).toEqual({ id: "van-2026-12", typing: false });
    act(() => void vi.advanceTimersByTime(120_000));
    expect(holds(call)).toHaveLength(3);
  });
});
