// Create rows (make-groups Task 5): one JSON file per create id, made once, moved only forward.
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createRow, listRows, lockedRow, newCreateId, readRow, updateRow, type CreateRow } from "../src/creates";

const dir = () => join(mkdtempSync(join(tmpdir(), "creates-")), "creates");
const row = (over: Partial<CreateRow> = {}): CreateRow => ({
  create_id: newCreateId(),
  booking: "van-2026-12",
  name: "SNOWBOX, Zermatt lessons",
  guests: ["g1"],
  mac: "MacBook Air",
  hostId: "host_air",
  dry: false,
  state: "handing",
  code: null,
  group_jid: null,
  left_open: false,
  createdAt: new Date().toISOString(),
  ...over,
});

describe("create rows", () => {
  test("ids are g plus 20 base32 characters", () => {
    expect(newCreateId()).toMatch(/^g[a-z2-7]{20}$/);
    expect(newCreateId()).not.toBe(newCreateId());
  });

  test("a row is made once (O_EXCL) and read back", async () => {
    const d = dir();
    const r = row();
    await createRow(d, r);
    await expect(createRow(d, r)).rejects.toThrow();
    expect(await readRow(d, r.create_id)).toEqual(r);
    expect(readdirSync(d)).toEqual([`${r.create_id}.json`]);
  });

  test("moves: handing to handed, unknown or failed; handed to made, failed, unknown or dry; unknown to checked or a late result", async () => {
    const d = dir();
    const a = row();
    await createRow(d, a);
    await expect(updateRow(d, a.create_id, { state: "made" })).rejects.toThrow("can't go from handing to made");
    await updateRow(d, a.create_id, { state: "handed" });
    expect((await updateRow(d, a.create_id, { state: "made", group_jid: "120363000000000001@g.us" })).group_jid).toBe("120363000000000001@g.us");
    await expect(updateRow(d, a.create_id, { state: "unknown" })).rejects.toThrow();
    const b = row();
    await createRow(d, b);
    await updateRow(d, b.create_id, { state: "unknown", code: "no_reply" });
    await updateRow(d, b.create_id, { state: "checked" });
    await expect(updateRow(d, b.create_id, { state: "made" })).rejects.toThrow();
    const c = row();
    await createRow(d, c);
    await updateRow(d, c.create_id, { state: "failed", code: "create_off" });
    await expect(updateRow(d, c.create_id, { state: "handed" })).rejects.toThrow();
  });

  test("a bad id is refused (no path tricks)", async () => {
    await expect(readRow(dir(), "../x")).rejects.toThrow("Not a create id");
    await expect(readRow(dir(), "s1234567890abcdefghij")).rejects.toThrow("Not a create id");
  });

  test("listRows is oldest first; lockedRow is a real unknown on that booking, never a dry one", async () => {
    const d = dir();
    expect(await listRows(d)).toEqual([]);
    const old = row({ state: "unknown", createdAt: "2026-12-22T10:00:00.000Z" });
    const dry = row({ state: "unknown", dry: true, createdAt: "2026-12-22T11:00:00.000Z" });
    const other = row({ state: "unknown", booking: "other-2026-12", createdAt: "2026-12-22T12:00:00.000Z" });
    for (const r of [other, dry, old]) await createRow(d, r);
    const rows = await listRows(d);
    expect(rows.map((r) => r.create_id)).toEqual([old.create_id, dry.create_id, other.create_id]);
    expect(lockedRow(rows, "van-2026-12")?.create_id).toBe(old.create_id);
    expect(lockedRow(rows.filter((r) => r !== rows[0]), "van-2026-12")).toBeNull();
  });
});
