// @vitest-environment jsdom
// Make group on the page (make-groups Task 6): + Chat's new button, the New WhatsApp group sheet,
// the working line, made (the group opens), and Maybe made with I checked.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { ChatScreen } from "../ui/ChatScreen";
import { forgetPhotos } from "../ui/usePhoto";
import type { CreateRow } from "../src/creates";
import { pb } from "./helpers/rules";

installTestPluginRuntime();
afterEach(() => {
  cleanup();
  forgetPhotos();
  vi.useRealTimers();
});

const GUESTS = [
  { id: "g1", name: "Maya Torres", whatsapp: "+15550100101", level: null },
  { id: "g2", name: "Daniel Kim", whatsapp: "+15550100177", level: null },
  { id: "g3", name: "Sam", whatsapp: null, level: null },
];
const GJID = "120363000000000001@g.us";
const booking = (extra = "") =>
  pb("maya-torres-2027-01", `---\nformat: 2\nclient: "Maya Torres"\nwhatsapp: "+15550100101"\nsport: "ski"\nguests: ${JSON.stringify(GUESTS)}\nslots: []\ndraft: null\n${extra}---\n\n## Notes\n`);
const EMPTY = { state: "ok", note: null, mac: "MacBook Air", readAt: "2026-12-22T10:00:00.000Z", name: "Maya", total: 0, messages: [], chat: "g1", members: [] };
const rowOf = (over: Partial<CreateRow> = {}): CreateRow => ({
  create_id: "gaaaaaaaaaaaaaaaaaaaa",
  booking: "maya-torres-2027-01",
  name: "Maya, Zermatt lessons",
  guests: ["g1", "g2"],
  mac: "MacBook Air",
  hostId: "host_air",
  dry: false,
  state: "handed",
  code: null,
  group_jid: null,
  left_open: false,
  createdAt: new Date().toISOString(),
  ...over,
});

function setup(opts: { check?: CreateRow | null; start?: (input: unknown) => unknown; extra?: string } = {}) {
  let current: CreateRow | null = opts.check ?? null;
  const set = (r: CreateRow | null) => {
    current = r;
  };
  const call = vi.fn(async (method: string, input?: unknown): Promise<unknown> => {
    if (method === "chat_read") return { ...EMPTY, chat: (input as { chat?: string }).chat ?? "g1" };
    if (method === "groups_find") return { groups: [], note: null };
    if (method === "create_check") return { row: current };
    if (method === "create_start") {
      const out = opts.start === undefined ? { row: rowOf() } : opts.start(input);
      if ((out as { row?: CreateRow }).row !== undefined) current = (out as { row: CreateRow }).row;
      return out;
    }
    if (method === "create_checked") {
      current = { ...(current as CreateRow), state: "checked" };
      return { row: current };
    }
    return null;
  });
  const refetch = vi.fn();
  const view = render(<ChatScreen row={booking(opts.extra) as never} rpc={{ call } as never} place={{ name: "Ann", place: "Zermatt", timeZone: "Asia/Dubai" }} report={vi.fn()} refetch={refetch} />);
  return { call, refetch, set, view };
}

const openSheet = async () => {
  fireEvent.click(screen.getByRole("button", { name: "+ Chat" }));
  fireEvent.click(await screen.findByRole("button", { name: "Make a new WhatsApp group" }));
  return screen.findByRole("region", { name: "New WhatsApp group" });
};

describe("Add a chat", () => {
  test("shows Make a new WhatsApp group above the groups, and no longer says to make one on the phone", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "+ Chat" }));
    const btn = await screen.findByRole("button", { name: "Make a new WhatsApp group" });
    expect(btn).toBeTruthy();
    expect(screen.queryByText(/Make a new group on your phone first/)).toBeNull();
  });
});

describe("New WhatsApp group sheet", () => {
  test("name from the lead; You fixed; people with a number ticked; no number greyed with no box; the Mac line", async () => {
    setup();
    await openSheet();
    expect((screen.getByLabelText("Group name") as HTMLInputElement).value).toBe("Maya, Zermatt lessons");
    expect(screen.getByText("You")).toBeTruthy();
    const maya = screen.getByRole("checkbox", { name: "Maya Torres" }) as HTMLInputElement;
    const dan = screen.getByRole("checkbox", { name: "Daniel Kim" }) as HTMLInputElement;
    expect([maya.checked, dan.checked]).toEqual([true, true]);
    expect(screen.queryByRole("checkbox", { name: "Sam" })).toBeNull();
    expect(screen.getByText("no number")).toBeTruthy();
    expect(screen.getByText("Your Mac makes it in WhatsApp. Nothing is sent to anyone.")).toBeTruthy();
  });

  test("unticking everyone, or an empty name, disables Make group", async () => {
    setup();
    await openSheet();
    const make = () => screen.getByRole("button", { name: "Make group" }) as HTMLButtonElement;
    expect(make().disabled).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Maya Torres" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Daniel Kim" }));
    expect(make().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Daniel Kim" }));
    expect(make().disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "   " } });
    expect(make().disabled).toBe(true);
  });

  test("a double tap calls create_start once, with the name and the ticked people; then the working line", async () => {
    const { call } = setup();
    await openSheet();
    fireEvent.click(screen.getByRole("checkbox", { name: "Daniel Kim" }));
    const make = screen.getByRole("button", { name: "Make group" });
    await act(async () => {
      fireEvent.click(make);
      fireEvent.click(make);
    });
    const starts = call.mock.calls.filter((c) => c[0] === "create_start");
    expect(starts).toHaveLength(1);
    expect(starts[0][1]).toEqual({ booking: "maya-torres-2027-01", name: "Maya, Zermatt lessons", guests: ["g1"] });
    expect(await screen.findByText("Making the group, about 30 seconds")).toBeTruthy();
  });

  test("a refusal shows its words and keeps the sheet", async () => {
    setup({
      start: () => {
        throw new Error("MacBook Air locked, MacBook Pro screen off.");
      },
    });
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make group" }));
    });
    expect(await screen.findByText("MacBook Air locked, MacBook Pro screen off.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "New WhatsApp group" })).toBeTruthy();
  });

  test("an old failure does not show; a failure of this tap shows its plain words in the sheet", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { set } = setup({ check: rowOf({ create_id: "gold0000000000000000a", state: "failed", code: "create_off" }) });
    await openSheet();
    expect(screen.queryByText(/isn't set up to make groups/)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make group" }));
    });
    set(rowOf({ state: "failed", code: "name_already_used" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(await screen.findByText("You already have a WhatsApp group with that name. Pick another name.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Make group" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("only a Mac in use: the question, and Make group there confirms that Mac", async () => {
    const { call } = setup({ start: (input) => ((input as { confirm?: string }).confirm === "host_air" ? { row: rowOf() } : { ask: { hostId: "host_air", mac: "MacBook Air", question: "Make the group from the MacBook Air? It takes over WhatsApp for about 30 seconds." } }) });
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make group" }));
    });
    expect(await screen.findByText("Make the group from the MacBook Air? It takes over WhatsApp for about 30 seconds.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    });
    expect(call.mock.calls.filter((c) => c[0] === "create_start").at(-1)?.[1]).toMatchObject({ confirm: "host_air" });
  });
});

describe("after the job is handed", () => {
  test("made: the sheet closes and the page refetches (the server opened the group)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { set, refetch } = setup();
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make group" }));
    });
    await screen.findByText("Making the group, about 30 seconds");
    set(rowOf({ state: "made", group_jid: GJID, finishedAt: new Date().toISOString() }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "New WhatsApp group" })).toBeNull());
    expect(refetch).toHaveBeenCalled();
  });

  test("a reload mid-create shows the working line under the tabs", async () => {
    setup({ check: rowOf({ state: "handed" }) });
    expect(await screen.findByText("Making the group, about 30 seconds")).toBeTruthy();
  });

  test("the open group made by the page shows Group made and no messages", async () => {
    setup({ check: rowOf({ state: "made", group_jid: GJID, finishedAt: "2026-12-22T08:05:00.000Z" }), extra: `groups: [{"id":"c1","jid":"${GJID}","name":"Maya, Zermatt lessons"}]\nchat: "c1"\n` });
    expect(await screen.findByText("Group made 12:05. No messages yet.")).toBeTruthy();
  });
});

describe("Maybe made", () => {
  test("the line, the left open sentence, I checked disabled until the wait is over", async () => {
    setup({ check: rowOf({ state: "unknown", code: "no_result", left_open: true, createdAt: new Date().toISOString() }) });
    const line = await screen.findByText(/^Maybe made from the MacBook Air at \d\d:\d\d\. Check WhatsApp, then tap I checked\.$/);
    expect(line).toBeTruthy();
    expect(screen.getByText("Close the WhatsApp window left open on the MacBook Air.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "I checked" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("after the wait, I checked settles it and opens the Add a chat list", async () => {
    const { call } = setup({ check: rowOf({ state: "unknown", code: "no_result", createdAt: new Date(Date.now() - 7 * 60_000).toISOString() }) });
    const btn = (await screen.findByRole("button", { name: "I checked" })) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(screen.queryByText(/Close the WhatsApp window/)).toBeNull();
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(call.mock.calls.some((c) => c[0] === "create_checked")).toBe(true);
    expect(await screen.findByRole("region", { name: "Add a chat to this booking" })).toBeTruthy();
    expect(screen.queryByText(/^Maybe made/)).toBeNull();
  });
});
