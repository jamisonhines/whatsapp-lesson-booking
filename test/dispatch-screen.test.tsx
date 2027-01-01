// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { DispatchScreen } from "../ui/DispatchScreen";
import { pb } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const booking = (draft: string | null = null) =>
  pb(
    "snowbox-co-2026-12",
    `---\nformat: 2\nclient: "SNOWBOX.CO"\nwhatsapp: "+999 555 010 559"\nsport: "ski"\nguests: [{"id":"g1","name":"SNOWBOX.CO","whatsapp":"+999 555 010 559","level":null}]\nslots: []\ndraft: ${JSON.stringify(draft)}\n---\n`,
  );

type Turn = { who: "you" | "dispatch"; at: string; text: string };
type Read = { past: Turn[]; live: Turn[]; running: boolean; error: string | null };

function mount(reads: Read[], opts: { send?: (input: unknown) => unknown } = {}) {
  let i = 0;
  const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
    if (method === "dispatch_read") return reads[Math.min(i++, reads.length - 1)];
    if (method === "dispatch_send") return opts.send === undefined ? { thread: "thr_1" } : opts.send(input);
    return null;
  });
  const onBack = vi.fn();
  const refetch = vi.fn();
  const props = { rpc: { call } as never, timeZone: "Asia/Dubai", report: vi.fn(), refetch, onBack };
  const r = render(<DispatchScreen row={booking() as never} {...props} />);
  const again = (draft: string | null) => r.rerender(<DispatchScreen row={booking(draft) as never} {...props} />);
  return { call, onBack, refetch, again };
}

const IDLE: Read = { past: [], live: [], running: false, error: null };

describe("the Agent window", () => {
  test("header: back arrow, client and Dispatch; back goes to the chat", async () => {
    const { onBack } = mount([IDLE]);
    expect(screen.getByRole("heading", { name: "SNOWBOX.CO · Agent" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to the chat" }));
    expect(onBack).toHaveBeenCalled();
  });

  test("past and live turns, a divider per day, You right and Dispatch left, line breaks kept, plain text", async () => {
    mount([
      {
        past: [
          { who: "you", at: "2026-12-19", text: "What did they ask for?" },
          { who: "dispatch", at: "2026-12-19", text: "Two lessons.\nJan 14 and 15." },
        ],
        live: [
          { who: "you", at: "2026-12-20T06:14:00.000Z", text: "<b>bold?</b>" },
          { who: "dispatch", at: "2026-12-20T06:15:00.000Z", text: "Done." },
        ],
        running: false,
        error: null,
      },
    ]);
    const list = await screen.findByRole("list", { name: "Agent conversation" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-kind"))).toEqual(["day", "you", "dispatch", "day", "you", "dispatch"]);
    expect(items[0].textContent).toBe("Dec 19");
    expect(items[3].textContent).toBe("Dec 20");
    expect(items[2].textContent).toContain("Two lessons.\nJan 14 and 15.");
    expect(items[4].textContent).toContain("<b>bold?</b>");
    expect(list.querySelector("b")).toBeNull();
    expect(items[1].className).toContain("justify-end");
    expect(items[2].className).toContain("items-start");
    expect(items[1].innerHTML).toContain("--bubble-out");
    expect(items[2].innerHTML).toContain("--bubble-in");
  });

  test("an empty conversation says what Dispatch is for", async () => {
    mount([IDLE]);
    expect(await screen.findByText(/Ask about this client/)).toBeTruthy();
  });

  test("Send sends the box text, clears the box and reads again", async () => {
    const { call } = mount([IDLE, { ...IDLE, live: [{ who: "you", at: "2026-12-20T06:14:00.000Z", text: "Hi" }], running: true }, IDLE]);
    const box = screen.getByRole("textbox", { name: "Message to Agent" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "  Hi  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send to Agent" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("dispatch_send", { id: "snowbox-co-2026-12", text: "Hi" }));
    await waitFor(() => expect(box.value).toBe(""));
    expect(await screen.findByText("The Agent is thinking...")).toBeTruthy();
    expect(box.disabled).toBe(true);
  });

  test("an empty box does not send", () => {
    const { call } = mount([IDLE]);
    expect((screen.getByRole("button", { name: "Send to Agent" }) as HTMLButtonElement).disabled).toBe(true);
    expect(call).not.toHaveBeenCalledWith("dispatch_send", expect.anything());
  });

  test("a refused send shows the reason in red and keeps the text", async () => {
    mount([IDLE], {
      send: () => {
        throw new Error("The Agent is still answering. Wait for its reply.");
      },
    });
    const box = screen.getByRole("textbox", { name: "Message to Agent" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to Agent" }));
    expect((await screen.findByRole("alert")).textContent).toContain("The Agent is still answering");
    expect(box.value).toBe("Again");
  });

  test("an error from the thread shows in red", async () => {
    mount([{ ...IDLE, error: "The Agent stopped with an error. Send your message again." }]);
    expect((await screen.findByRole("alert")).textContent).toContain("The Agent stopped with an error");
  });

  test("polls every 2 s while running; when the turn ends, the bookings list is fetched again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running = { ...IDLE, live: [{ who: "you" as const, at: "2026-12-20T06:14:00.000Z", text: "Hi" }], running: true };
    const { call, refetch } = mount([running, running, { ...running, running: false, live: [...running.live, { who: "dispatch", at: "2026-12-20T06:15:00.000Z", text: "Done." }] }]);
    await waitFor(() => expect(call.mock.calls.filter((c) => c[0] === "dispatch_read")).toHaveLength(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await waitFor(() => expect(call.mock.calls.filter((c) => c[0] === "dispatch_read").length).toBeGreaterThanOrEqual(3));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(await screen.findByText("Done.")).toBeTruthy();
    const reads = call.mock.calls.filter((c) => c[0] === "dispatch_read").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(call.mock.calls.filter((c) => c[0] === "dispatch_read").length).toBe(reads);
  });

  test("See draft in chat appears when the booking's draft changed while the window was open", async () => {
    const { again, onBack } = mount([IDLE]);
    expect(screen.queryByRole("button", { name: "See draft in chat" })).toBeNull();
    again("Hi! Which time suits you on the 14th?");
    fireEvent.click(screen.getByRole("button", { name: "See draft in chat" }));
    expect(onBack).toHaveBeenCalled();
  });
});

describe("options under the Agent's reply", () => {
  const ASKS = "I read the chat.\n\n```options\nAdd 4 lessons\n- Jan 10 to 13\n[Add them]\n\nSkip Monday\n- 3 lessons\n[Add 3]\n\nAnother price\n- You type it\n[Type the price] Add the 4 at $...\n```";
  const WORDS = "Add 4 lessons\n- Jan 10 to 13";
  const at = "2026-12-20T06:14:00.000Z";
  const asks: Turn = { who: "dispatch", at, text: ASKS };
  const you = (text: string): Turn => ({ who: "you", at, text });
  const live = (...turns: Turn[]): Read => ({ ...IDLE, live: turns });
  const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent).filter((t) => t === "Add them" || t === "Add 3" || t === "Type the price");
  const tap = async (name: RegExp) => fireEvent.click(await screen.findByRole("button", { name }));
  const sent = (call: ReturnType<typeof mount>["call"]) => call.mock.calls.filter(([m]) => m === "dispatch_send").map(([, i]) => (i as { text: string }).text);

  test("each has its title, bullets and button, the first one green; the block itself is not shown", async () => {
    mount([live(asks)]);
    const first = await screen.findByRole("button", { name: "Add them: Add 4 lessons" });
    expect(buttons()).toEqual(["Add them", "Add 3", "Type the price"]);
    expect(first.className).toContain("bg-primary");
    expect(screen.getByRole("button", { name: /^Add 3/ }).className).not.toContain("bg-primary");
    const list = screen.getByRole("list", { name: "Agent conversation" });
    expect(list.textContent).toContain("Jan 10 to 13");
    expect(list.textContent).not.toMatch(/options|```|Add the 4 at/);
  });

  test("a tap sends the card's words; the picked one stays without a button, and the bubble says its title", async () => {
    const { call } = mount([live(asks), live(asks), { ...live(asks, you(WORDS)), running: true }]);
    await tap(/^Add them/);
    await waitFor(() => expect(sent(call)).toEqual([WORDS]));
    expect(call).toHaveBeenCalledWith("dispatch_send", { id: "snowbox-co-2026-12", text: WORDS, tap: true });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Add 4 lessons");
    await waitFor(() => expect(document.querySelector("[data-kind=you]")?.textContent).toBe("You: Add 4 lessons"));
    expect(buttons()).toEqual([]);
    expect(screen.getByRole("group", { name: "Add 4 lessons" }).hasAttribute("inert")).toBe(false);
    expect(document.querySelector("[aria-label='Skip Monday']")?.hasAttribute("inert")).toBe(true);
    expect(screen.getByText("The Agent is thinking...")).toBeTruthy();
  });

  test("a second tap while the first is on its way sends nothing", async () => {
    let go = () => {};
    const { call } = mount([live(asks)], { send: () => new Promise((r) => (go = () => r({ thread: "t" }))) });
    const b = await screen.findByRole("button", { name: /^Add them/ });
    fireEvent.click(b);
    fireEvent.click(b);
    await waitFor(() => expect(sent(call)).toHaveLength(1));
    expect(buttons()).toEqual([]);
    await act(async () => go());
    expect(sent(call)).toHaveLength(1);
  });

  test("answered on another page meanwhile: nothing is sent, and that answer shows", async () => {
    const { call } = mount([live(asks), live(asks, you("yes"), { who: "dispatch", at, text: "Added." })]);
    await tap(/^Add them/);
    expect(await screen.findByText("Added.")).toBeTruthy();
    expect(sent(call)).toEqual([]);
    expect(buttons()).toEqual([]);
  });

  test("a refused send says why and brings the buttons back", async () => {
    mount([live(asks)], {
      send: () => {
        throw new Error("No Agent here.");
      },
    });
    await tap(/^Add them/);
    expect((await screen.findByRole("alert")).textContent).toContain("No Agent here.");
    expect(buttons()).toHaveLength(3);
  });

  test("a sentence to finish goes in the box, keeps what was typed, and sends nothing", async () => {
    const { call } = mount([live(asks)]);
    const box = screen.getByRole("textbox", { name: "Message to Agent" }) as HTMLTextAreaElement;
    await tap(/^Type the price/);
    expect(box.value).toBe("Add the 4 at $");
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "Add the 4 at $120" } });
    await tap(/^Type the price/);
    expect(box.value).toBe("Add the 4 at $120");
    expect(sent(call)).toEqual([]);
    expect(buttons()).toHaveLength(3);
  });

  test("a sentence left unfinished goes when another option is tapped; the user's own words stay", async () => {
    for (const [typed, left] of [["", ""], ["120", "Add the 4 at $120"]]) {
      const { call } = mount([live(asks), live(asks), live(asks, you(WORDS))]);
      const box = screen.getByRole("textbox", { name: "Message to Agent" }) as HTMLTextAreaElement;
      await tap(/^Type the price/);
      if (typed !== "") fireEvent.change(box, { target: { value: box.value + typed } });
      await tap(/^Add them/);
      await waitFor(() => expect(sent(call)).toEqual([WORDS]));
      await waitFor(() => expect(box.disabled).toBe(false));
      expect(box.value).toBe(left);
      cleanup();
    }
  });

  test("an older reply: only the picked one is there, and none when the answer was typed", async () => {
    const done: Turn = { who: "dispatch", at, text: "Done." };
    mount([live(asks, you("Add the 4 at $120"), done, asks, you("no thanks"), done)]);
    await screen.findByText("Add the 4 at $120");
    expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Another price"]);
    expect(buttons()).toEqual([]);
  });

  test("the Agent stopped with an error on the answer: the buttons are back", async () => {
    for (const answers of [[you(WORDS)], [you(WORDS), you(WORDS)]]) {
      mount([{ ...live(asks, ...answers), error: "The Agent stopped with an error. Send your message again." }]);
      await screen.findByRole("alert");
      expect(buttons()).toHaveLength(3);
      cleanup();
    }
  });

  test("options that can't be read show as plain text", async () => {
    mount([live({ ...asks, text: "Pick:\n```options\nAdd 4 lessons\n[Add them]\n```" })]);
    expect((await screen.findByText(/Pick:/)).textContent).toContain("Add 4 lessons\n[Add them]");
    expect(buttons()).toEqual([]);
  });
});
