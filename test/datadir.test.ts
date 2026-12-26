// The send and create records move from bb's shared data folder into the plugin's own.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { openData } from "../src/datadir";
import { createRow, listRows, lockedRow, newSendId, textHash } from "../src/sends";

let data: string;
let warned: string[];
const warn = (w: string) => void warned.push(w);
const put = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
const text = (path: string) => readFileSync(path, "utf8");

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "lessons-datadir-"));
  warned = [];
});

describe("openData", () => {
  test("copies sends and creates into plugins/lessons/data, byte for byte, and keeps the old files", async () => {
    put(join(data, "sends", "a.json"), '{"a":1}\n');
    put(join(data, "creates", "b.json"), '{"b":2}\n');
    const own = await openData(data, warn);
    expect(own).toBe(join(data, "plugins", "lessons", "data"));
    expect(text(join(own, "sends", "a.json"))).toBe('{"a":1}\n');
    expect(text(join(own, "creates", "b.json"))).toBe('{"b":2}\n');
    expect(text(join(data, "sends", "a.json"))).toBe('{"a":1}\n');
    expect(text(join(data, "creates", "b.json"))).toBe('{"b":2}\n');
    expect(warned).toEqual([]);
  });

  test("a second call does not overwrite the new file with a changed old one", async () => {
    put(join(data, "sends", "a.json"), "first");
    const own = await openData(data, warn);
    put(join(data, "sends", "a.json"), "changed");
    await openData(data, warn);
    expect(text(join(own, "sends", "a.json"))).toBe("first");
  });

  test("a file already in the new folder is never replaced", async () => {
    put(join(data, "sends", "a.json"), "old");
    put(join(data, "plugins", "lessons", "data", "sends", "a.json"), "new");
    const own = await openData(data, warn);
    expect(text(join(own, "sends", "a.json"))).toBe("new");
  });

  test("nothing to copy: the folder is returned and nothing is made in the old place", async () => {
    const own = await openData(data, warn);
    expect(own).toBe(join(data, "plugins", "lessons", "data"));
    expect(existsSync(join(data, "sends"))).toBe(false);
    expect(warned).toEqual([]);
  });

  test("a Maybe sent lock written in the old folder still locks its booking", async () => {
    const id = newSendId();
    await createRow(join(data, "sends"), { send_id: id, bookingId: "anna-2026-12", state: "unknown", dry: false, textHash: textHash("Hi"), createdAt: "2026-12-20T10:00:00.000Z" } as Parameters<typeof createRow>[1]);
    const own = await openData(data, warn);
    expect(lockedRow(await listRows(join(own, "sends")), "anna-2026-12")?.send_id).toBe(id);
  });

  test("a copy that fails: nowhere to write, so nothing is sent; the next call tries again", async () => {
    put(join(data, "sends"), "not a folder");
    const own = await openData(data, warn);
    await expect(createRow(join(own, "sends"), { send_id: newSendId() } as Parameters<typeof createRow>[1])).rejects.toThrow();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("sends could not be copied");
    expect(await openData(data, warn)).toBe(own);
    expect(warned).toHaveLength(2);
  });
});
