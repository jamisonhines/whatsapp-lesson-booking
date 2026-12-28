import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addEntry, ARCHIVE_DAYS, convId, listEntries, newEntryId, pruneEntries, resolveOpen, type ArchiveEntry } from "../src/auto/archive";
import { allRuns, newRunId, writeRun, type RunRecord } from "../src/auto/state";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lessons-archive-"));
});

const NOW = new Date("2027-03-01T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
let minute = 0;
const entry = (over: Partial<ArchiveEntry> = {}): ArchiveEntry => ({
  id: newEntryId(),
  bookingId: "anna-2027-01",
  chat: "g1",
  chatJid: null,
  conv: convId("anna-2027-01", "g1"),
  at: new Date(Date.parse("2027-02-01T10:00:00Z") + ++minute * 60_000).toISOString(),
  source: "auto",
  text: "Hi Anna",
  kind: "new client, ski, private chat",
  runId: null,
  files: null,
  outcome: null,
  learnedAt: null,
  ...over,
});
const texts = async () => (await listEntries(dir)).map((e) => e.text);
const outcomes = async () => Object.fromEntries((await listEntries(dir)).map((e) => [e.text, e.outcome === null ? null : e.outcome.kind === "not-used" ? e.outcome.why : e.outcome.text]));
const sent = (text: string) => ({ kind: "sent" as const, text, at: NOW.toISOString(), via: "page" as const });

describe("archive", () => {
  test("add and list", async () => {
    expect(await listEntries(dir)).toEqual([]);
    const a = entry();
    const b = entry({ text: "Hi Ben" });
    await addEntry(dir, b);
    await addEntry(dir, a);
    expect(await listEntries(dir)).toEqual([a, b]);
    expect(a.id).toMatch(/^e[a-z2-7]{20}$/);
    expect(a.conv).toMatch(/^c[0-9a-f]{8}$/);
    expect(statSync(join(dir, "archive", `${a.id}.json`)).mode & 0o777).toBe(0o600);
  });

  test("an id that is not an entry id is refused", async () => {
    await expect(addEntry(dir, entry({ id: "../x" }))).rejects.toThrow("Not an entry id");
  });

  test("you saves collapse into one entry", async () => {
    const first = entry({ source: "you", text: "one" });
    await addEntry(dir, first);
    await addEntry(dir, entry({ source: "you", text: "two", chat: "c1" }));
    await addEntry(dir, entry({ source: "you", text: "three" }));
    expect((await listEntries(dir)).filter((e) => e.chat === "g1")).toEqual([expect.objectContaining({ id: first.id, text: "three" })]);
    // One typed into an empty box starts anew: an entry left open for the nightly run stays as it is.
    await addEntry(dir, entry({ source: "you", text: "four", over: false }));
    expect(await texts()).toEqual(["two", "three", "four"]);
  });

  test("resolve marks only open entries of that chat", async () => {
    await addEntry(dir, entry({ text: "done", outcome: { kind: "not-used", at: daysAgo(30), why: "cleared" } }));
    await addEntry(dir, entry({ text: "mine" }));
    await addEntry(dir, entry({ text: "other chat", chat: "c1" }));
    await addEntry(dir, entry({ text: "other booking", bookingId: "ben-2027-01" }));
    await resolveOpen(dir, "anna-2027-01", "g1", sent("went"));
    expect(await outcomes()).toEqual({ done: "cleared", mine: "went", "other chat": null, "other booking": null });
  });

  test("with a text, only that draft and the ones it was written over", async () => {
    await addEntry(dir, entry({ text: "left open", over: false }));
    await addEntry(dir, entry({ text: "first", over: false }));
    await addEntry(dir, entry({ text: "written over it", source: "you", over: true }));
    await resolveOpen(dir, "anna-2027-01", "g1", sent("went"), "written over it");
    expect(await outcomes()).toEqual({ "left open": null, first: "went", "written over it": "went" });
    // A text that is on no open entry resolves nothing.
    await resolveOpen(dir, "anna-2027-01", "g1", sent("again"), "never archived");
    expect((await outcomes())["left open"]).toBeNull();
  });

  test("prune: 121 days gone, 119 kept", async () => {
    expect(ARCHIVE_DAYS).toBe(120);
    await addEntry(dir, entry({ text: "old", at: daysAgo(121) }));
    await addEntry(dir, entry({ text: "kept", at: daysAgo(119) }));
    const run = (at: string): RunRecord => ({ id: newRunId(), bookingId: "anna-2027-01", chatKey: "p:9995550101", tab: "g1", messageAt: at, at, outcome: "drafted", reason: null, added: [], set: [], draftHash: null, leftForYou: null, lines: [], kind: "", files: { voice: null, teaching: null, learned: null }, undone: null });
    const kept = run(daysAgo(119));
    await writeRun(dir, run(daysAgo(121)));
    await writeRun(dir, kept);
    await pruneEntries(dir, NOW);
    expect(await texts()).toEqual(["kept"]);
    expect(readdirSync(join(dir, "archive"))).toHaveLength(1);
    expect((await allRuns(dir)).map((r) => r.id)).toEqual([kept.id]);
  });
});
