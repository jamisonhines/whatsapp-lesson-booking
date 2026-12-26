// @vitest-environment jsdom
// The edit hook: a save that lands a lesson on a time with heads-up lines sets
// `landed`, which Keep it closes and Undo takes back.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Rpc } from "../app";
import type { Booking } from "../server";
import { CHANGED_MEANWHILE } from "../src/booking";
import type { HeadsUpLine } from "../src/headsup";
import { partHash, updateLesson } from "../src/lessons";
import { useBookingEdit } from "../ui/useBookingEdit";
import { TEST_RULES } from "./helpers/rules";

afterEach(cleanup);

const LINE: HeadsUpLine = { kind: "same-time", text: "Anna has a lesson at 12:00", bookingId: "anna-2027-01" };
const UNCHECKED: HeadsUpLine = { kind: "unchecked", text: "Couldn't check your calendar" };

const booking = (over: Partial<Booking> = {}): Booking =>
  ({
    id: "maya-2027-01",
    client: "Maya",
    whatsapp: null,
    guests: [{ id: "g1", name: "Maya", whatsapp: null, level: null }],
    slots: [{ id: "l1", date: "2027-01-05", start: "10:00", status: "booked", sport: "ski", guests: ["g1"] }],
    past_guests: [],
    headsUp: {},
    legacy: false,
    ...over,
  }) as Booking;

type Sent = { id: string; patch: Partial<Booking>; baseHash: string };

/** The server: saves the patch and answers with `lines` for l1. */
function mount(lines: HeadsUpLine[], row: Booking = booking()) {
  let stored = row;
  const server = { lines, refuse: null as string | null };
  const call = vi.fn(async (_method: string, input: Sent) => {
    if (server.refuse !== null) throw new Error(server.refuse);
    stored = { ...stored, ...input.patch, headsUp: server.lines.length > 0 ? { l1: server.lines } : {} };
    return stored;
  });
  const report = vi.fn();
  const refetch = vi.fn();
  const rpc = { call } as unknown as Rpc;
  const hook = renderHook((props: { row: Booking }) => useBookingEdit({ row: props.row, rules: TEST_RULES, rpc, report, refetch }), { initialProps: { row } });
  const move = (start: string) => act(() => hook.result.current.save((p) => updateLesson(p, "l1", { start }, TEST_RULES)));
  return { ...hook, call, report, refetch, server, move, row };
}

describe("landed", () => {
  test("a save that lands a lesson with lines sets landed; one with no lines does not", async () => {
    const t = mount([LINE]);
    await t.move("12:00");
    expect(t.result.current.landed).toMatchObject({ lessonId: "l1", moved: true, lines: [LINE] });
    expect(t.result.current.landed?.before.slots[0].start).toBe("10:00");
    expect(t.result.current.landed?.saved.slots[0].start).toBe("12:00");

    // The list read that follows the save keeps the pop-up open.
    t.rerender({ row: { ...t.result.current.cur } });
    expect(t.result.current.landed).not.toBeNull();

    // A newer save replaces it.
    t.server.lines = [];
    await t.move("15:00");
    expect(t.result.current.landed).toBeNull();
  });

  test("a list with only Couldn't check your calendar does not set landed", async () => {
    const t = mount([UNCHECKED]);
    await t.move("12:00");
    expect(t.result.current.landed).toBeNull();
  });

  test("a save that fails leaves the open one as it was", async () => {
    const t = mount([LINE]);
    await t.move("12:00");
    const open = t.result.current.landed;
    expect(open).toMatchObject({ lessonId: "l1" });
    t.server.refuse = "No connection";
    await t.move("15:00");
    expect(t.result.current.landed).toBe(open);
  });

  test("keep clears landed and sends nothing", async () => {
    const t = mount([LINE]);
    await t.move("12:00");
    act(() => t.result.current.keep());
    expect(t.result.current.landed).toBeNull();
    expect(t.call).toHaveBeenCalledTimes(1);
  });
});

describe("undo", () => {
  test("undo sends the old guests and slots with the saved booking's hash, then clears landed", async () => {
    const t = mount([LINE]);
    await t.move("12:00");
    const saved = t.result.current.landed!.saved;
    let done: boolean | undefined;
    await act(async () => {
      done = await t.result.current.undo();
    });
    expect(done).toBe(true);
    expect(t.call).toHaveBeenLastCalledWith("booking_patch", { id: t.row.id, patch: { guests: t.row.guests, slots: t.row.slots }, baseHash: partHash(saved) });
    expect(t.result.current.landed).toBeNull();
    expect(t.result.current.cur.slots[0].start).toBe("10:00");
  });

  test("undo sends the people taken off when there were any", async () => {
    const past = [{ id: "g2", name: "Ana", whatsapp: null }];
    const t = mount([LINE], booking({ past_guests: past }));
    await t.move("12:00");
    await act(() => t.result.current.undo());
    expect(t.call.mock.lastCall?.[1].patch.past_guests).toEqual(past);
  });

  test("undo refused because the booking changed: reports the words, clears landed, sends nothing else", async () => {
    const t = mount([LINE]);
    await t.move("12:00");
    t.server.refuse = CHANGED_MEANWHILE;
    t.refetch.mockClear();
    let done: boolean | undefined;
    await act(async () => {
      done = await t.result.current.undo();
    });
    expect(done).toBe(false);
    expect(t.report).toHaveBeenCalledTimes(1);
    expect((t.report.mock.calls[0][0] as Error).message).toBe("The booking changed after this, so Undo was not done. Change it on the lesson card.");
    expect(t.result.current.landed).toBeNull();
    expect(t.call).toHaveBeenCalledTimes(2);
    expect(t.refetch).toHaveBeenCalledTimes(1);
  });

  test("the undo save itself never sets landed", async () => {
    const t = mount([LINE]);
    await t.move("12:00");
    await act(() => t.result.current.undo());
    // The server still answers with lines for l1, and l1 has moved back.
    expect(t.result.current.cur.headsUp.l1).toEqual([LINE]);
    expect(t.result.current.landed).toBeNull();
  });

  test("undo waits its turn: refused while another change is saving, and landed stays", async () => {
    const t = mount([LINE]);
    await t.move("12:00");
    let release = () => {};
    t.call.mockImplementationOnce(() => new Promise<Booking>((resolve) => (release = () => resolve(t.result.current.cur))));
    let saving: Promise<boolean> | undefined;
    let done: boolean | undefined;
    await act(async () => {
      saving = t.result.current.saveEmail("maya@example.com");
      done = await t.result.current.undo();
    });
    expect(done).toBe(false);
    expect(t.result.current.landed).not.toBeNull();
    expect(t.call).toHaveBeenCalledTimes(2);
    await act(async () => {
      release();
      await saving;
    });
  });
});
