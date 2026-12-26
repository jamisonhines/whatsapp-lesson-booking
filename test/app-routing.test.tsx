// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import type { View } from "../src/route";
import { BookingDetail } from "../ui/BookingDetail";
import { pb, TEST_RULES } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => cleanup());

const row = pb(
  "maya-torres-2027-01",
  `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: "+15550100101"\nsport: "snowboard"\nguests: [{"id":"g1","name":"Maya Torres","whatsapp":"+15550100101","level":null},{"id":"g2","name":"Dan","whatsapp":null,"level":null}]\nslots: [{"id":"l1","date":"2027-01-05","start":"10:00","status":"paid","sport":"snowboard","guests":["g1","g2"]},{"id":"l2","date":"2027-01-06","start":"10:00","status":"booked","sport":"ski","guests":["g1","g2"]},{"id":"l3","date":"2027-01-07","start":"10:00","status":"booked","sport":"snowboard","guests":["g1"],"base":120}]\n---\n\n## Notes\n`,
);

function show(view: View, { back = true, money = false } = {}) {
  const call = vi.fn(async (method: string) => (method === "chat_read" ? { state: "sample", note: "Sample booking: there is no real chat to read.", mac: null, readAt: null, name: null, messages: [], total: 0 } : null));
  const go = vi.fn();
  const onBack = vi.fn();
  render(<BookingDetail rules={TEST_RULES} row={row as never} rpc={{ call } as never} report={vi.fn()} refetch={vi.fn()} view={view} money={money} go={go} onBack={back ? onBack : undefined} />);
  return { go, onBack };
}

describe("BookingDetail switches between the chat and the Lessons, People and Notes tabs", () => {
  test('"<id>" shows the chat; the Lessons tab opens Lessons; there is no money line in the chat panel', () => {
    const { go, onBack } = show("chat");
    expect(screen.getByRole("textbox", { name: "Message" })).toBeTruthy();
    // The chat panel itself: the facts column beside it has its own Money card.
    const chat = within(screen.getByRole("tabpanel"));
    expect(chat.queryByRole("region", { name: "Lessons" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^Lessons/ }));
    expect(go).toHaveBeenLastCalledWith("lessons");
    expect(chat.queryByRole("button", { name: /^Money/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalled();
  });

  test('"<id>/lessons" shows the Lessons tab; the Chat tab goes back to the chat', () => {
    const { go } = show("lessons");
    expect(screen.getByRole("region", { name: "Lessons" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Money/ }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    expect(go).toHaveBeenLastCalledWith("chat");
  });

  test('"<id>/info/money" opens Money', () => {
    show("lessons", { money: true });
    expect(screen.getByRole("button", { name: /^Money/ }).getAttribute("aria-expanded")).toBe("true");
  });

  test.each(["people", "notes"] as const)('"<id>/%s" shows its own tab', (view) => {
    show(view);
    expect(within(screen.getByRole("tabpanel")).getByRole("region", { name: view === "people" ? "People" : "Notes" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });

  test("no Messages or Booking tabs, no Edit button, no status select on the booking (chat tabs are the booking's chats)", () => {
    show("chat");
    expect(screen.queryByRole("tab", { name: /Messages|Booking|Info/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

describe("the Agent opens from the header, the chat's + menu and the Lessons tab's header", () => {
  test("the header's Agent button, + menu Agent and the header on the Lessons tab all go to the dispatch view", () => {
    const { go } = show("chat");
    fireEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(go).toHaveBeenCalledWith("dispatch");
    go.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Agent/ }));
    expect(go).toHaveBeenCalledWith("dispatch");
    cleanup();
    // The old contact page's Agent button is the header's now, on the Lessons tab too.
    const second = show("lessons");
    fireEvent.click(within(document.querySelector(".bline") as HTMLElement).getByRole("button", { name: /Agent/ }));
    expect(second.go).toHaveBeenCalledWith("dispatch");
  });
  test('"<id>/dispatch" shows the Agent window; back goes to the chat', async () => {
    const { go } = show("dispatch");
    expect(await screen.findByRole("heading", { name: /Maya Torres · Agent/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to the chat" }));
    expect(go).toHaveBeenCalledWith("chat");
  });
});
