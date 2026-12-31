import { mkdtempSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { advance, newRepair, type Failure, type RepairState } from "../src/repair";
import {
  appendLog,
  listRepairs,
  readPrivateWords,
  readRepair,
  readSeen,
  readTold,
  repairsDir,
  writePrivateWords,
  writeRepair,
  writeSeen,
  writeTold,
  type Seen,
} from "../src/repair-file";

const NOW = new Date("2026-12-30T06:00:00Z");
const DAY = 86_400_000;
const versions = { whatsapp: "27.1.19", macos: "14.5", bb: "0.52.0" };
const failure: Failure = { hostId: "host_air1", mac: "MacBook Air", label: "Air", code: "chat_not_found", step: "open_chat", detail: null, at: "2026-12-30T05:00:00.000Z", versions };
const dir = () => mkdtempSync(join(tmpdir(), "lessons-repairs-"));
const mode = (path: string) => statSync(path).mode & 0o777;

function repair(id: string, now: Date): RepairState {
  return newRepair({ id, kind: "plugin", rehearsal: false, failure, worktree: `/tmp/repair-${id}`, branch: `repair/${id}`, base: "b0", macs: [{ hostId: "host_air1", label: "Air", passedBefore: true }], now });
}

describe("repairs folder", () => {
  test("listRepairs never deletes a state whose Mac is owed its old sender, nor one being taken back or stuck (I4)", async () => {
    const own = dir();
    const long = new Date(NOW.getTime() - 60 * DAY);
    const trial = { id: "taaaaaaaaaaaa", hostId: "host_air1", label: "Air", commit: "c", flags: [], check: null, waitWhy: null, installed: true, restoreSince: null, sendId: null, end: null, startedAt: long.toISOString(), endedAt: null };
    const over = (id: string) => advance(repair(id, long), { kind: "start-failed", why: "x" }, long);
    const kept = (["installing", "running", "restoring"] as const).map((state, i) => ({ ...over(`r${"abc"[i].repeat(12)}`), trials: [{ ...trial, state }] }));
    const stuck: RepairState = { ...over("rdddddddddddd"), step: "stuck", ending: { kind: "stuck", why: "x", at: long.toISOString() } };
    const back: RepairState = { ...over("reeeeeeeeeeee"), step: "taking-back", ending: null };
    const done = { ...over("rffffffffffff"), trials: [{ ...trial, state: "done" as const }] };
    // Going live left this Mac's sender half changed.
    const half = over("rgggggggggggg");
    half.macs[0].changing = { what: "restore", why: "x", at: long.toISOString() };
    for (const s of [...kept, stuck, back, done, half]) await writeRepair(own, s);
    expect((await listRepairs(own, NOW)).map((s) => s.id).sort()).toEqual([...kept, stuck, back, half].map((s) => s.id));
  });

  test("a write is read back whole, private (600)", async () => {
    const own = dir();
    const s = advance(repair("raaaaaaaaaaaa", NOW), { kind: "spawned", threadId: "th1" }, NOW);
    await writeRepair(own, s);
    expect(await readRepair(own, s.id)).toEqual(s);
    expect(mode(join(repairsDir(own), `${s.id}.json`))).toBe(0o600);
    expect(await readRepair(own, "rbbbbbbbbbbbb")).toBeNull();
    expect(await readRepair(own, "../x")).toBeNull();
    await appendLog(own, s.id, "# one\n");
    await appendLog(own, s.id, "two\n");
    const log = join(repairsDir(own), `${s.id}.md`);
    expect(mode(log)).toBe(0o600);
    await expect(appendLog(own, "../x", "no")).rejects.toThrow();
  });

  test("listRepairs drops a broken file and old ended states", async () => {
    const own = dir();
    expect(await listRepairs(own)).toEqual([]);
    const newer = repair("rbbbbbbbbbbbb", NOW);
    const older = repair("rcccccccccccc", new Date(NOW.getTime() - 2 * DAY));
    const oldEnded = advance(repair("rdddddddddddd", new Date(NOW.getTime() - 40 * DAY)), { kind: "start-failed", why: "x" }, new Date(NOW.getTime() - 40 * DAY));
    const oldRunning = repair("reeeeeeeeeeee", new Date(NOW.getTime() - 40 * DAY));
    for (const s of [newer, older, oldEnded, oldRunning]) await writeRepair(own, s);
    writeFileSync(join(repairsDir(own), "rgggggggggggg.json"), "{ broken");
    const list = await listRepairs(own, NOW);
    expect(list.map((s) => s.id)).toEqual(["reeeeeeeeeeee", "rcccccccccccc", "rbbbbbbbbbbbb"]);
    expect(readdirSync(repairsDir(own))).not.toContain("rdddddddddddd.json");
    expect(readdirSync(repairsDir(own))).toContain("rgggggggggggg.json");
  });

  test("a state file with a part missing reads as none", async () => {
    const own = dir();
    const s = repair("raaaaaaaaaaaa", NOW);
    await writeRepair(own, s);
    const { takeBack: _t, ...rest } = s;
    writeFileSync(join(repairsDir(own), `${s.id}.json`), JSON.stringify(rest));
    expect(await readRepair(own, s.id)).toBeNull();
    expect(await listRepairs(own, NOW)).toEqual([]);
  });

  test("told and seen round trip", async () => {
    const own = dir();
    expect(await readTold(own)).toEqual({});
    expect(await readSeen(own)).toEqual({ seen: {}, refused: [] });
    await writeTold(own, { "person:host_air1:wake its screen": NOW.toISOString() });
    expect(await readTold(own)).toEqual({ "person:host_air1:wake its screen": NOW.toISOString() });
    const seen: Seen = { seen: { host_air1: failure.at }, refused: [{ hostId: "host_air1", label: "Air", key: "host_air1|chat_not_found|open_chat", reason: "cap", failure, at: NOW.toISOString() }] };
    await writeSeen(own, seen);
    expect(await readSeen(own)).toEqual(seen);
    expect(mode(join(repairsDir(own), "told.json"))).toBe(0o600);
    expect(mode(join(repairsDir(own), "seen.json"))).toBe(0o600);
  });

  test("an old seen file reads as the new shape", async () => {
    const own = dir();
    mkdirSync(repairsDir(own), { recursive: true });
    writeFileSync(join(repairsDir(own), "seen.json"), JSON.stringify({ host_air1: failure.at }));
    expect(await readSeen(own)).toEqual({ seen: {}, refused: [] });
    writeFileSync(join(repairsDir(own), "seen.json"), "{ broken");
    expect(await readSeen(own)).toEqual({ seen: {}, refused: [] });
  });

  test("private words round trip, private (600)", async () => {
    const own = dir();
    expect(await readPrivateWords(own)).toBeNull();
    const w = { words: ["alex", "group"], digits: ["5551234"] };
    await writePrivateWords(own, w);
    expect(await readPrivateWords(own)).toEqual(w);
    expect(mode(join(repairsDir(own), "private-words.json"))).toBe(0o600);
  });
});
