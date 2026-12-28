// A made-up WhatsApp folder with the real table shapes, for tests.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { APPLE_EPOCH } from "../../src/chat";

export type WaSpec = {
  sessions: { pk: number; jid: string; name: string | null; type: 0 | 1 }[];
  messages: { pk: number; chat: number; fromMe: boolean; type?: number; text: string | null; at: string; member?: number }[];
  /** [@lid id, phone digits] rows of LID.sqlite. */
  lids?: [string, string][];
  /** The instructor's own ids: [phone jid, @lid jid]. */
  ownIds?: [string, string];
  /** Rows of ZWAGROUPMEMBER. */
  members?: { pk: number; chat: number; jid: string; contact: string | null; active?: 0 | 1 }[];
  /** [jid, name] rows of ZWAPROFILEPUSHNAME; the table is made only when given. */
  pushNames?: [string, string][];
};

// WhatsApp keeps its database open while it runs, so the -wal and -shm files exist: these stay open too.
const open: Database.Database[] = [];

/** Builds ChatStorage.sqlite (WAL), LID.sqlite and the preferences plist in a new temp folder. */
export function makeWaDb(spec: WaSpec): string {
  const folder = mkdtempSync(join(tmpdir(), "wa db ")); // a space, like "Group Containers"
  const chat = new Database(join(folder, "ChatStorage.sqlite"));
  chat.pragma("journal_mode = WAL");
  chat.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER);
             CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGETYPE INTEGER, ZTEXT TEXT, ZMESSAGEDATE REAL, ZGROUPMEMBER INTEGER);
             CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZMEMBERJID TEXT, ZCONTACTNAME TEXT, ZFIRSTNAME TEXT, ZISACTIVE INTEGER, ZISADMIN INTEGER, ZCONTACTIDENTIFIER TEXT);`);
  const session = chat.prepare("INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?)");
  for (const s of spec.sessions) session.run(s.pk, s.jid, s.name, s.type);
  const message = chat.prepare("INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGEDATE, ZGROUPMEMBER) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const m of spec.messages) message.run(m.pk, m.chat, m.fromMe ? 1 : 0, m.type ?? 0, m.text, Date.parse(m.at) / 1000 - APPLE_EPOCH, m.member ?? null);
  const member = chat.prepare("INSERT INTO ZWAGROUPMEMBER (Z_PK, ZCHATSESSION, ZMEMBERJID, ZCONTACTNAME, ZISACTIVE) VALUES (?, ?, ?, ?, ?)");
  for (const m of spec.members ?? []) member.run(m.pk, m.chat, m.jid, m.contact, m.active ?? 1);
  if (spec.pushNames !== undefined) {
    chat.exec("CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID TEXT, ZPUSHNAME TEXT)");
    const push = chat.prepare("INSERT INTO ZWAPROFILEPUSHNAME (ZJID, ZPUSHNAME) VALUES (?, ?)");
    for (const [jid, name] of spec.pushNames) push.run(jid, name);
  }
  open.push(chat);

  const lid = new Database(join(folder, "LID.sqlite"));
  lid.exec("CREATE TABLE ZWAZACCOUNT (Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER TEXT, ZPHONENUMBER TEXT)");
  const account = lid.prepare("INSERT INTO ZWAZACCOUNT (ZIDENTIFIER, ZPHONENUMBER) VALUES (?, ?)");
  for (const [id, phone] of spec.lids ?? []) account.run(id, phone);
  lid.close();

  const [phoneJid, lidJid] = spec.ownIds ?? ["15550000000@s.whatsapp.net", "111222333@lid"];
  const prefs = join(folder, "Library", "Preferences");
  mkdirSync(prefs, { recursive: true });
  writeFileSync(
    join(prefs, "group.net.whatsapp.WhatsApp.shared.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>OwnJabberID</key><string>${phoneJid}</string><key>lid</key><string>${lidJid}</string></dict></plist>
`,
  );
  return folder;
}
