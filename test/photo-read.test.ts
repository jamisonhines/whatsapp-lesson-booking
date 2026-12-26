// The WhatsApp photo reader against a made-up WhatsApp folder with the real table shape.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { beforeAll, describe, expect, test } from "vitest";
import { hostContract } from "../src/chat";
import { readPhoto } from "../src/wa-read";

const JPEG = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
const url = (b: Buffer) => `data:image/jpeg;base64,${b.toString("base64")}`;
let folder: string;
const thumb = JPEG(100);
const lidJpg = JPEG(50);

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "wa photo ")); // a space, like "Group Containers"
  const profile = join(folder, "Media", "Profile");
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, "15550001111-11.thumb"), thumb);
  writeFileSync(join(profile, "15550001111-11.jpg"), JPEG(400));
  writeFileSync(join(profile, "999000111-22.jpg"), lidJpg);
  writeFileSync(join(profile, "15550003333-33.thumb"), JPEG(210_000));
  writeFileSync(join(profile, "15550004444-44.thumb"), Buffer.from("not a jpeg at all"));
  writeFileSync(join(folder, "secret.thumb"), JPEG(10));
  const db = new Database(join(folder, "ChatStorage.sqlite"));
  db.exec("CREATE TABLE ZWAPROFILEPICTUREITEM (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZREQUESTDATE TIMESTAMP, ZJID VARCHAR, ZPATH VARCHAR, ZPICTUREID VARCHAR)");
  const ins = db.prepare("INSERT INTO ZWAPROFILEPICTUREITEM (ZJID, ZPATH) VALUES (?, ?)");
  ins.run("15550001111@s.whatsapp.net", "Media/Profile/15550001111-11");
  ins.run("999000111@lid", "Media/Profile/999000111-22");
  ins.run("15550002222@s.whatsapp.net", "");
  ins.run("15550003333@s.whatsapp.net", "Media/Profile/15550003333-33");
  ins.run("15550004444@s.whatsapp.net", "Media/Profile/15550004444-44");
  ins.run("15550006666@s.whatsapp.net", "Media/Profile/../../secret");
  ins.run("15550007777@s.whatsapp.net", `${folder}/secret`);
  db.close();
  const lid = new Database(join(folder, "LID.sqlite"));
  lid.exec("CREATE TABLE ZWAZACCOUNT (Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER TEXT, ZPHONENUMBER TEXT)");
  lid.prepare("INSERT INTO ZWAZACCOUNT (ZIDENTIFIER, ZPHONENUMBER) VALUES (?, ?)").run("999000111@lid", "15550008888");
  lid.close();
});

describe("readPhoto", () => {
  test("the small .thumb photo of the number's chat, as a data URL", async () => {
    expect(await readPhoto("15550001111", { folder })).toEqual({ photo: url(thumb) });
  });

  test("the @lid photo found through LID.sqlite, and the .jpg when there is no .thumb", async () => {
    expect(await readPhoto("15550008888", { folder })).toEqual({ photo: url(lidJpg) });
  });

  test("no row, an empty path, or no database: null", async () => {
    expect(await readPhoto("15550009999", { folder })).toEqual({ photo: null });
    expect(await readPhoto("15550002222", { folder })).toEqual({ photo: null });
    expect(await readPhoto("15550001111", { folder: mkdtempSync(join(tmpdir(), "empty ")) })).toEqual({ photo: null });
  });

  test("a path that leaves Media/Profile is never read", async () => {
    expect(await readPhoto("15550006666", { folder })).toEqual({ photo: null });
    expect(await readPhoto("15550007777", { folder })).toEqual({ photo: null });
  });

  test("a file over 200 KB or not a JPEG is not returned", async () => {
    expect(await readPhoto("15550003333", { folder })).toEqual({ photo: null });
    expect(await readPhoto("15550004444", { folder })).toEqual({ photo: null });
  });

  test("not a phone number: refused before any query", async () => {
    await expect(readPhoto("1555' OR 1=1", { folder })).rejects.toThrow(/phone number/);
  });

  test("the database is byte-identical afterwards", async () => {
    const hash = () => createHash("sha256").update(readFileSync(join(folder, "ChatStorage.sqlite"))).digest("hex");
    const before = hash();
    await readPhoto("15550001111", { folder });
    expect(hash()).toBe(before);
  });

  test("the host contract has readPhoto, checked phone in, photo or null out", () => {
    expect(hostContract.readPhoto.input.safeParse({ phone: "15550001111" }).success).toBe(true);
    expect(hostContract.readPhoto.input.safeParse({ phone: "+1 555" }).success).toBe(false);
    expect(hostContract.readPhoto.output.safeParse({ photo: null }).success).toBe(true);
    expect(hostContract.readPhoto.output.safeParse({ photo: "x".repeat(300_001) }).success).toBe(false);
  });
});
