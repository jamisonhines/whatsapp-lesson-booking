import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { latestRun, newRunId, readHandled, readRun, runsSince, writeHandled, writeRun, type RunRecord } from "../src/auto/state";

const record = (bookingId: string, at: string): RunRecord => ({
  id: newRunId(),
  bookingId,
  chatKey: "p:9995550101",
  tab: "g1",
  messageAt: at,
  at,
  outcome: "drafted",
  reason: null,
  added: [],
  set: [],
  draftHash: null,
  leftForYou: null,
  lines: [],
  kind: "new client, ski, private chat",
  files: { voice: null, teaching: null, learned: null },
  undone: null,
});

describe("auto state", () => {
  test("readHandled drops an entry whose time can't be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lessons-auto-state-"));
    await writeHandled(dir, {});
    const good = { at: "2027-01-04T06:00:00Z", outcome: "drafted", bookingId: "cara-2027-01", runId: null, reason: null };
    writeFileSync(join(dir, "handled.json"), JSON.stringify({ "p:1": good, "p:2": { ...good, at: "soon" }, "p:3": { ...good, at: 5 }, "p:4": null }));
    expect(await readHandled(dir)).toEqual({ "p:1": good });
  });

  test("run records: written, read back, the newest per booking, counted since a time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lessons-auto-state-"));
    expect(await latestRun(dir, "cara-2027-01")).toBeNull();
    expect(await runsSince(dir, "2027-01-01T00:00:00Z")).toBe(0);
    const old = record("cara-2027-01", "2026-01-03T10:00:00Z");
    const now = record("cara-2027-01", new Date().toISOString());
    const other = record("ben-2027-01", new Date().toISOString());
    for (const r of [now, old, other]) await writeRun(dir, r);
    expect(await readRun(dir, now.id)).toEqual(now);
    expect(await readRun(dir, newRunId())).toBeNull();
    expect((await latestRun(dir, "cara-2027-01"))?.id).toBe(now.id);
    expect(await runsSince(dir, new Date(Date.now() - 60_000).toISOString())).toBe(2);
    expect(newRunId()).toMatch(/^r[a-z2-7]{20}$/);
    await expect(readRun(dir, "../x")).rejects.toThrow("Not a run id");
  });
});
