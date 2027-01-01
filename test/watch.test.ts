// The watcher's pure parts: which chats are watched, the newest message across Macs, and which chat is due.
import { describe, expect, test } from "vitest";
import type { Booking } from "../src/booking";
import { draftHash, type DraftSource } from "../src/draft-by";
import { dueChats, mergeNewest, watchedChats, type Handled, type Newest, type WatchedChat } from "../src/auto/watch";
import { pb } from "./helpers/rules";

const ANNA = "+999 555 000001";
const BEN = "+999 555 000002";
const GROUP = "120363000000001@g.us";

type Person = { id: string; name: string; whatsapp: string | null };
type Opts = {
  client?: string;
  guests?: Person[];
  past?: Person[];
  groups?: { id: string; jid: string; name: string }[];
  lessons?: { date: string; status: string }[];
  sample?: boolean;
  created?: string;
  draft?: { text: string; by: DraftSource | null } | null;
};

/** A booking as the store reads it. The first person is the lead, with the booking's number. */
function bk(id: string, o: Opts = {}): Booking {
  const guests = o.guests ?? [{ id: "g1", name: o.client ?? "Anna Smith", whatsapp: ANNA }];
  const lead = guests[0];
  const slots = (o.lessons ?? [{ date: "2027-01-10", status: "requested" }]).map((l, i) => ({ id: `l${i + 1}`, date: l.date, start: "10:00", status: l.status, sport: "ski", guests: ["g1"] }));
  const draft = o.draft ?? null;
  const lines = [
    "---",
    "format: 2",
    `client: ${JSON.stringify(lead.name)}`,
    `whatsapp: ${JSON.stringify(lead.whatsapp)}`,
    'sport: "ski"',
    `guests: ${JSON.stringify(guests.map((g) => ({ ...g, level: null })))}`,
    `slots: ${JSON.stringify(slots)}`,
    `draft: ${JSON.stringify(draft?.text ?? null)}`,
    ...(draft?.by ? [`draft_by: ${JSON.stringify({ by: draft.by, hash: draftHash(draft.text) })}`] : []),
    ...(o.groups ? [`groups: ${JSON.stringify(o.groups)}`] : []),
    ...(o.past ? [`past_guests: ${JSON.stringify(o.past)}`] : []),
    "email: null",
    `sample: ${o.sample ?? false}`,
    `created: ${JSON.stringify(o.created ?? "2026-12-18T08:00:00Z")}`,
    'updated: "2026-12-18T08:00:00Z"',
    "---",
    "",
  ];
  return pb(id, lines.join("\n"));
}

const TODAY = "2026-12-28";

describe("watchedChats", () => {
  test("sample, cancelled and long-paid bookings are not watched", () => {
    const watched = watchedChats(
      [
        bk("sample-2027-01", { sample: true }),
        bk("gone-2027-01", { lessons: [{ date: "2027-01-10", status: "cancelled" }] }),
        bk("paid-2026-12", { lessons: [{ date: "2026-12-10", status: "paid" }] }),
      ],
      TODAY,
    );
    expect(watched).toEqual([]);
  });

  test("paid 10 days ago is still watched", () => {
    const watched = watchedChats([bk("paid-2026-12", { lessons: [{ date: "2026-12-18", status: "paid" }] })], TODAY);
    expect(watched.map((w) => w.bookingId)).toEqual(["paid-2026-12"]);
  });

  test("a guest without a number has no chat", () => {
    const watched = watchedChats(
      [
        bk("anna-2027-01", {
          guests: [
            { id: "g1", name: "Anna Smith", whatsapp: ANNA },
            { id: "g2", name: "Ben Jones", whatsapp: null },
          ],
        }),
      ],
      TODAY,
    );
    expect(watched).toEqual([{ key: "p:999555000001", bookingId: "anna-2027-01", tab: "g1", kind: "person", phone: "999555000001", jid: null }]);
  });

  test("past guests are not watched", () => {
    const watched = watchedChats([bk("anna-2027-01", { past: [{ id: "g2", name: "Ben Jones", whatsapp: BEN }] })], TODAY);
    expect(watched.map((w) => w.tab)).toEqual(["g1"]);
  });

  test("groups are watched by jid", () => {
    const watched = watchedChats([bk("anna-2027-01", { groups: [{ id: "c1", jid: GROUP, name: "Snowpeak group" }] })], TODAY);
    expect(watched).toContainEqual({ key: `g:${GROUP}`, bookingId: "anna-2027-01", tab: "c1", kind: "group", phone: null, jid: GROUP });
  });

  test("shared number goes to the newest booking", () => {
    const watched = watchedChats(
      [
        bk("anna-2027-01", { created: "2026-12-01T08:00:00Z" }),
        bk("anna-2027-02", { created: "2026-12-20T08:00:00Z" }),
        bk("anna-2027-03", { created: "2026-12-10T08:00:00Z" }),
      ],
      TODAY,
    );
    expect(watched.map((w) => [w.key, w.bookingId])).toEqual([["p:999555000001", "anna-2027-02"]]);
  });
});

describe("mergeNewest", () => {
  const readOf = (at: string | null, fromMe: boolean | null, key = "999555000001", partial = false) => ({ chats: [{ key, at, fromMe }], readAt: "2026-12-28T10:00:00.000Z", partial });

  test("mergeNewest takes the newer Mac, a tie the first", () => {
    const newer = mergeNewest([readOf("2026-12-28T09:00:00.000Z", true), null, readOf("2026-12-28T09:05:00.000Z", false)]);
    expect(newer.get("p:999555000001")).toEqual({ at: "2026-12-28T09:05:00.000Z", fromMe: false });
    const tie = mergeNewest([readOf("2026-12-28T09:00:00.000Z", true), readOf("2026-12-28T09:00:00.000Z", false)]);
    expect(tie.get("p:999555000001")).toEqual({ at: "2026-12-28T09:00:00.000Z", fromMe: true });
    const none = mergeNewest([readOf(null, null), readOf("2026-12-28T09:00:00.000Z", false)]);
    expect(none.get("p:999555000001")).toEqual({ at: "2026-12-28T09:00:00.000Z", fromMe: false });
    // His own newest message, also from a Mac that is behind.
    const behind = { chats: [{ key: "999555000001", at: "2026-12-28T08:00:00.000Z", fromMe: true, mineAt: "2026-12-28T08:00:00.000Z" }], readAt: "2026-12-28T10:00:00.000Z", partial: false };
    for (const reads of [[behind, readOf("2026-12-28T09:05:00.000Z", false)], [readOf("2026-12-28T09:05:00.000Z", false), behind]])
      expect(mergeNewest(reads).get("p:999555000001")).toEqual({ at: "2026-12-28T09:05:00.000Z", fromMe: false, mineAt: "2026-12-28T08:00:00.000Z" });
    expect(mergeNewest([readOf(null, null, GROUP)]).get(`g:${GROUP}`)).toEqual({ at: null, fromMe: null });
  });

  test("a partial answer (LID.sqlite not read) is never news", () => {
    expect(mergeNewest([readOf("2026-12-28T09:05:00.000Z", false, "999555000001", true)]).size).toBe(0);
    const merged = mergeNewest([readOf("2026-12-28T09:00:00.000Z", true), readOf("2026-12-28T09:05:00.000Z", false, "999555000001", true)]);
    expect(merged.get("p:999555000001")).toEqual({ at: "2026-12-28T09:00:00.000Z", fromMe: true });
  });
});

describe("dueChats", () => {
  const NOW = new Date("2026-12-28T10:00:00Z");
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
  const anna = bk("anna-2027-01", { groups: [{ id: "c1", jid: GROUP, name: "Snowpeak group" }] });
  const ben = bk("ben-2027-01", { client: "Ben Jones", guests: [{ id: "g1", name: "Ben Jones", whatsapp: BEN }] });
  const A = "p:999555000001";
  const G = `g:${GROUP}`;
  const B = "p:999555000002";

  function run(o: { newest: Record<string, Newest>; handled?: Record<string, Handled>; bookings?: Booking[]; busy?: string[]; quiet?: number }) {
    const bookings = o.bookings ?? [anna, ben];
    const watched: WatchedChat[] = watchedChats(bookings, TODAY);
    return dueChats({
      watched,
      newest: new Map(Object.entries(o.newest)),
      handled: o.handled ?? {},
      bookings: new Map(bookings.map((b) => [b.id, b])),
      now: NOW,
      quietMinutes: o.quiet ?? 2,
      busy: new Set(o.busy ?? []),
    });
  }
  const client = (minutes: number): Newest => ({ at: ago(minutes), fromMe: false });
  const handledAt = (at: string): Handled => ({ at, outcome: "drafted", bookingId: "anna-2027-01", runId: null, reason: null });

  test("client last, 3 minutes old, quiet 2: due", () => {
    const out = run({ newest: { [A]: client(3) } });
    expect(out.due.map((d) => [d.bookingId, d.tab, d.at])).toEqual([["anna-2027-01", "g1", ago(3)]]);
    expect(out.why[A]).toBe("due");
  });

  test("1 minute old: waiting", () => {
    const out = run({ newest: { [A]: client(1) } });
    expect(out.due).toEqual([]);
    expect(out.why[A]).toBe("waiting (quiet 2 min)");
  });

  test("instructor last: never due", () => {
    const out = run({ newest: { [A]: { at: ago(30), fromMe: true } } });
    expect(out.due).toEqual([]);
    expect(out.why[A]).toBe("last message is yours");
  });

  test("handled at that time: not due", () => {
    const out = run({ newest: { [A]: client(5) }, handled: { [A]: handledAt(ago(5)) } });
    expect(out.due).toEqual([]);
    expect(out.why[A]).toBe("already handled");
    // A Mac answer older than the marker (one Mac behind) is never news either.
    expect(run({ newest: { [A]: client(10) }, handled: { [A]: handledAt(ago(5)) } }).why[A]).toBe("already handled");
  });

  test("newer than handled: due", () => {
    const out = run({ newest: { [A]: client(3) }, handled: { [A]: handledAt(ago(60 * 24 * 5)) } });
    expect(out.due.map((d) => d.key)).toEqual([A]);
  });

  test("draft by you, ai or agent blocks; untouched auto allows", () => {
    const words: Record<DraftSource, string> = { you: "draft is yours", ai: "draft by AI draft", agent: "draft by the Agent", auto: "due" };
    for (const by of ["you", "ai", "agent", "auto"] as const) {
      const drafted = bk("anna-2027-01", { draft: { text: "Hi Anna", by } });
      const out = run({ newest: { [A]: client(3) }, bookings: [drafted] });
      expect(out.why[A]).toBe(words[by]);
      expect(out.due.length).toBe(by === "auto" ? 1 : 0);
    }
    // An auto draft edited since reads as yours.
    const edited = pb("anna-2027-01", bkText({ draft: "Hi Anna!", hashOf: "Hi Anna" }));
    expect(run({ newest: { [A]: client(3) }, bookings: [edited] }).why[A]).toBe("draft is yours");
  });

  test("busy blocks", () => {
    const out = run({ newest: { [A]: client(3) }, busy: ["anna-2027-01"] });
    expect(out.due).toEqual([]);
    expect(out.why[A]).toBe("busy");
  });

  test("first sight older than 48 h is old, never due", () => {
    const out = run({ newest: { [A]: client(60 * 49), [B]: { at: ago(60 * 50), fromMe: true }, [G]: client(60 * 47) } });
    expect(out.old.map((o) => [o.key, o.at])).toEqual([
      [B, ago(60 * 50)],
      [A, ago(60 * 49)],
    ]);
    expect(out.due.map((d) => d.key)).toEqual([G]);
    expect(out.why[A]).toBe("older than 48 hours");
  });

  test("no messages", () => {
    const out = run({ newest: { [A]: { at: null, fromMe: null } } });
    expect(out.why[A]).toBe("no messages");
    expect(out.why[B]).toBe("no messages");
    expect(out.due).toEqual([]);
    expect(out.old).toEqual([]);
  });

  test("two chats due on one booking: only the most recent", () => {
    const out = run({ newest: { [A]: client(10), [G]: client(4) } });
    expect(out.due.map((d) => [d.bookingId, d.tab])).toEqual([["anna-2027-01", "c1"]]);
    expect(out.why[G]).toBe("due");
    expect(out.why[A]).toBe("another chat on this booking is newer");
  });

  test("oldest first across bookings", () => {
    const out = run({ newest: { [A]: client(3), [B]: client(9) } });
    expect(out.due.map((d) => d.bookingId)).toEqual(["ben-2027-01", "anna-2027-01"]);
  });
});

/** Anna's booking text with a draft whose recorded hash is of `hashOf` (an auto draft edited since). */
function bkText(o: { draft: string; hashOf: string }): string {
  return [
    "---",
    "format: 2",
    'client: "Anna Smith"',
    `whatsapp: "${ANNA}"`,
    'sport: "ski"',
    `guests: [{"id":"g1","name":"Anna Smith","whatsapp":"${ANNA}","level":null}]`,
    "slots: []",
    `draft: ${JSON.stringify(o.draft)}`,
    `draft_by: ${JSON.stringify({ by: "auto", hash: draftHash(o.hashOf) })}`,
    "email: null",
    "sample: false",
    'created: "2026-12-18T08:00:00Z"',
    'updated: "2026-12-18T08:00:00Z"',
    "---",
    "",
  ].join("\n");
}
