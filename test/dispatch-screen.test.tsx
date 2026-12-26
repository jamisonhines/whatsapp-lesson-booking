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
    expect(items[2].className).toContain("justify-start");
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
