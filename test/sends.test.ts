// Send rows on disk: one file per send id, created once, moved only forward.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createRow, isDuplicate, listRows, lockedRow, newSendId, textHash, updateRow, type SendRow } from "../src/sends";

const row = (over: Partial<SendRow> = {}): SendRow => ({
  send_id: newSendId(),
  bookingId: "van-2026-12",
  hostId: "host_air",
  mac: "MacBook Air",
  chatJid: "999555010559@s.whatsapp.net",
  text: "Hi",
  textHash: textHash("Hi"),
  dry: false,
  createdAt: "2026-12-20T12:00:00.000Z",
  handedAt: null,
  state: "handing",
  code: null,
  finishedAt: null,
  ...over,
});

describe("send rows", () => {
  test("a send id is s + 20 base32 characters, and fits the sender's id rule", () => {
    const id = newSendId();
    expect(id).toMatch(/^s[a-z2-7]{20}$/);
    expect(newSendId()).not.toBe(id);
  });

  test("created once: the same id twice is refused", async () => {
    const d = mkdtempSync(join(tmpdir(), "sends-"));
    const r = row();
    await createRow(d, r);
    await expect(createRow(d, r)).rejects.toThrow();
    expect(JSON.parse(readFileSync(join(d, `${r.send_id}.json`), "utf8"))).toEqual(r);
  });

  test("states move forward only: handing to handed to sent; unknown to checked; never back", async () => {
    const d = mkdtempSync(join(tmpdir(), "sends-"));
    const r = row();
    await createRow(d, r);
    await updateRow(d, r.send_id, { state: "handed", handedAt: "2026-12-20T12:00:01.000Z" });
    await updateRow(d, r.send_id, { state: "sent", code: "ok", finishedAt: "2026-12-20T12:00:20.000Z" });
    await expect(updateRow(d, r.send_id, { state: "handed" })).rejects.toThrow();
    await expect(updateRow(d, r.send_id, { state: "unknown" })).rejects.toThrow();
    const u = row();
    await createRow(d, u);
    await updateRow(d, u.send_id, { state: "unknown", code: "no_reply" });
    await updateRow(d, u.send_id, { state: "checked" });
    await expect(updateRow(d, u.send_id, { state: "unknown" })).rejects.toThrow();
    expect((await listRows(d)).map((x) => x.state).sort()).toEqual(["checked", "sent"]);
  });

  test("lockedRow is the booking's unknown row; checked unlocks", () => {
    const u = row({ state: "unknown" });
    expect(lockedRow([row({ state: "sent" }), u], "van-2026-12")).toEqual(u);
    expect(lockedRow([row({ state: "checked" })], "van-2026-12")).toBeNull();
    expect(lockedRow([u], "other-2026-12")).toBeNull();
  });

  test("a duplicate is the same text to the same chat within 10 minutes, not failed or dry ones", () => {
    const now = Date.parse("2026-12-20T12:09:59.000Z");
    const sent = row({ state: "sent" });
    expect(isDuplicate([sent], sent.chatJid, sent.textHash, now)).toBe(true);
    expect(isDuplicate([sent], sent.chatJid, sent.textHash, Date.parse("2026-12-20T12:10:01.000Z"))).toBe(false);
    expect(isDuplicate([sent], "999000111@lid", sent.textHash, now)).toBe(false);
    expect(isDuplicate([row({ state: "failed" })], sent.chatJid, sent.textHash, now)).toBe(false);
    expect(isDuplicate([row({ state: "dry", dry: true })], sent.chatJid, sent.textHash, now)).toBe(false);
  });
});
