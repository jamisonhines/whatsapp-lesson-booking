// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { BookingDetail } from "../ui/BookingDetail";
import { useChat } from "../ui/ChatMessages";
import { CHAT_BG, THEME } from "../ui/theme";
import { forgetPhotos } from "../ui/usePhoto";
import { pb, TEST_RULES } from "./helpers/rules";

/** UTC+4 all year, the same clock these tests were written for. */
const PLACE = { name: "Ann", place: "Zermatt", timeZone: "Asia/Dubai" };

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
});

const GUESTS = [
  { id: "g1", name: "Maya Torres", whatsapp: "+15550100101", level: "beginner" },
  { id: "g2", name: "Daniel Kim", whatsapp: "+15550100177", level: null },
  { id: "g3", name: "Sam", whatsapp: null, level: null },
];
const SLOTS = [
  { id: "l1", date: "2027-01-05", start: "10:00", status: "paid", sport: "snowboard", guests: ["g1", "g2"] },
  { id: "l2", date: "2027-01-06", start: "10:00", status: "booked", sport: "ski", guests: ["g1", "g2"] },
  { id: "l3", date: "2027-01-07", start: "10:00", status: "booked", sport: "snowboard", guests: ["g1", "g3"], base: 120 },
];
const file = (extra = "", whatsapp = '"+15550100101"', id = "maya-torres-2027-01") =>
  pb(
    id,
    `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: ${whatsapp}\nsport: "snowboard"\nguests: ${JSON.stringify(whatsapp === "null" ? [{ ...GUESTS[0], whatsapp: null }, ...GUESTS.slice(1)] : GUESTS)}\nslots: ${JSON.stringify(SLOTS)}\n${extra}---\n\n## Notes\n`,
  );

const PIC = "data:image/jpeg;base64,/9j/MAYA";
const CHAT = {
  state: "ok",
  note: null,
  mac: "MacBook Air",
  readAt: "2026-12-18T15:21:00.000Z",
  name: "Maya",
  total: 4,
  messages: [
    { id: 1, fromMe: false, at: "2026-12-17T05:12:00.000Z", kind: "text", text: "Hi Jay! Teaching in January?" },
    { id: 2, fromMe: true, at: "2026-12-17T07:40:00.000Z", kind: "text", text: "Hi Maya! Yes." },
    { id: 3, fromMe: false, at: "2026-12-18T04:02:00.000Z", kind: "text", text: "Jan 5 to 7, mornings!" },
    { id: 4, fromMe: false, at: "2026-12-18T04:03:00.000Z", kind: "image", text: null },
  ],
};

const OFF_WORDS = "WhatsApp reading is off. To show chats here, add your Mac in the plugin settings (see the README).";
const OFF_CHAT = { state: "off", note: OFF_WORDS, mac: null, readAt: null, name: null, total: 0, messages: [], chat: "g1", members: [] };

function setup(opts: { extra?: string; whatsapp?: string; job?: { running: boolean; error: string | null }; patch?: (input: unknown) => unknown; back?: boolean; off?: boolean } = {}) {
  const row = file(opts.extra ?? 'draft: "Got it, thanks Maya!"\n', opts.whatsapp);
  const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
    if (method === "chat_read") return opts.off === true ? { ...OFF_CHAT, chat: (input as { chat?: string }).chat ?? "g1" } : CHAT;
    if (method === "draft_start") return { running: true };
    if (method === "photo_get") return { photo: (input as { phone: string }).phone === "+15550100101" ? PIC : null };
    if (method === "booking_patch") return opts.patch === undefined ? row : opts.patch(input);
    return null;
  });
  const report = vi.fn();
  const refetch = vi.fn();
  const onOpenContact = vi.fn();
  const onBack = vi.fn();
  const onOpenDispatch = vi.fn();
  // The chat as the page shows it: BookingDetail on the Chat tab; its tabs and Agent button route.
  const go = vi.fn((view: string) => (view === "dispatch" ? onOpenDispatch() : view === "lessons" ? onOpenContact() : undefined));
  render(<BookingDetail rules={TEST_RULES} place={PLACE} row={row as never} rpc={{ call } as never} job={opts.job} report={report} refetch={refetch} view="chat" go={go} onBack={opts.back === false ? undefined : onBack} whatsapp={opts.off === true ? "off" : "on"} />);
  return { row, call, report, refetch, onOpenContact, onOpenDispatch, onBack };
}

describe("top bar and money strip", () => {
  test("header shows name and both sport tags and no hint text; the Lessons tab opens Lessons", () => {
    const { onOpenContact, onBack } = setup();
    const who = document.querySelector(".bline") as HTMLElement;
    expect(within(who).getByText("Maya Torres")).toBeTruthy();
    expect(within(who).getByText("MT")).toBeTruthy();
    expect(within(who).getByText("SKI")).toBeTruthy();
    expect(within(who).getByText("SNB")).toBeTruthy();
    expect(screen.queryByText(/tap/i)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^Lessons/ }));
    expect(onOpenContact).toHaveBeenCalledWith();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalled();
  });

  test("the Agent button sits on the right of the top bar, with a robot icon, and opens the Agent", () => {
    const { onOpenDispatch } = setup();
    const agent = screen.getByRole("button", { name: "Agent" });
    expect(agent.querySelector("svg[data-icon='robot']")).toBeTruthy();
    const bar = agent.parentElement as HTMLElement;
    expect(bar.lastElementChild).toBe(agent);
    fireEvent.click(agent);
    expect(onOpenDispatch).toHaveBeenCalled();
  });

  test("no back arrow on a wide screen", () => {
    setup({ back: false });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  test("an amber dot shows only when the file has a problem", () => {
    setup();
    expect(screen.queryByRole("img", { name: "Needs a look" })).toBeNull();
    cleanup();
    setup({ whatsapp: '"0555 12 34"' });
    expect(screen.getByRole("img", { name: "Needs a look" })).toBeTruthy();
  });

  test("no Money strip on the chat: money lives on the Lessons tab; the chat tabs sit right under the booking tabs", () => {
    setup();
    // The facts column beside the chat has its own Money card (wide right side only); the chat itself has no strip.
    const chat = within(screen.getByRole("tabpanel"));
    expect(chat.queryByRole("button", { name: /Money/ })).toBeNull();
    expect(chat.queryByText("$280")).toBeNull();
    const bar = screen.getByRole("tablist", { name: "Booking" });
    expect(bar.nextElementSibling?.contains(screen.getByRole("tablist", { name: "Chats" }))).toBe(true);
  });
});

describe("the chat", () => {
  test("bubbles sit left and right, with a date chip per day and the Mac chip", async () => {
    setup();
    const list = await screen.findByRole("list", { name: "Messages" });
    expect(screen.getByText("From the MacBook Air · read 19:21")).toBeTruthy();
    const items = within(list).getAllByRole("listitem");
    expect(items.map((i) => i.getAttribute("data-kind"))).toEqual(["day", "theirs", "mine", "day", "theirs", "theirs"]);
    expect(items[0].textContent).toBe("17 Dec");
    expect(items[3].textContent).toBe("18 Dec");
    expect(items[1].textContent).toContain("Hi Jay! Teaching in January?");
    expect(items[1].textContent).toContain("09:12");
    expect(items[2].textContent).toContain("11:40");
    expect(items[5].textContent).toContain("Photo");
  });
});

describe("chat look", () => {
  test("the WhatsApp photo shows next to the name at the top", async () => {
    setup();
    const top = document.querySelector(".bline") as HTMLElement;
    await waitFor(() => expect(top.querySelector("img")?.getAttribute("src")).toBe(PIC));
  });

  test("the chat sits on the dot grid; client bubbles are light gray, mine green", async () => {
    setup();
    await screen.findByText("Hi Jay! Teaching in January?");
    const chat = screen.getByLabelText("WhatsApp chat");
    for (const c of CHAT_BG.split(" ")) expect(chat.className.split(/\s+/)).toContain(c);
    const bubble = (kind: string) => (document.querySelector(`li[data-kind="${kind}"] > div`) as HTMLElement).className;
    expect(bubble("theirs")).toContain("bg-[var(--bubble-in)]");
    expect(bubble("mine")).toContain("bg-[var(--bubble-out)]");
  });

  test("the palette defines both bubble colors, dark and light", () => {
    for (const c of ["[--bubble-in:#fcfaf6]", "[--bubble-out:#e3f0c8]", "dark:[--bubble-in:#45413b]", "dark:[--bubble-out:#3d4a26]"]) expect(THEME.split(" ")).toContain(c);
  });
});

describe("the composer", () => {
  test("the box holds the draft; editing and blurring saves only the draft", async () => {
    const { call, refetch } = setup();
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(box.value).toBe("Got it, thanks Maya!");
    fireEvent.blur(box);
    expect(call).not.toHaveBeenCalledWith("booking_patch", expect.anything());
    fireEvent.change(box, { target: { value: "See you Jan 5 " } });
    fireEvent.blur(box);
    await waitFor(() => expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { draft: "See you Jan 5", draft_chat: "g1" }, baseDraft: "Got it, thanks Maya!" }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
  });

  test("emptying the box saves no draft (null)", async () => {
    const { call } = setup();
    const box = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "   " } });
    fireEvent.blur(box);
    await waitFor(() => expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { draft: null }, baseDraft: "Got it, thanks Maya!" }));
  });

  test("a refused save keeps the typed text and reports why", async () => {
    const { report } = setup({
      patch: () => {
        throw new Error("Nope");
      },
    });
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Mine" } });
    fireEvent.blur(box);
    await waitFor(() => expect(report).toHaveBeenCalled());
    expect(box.value).toBe("Mine");
  });

  test("I2: after a save the box keeps the new text, and Open in WhatsApp carries it, before the list read lands", async () => {
    const { call } = setup();
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "New text" } });
    fireEvent.blur(box);
    await waitFor(() => expect(call).toHaveBeenCalledWith("booking_patch", expect.anything()));
    // booking_patch answered with the old booking and the list has not re-read yet.
    await act(async () => {});
    expect(box.value).toBe("New text");
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    expect(screen.getByRole("menuitem", { name: /Open in WhatsApp/ }).getAttribute("href")).toContain("text=New%20text");
  });

  test("+ shows AI draft, Agent, Open in WhatsApp, Photo; only Photo is disabled; Agent opens the Agent", () => {
    const { onOpenDispatch } = setup();
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    const menu = screen.getByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.querySelector("b")?.textContent)).toEqual(["AI draft", "Agent", "Open in WhatsApp", "Photo"]);
    expect(items[1].textContent).toContain("Ask about this client or tell it what changed");
    expect(items[1].getAttribute("aria-disabled")).not.toBe("true");
    expect(items[3].getAttribute("aria-disabled")).toBe("true");
    expect(items[0].getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(items[1]);
    expect(onOpenDispatch).toHaveBeenCalled();
  });

  test("Open in WhatsApp links to wa.me with the box text", () => {
    setup();
    const box = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Hi & bye" } });
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    const link = screen.getByRole("menuitem", { name: /Open in WhatsApp/ });
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("https://wa.me/15550100101?text=Hi%20%26%20bye");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  test("with no number Open in WhatsApp is disabled and says why", () => {
    const row = pb(
      "maya-torres-2027-01",
      `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: null\nsport: "ski"\nguests: [{"id":"g1","name":"Maya Torres","whatsapp":null,"level":null}]\nslots: []\n---\n`,
    );
    const call = vi.fn(async (method: string) => (method === "chat_read" ? { ...CHAT, state: "no-number", note: "No number", messages: [] } : null));
    render(<BookingDetail rules={TEST_RULES} place={PLACE} row={row as never} rpc={{ call } as never} report={vi.fn()} refetch={vi.fn()} view="chat" go={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    const item = screen.getByRole("menuitem", { name: /Open in WhatsApp/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("href")).toBeNull();
    expect(item.textContent).toContain("no WhatsApp number");
  });

  test("with no answer from the Macs yet, Send is disabled and there is no other send path", () => {
    setup();
    const send = screen.getByRole("button", { name: "Send" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    const enabled = screen.getAllByRole("button").filter((b) => !(b as HTMLButtonElement).disabled && b.getAttribute("aria-disabled") !== "true");
    expect(enabled.filter((b) => /send/i.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))).toEqual([]);
  });

  test("AI draft asks the server; while running the box waits", async () => {
    const { call } = setup();
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /AI draft/ }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("draft_start", { id: "maya-torres-2027-01", chat: "g1" }));
    expect(screen.queryByRole("menu")).toBeNull();
    cleanup();
    setup({ job: { running: true, error: null } });
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    expect(screen.getByText("Writing a draft...")).toBeTruthy();
  });

  test("a failed AI draft says why above the box", () => {
    setup({ job: { running: false, error: "No Mac answered" } });
    expect(screen.getByRole("alert").textContent).toContain("No Mac answered");
  });

  test("a stale draft shows the amber line above the box", () => {
    setup({ extra: 'draft: "Old"\ndraft_for: "2027-01-05 10:00 snowboard 2 $140"\n' });
    expect(screen.getByRole("note").textContent).toBe("This draft was written before the lessons changed. The total is now $410.");
  });
});

describe("reply to a message", () => {
  test("tapping a bubble shows Reply; a second tap or Escape hides it", async () => {
    setup();
    const bubble = await screen.findByText("Jan 5 to 7, mornings!");
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    fireEvent.click(bubble);
    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
    fireEvent.click(bubble);
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    fireEvent.click(bubble);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  });

  test("Reply saves the tag (who, when, kind, text) and refetches", async () => {
    const { call, refetch } = setup();
    fireEvent.click(await screen.findByText("Jan 5 to 7, mornings!"));
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("booking_patch", {
        id: "maya-torres-2027-01",
        patch: { reply_to: { from_me: false, at: "2026-12-18T04:02:00.000Z", kind: "text", text: "Jan 5 to 7, mornings!", chat: "g1" } },
      }),
    );
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  });

  test("a photo can be tagged too", async () => {
    const { call } = setup();
    const photos = await screen.findAllByText("Photo");
    fireEvent.click(photos[photos.length - 1]);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { reply_to: { from_me: false, at: "2026-12-18T04:03:00.000Z", kind: "image", text: null, chat: "g1" } } }),
    );
  });

  test("with a tag, the box shows a quote bar: who and the message, and Remove reply clears it", async () => {
    const { call } = setup({ extra: 'draft: "Hi"\nreply_to: {"from_me":false,"at":"2026-12-18T04:02:00.000Z","kind":"text","text":"Jan 5 to 7, mornings!"}\n' });
    const bar = screen.getByRole("group", { name: "Replying to" });
    expect(within(bar).getByText("Maya")).toBeTruthy();
    expect(within(bar).getByText("Jan 5 to 7, mornings!")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Remove reply" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { reply_to: null } }));
  });

  test("a tag on the instructor's own photo reads You and [Photo]", () => {
    setup({ extra: 'reply_to: {"from_me":true,"at":"2026-12-18T04:02:00.000Z","kind":"image","text":null}\n' });
    const bar = screen.getByRole("group", { name: "Replying to" });
    expect(within(bar).getByText("You")).toBeTruthy();
    expect(within(bar).getByText("[Photo]")).toBeTruthy();
  });

  test("no tag, no quote bar", () => {
    setup();
    expect(screen.queryByRole("group", { name: "Replying to" })).toBeNull();
  });

  test("tapping a message shows Reply and AI reply, both at least 40 px tall", async () => {
    setup();
    fireEvent.click(await screen.findByText("Jan 5 to 7, mornings!"));
    const both = [screen.getByRole("button", { name: "Reply" }), screen.getByRole("button", { name: "AI reply" })];
    for (const b of both) expect(b.className).toContain("min-h-10");
    expect(both[0].parentElement).toBe(both[1].parentElement);
    expect(both[0].parentElement?.className).toContain("flex-wrap");
  });

  test("AI reply tags the message, then runs AI draft for the open chat once", async () => {
    const { call, refetch } = setup();
    fireEvent.click(await screen.findByText("Jan 5 to 7, mornings!"));
    fireEvent.click(screen.getByRole("button", { name: "AI reply" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("draft_start", { id: "maya-torres-2027-01", chat: "g1" }));
    expect(call).toHaveBeenCalledWith("booking_patch", {
      id: "maya-torres-2027-01",
      patch: { reply_to: { from_me: false, at: "2026-12-18T04:02:00.000Z", kind: "text", text: "Jan 5 to 7, mornings!", chat: "g1" } },
    });
    const order = call.mock.calls.map((c) => c[0]).filter((m) => m === "booking_patch" || m === "draft_start");
    expect(order).toEqual(["booking_patch", "draft_start"]);
    expect(refetch).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "AI reply" })).toBeNull();
  });

  test("a tag that fails to save starts no AI draft", async () => {
    const { call, report } = setup({
      patch: () => {
        throw new Error("Couldn't save");
      },
    });
    fireEvent.click(await screen.findByText("Jan 5 to 7, mornings!"));
    fireEvent.click(screen.getByRole("button", { name: "AI reply" }));
    await waitFor(() => expect(report).toHaveBeenCalled());
    expect(call).not.toHaveBeenCalledWith("draft_start", expect.anything());
  });

  test("no AI reply on a sample booking, or while a draft is being written", async () => {
    setup({ extra: "sample: true\n" });
    fireEvent.click(await screen.findByText("Jan 5 to 7, mornings!"));
    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "AI reply" })).toBeNull();
    cleanup();
    setup({ job: { running: true, error: null } });
    fireEvent.click(await screen.findByText("Jan 5 to 7, mornings!"));
    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "AI reply" })).toBeNull();
  });
});

describe("Review Focus 1: a draft written while the instructor types", () => {
  const rowWith = (draft: string, updated: string) => file(`draft: ${JSON.stringify(draft)}\nupdated: "${updated}"\n`);
  function mount(first: ReturnType<typeof file>, patch: (input: unknown) => unknown) {
    const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
      if (method === "chat_read") return CHAT;
      if (method === "booking_patch") return patch(input);
      return null;
    });
    const report = vi.fn();
    const props = { rpc: { call } as never, report, refetch: vi.fn(), view: "chat" as const, go: vi.fn() };
    const r = render(<BookingDetail rules={TEST_RULES} place={PLACE} row={first as never} {...props} />);
    const again = (row: ReturnType<typeof file>) => r.rerender(<BookingDetail rules={TEST_RULES} place={PLACE} row={row as never} {...props} />);
    return { call, report, again };
  }

  test("his typing stays while a new draft lands; leaving the box sends the draft he started from, and a refusal shows the latest", async () => {
    const { call, report, again } = mount(rowWith("Got it", "2026-12-20T10:00:00Z"), () => {
      throw new Error("This booking changed while you were editing. Your change was not saved; the page now shows the latest.");
    });
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Mine" } });
    again(rowWith("From Dispatch", "2026-12-20T10:00:05Z"));
    expect(box.value).toBe("Mine");
    fireEvent.blur(box);
    await waitFor(() => expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { draft: "Mine", draft_chat: "g1" }, baseDraft: "Got it" }));
    await waitFor(() => expect(report).toHaveBeenCalled());
    await waitFor(() => expect(box.value).toBe("From Dispatch"));
  });

  test("a draft written in the same second as his save shows once he is not editing", async () => {
    const saved = rowWith("Mine", "2026-12-20T10:00:00Z");
    const { again } = mount(rowWith("Got it", "2026-12-20T09:00:00Z"), () => saved);
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Mine" } });
    fireEvent.blur(box);
    await waitFor(() => expect(box.value).toBe("Mine"));
    await act(async () => {});
    again(rowWith("From Dispatch", "2026-12-20T10:00:00Z"));
    await waitFor(() => expect(box.value).toBe("From Dispatch"));
  });
});

describe("another client in the draft", () => {
  test("the box shows the amber line, hidden while typing", () => {
    const row = file('draft: "Hi"\n');
    row.otherClientWarning = "This draft mentions another client: Lena Fischer";
    const call = vi.fn(async (method: string) => (method === "chat_read" ? CHAT : null));
    render(<BookingDetail rules={TEST_RULES} place={PLACE} row={row as never} rpc={{ call } as never} report={vi.fn()} refetch={vi.fn()} view="chat" go={vi.fn()} />);
    expect(screen.getByText("This draft mentions another client: Lena Fischer").getAttribute("role")).toBe("note");
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Hi there" } });
    expect(screen.queryByText("This draft mentions another client: Lena Fischer")).toBeNull();
  });
});

describe("chat tabs (2f)", () => {
  const MAYA = { id: "g1", name: "Maya Torres", whatsapp: "+15550100101", level: null };
  const DANIEL = { id: "g2", name: "Daniel Kim", whatsapp: "+15550100177", level: null };
  const GROUP = `groups: [{"id":"c1","jid":"120363000001@g.us","name":"Zermatt Jan"}]\n`;
  const make = (extra: string, guests: unknown[] = [MAYA, DANIEL]) =>
    pb(
      "maya-torres-2027-01",
      `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: "+15550100101"\nsport: "ski"\nguests: ${JSON.stringify(guests)}\nslots: []\n${extra}---\n\n## Notes\n`,
    );
  const GROUP_CHAT = {
    ...CHAT,
    chat: "c1",
    members: ["Nino", "Luka"],
    messages: [
      { id: 11, fromMe: false, at: "2027-01-09T13:40:00.000Z", kind: "text", text: "Thanks for today!", author: "Nino" },
      { id: 12, fromMe: false, at: "2027-01-09T13:52:00.000Z", kind: "text", text: "Photos please", author: "Luka" },
      { id: 13, fromMe: true, at: "2027-01-09T14:05:00.000Z", kind: "text", text: "Sending them tonight", author: null },
    ],
  };
  type Over = { read?: (chat: string | undefined) => unknown; counts?: Record<string, number>; groups?: unknown; patch?: (input: unknown) => unknown; unlink?: (input: unknown) => unknown };
  function mount(b: ReturnType<typeof make>, over: Over = {}) {
    const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
      const chat = (input as { chat?: string } | undefined)?.chat;
      if (method === "chat_read") return over.read ? over.read(chat) : { ...CHAT, chat: chat ?? "g1", members: [] };
      if (method === "chat_counts") return { counts: over.counts ?? {} };
      if (method === "chat_use") return b;
      if (method === "groups_find") return over.groups ?? { groups: [], note: null };
      if (method === "group_link") return b;
      if (method === "group_unlink") return over.unlink ? over.unlink(input) : b;
      if (method === "booking_patch") return over.patch ? over.patch(input) : b;
      if (method === "send_check") return { available: { kind: "send", hostId: "host_air", mac: "MacBook Air" }, locked: null, latest: null };
      if (method === "photo_get") return { photo: null };
      return null;
    });
    const report = vi.fn();
    const refetch = vi.fn();
    render(<BookingDetail rules={TEST_RULES} place={PLACE} row={b as never} rpc={{ call } as never} report={report} refetch={refetch} view="chat" go={vi.fn()} />);
    return { call, report, refetch };
  }
  const tabs = () => within(screen.getByRole("tablist", { name: "Chats" })).getAllByRole("tab");
  const tab = (name: RegExp) => within(screen.getByRole("tablist", { name: "Chats" })).getByRole("tab", { name });

  test("old booking shows one tab and the chat as before", async () => {
    const old = pb("old-2027-01", `---\nformat: 2\nclient: "Maya"\nwhatsapp: "+15550100101"\nsport: "ski"\nslots: []\ndraft: "Hi Maya"\n---\n`);
    const { call } = mount(old);
    expect(tabs().map((t) => t.textContent)).toEqual(["Maya"]);
    expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "+ Chat" })).toBeTruthy();
    expect(await screen.findByText("Hi Jay! Teaching in January?")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("Hi Maya");
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.queryByText(/Draft waiting/)).toBeNull();
    expect(call).toHaveBeenCalledWith("chat_read", { id: "old-2027-01", chat: "g1" });
    expect(call).not.toHaveBeenCalledWith("chat_use", expect.anything());
  });

  test("a sample booking has no tab row", () => {
    const sample = pb("sample-2027-01", `---\nformat: 2\nclient: "Maya"\nwhatsapp: "+15550100101"\nsport: "ski"\nguests: [${JSON.stringify(MAYA)}]\nslots: []\nsample: true\n---\n`);
    mount(sample);
    expect(screen.queryByRole("tablist", { name: "Chats" })).toBeNull();
  });

  test("tapping a tab calls chat_use and reads that chat", async () => {
    const { call } = mount(make(""));
    await screen.findByText("Hi Jay! Teaching in January?");
    expect(tabs().map((t) => t.textContent)).toEqual(["Maya Torres", "Daniel Kim"]);
    fireEvent.click(tab(/Daniel Kim/));
    expect(tab(/Daniel Kim/).getAttribute("aria-selected")).toBe("true");
    expect(tab(/Maya Torres/).getAttribute("aria-selected")).toBe("false");
    await waitFor(() => expect(call).toHaveBeenCalledWith("chat_use", { id: "maya-torres-2027-01", chat: "g2" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("chat_read", { id: "maya-torres-2027-01", chat: "g2" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("send_check", { id: "maya-torres-2027-01", chat: "g2" }));
    expect(screen.getByRole("textbox", { name: "Message" }).getAttribute("placeholder")).toBe("Message Daniel");
  });

  test("a refused chat_use is reported and the page refetches", async () => {
    const { call, report, refetch } = mount(make(""));
    call.mockImplementation(async (method: string) => {
      if (method === "chat_use") throw new Error("No chat g2 on this booking");
      if (method === "chat_read") return CHAT;
      if (method === "chat_counts") return { counts: {} };
      return null;
    });
    fireEvent.click(tab(/Daniel Kim/));
    await waitFor(() => expect(report).toHaveBeenCalled());
    expect(refetch).toHaveBeenCalled();
    await waitFor(() => expect(tab(/Maya Torres/).getAttribute("aria-selected")).toBe("true"));
  });

  test("group messages show the writer's name", async () => {
    mount(make(`${GROUP}chat: "c1"\n`), { read: () => GROUP_CHAT });
    const list = await screen.findByRole("list", { name: "Messages" });
    const nino = within(list).getByText("Nino");
    const luka = within(list).getByText("Luka");
    expect(nino.className).toMatch(/text-\w+-700/);
    expect(nino.className).toMatch(/dark:text-\w+-300/);
    expect(nino.className).not.toBe(luka.className);
    // the instructor's own message has no name.
    const mine = within(list).getAllByRole("listitem").find((li) => li.getAttribute("data-kind") === "mine")!;
    expect(mine.querySelector("[data-author]")).toBeNull();
    expect(tab(/Zermatt Jan/).getAttribute("aria-selected")).toBe("true");
  });

  test('group tab shows "Sends to the group: you, Nino, Luka." and Send, with Copy text in the + menu', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mount(make(`${GROUP}chat: "c1"\ndraft: "See you all at 10"\ndraft_chat: "c1"\n`), { read: () => GROUP_CHAT });
    expect(await screen.findByText("Sends to the group: you, Nino, Luka.")).toBeTruthy();
    expect(screen.queryByText(/Sending in groups comes next/)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message" }).getAttribute("placeholder")).toBe("Message the group");
    fireEvent.click(screen.getByRole("button", { name: "More: AI draft, Agent, Copy text, Photo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Copy text/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("See you all at 10"));
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open in WhatsApp" })).toBeNull();
  });

  test('on a tab that isn\'t the draft\'s chat the box is empty with "Draft waiting in Zermatt Jan"; tapping it switches tab', async () => {
    const { call } = mount(make(`${GROUP}draft: "Hi all"\ndraft_chat: "c1"\n`));
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(tab(/Maya Torres/).getAttribute("aria-selected")).toBe("true");
    expect(box.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Draft waiting in Zermatt Jan" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("chat_use", { id: "maya-torres-2027-01", chat: "c1" }));
    expect(tab(/Zermatt Jan/).getAttribute("aria-selected")).toBe("true");
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("Hi all");
    expect(screen.queryByText(/Draft waiting/)).toBeNull();
  });

  test('typing on another tab shows "This replaces the draft for Zermatt Jan" before saving', async () => {
    const { call } = mount(make(`${GROUP}draft: "Hi all"\ndraft_chat: "c1"\n`));
    const box = screen.getByRole("textbox", { name: "Message" });
    expect(screen.queryByText("This replaces the draft for Zermatt Jan")).toBeNull();
    fireEvent.change(box, { target: { value: "Just you, Maya" } });
    expect(screen.getByText("This replaces the draft for Zermatt Jan")).toBeTruthy();
    expect(call).not.toHaveBeenCalledWith("booking_patch", expect.anything());
    fireEvent.blur(box);
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { draft: "Just you, Maya", draft_chat: "g1" }, baseDraft: "Hi all" }),
    );
  });

  test("a draft for a chat with no tab (the lead has no number) waits there too: empty box, no tap, the replace line before saving", async () => {
    const noNumber = { ...MAYA, whatsapp: null };
    const b = pb(
      "maya-torres-2027-01",
      `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: null\nsport: "ski"\nguests: ${JSON.stringify([noNumber, DANIEL])}\nslots: []\ndraft: "Hi Maya"\n---\n\n## Notes\n`,
    );
    const { call } = mount(b);
    expect(tabs().map((t) => t.textContent)).toEqual(["Daniel Kim"]);
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(box.value).toBe("");
    const waiting = screen.getByText("Draft waiting in Maya Torres");
    expect(waiting.closest("button")).toBeNull();
    fireEvent.change(box, { target: { value: "Hi Daniel" } });
    expect(screen.getByText("This replaces the draft for Maya Torres")).toBeTruthy();
    expect(screen.queryByText("Draft waiting in Maya Torres")).toBeNull();
    fireEvent.blur(box);
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { draft: "Hi Daniel", draft_chat: "g2" }, baseDraft: "Hi Maya" }),
    );
  });

  test("final review C1: a draft whose chat isn't on the booking waits in no tab, and a save moves it to the tab it is saved in", async () => {
    const { call } = mount(make(`${GROUP}draft: "Hi all"\ndraft_chat: "c7"\n`));
    const GONE = "Draft waiting in a chat no longer on this booking";
    expect(tab(/Maya Torres/).getAttribute("aria-selected")).toBe("true");
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByText(GONE).closest("button")).toBeNull();
    fireEvent.click(tab(/Daniel Kim/));
    await waitFor(() => expect(tab(/Daniel Kim/).getAttribute("aria-selected")).toBe("true"));
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(box.value).toBe("");
    expect(screen.getByText(GONE)).toBeTruthy();
    fireEvent.change(box, { target: { value: "Hi Daniel" } });
    expect(screen.getByText("This replaces the draft for a chat no longer on this booking")).toBeTruthy();
    fireEvent.blur(box);
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { draft: "Hi Daniel", draft_chat: "g2" }, baseDraft: "Hi all" }),
    );
  });

  test("final review I1: a tab tap right after typing saves the box first, then switches", async () => {
    const b = make(`draft: "Hi Maya"\n`);
    let release: () => void = () => undefined;
    const { call } = mount(b, { patch: () => new Promise((r) => (release = () => r(b))) });
    const box = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Typed, not saved yet" } });
    // On a phone the box loses focus and the tab is tapped in the same moment.
    fireEvent.blur(box);
    fireEvent.click(tab(/Daniel Kim/));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { draft: "Typed, not saved yet", draft_chat: "g1" }, baseDraft: "Hi Maya" }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(call.mock.calls.filter((c) => c[0] === "chat_use")).toHaveLength(0);
    expect(call.mock.calls.filter((c) => c[0] === "booking_patch")).toHaveLength(1);
    release();
    await waitFor(() => expect(call).toHaveBeenCalledWith("chat_use", { id: "maya-torres-2027-01", chat: "g2" }));
    expect(tab(/Daniel Kim/).getAttribute("aria-selected")).toBe("true");
  });

  test("final review I1: a tab tap with unsaved typing and no blur saves first too; a refused save stays on the tab", async () => {
    const b = make(`draft: "Hi Maya"\n`);
    const { call, report } = mount(b, {
      patch: () => {
        throw new Error("Couldn't reach bb");
      },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Mine" } });
    fireEvent.click(tab(/Daniel Kim/));
    await waitFor(() => expect(report).toHaveBeenCalled());
    expect(call).toHaveBeenCalledWith("booking_patch", { id: "maya-torres-2027-01", patch: { draft: "Mine", draft_chat: "g1" }, baseDraft: "Hi Maya" });
    expect(call.mock.calls.filter((c) => c[0] === "chat_use")).toHaveLength(0);
    expect(tab(/Maya Torres/).getAttribute("aria-selected")).toBe("true");
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("Mine");
  });

  test('a tab with no chat shows "No messages yet. Send starts the chat." and Send; Open in WhatsApp stays in the + menu (2f part 2)', async () => {
    mount(make(`chat: "g2"\n`), { read: (chat) => ({ ...CHAT, state: "not-found", note: "No WhatsApp chat with +15550100177 on the MacBook Air.", messages: [], total: 0, chat, members: [] }) });
    expect(await screen.findByText("No messages yet. Send starts the chat.")).toBeTruthy();
    expect(screen.queryByText(/No WhatsApp chat with/)).toBeNull();
    expect(screen.queryByText("Open in WhatsApp starts the chat.")).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open in WhatsApp" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Hi Daniel" } });
    fireEvent.click(screen.getByRole("button", { name: "More: AI draft, Agent, Open in WhatsApp, Photo" }));
    expect(screen.getByRole("menuitem", { name: /Open in WhatsApp/ }).getAttribute("href")).toBe("https://wa.me/15550100177?text=Hi%20Daniel");
  });

  test("the reply quote shows only on its own chat's tab", async () => {
    mount(make(`draft: "Sure"\nreply_to: {"from_me":false,"at":"2026-12-18T04:02:00.000Z","kind":"text","text":"Jan 5 to 7, mornings!","chat":"g2"}\n`));
    expect(screen.queryByRole("group", { name: "Replying to" })).toBeNull();
    fireEvent.click(tab(/Daniel Kim/));
    const bar = await screen.findByRole("group", { name: "Replying to" });
    expect(within(bar).getByText("Daniel")).toBeTruthy();
  });

  test("Reply on a tab tags that chat", async () => {
    const { call } = mount(make(`chat: "g2"\n`));
    fireEvent.click(await screen.findByText("Jan 5 to 7, mornings!"));
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("booking_patch", {
        id: "maya-torres-2027-01",
        patch: { reply_to: { from_me: false, at: "2026-12-18T04:02:00.000Z", kind: "text", text: "Jan 5 to 7, mornings!", chat: "g2" } },
      }),
    );
  });

  test("+ Chat lists groups_find results; Link calls group_link", async () => {
    const found = {
      groups: [
        { jid: "120363000009@g.us", name: "Zermatt Jan", members: ["Nino", "Luka"], memberCount: 2, lastAt: "2027-01-09T14:05:00.000Z" },
        { jid: "120363000010@g.us", name: "Bristol climbing", members: ["Luka", "A", "B", "C", "D", "E"], memberCount: 11, lastAt: "2026-12-03T10:00:00.000Z" },
      ],
      note: null,
    };
    const { call, refetch } = mount(make(""), { groups: found });
    fireEvent.click(screen.getByRole("button", { name: "+ Chat" }));
    const sheet = await screen.findByRole("region", { name: "Add a chat to this booking" });
    await waitFor(() => expect(call).toHaveBeenCalledWith("groups_find", { id: "maya-torres-2027-01" }));
    const rows = await within(sheet).findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Zermatt Jan");
    expect(rows[0].textContent).toContain("You, Nino, Luka");
    expect(rows[1].textContent).toContain("You, Luka, A, B, C, D, E and 5 others");
    fireEvent.click(within(rows[0]).getByRole("button", { name: "Link Zermatt Jan" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("group_link", { id: "maya-torres-2027-01", jid: "120363000009@g.us", name: "Zermatt Jan" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Add a chat to this booking" })).toBeNull());
    expect(refetch).toHaveBeenCalled();
  });

  test("+ Chat with nothing shared says so and closes", async () => {
    mount(make(""), { groups: { groups: [], note: "Couldn't read the MacBook Pro (offline), so some groups may be missing." } });
    fireEvent.click(screen.getByRole("button", { name: "+ Chat" }));
    expect(await screen.findByText(/No WhatsApp groups with this booking's people/)).toBeTruthy();
    expect(screen.getByText("Couldn't read the MacBook Pro (offline), so some groups may be missing.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Add a chat to this booking" })).toBeNull();
  });

  test("counts show on other tabs", async () => {
    const { call } = mount(make(GROUP), { counts: { g2: 3, c1: 0 } });
    await waitFor(() => expect(call).toHaveBeenCalledWith("chat_counts", { id: "maya-torres-2027-01" }));
    await waitFor(() => expect(within(tab(/Daniel Kim/)).getByText("3")).toBeTruthy());
    expect(tab(/Zermatt Jan/).textContent).toBe("Zermatt Jan");
    expect(tab(/Maya Torres/).textContent).toBe("Maya Torres");
  });

  test("a past person's tab is faded and comes last; sending there is allowed", async () => {
    const PAST = `past_guests: [{"id":"g3","name":"Nino","whatsapp":"+999555000003"}]\n`;
    mount(make(PAST));
    expect(tabs().map((t) => t.textContent)).toEqual(["Maya Torres", "Daniel Kim", "Nino"]);
    expect(tab(/Nino/).className).toMatch(/opacity-60/);
    expect(tab(/Daniel Kim/).className).not.toMatch(/opacity-60/);
    cleanup();
    mount(make(`${PAST}chat: "g3"\ndraft: "Hi Nino"\ndraft_chat: "g3"\n`));
    expect(tab(/Nino/).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false));
  });

  test("unlink: ... offers Unlink this group, confirmed in the page; a draft there needs a second, forced tap", async () => {
    const { call, refetch } = mount(make(`${GROUP}chat: "c1"\n`), {
      read: () => GROUP_CHAT,
      unlink: (input) => {
        if ((input as { force?: boolean }).force !== true) throw new Error("There is a draft for this group");
        return make("");
      },
    });
    expect(screen.queryByRole("button", { name: "Unlink this group" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More for this group" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unlink this group" }));
    const ask = screen.getByRole("alertdialog", { name: "Unlink Zermatt Jan?" });
    // The chat strip folds with the booking's header; the question holds it open, and it is not part of the strip's row.
    const strip = screen.getByRole("tablist", { name: "Chats" }).closest(".navi")!;
    expect(strip.hasAttribute("data-keepnav")).toBe(true);
    expect(screen.getByRole("textbox", { name: "Message" }).closest(".navi")).toBeNull();
    fireEvent.click(within(ask).getByRole("button", { name: "Unlink" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("group_unlink", { id: "maya-torres-2027-01", chat: "c1" }));
    expect(await screen.findByText("There is a draft for this group")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unlink and delete the draft" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("group_unlink", { id: "maya-torres-2027-01", chat: "c1", force: true }));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(strip.hasAttribute("data-keepnav")).toBe(false);
  });

  test("switching from a not-found group tab to a person tab clears the group's note; a late read for the group is dropped", async () => {
    const NOT_FOUND = { ...CHAT, state: "not-found", note: "This group wasn't found on either Mac", messages: [], total: 0, chat: "c1", members: [] };
    let late: (v: unknown) => void = () => undefined;
    let groupReads = 0;
    mount(make(`${GROUP}chat: "c1"\n`), {
      read: (chat) => {
        if (chat !== "c1") return { ...CHAT, chat, members: [] };
        groupReads += 1;
        // The first group read answers at once; the second answers only after the instructor has left the group again.
        return groupReads === 1 ? NOT_FOUND : new Promise((r) => (late = r));
      },
    });
    expect(await screen.findByText("This group wasn't found on either Mac")).toBeTruthy();
    expect(screen.getAllByLabelText("WhatsApp chat")).toHaveLength(1);
    fireEvent.click(tab(/Maya Torres/));
    expect(screen.queryByText("This group wasn't found on either Mac")).toBeNull();
    expect(await screen.findByText("Hi Jay! Teaching in January?")).toBeTruthy();
    expect(screen.getAllByLabelText("WhatsApp chat")).toHaveLength(1);
    expect(screen.queryByText("This group wasn't found on either Mac")).toBeNull();
    // Back to the group (its read hangs), then away again before it answers.
    fireEvent.click(tab(/Zermatt Jan/));
    await waitFor(() => expect(groupReads).toBe(2));
    fireEvent.click(tab(/Maya Torres/));
    expect(await screen.findByText("Hi Jay! Teaching in January?")).toBeTruthy();
    // The group read still on its way when the instructor switched lands now: it must not show.
    late({ ...GROUP_CHAT, messages: [{ id: 99, fromMe: false, at: "2027-01-09T13:40:00.000Z", kind: "text", text: "Late group message", author: "Nino" }] });
    await act(async () => {});
    expect(screen.queryByText("Late group message")).toBeNull();
    expect(screen.getByText("Hi Jay! Teaching in January?")).toBeTruthy();
  });

  test("useChat: a new chat key drops the last chat's view at once and ignores its late answer", async () => {
    let slow: (v: unknown) => void = () => undefined;
    const call = vi.fn((_m: string, input: { chat?: string }) => (input.chat === "c1" ? new Promise((r) => (slow = r)) : Promise.resolve({ ...CHAT, chat: input.chat, members: [] })));
    const seen: string[] = [];
    const rpc = { call } as never;
    function Probe({ chat }: { chat: string }) {
      const { load } = useChat(rpc, "maya-torres-2027-01", chat);
      const v = load.state === "failed" ? null : load.view;
      seen.push(`${chat}:${load.state}:${v?.chat ?? "none"}`);
      return null;
    }
    const r = render(<Probe chat="g1" />);
    await waitFor(() => expect(seen.at(-1)).toBe("g1:done:g1"));
    r.rerender(<Probe chat="c1" />);
    expect(seen.at(-1)).toBe("c1:loading:none");
    r.rerender(<Probe chat="g2" />);
    await waitFor(() => expect(seen.at(-1)).toBe("g2:done:g2"));
    slow({ ...CHAT, chat: "c1", members: [] });
    await act(async () => {});
    expect(seen.at(-1)).toBe("g2:done:g2");
    expect(seen.some((x) => x.startsWith("c1:") && !x.endsWith(":none"))).toBe(false);
  });

  test("pills are slim (32 px, 13 px text) with a 40 px tap area; so are + Chat and ...", () => {
    mount(make(`${GROUP}chat: "c1"\n`), { read: () => GROUP_CHAT, counts: {} });
    const slim = (el: HTMLElement) => {
      const c = el.className.split(/\s+/);
      expect(c).toContain("h-8");
      expect(c).toContain("relative");
      // The invisible hit area: 4 px above and below the 32 px pill.
      expect(c).toContain("after:-inset-y-1");
      expect(c).not.toContain("min-h-10");
    };
    for (const t of tabs()) {
      slim(t);
      expect(t.className.split(/\s+/)).toContain("text-[13px]");
    }
    slim(screen.getByRole("button", { name: "+ Chat" }));
    const more = screen.getByRole("button", { name: "More for this group" });
    expect(more.className.split(/\s+/)).toContain("size-8");
    expect(more.className.split(/\s+/)).toContain("after:-inset-1");
  });

  test("on a person tab there is no unlink button", () => {
    mount(make(GROUP));
    expect(screen.queryByRole("button", { name: "More for this group" })).toBeNull();
  });
});

describe("WhatsApp off (no Mac set)", () => {
  test("the chat says WhatsApp reading is off; the box has Copy text and Open in WhatsApp, and no Send", async () => {
    const { call } = setup({ off: true });
    expect(await screen.findByText(OFF_WORDS)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("Got it, thanks Maya!");
    const open = screen.getByRole("link", { name: "Open in WhatsApp" }) as HTMLAnchorElement;
    expect(open.href).toContain("wa.me/15550100101");
    expect(open.href).toContain(encodeURIComponent("Got it, thanks Maya!"));
    expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
    expect(screen.queryByText(/Checking the Macs/)).toBeNull();
    const asked = call.mock.calls.map((c) => c[0]);
    expect(asked).not.toContain("send_check");
    expect(asked).not.toContain("chat_counts");
  });

  test("Copy text copies the box", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup({ off: true });
    await screen.findByText(OFF_WORDS);
    fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Got it, thanks Maya!"));
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  test("the + menu has Copy text too", async () => {
    setup({ off: true });
    await screen.findByText(OFF_WORDS);
    fireEvent.click(screen.getByRole("button", { name: /^More/ }));
    expect(screen.getByRole("menuitem", { name: /Copy text/ })).toBeTruthy();
  });

  test("+ Chat has no Make group and looks for no groups", async () => {
    const { call } = setup({ off: true });
    await screen.findByText(OFF_WORDS);
    fireEvent.click(screen.getByRole("button", { name: "+ Chat" }));
    expect(await screen.findByText(OFF_WORDS)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Make a new WhatsApp group/ })).toBeNull();
    expect(call.mock.calls.map((c) => c[0])).not.toContain("groups_find");
  });
});
