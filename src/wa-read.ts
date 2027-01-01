// Reads one client's WhatsApp chat from the WhatsApp desktop app's own
// database on this Mac. Read-only by three locks: sqlite3 -readonly, a
// mode=ro URI, and PRAGMA query_only. Never writes, never marks a message
// read. Runs inside each Mac's bb daemon (host.ts) and in tests.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { APPLE_EPOCH, GROUP_JID, HIDDEN_TYPES, MAX_CHATS, MIN_MINE, NAMES_MAX, PEOPLE_MAX, SAMPLE_CHARS, SEARCH_MAX, appleToIso, toMessage, writtenWithoutSpaces, type ChatMessage, type ChatRead, type GroupRead, type NewestRead, type PeopleRead, type RawMessageRow, type SearchRead, type SharedGroups, type StudyRead } from "./chat";
import { cleanWaName, numberOnly, pickName, pushNameOk } from "./people-names";

export const WHATSAPP_FOLDER = join(homedir(), "Library", "Group Containers", "group.net.whatsapp.WhatsApp.shared");
export const SQLITE3 = "/usr/bin/sqlite3";
export const PLUTIL = "/usr/bin/plutil";

/** A file path as a read-only SQLite URI. */
export function roUri(path: string): string {
  return `file:${encodeURI(path).replace(/\?/g, "%3F").replace(/#/g, "%23")}?mode=ro`;
}

/** The sqlite3 arguments: three read-only locks (-readonly, query_only, a mode=ro URI). */
export function sqliteArgs(path: string, sql: string): string[] {
  return ["-readonly", "-json", "-cmd", "PRAGMA query_only=1;", "-cmd", ".timeout 3000", roUri(path), sql];
}

/** Runs one read-only query and returns its rows. */
export function query<T>(sqlite3: string, path: string, sql: string, signal?: AbortSignal): Promise<T[]> {
  return new Promise((resolve, reject) => {
    execFile(
      sqlite3,
      sqliteArgs(path, sql),
      { timeout: 10_000, maxBuffer: 16 * 1024 * 1024, signal },
      (error, stdout, stderr) => {
        if (error) {
          // Only SQLite's own words are looked at: Node's message holds the whole query.
          reject(new Error(error.killed || (error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? TOO_MUCH : plainSqliteError(String(stderr))));
          return;
        }
        const text = stdout.trim();
        try {
          resolve(text === "" ? [] : (JSON.parse(text) as T[]));
        } catch {
          reject(new Error("WhatsApp's database gave an answer this page can't read."));
        }
      },
    );
  });
}

/** query's error for an answer over its size limit. */
const TOO_MUCH = "That is more of WhatsApp's messages than can be read at once. In a search, use fewer or rarer words, or fewer days.";

/** query's error for a missing table or column: another WhatsApp version. */
const SHAPE_CHANGED = "WhatsApp's database has changed shape (a WhatsApp update?). The reader needs a look.";

/** A fixed phrase for SQLite's own error, never free text that could hold message data. */
export function plainSqliteError(raw: string): string {
  if (/locked|busy/i.test(raw)) return "WhatsApp's database is busy. Try again in a moment.";
  if (/no such (table|column)/i.test(raw)) return SHAPE_CHANGED;
  if (/unable to open|not a database|malformed|disk I\/O/i.test(raw)) return "WhatsApp's database can't be opened on this Mac.";
  return "WhatsApp's database could not be read.";
}

const JID_PHONE = /^[1-9]\d{6,14}@s\.whatsapp\.net$/;
const JID_LID = /^\d{1,30}@lid$/;

const PHONE = /^[1-9]\d{6,14}$/;

/**
 * For reads whose answer a skip list depends on: a table or column this WhatsApp version lacks is no
 * answer, but any other failure (busy, locked, a timeout) is thrown, so nothing is read as if it were empty.
 */
function missingOnly(cause: unknown): void {
  if (!(cause instanceof Error && cause.message === SHAPE_CHANGED)) throw cause;
}
const isPersonJid = (j: unknown): j is string => typeof j === "string" && (JID_PHONE.test(j) || JID_LID.test(j));

/** Person ids for SQL: only ids that match the phone or @lid pattern are quoted in. */
const sqlJids = (jids: Iterable<string>): string => [...new Set(jids)].filter(isPersonJid).map((j) => `'${j}'`).join(",");

/**
 * The number's chat ids on this Mac: its phone id and, through LID.sqlite, its
 * private @lid id. If LID.sqlite is missing or changed, only the phone id.
 */
async function phoneJids(phone: string, folder: string, sqlite3: string, signal?: AbortSignal): Promise<string[]> {
  const jids = new Set<string>([`${phone}@s.whatsapp.net`]);
  const lidDb = join(folder, "LID.sqlite");
  if (existsSync(lidDb)) {
    try {
      const rows = await query<{ jid: string }>(sqlite3, lidDb, `SELECT ZIDENTIFIER AS jid FROM ZWAZACCOUNT WHERE ZPHONENUMBER = '${phone}'`, signal);
      for (const r of rows) if (typeof r.jid === "string" && JID_LID.test(r.jid)) jids.add(r.jid);
    } catch {
      // carry on with the phone id
    }
  }
  return [...jids].filter(isPersonJid);
}

/**
 * The number's chat ids on this Mac, quoted for SQL. Every id is checked
 * against a strict pattern before it is put in a query.
 */
async function jidList(phone: string, folder: string, sqlite3: string, signal?: AbortSignal): Promise<string> {
  return sqlJids(await phoneJids(phone, folder, sqlite3, signal));
}

const cleanName = (name: unknown): string | null => (typeof name === "string" && name.trim() !== "" ? name.trim().slice(0, 120) : null);

/**
 * The name WhatsApp shows for a number on this Mac: the chat's name (from
 * the address book or the chat), else the name the person set for
 * themselves (push name). Null when neither is found or WhatsApp isn't here.
 */
export async function lookupName(phone: string, opts: { folder?: string; sqlite3?: string; signal?: AbortSignal } = {}): Promise<{ name: string | null }> {
  if (!/^[1-9]\d{6,14}$/.test(phone)) throw new Error("Not a phone number with country code");
  const folder = opts.folder ?? WHATSAPP_FOLDER;
  const sqlite3 = opts.sqlite3 ?? SQLITE3;
  const chatDb = join(folder, "ChatStorage.sqlite");
  if (!existsSync(chatDb)) return { name: null };
  const list = await jidList(phone, folder, sqlite3, opts.signal);
  const chats = await query<{ name: string | null }>(
    sqlite3,
    chatDb,
    `SELECT ZPARTNERNAME AS name FROM ZWACHATSESSION WHERE ZSESSIONTYPE = 0 AND ZCONTACTJID IN (${list}) ORDER BY Z_PK`,
    opts.signal,
  );
  for (const c of chats) {
    const name = cleanName(c.name);
    if (name !== null) return { name };
  }
  try {
    const push = await query<{ name: string | null }>(sqlite3, chatDb, `SELECT ZPUSHNAME AS name FROM ZWAPROFILEPUSHNAME WHERE ZJID IN (${list})`, opts.signal);
    for (const p of push) {
      const name = cleanName(p.name);
      if (name !== null) return { name };
    }
  } catch {
    // no push-name table in this WhatsApp version
  }
  return { name: null };
}

/** Largest photo file read: WhatsApp's small photos are 168 px, about 15 KB. */
export const PHOTO_MAX = 200_000;

/** A file under root (after following links), at most PHOTO_MAX bytes, that starts like a JPEG; else null. */
function photoFile(root: string, file: string): Buffer | null {
  try {
    const real = realpathSync(file);
    if (!real.startsWith(root + sep)) return null;
    const st = statSync(real);
    if (!st.isFile() || st.size > PHOTO_MAX) return null;
    const bytes = readFileSync(real);
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * The number's WhatsApp profile photo as this Mac's WhatsApp keeps it (the
 * small .thumb, else the .jpg), as a data URL. WhatsApp keeps photos only for
 * chats it has shown lately, so null is common. Only files inside
 * Media/Profile are read. Never throws for a missing photo.
 */
export async function readPhoto(phone: string, opts: { folder?: string; sqlite3?: string; signal?: AbortSignal } = {}): Promise<{ photo: string | null }> {
  if (!/^[1-9]\d{6,14}$/.test(phone)) throw new Error("Not a phone number with country code");
  const folder = opts.folder ?? WHATSAPP_FOLDER;
  const sqlite3 = opts.sqlite3 ?? SQLITE3;
  const chatDb = join(folder, "ChatStorage.sqlite");
  const profile = join(folder, "Media", "Profile");
  if (!existsSync(chatDb) || !existsSync(profile)) return { photo: null };
  let root: string;
  let rows: { path: string | null }[];
  try {
    root = realpathSync(profile);
    const list = await jidList(phone, folder, sqlite3, opts.signal);
    rows = await query<{ path: string | null }>(sqlite3, chatDb, `SELECT ZPATH AS path FROM ZWAPROFILEPICTUREITEM WHERE ZJID IN (${list}) ORDER BY Z_PK DESC`, opts.signal);
  } catch {
    return { photo: null };
  }
  for (const r of rows) {
    if (typeof r.path !== "string" || r.path === "") continue;
    for (const ext of [".thumb", ".jpg"]) {
      const bytes = photoFile(root, resolve(folder, r.path + ext));
      if (bytes !== null) return { photo: `data:image/jpeg;base64,${bytes.toString("base64")}` };
    }
  }
  return { photo: null };
}

// Hidden types and empty text rows are left out in SQL; system-looking rows of unknown
// types are dropped by toMessage, so reads take a margin past the limit and trim after.
const VISIBLE =
  `(ZMESSAGETYPE IS NULL OR ZMESSAGETYPE NOT IN (${HIDDEN_TYPES.join(",")}))` +
  ` AND NOT (COALESCE(ZMESSAGETYPE, 0) IN (0, 7) AND (ZTEXT IS NULL OR ZTEXT = ''))`;

/**
 * The client's chat on this Mac: every one-to-one chat that belongs to the
 * number (its phone chat and, through LID.sqlite, its @lid chat), merged.
 * `phone` must already be digits only (the host contract checks it).
 */
export async function readChat(
  phone: string,
  limit: number,
  opts: { folder?: string; sqlite3?: string; signal?: AbortSignal; now?: () => Date } = {},
): Promise<ChatRead> {
  if (!/^[1-9]\d{6,14}$/.test(phone)) throw new Error("Not a phone number with country code");
  const folder = opts.folder ?? WHATSAPP_FOLDER;
  const sqlite3 = opts.sqlite3 ?? SQLITE3;
  const chatDb = join(folder, "ChatStorage.sqlite");
  if (!existsSync(chatDb)) throw new Error("WhatsApp's chat database isn't on this Mac (is WhatsApp linked here?).");

  const list = await jidList(phone, folder, sqlite3, opts.signal);

  const chats = await query<{ pk: number; jid: string; name: string | null }>(
    sqlite3,
    chatDb,
    `SELECT Z_PK AS pk, ZCONTACTJID AS jid, ZPARTNERNAME AS name FROM ZWACHATSESSION WHERE ZSESSIONTYPE = 0 AND ZCONTACTJID IN (${list}) ORDER BY Z_PK`,
    opts.signal,
  );
  const readAt = (opts.now?.() ?? new Date()).toISOString();
  if (chats.length === 0) return { chats: [], messages: [], total: 0, newestAt: null, newestJid: null, readAt };

  const pks = chats.map((c) => Number(c.pk)).filter(Number.isInteger).join(",");
  const shown = `ZCHATSESSION IN (${pks}) AND ${VISIBLE}`;
  const rows = await query<RawMessageRow>(
    sqlite3,
    chatDb,
    `SELECT Z_PK AS id, ZISFROMME AS fromMe, ZMESSAGETYPE AS type, ZTEXT AS text, ZMESSAGEDATE AS at, ZCHATSESSION AS chat FROM ZWAMESSAGE WHERE ${shown} ORDER BY ZMESSAGEDATE DESC, Z_PK DESC LIMIT ${Math.trunc(limit) + 50}`,
    opts.signal,
  );
  const [{ total } = { total: 0 }] = await query<{ total: number }>(sqlite3, chatDb, `SELECT count(*) AS total FROM ZWAMESSAGE WHERE ${shown}`, opts.signal);

  // Newest first here: the first shown row names the chat a send goes to.
  const shownRows = rows.map((r) => ({ m: toMessage(r), chat: r.chat })).filter((x) => x.m !== null);
  const newestPk = shownRows.length === 0 ? null : Number(shownRows[0].chat);
  const newestJid = chats.find((c) => Number(c.pk) === newestPk)?.jid ?? null;
  const messages = shownRows
    .map((x) => x.m as NonNullable<typeof x.m>)
    .slice(0, limit)
    .reverse();
  return {
    chats: chats.map((c) => ({ jid: c.jid, name: typeof c.name === "string" && c.name.trim() !== "" ? c.name.trim().slice(0, 120) : null })),
    messages,
    total: Number(total) || 0,
    newestAt: messages.length === 0 ? null : messages[messages.length - 1].at,
    newestJid,
    readAt,
  };
}

type ReadOpts = { folder?: string; sqlite3?: string; plutil?: string; signal?: AbortSignal; now?: () => Date };

/** A group member still in the group (WhatsApp keeps people who left, with ZISACTIVE = 0). */
const ACTIVE = "(ZISACTIVE IS NULL OR ZISACTIVE <> 0)";

type MemberRow = { pk: number; chat: number; jid: string | null; contact: string | null; active: number | null };

const memberColumns = "Z_PK AS pk, ZCHATSESSION AS chat, ZMEMBERJID AS jid, ZCONTACTNAME AS contact, ZISACTIVE AS active";

/**
 * The instructor's own ids on this Mac (their phone id and their @lid id), from WhatsApp's
 * preferences file, read with plutil (which only prints). Empty when unreadable.
 */
async function ownJids(folder: string, plutil: string, signal?: AbortSignal): Promise<Set<string>> {
  const file = join(folder, "Library", "Preferences", "group.net.whatsapp.WhatsApp.shared.plist");
  if (!existsSync(file)) return new Set();
  const value = (key: string) =>
    new Promise<string | null>((done) => {
      execFile(plutil, ["-extract", key, "raw", "-o", "-", file], { timeout: 5_000, signal }, (error, stdout) => done(error ? null : String(stdout).trim()));
    });
  const values = await Promise.all([value("OwnJabberID"), value("lid")]);
  return new Set(values.filter(isPersonJid));
}

/**
 * The name to show for each of these person ids (group members), keyed by id:
 * the instructor's chat with them (ZPARTNERNAME, by the id or by their number), else the
 * name they set for themselves (ZWAPROFILEPUSHNAME, same ids), else +digits of
 * their number. An @lid id reaches its number through LID.sqlite. WhatsApp
 * 26.49 and 27.1 keep a code, not a name, in ZWAGROUPMEMBER.ZFIRSTNAME and in a
 * group message's ZPUSHNAME (live 2026-12-22), so those are never read.
 * Missing tables give fewer names, never an error.
 */
/** `strict`: a read that fails for any reason but a missing table or column throws (missingOnly). */
async function personNames(sqlite3: string, folder: string, chatDb: string, jids: string[], signal?: AbortSignal, strict = false): Promise<Map<string, string>> {
  const ids = [...new Set(jids.filter(isPersonJid))];
  const names = new Map<string, string>();
  if (ids.length === 0) return names;
  const phoneOf = new Map<string, string>();
  for (const j of ids) if (JID_PHONE.test(j)) phoneOf.set(j, j.slice(0, j.indexOf("@")));
  const lids = ids.filter((j) => JID_LID.test(j));
  const lidDb = join(folder, "LID.sqlite");
  if (lids.length > 0 && existsSync(lidDb)) {
    try {
      const rows = await query<{ jid: unknown; phone: unknown }>(sqlite3, lidDb, `SELECT ZIDENTIFIER AS jid, ZPHONENUMBER AS phone FROM ZWAZACCOUNT WHERE ZIDENTIFIER IN (${sqlJids(lids)})`, signal);
      for (const r of rows) if (typeof r.jid === "string" && typeof r.phone === "string" && PHONE.test(r.phone)) phoneOf.set(r.jid, r.phone);
    } catch (cause) {
      // no numbers for @lid ids
      if (strict) missingOnly(cause);
    }
  }
  const all = sqlJids([...ids, ...[...phoneOf.values()].map((p) => `${p}@s.whatsapp.net`)]);
  const found = async (sql: string): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    try {
      for (const r of await query<{ jid: unknown; name: unknown }>(sqlite3, chatDb, sql, signal)) {
        const name = cleanName(r.name);
        if (isPersonJid(r.jid) && name !== null && !out.has(r.jid)) out.set(r.jid, name);
      }
    } catch (cause) {
      // no such table in this WhatsApp version
      if (strict) missingOnly(cause);
    }
    return out;
  };
  const chats = await found(`SELECT ZCONTACTJID AS jid, ZPARTNERNAME AS name FROM ZWACHATSESSION WHERE ZSESSIONTYPE = 0 AND ZCONTACTJID IN (${all}) ORDER BY Z_PK`);
  const push = await found(`SELECT ZJID AS jid, ZPUSHNAME AS name FROM ZWAPROFILEPUSHNAME WHERE ZJID IN (${all})`);
  for (const j of ids) {
    const phone = phoneOf.get(j);
    const byPhone = phone === undefined ? undefined : `${phone}@s.whatsapp.net`;
    const name =
      chats.get(j) ?? (byPhone && chats.get(byPhone)) ?? push.get(j) ?? (byPhone && push.get(byPhone)) ?? (phone === undefined ? undefined : `+${phone}`);
    if (name) names.set(j, name);
  }
  return names;
}

/** A member's name: their contact name, else personNames' name for their id; null when none. */
function memberName(m: MemberRow, names: Map<string, string>): string | null {
  return cleanName(m.contact) ?? (m.jid !== null ? names.get(m.jid) : undefined) ?? null;
}

/** Each current member once, in WhatsApp's order, without the instructor and people who left. */
function currentMembers(rows: MemberRow[], own: Set<string>): MemberRow[] {
  const seen = new Set<string>();
  return rows.filter((m) => {
    if (m.active === 0 || m.jid === null || own.has(m.jid) || seen.has(m.jid)) return false;
    seen.add(m.jid);
    return true;
  });
}

/**
 * One WhatsApp group on this Mac, by its group id: its messages oldest first,
 * each from someone else with the writer's name; its current name; its
 * current members. A group not on this Mac reads as empty.
 */
export async function readGroup(jid: string, limit: number, opts: ReadOpts = {}): Promise<GroupRead> {
  if (!GROUP_JID.test(jid)) throw new Error("Not a WhatsApp group id");
  const folder = opts.folder ?? WHATSAPP_FOLDER;
  const sqlite3 = opts.sqlite3 ?? SQLITE3;
  const chatDb = join(folder, "ChatStorage.sqlite");
  if (!existsSync(chatDb)) throw new Error("WhatsApp's chat database isn't on this Mac (is WhatsApp linked here?).");

  const sessions = await query<{ pk: number; name: string | null }>(
    sqlite3,
    chatDb,
    `SELECT Z_PK AS pk, ZPARTNERNAME AS name FROM ZWACHATSESSION WHERE ZSESSIONTYPE = 1 AND ZCONTACTJID = '${jid}' ORDER BY Z_PK DESC`,
    opts.signal,
  );
  const readAt = (opts.now?.() ?? new Date()).toISOString();
  const pks = sessions.map((c) => Number(c.pk)).filter(Number.isInteger);
  if (pks.length === 0) return { chats: [], messages: [], total: 0, newestAt: null, newestJid: null, readAt, members: [] };

  const shown = `ZCHATSESSION IN (${pks.join(",")}) AND ${VISIBLE}`;
  const rows = await query<RawMessageRow & { member: number | null }>(
    sqlite3,
    chatDb,
    `SELECT Z_PK AS id, ZISFROMME AS fromMe, ZMESSAGETYPE AS type, ZTEXT AS text, ZMESSAGEDATE AS at, ZGROUPMEMBER AS member FROM ZWAMESSAGE WHERE ${shown} ORDER BY ZMESSAGEDATE DESC, Z_PK DESC LIMIT ${Math.trunc(limit) + 50}`,
    opts.signal,
  );
  const [{ total } = { total: 0 }] = await query<{ total: number }>(sqlite3, chatDb, `SELECT count(*) AS total FROM ZWAMESSAGE WHERE ${shown}`, opts.signal);
  const shownRows = rows
    .map((r) => ({ m: toMessage(r), member: Number(r.member) }))
    .filter((x) => x.m !== null)
    .slice(0, limit)
    .reverse();

  // The group's members, plus any writer whose member row sits elsewhere.
  const writers = shownRows.map((x) => x.member).filter((pk) => Number.isInteger(pk) && pk > 0);
  const memberRows = await query<MemberRow>(
    sqlite3,
    chatDb,
    `SELECT ${memberColumns} FROM ZWAGROUPMEMBER WHERE ZCHATSESSION IN (${pks.join(",")})${writers.length ? ` OR Z_PK IN (${[...new Set(writers)].join(",")})` : ""} ORDER BY Z_PK`,
    opts.signal,
  );
  const [push, own] = await Promise.all([
    personNames(sqlite3, folder, chatDb, memberRows.map((m) => m.jid).filter(isPersonJid), opts.signal),
    ownJids(folder, opts.plutil ?? PLUTIL, opts.signal),
  ]);
  const byPk = new Map(memberRows.map((m) => [Number(m.pk), m]));
  const messages = shownRows.map(({ m, member }) => {
    const msg = m as NonNullable<typeof m>;
    const writer = byPk.get(member);
    return { ...msg, author: msg.fromMe ? null : (writer ? memberName(writer, push) : null) ?? "Someone" };
  });
  const inGroup = new Set(pks);
  return {
    chats: [{ jid, name: cleanName(sessions[0].name) }],
    messages,
    total: Number(total) || 0,
    newestAt: messages.length === 0 ? null : messages[messages.length - 1].at,
    newestJid: messages.length === 0 ? null : jid,
    readAt,
    members: currentMembers(
      memberRows.filter((m) => inGroup.has(Number(m.chat))),
      own,
    ).map((m) => ({ jid: m.jid as string, name: memberName(m, push) })),
  };
}

/** Rows read per chat for the newest message: the same margin for dropped rows as readChat's. */
const NEWEST_ROWS = 50;

/**
 * The newest message of each asked chat: a person by their number (their phone chat and @lid
 * chat, the newer of the two), a group by its id. At most two queries, however many chats. One
 * entry per asked key; `at: null` when that chat has no visible message here.
 */
export async function newestMessages(phones: string[], groups: string[], opts: ReadOpts = {}): Promise<NewestRead> {
  if (!phones.every((p) => PHONE.test(p))) throw new Error("Not a phone number with country code");
  if (!groups.every((g) => GROUP_JID.test(g))) throw new Error("Not a WhatsApp group id");
  const folder = opts.folder ?? WHATSAPP_FOLDER;
  const sqlite3 = opts.sqlite3 ?? SQLITE3;
  const chatDb = join(folder, "ChatStorage.sqlite");
  if (!existsSync(chatDb)) throw new Error("WhatsApp's chat database isn't on this Mac (is WhatsApp linked here?).");

  // Person chat id to the number it belongs to.
  const phoneOf = new Map<string, string>(phones.map((p) => [`${p}@s.whatsapp.net`, p]));
  const lidDb = join(folder, "LID.sqlite");
  let partial = false;
  if (phones.length > 0 && existsSync(lidDb)) {
    try {
      const rows = await query<{ jid: unknown; phone: unknown }>(
        sqlite3,
        lidDb,
        `SELECT ZIDENTIFIER AS jid, ZPHONENUMBER AS phone FROM ZWAZACCOUNT WHERE ZPHONENUMBER IN (${phones.map((p) => `'${p}'`).join(",")})`,
        opts.signal,
      );
      for (const r of rows) if (typeof r.jid === "string" && JID_LID.test(r.jid) && typeof r.phone === "string") phoneOf.set(r.jid, r.phone);
    } catch {
      // Carry on with the phone ids, and say so: an answer sent from the @lid chat would be missed.
      partial = true;
    }
  }

  const readAt = (opts.now?.() ?? new Date()).toISOString();
  // Each chat with its own latest visible rows, since toMessage may drop some. Text and photo
  // rows only need to say whether there is text, which keeps the answer small.
  // Group ids matched GROUP_JID above, so they are safe to quote.
  const rows = await query<RawMessageRow & { jid: string }>(
    sqlite3,
    chatDb,
    `SELECT s.ZCONTACTJID AS jid, m.Z_PK AS id, m.ZISFROMME AS fromMe, m.ZMESSAGETYPE AS type,` +
      ` CASE WHEN COALESCE(m.ZMESSAGETYPE, 0) IN (0, 1, 7) THEN substr(m.ZTEXT, 1, 1) ELSE m.ZTEXT END AS text, m.ZMESSAGEDATE AS at` +
      ` FROM ZWACHATSESSION s JOIN ZWAMESSAGE m ON m.Z_PK IN` +
      ` (SELECT Z_PK FROM ZWAMESSAGE WHERE ZCHATSESSION = s.Z_PK AND ${VISIBLE} ORDER BY ZMESSAGEDATE DESC, Z_PK DESC LIMIT ${NEWEST_ROWS})` +
      ` WHERE (s.ZSESSIONTYPE = 0 AND s.ZCONTACTJID IN (${sqlJids(phoneOf.keys())}))` +
      ` OR (s.ZSESSIONTYPE = 1 AND s.ZCONTACTJID IN (${groups.map((g) => `'${g}'`).join(",")}))` +
      // Oldest first, so the last row kept for a key is its newest.
      ` ORDER BY m.ZMESSAGEDATE, m.Z_PK`,
    opts.signal,
  );
  const newest = new Map<string, ChatMessage>();
  const mine = new Map<string, string>();
  for (const r of rows) {
    const message = toMessage(r);
    if (message === null) continue;
    const key = phoneOf.get(r.jid) ?? r.jid;
    newest.set(key, message);
    if (message.fromMe) mine.set(key, message.at);
  }
  const chats = [...new Set([...phones, ...groups])].map((key) => {
    const m = newest.get(key);
    return { key, at: m?.at ?? null, fromMe: m?.fromMe ?? null, mineAt: mine.get(key) ?? null };
  });
  return { chats, readAt, partial };
}

/** How many groups sharedGroups returns at most. */
export const SHARED_GROUPS_MAX = 20;
const SHARED_NAMES_MAX = 6;

/**
 * The WhatsApp groups on this Mac that any of these numbers is a current
 * member of (by phone id or, through LID.sqlite, @lid id), newest last
 * message first, at most 20. Removed groups are left out.
 */
export async function sharedGroups(phones: string[], opts: Omit<ReadOpts, "now"> = {}): Promise<SharedGroups> {
  if (phones.length === 0 || phones.length > 20 || !phones.every((p) => PHONE.test(p))) throw new Error("Not a phone number with country code");
  const folder = opts.folder ?? WHATSAPP_FOLDER;
  const sqlite3 = opts.sqlite3 ?? SQLITE3;
  const chatDb = join(folder, "ChatStorage.sqlite");
  if (!existsSync(chatDb)) throw new Error("WhatsApp's chat database isn't on this Mac (is WhatsApp linked here?).");

  const jids: string[] = [];
  for (const phone of new Set(phones)) jids.push(...(await phoneJids(phone, folder, sqlite3, opts.signal)));
  const [{ removed } = { removed: 0 }] = await query<{ removed: number }>(
    sqlite3,
    chatDb,
    "SELECT count(*) AS removed FROM pragma_table_info('ZWACHATSESSION') WHERE name = 'ZREMOVED'",
    opts.signal,
  );
  const sessions = await query<{ pk: number; jid: string; name: string | null; last: number | null }>(
    sqlite3,
    chatDb,
    `SELECT s.Z_PK AS pk, s.ZCONTACTJID AS jid, s.ZPARTNERNAME AS name,` +
      ` (SELECT max(ZMESSAGEDATE) FROM ZWAMESSAGE WHERE ZCHATSESSION = s.Z_PK AND ${VISIBLE}) AS last` +
      ` FROM ZWACHATSESSION s WHERE s.ZSESSIONTYPE = 1${Number(removed) > 0 ? " AND COALESCE(s.ZREMOVED, 0) = 0" : ""}` +
      ` AND s.Z_PK IN (SELECT ZCHATSESSION FROM ZWAGROUPMEMBER WHERE ZMEMBERJID IN (${sqlJids(jids)}) AND ${ACTIVE})` +
      ` ORDER BY last IS NULL, last DESC, s.Z_PK DESC LIMIT ${SHARED_GROUPS_MAX * 2}`,
    opts.signal,
  );
  const seen = new Set<string>();
  const groups = sessions
    .filter((g) => {
      if (typeof g.jid !== "string" || !GROUP_JID.test(g.jid) || seen.has(g.jid)) return false;
      seen.add(g.jid);
      return true;
    })
    .slice(0, SHARED_GROUPS_MAX);
  if (groups.length === 0) return { groups: [] };

  const memberRows = await query<MemberRow>(
    sqlite3,
    chatDb,
    `SELECT ${memberColumns} FROM ZWAGROUPMEMBER WHERE ZCHATSESSION IN (${groups.map((g) => Number(g.pk)).join(",")}) AND ${ACTIVE} ORDER BY Z_PK`,
    opts.signal,
  );
  const [push, own] = await Promise.all([
    personNames(sqlite3, folder, chatDb, memberRows.map((m) => m.jid).filter(isPersonJid), opts.signal),
    ownJids(folder, opts.plutil ?? PLUTIL, opts.signal),
  ]);
  return {
    groups: groups.map((g) => {
      const members = currentMembers(
        memberRows.filter((m) => Number(m.chat) === Number(g.pk)),
        own,
      );
      const names = members.map((m) => memberName(m, push)).filter((n): n is string => n !== null);
      return {
        jid: g.jid,
        name: cleanName(g.name),
        members: names.slice(0, SHARED_NAMES_MAX),
        memberCount: members.length,
        lastAt: g.last === null || g.last === undefined ? null : appleToIso(Number(g.last)),
      };
    }),
  };
}

/** A chat whose last date is further ahead of now than this is pinned (WhatsApp moves it ahead). */
const PINNED_AHEAD = 365 * 86_400;

/** Rows from a database that may not be there: no file, or no such table or column, is no rows; any other failure throws. */
async function rowsIfThere<T>(sqlite3: string, path: string, sql: string, signal?: AbortSignal): Promise<T[]> {
  if (!existsSync(path)) return [];
  try {
    return await query<T>(sqlite3, path, sql, signal);
  } catch (cause) {
    missingOnly(cause);
    return [];
  }
}

/** Adds a value to a key's list. */
function addTo<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/**
 * Every private chat on this Mac, one row per number (a person's phone chat and @lid chat are
 * one): the name WhatsApp would show and the last message time (ZLASTMESSAGEDATE, WhatsApp's own
 * order; for a pinned chat or none, the newest visible message). Never message text. Removed
 * chats, the instructor's own chats and chats with no number found are left out (the last counted).
 * A missing LID.sqlite or push-name table gives fewer names or numbers, never an error; a
 * ContactsV2.sqlite that can't be read for any reason only drops the address book's names and numbers.
 */
export async function listPeople(opts: ReadOpts = {}): Promise<PeopleRead> {
  return (await privateChats(opts)).read;
}

/**
 * listPeople's read, and which number each chat row (Z_PK) belongs to; null when none was found.
 * Rows listPeople leaves out (removed, the instructor's own, not a person) are not in the map.
 */
async function privateChats(opts: ReadOpts): Promise<{ read: PeopleRead; phones: Map<number, string | null> }> {
  const folder = opts.folder ?? WHATSAPP_FOLDER;
  const sqlite3 = opts.sqlite3 ?? SQLITE3;
  const chatDb = join(folder, "ChatStorage.sqlite");
  if (!existsSync(chatDb)) throw new Error("WhatsApp's chat database isn't on this Mac (is WhatsApp linked here?).");

  const [{ removed } = { removed: 0 }] = await query<{ removed: number }>(
    sqlite3,
    chatDb,
    "SELECT count(*) AS removed FROM pragma_table_info('ZWACHATSESSION') WHERE name = 'ZREMOVED'",
    opts.signal,
  );
  const pinnedAfter = Math.floor((opts.now?.() ?? new Date()).getTime() / 1000 - APPLE_EPOCH + PINNED_AHEAD);
  const sessions = await query<{ pk: number; jid: unknown; name: unknown; last: number | null }>(
    sqlite3,
    chatDb,
    `SELECT s.Z_PK AS pk, s.ZCONTACTJID AS jid, s.ZPARTNERNAME AS name,` +
      ` CASE WHEN s.ZLASTMESSAGEDATE IS NULL OR s.ZLASTMESSAGEDATE > ${pinnedAfter}` +
      ` THEN (SELECT max(ZMESSAGEDATE) FROM ZWAMESSAGE WHERE ZCHATSESSION = s.Z_PK AND ${VISIBLE}) ELSE s.ZLASTMESSAGEDATE END AS last` +
      ` FROM ZWACHATSESSION s WHERE s.ZSESSIONTYPE = 0${Number(removed) > 0 ? " AND COALESCE(s.ZREMOVED, 0) = 0" : ""} ORDER BY s.Z_PK`,
    opts.signal,
  );
  const chats = sessions.filter((c): c is typeof c & { jid: string } => isPersonJid(c.jid));
  const own = await ownJids(folder, opts.plutil ?? PLUTIL, opts.signal);
  const lids = [...new Set([...chats.map((c) => c.jid), ...own])].filter((j) => JID_LID.test(j));

  // Numbers and names from LID.sqlite (strict: a busy or broken file throws) and the address book
  // (any failure there only drops its names and numbers).
  const [lidPhone, lidNames, bookRows] = await Promise.all([
    lidPhones(sqlite3, folder, lids, opts.signal, true),
    rowsIfThere<{ jid: unknown; name: unknown }>(sqlite3, join(folder, "LID.sqlite"), `SELECT ZIDENTIFIER AS jid, ZDISPLAYNAME AS name FROM ZWAZACCOUNT WHERE ZIDENTIFIER IN (${sqlJids(lids)})`, opts.signal),
    rowsIfThere<{ lid: unknown; name: unknown; phone: unknown }>(sqlite3, join(folder, "ContactsV2.sqlite"), "SELECT ZLID AS lid, ZFULLNAME AS name, ZPHONENUMBER AS phone FROM ZWAADDRESSBOOKCONTACT", opts.signal).catch(
      () => [],
    ),
  ]);
  const bookPhone = new Map<string, string>();
  const bookByLid = new Map<string, unknown[]>();
  const bookByPhone = new Map<string, unknown[]>();
  for (const r of bookRows) {
    const digits = typeof r.phone === "string" ? r.phone.replace(/^\+/, "") : "";
    const phone = PHONE.test(digits) ? digits : null;
    if (typeof r.lid === "string" && JID_LID.test(r.lid)) {
      addTo(bookByLid, r.lid, r.name);
      if (phone !== null && !bookPhone.has(r.lid)) bookPhone.set(r.lid, phone);
    }
    if (phone !== null) addTo(bookByPhone, phone, r.name);
  }
  const phoneOf = (jid: string): string | null => (JID_PHONE.test(jid) ? jid.slice(0, jid.indexOf("@")) : (lidPhone.get(jid) ?? bookPhone.get(jid) ?? null));
  const ownPhones = new Set([...own].map(phoneOf).filter((p): p is string => p !== null));

  // One person per number.
  type Person = { phone: string; lids: string[]; saved: unknown[]; last: number | null };
  const people = new Map<string, Person>();
  const phones = new Map<number, string | null>();
  let noNumber = 0;
  for (const c of chats) {
    if (own.has(c.jid)) continue;
    const phone = phoneOf(c.jid);
    if (phone === null) {
      phones.set(Number(c.pk), null);
      noNumber += 1;
      continue;
    }
    if (ownPhones.has(phone)) continue;
    phones.set(Number(c.pk), phone);
    const person = people.get(phone) ?? { phone, lids: [], saved: [], last: null };
    people.set(phone, person);
    if (JID_LID.test(c.jid)) person.lids.push(c.jid);
    person.saved.push(c.name);
    const last = c.last === null || c.last === undefined ? NaN : Number(c.last);
    if (Number.isFinite(last)) person.last = person.last === null ? last : Math.max(person.last, last);
  }

  // The names people set for themselves, by their phone id and their @lid ids.
  const pushIds = [...people.values()].flatMap((p) => [`${p.phone}@s.whatsapp.net`, ...p.lids]);
  const push = new Map<string, unknown[]>();
  if (pushIds.length > 0) {
    const rows = await rowsIfThere<{ jid: unknown; name: unknown }>(sqlite3, chatDb, `SELECT ZJID AS jid, ZPUSHNAME AS name FROM ZWAPROFILEPUSHNAME WHERE ZJID IN (${sqlJids(pushIds)})`, opts.signal);
    for (const r of rows) if (typeof r.jid === "string") addTo(push, r.jid, r.name);
  }
  const lidName = new Map<string, unknown[]>();
  for (const r of lidNames) if (typeof r.jid === "string") addTo(lidName, r.jid, r.name);

  const sorted = [...people.values()].sort((a, b) => (a.last === null ? 1 : 0) - (b.last === null ? 1 : 0) || (b.last ?? 0) - (a.last ?? 0) || a.phone.localeCompare(b.phone));
  const read: PeopleRead = {
    people: sorted.slice(0, PEOPLE_MAX).map((p) => {
      const named = pickName({
        // The saved name from either chat: the first that is more than a number.
        saved: p.saved.find((n) => !numberOnly(cleanWaName(n))) ?? null,
        // The first address book name that is a name a person chose and more than a number.
        book: [...p.lids.flatMap((l) => bookByLid.get(l) ?? []), ...(bookByPhone.get(p.phone) ?? [])].find((n) => pushNameOk(n) && !numberOnly(cleanWaName(n))) ?? null,
        pushes: [...(push.get(`${p.phone}@s.whatsapp.net`) ?? []), ...p.lids.flatMap((l) => push.get(l) ?? []), ...p.lids.flatMap((l) => lidName.get(l) ?? [])],
      });
      return { phone: p.phone, ...named, lastAt: p.last === null ? null : appleToIso(p.last) };
    }),
    dropped: Math.max(0, sorted.length - PEOPLE_MAX),
    noNumber,
  };
  return { read, phones };
}

/** Each @lid id's phone number through LID.sqlite; empty when it is missing or can't be read. */
/** Each @lid id's phone digits from LID.sqlite. `strict`: a read that fails for any reason but a missing table or column throws. */
async function lidPhones(sqlite3: string, folder: string, lids: string[], signal?: AbortSignal, strict = false): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const lidDb = join(folder, "LID.sqlite");
  const ids = lids.filter((j) => JID_LID.test(j));
  if (ids.length === 0 || !existsSync(lidDb)) return out;
  try {
    const rows = await query<{ jid: unknown; phone: unknown }>(sqlite3, lidDb, `SELECT ZIDENTIFIER AS jid, ZPHONENUMBER AS phone FROM ZWAZACCOUNT WHERE ZIDENTIFIER IN (${sqlJids(ids)})`, signal);
    for (const r of rows) if (typeof r.jid === "string" && typeof r.phone === "string" && PHONE.test(r.phone)) out.set(r.jid, r.phone);
  } catch (cause) {
    // no numbers for @lid ids
    if (strict) missingOnly(cause);
  }
  return out;
}

/** A text message with text: the only rows the study reads. */
const TEXT_ROW = "COALESCE(ZMESSAGETYPE, 0) IN (0, 7) AND ZTEXT IS NOT NULL AND ZTEXT <> ''";

/** Text as an SQL string. */
const sqlText = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** A search word without its star, spaces made single. */
const bareWord = (word: string) => word.normalize("NFC").replace(/\*$/, "").trim().replace(/\s+/g, " ");

/** Every way one letter of a word can begin in a text: either case, with its marks or without (they can follow it). */
function letterWays(letter: string): string[] {
  const [base = "", ...marks] = letter.normalize("NFD");
  const built = [base, ...marks.map((m) => (base + m).normalize("NFC")), ...marks.map((_, i) => (base + marks.slice(0, i + 1).join("")).normalize("NFC"))];
  return [...new Set(built.flatMap((w) => [w, w.toLowerCase(), w.toUpperCase()]))].filter((w) => Array.from(w).length === 1);
}

/**
 * The GLOB pattern that lets through every text a word can be in, and some it isn't in (wordTest
 * decides). SQLite knows upper and lower case for A to Z only, so each letter goes in as a set of its
 * ways; a letter with marks can have them apart, so anything may follow it.
 */
export function globPattern(word: string): string {
  const parts = Array.from(bareWord(word)).map((c) => {
    if (c === " ") return "*";
    if (/\p{L}/u.test(c)) return `[${letterWays(c).join("")}]${c.normalize("NFD") === c ? "" : "*"}`;
    return /[*?[]/.test(c) ? `[${c}]` : /\p{M}/u.test(c) ? "*" : c;
  });
  return `*${parts.join("")}*`;
}

/**
 * Whether a text holds a word as a word: "ski" is not in "asking" or "skip". With a star, a word that
 * starts like it. Scripts without spaces have no word edges, so there it is anywhere.
 */
export function wordTest(word: string): (text: string) => boolean {
  const core = bareWord(word).replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/ /g, "\\s+");
  const letter = "[\\p{L}\\p{M}\\p{N}]";
  const loose = writtenWithoutSpaces(word);
  const re = new RegExp(`${loose ? "" : `(?<!${letter})`}${core}${loose || word.endsWith("*") ? "" : `(?!${letter})`}`, "iu");
  return (text) => re.test(text.normalize("NFC"));
}

/**
 * The private chats where one of the words was written (by either side) in the last `days`: one row per
 * number, newest hit first, at most SEARCH_MAX. The texts are looked at here, on this Mac; what goes
 * out is the name, the number, when and how many, never the text. Groups, removed chats and the
 * instructor's own chat are left out. The words are checked by the host contract (searchWord).
 */
export async function searchChats(words: string[], days: number, opts: ReadOpts = {}): Promise<SearchRead> {
  const { read, phones } = await privateChats(opts);
  const since = Math.floor((opts.now?.() ?? new Date()).getTime() / 1000 - APPLE_EPOCH - Math.trunc(days) * 86_400);
  const like = [...new Set(words.map(globPattern))].map((p) => `ZTEXT GLOB ${sqlText(p)}`).join(" OR ");
  const rows = await query<{ chat: number; at: number; text: string }>(
    opts.sqlite3 ?? SQLITE3,
    join(opts.folder ?? WHATSAPP_FOLDER, "ChatStorage.sqlite"),
    `SELECT ZCHATSESSION AS chat, ZMESSAGEDATE AS at, ZTEXT AS text FROM ZWAMESSAGE` +
      ` WHERE ZCHATSESSION IN (SELECT Z_PK FROM ZWACHATSESSION WHERE ZSESSIONTYPE = 0) AND ZMESSAGEDATE >= ${since} AND ${TEXT_ROW} AND (${like})`,
    opts.signal,
  );
  const tests = words.map(wordTest);
  const found = new Map<string, { hits: number; last: number }>();
  const noNumber = new Set<number>();
  for (const r of rows) {
    const chat = Number(r.chat);
    const phone = phones.get(chat);
    if (phone === undefined || !tests.some((t) => t(String(r.text)))) continue;
    if (phone === null) {
      noNumber.add(chat);
      continue;
    }
    const was = found.get(phone);
    found.set(phone, { hits: (was?.hits ?? 0) + 1, last: Math.max(was?.last ?? Number(r.at), Number(r.at)) });
  }
  const named = new Map(read.people.map((p) => [p.phone, p]));
  const sorted = [...found].sort(([a, x], [b, y]) => y.last - x.last || a.localeCompare(b));
  return {
    people: sorted.slice(0, SEARCH_MAX).map(([phone, { hits, last }]) => ({
      phone,
      name: named.get(phone)?.name ?? null,
      nameKind: named.get(phone)?.nameKind ?? "number",
      lastAt: appleToIso(last),
      hits,
    })),
    dropped: Math.max(0, sorted.length - SEARCH_MAX),
    noNumber: noNumber.size,
  };
}

/** At most SAMPLE_CHARS characters (not UTF-16 units, so an emoji is never cut in half). */
const cutSample = (text: string) => Array.from(text).slice(0, SAMPLE_CHARS).join("");

/** One chat as the study sees it: a person's phone and @lid chats are one. */
type StudyUnit = {
  kind: "person" | "group";
  phone: string | null;
  jid: string;
  /** Every chat id of this chat, for its push names. */
  jids: string[];
  pks: number[];
  title: string | null;
  names: string[];
  mine: number;
  theirs: number;
  first: number | null;
  last: number | null;
};

/**
 * The one-time study's read of this Mac's whole WhatsApp history, read-only: every private chat and
 * group where the instructor wrote at least MIN_MINE text messages, without their own chat and the
 * chats on the skip list (a name that holds a skip entry, any case; or a number that ends with a skip
 * entry's digits, when it has 7 or more). At most MAX_CHATS, most of the instructor's messages first;
 * per chat its people's names and the instructor's `perChat` newest text messages, each with the
 * text message before it, every text cut to SAMPLE_CHARS characters.
 */
export async function studyRead(skip: string[], perChat: number, opts: ReadOpts = {}): Promise<StudyRead> {
  const folder = opts.folder ?? WHATSAPP_FOLDER;
  const sqlite3 = opts.sqlite3 ?? SQLITE3;
  const chatDb = join(folder, "ChatStorage.sqlite");
  if (!existsSync(chatDb)) throw new Error("WhatsApp's chat database isn't on this Mac (is WhatsApp linked here?).");
  const per = Math.max(1, Math.min(20, Math.trunc(perChat)));

  const sessions = await query<{ pk: number; jid: unknown; name: unknown; type: number }>(
    sqlite3,
    chatDb,
    "SELECT Z_PK AS pk, ZCONTACTJID AS jid, ZPARTNERNAME AS name, ZSESSIONTYPE AS type FROM ZWACHATSESSION WHERE ZSESSIONTYPE IN (0, 1) ORDER BY Z_PK",
    opts.signal,
  );
  const counts = await query<{ chat: number; mine: number; theirs: number; first: number | null; last: number | null }>(
    sqlite3,
    chatDb,
    `SELECT ZCHATSESSION AS chat, sum(ZISFROMME = 1) AS mine, sum(COALESCE(ZISFROMME, 0) <> 1) AS theirs, min(ZMESSAGEDATE) AS first, max(ZMESSAGEDATE) AS last FROM ZWAMESSAGE WHERE ${TEXT_ROW} GROUP BY ZCHATSESSION`,
    opts.signal,
  );
  const countOf = new Map(counts.map((c) => [Number(c.chat), c]));
  const own = await ownJids(folder, opts.plutil ?? PLUTIL, opts.signal);

  // Each @lid chat's number, so a person's two chats are one.
  // Strict here and below: the skip list matches these numbers and names, so a read that fails stops the study.
  const phoneOf = await lidPhones(sqlite3, folder, sessions.flatMap((s) => (Number(s.type) === 0 && typeof s.jid === "string" && JID_LID.test(s.jid) ? [s.jid] : [])), opts.signal, true);

  const units = new Map<string, StudyUnit>();
  for (const s of sessions) {
    const jid = s.jid;
    const group = Number(s.type) === 1;
    if (typeof jid !== "string" || (group ? !GROUP_JID.test(jid) : !isPersonJid(jid))) continue;
    const phone = group ? null : JID_PHONE.test(jid) ? jid.slice(0, jid.indexOf("@")) : (phoneOf.get(jid) ?? null);
    const phoneJid = phone === null ? null : `${phone}@s.whatsapp.net`;
    if (own.has(jid) || (phoneJid !== null && own.has(phoneJid))) continue;
    const key = group ? jid : (phoneJid ?? jid);
    const unit = units.get(key) ?? { kind: group ? "group" : "person", phone, jid: key, jids: [], pks: [], title: null, names: [], mine: 0, theirs: 0, first: null, last: null };
    units.set(key, unit);
    unit.jids.push(jid);
    if (phoneJid !== null && !unit.jids.includes(phoneJid)) unit.jids.push(phoneJid);
    unit.pks.push(Number(s.pk));
    const name = cleanName(s.name);
    if (name !== null) {
      if (group) unit.title ??= name;
      else if (!unit.names.includes(name)) unit.names.push(name);
    }
    const c = countOf.get(Number(s.pk));
    if (c === undefined) continue;
    unit.mine += Number(c.mine) || 0;
    unit.theirs += Number(c.theirs) || 0;
    if (c.first !== null) unit.first = unit.first === null ? Number(c.first) : Math.min(unit.first, Number(c.first));
    if (c.last !== null) unit.last = unit.last === null ? Number(c.last) : Math.max(unit.last, Number(c.last));
  }
  const enough = [...units.values()].filter((u) => u.mine >= MIN_MINE);

  // The names people set for themselves count as their names (for the skip list too).
  const people = enough.filter((u) => u.kind === "person");
  if (people.length > 0) {
    try {
      const rows = await query<{ jid: unknown; name: unknown }>(sqlite3, chatDb, `SELECT ZJID AS jid, ZPUSHNAME AS name FROM ZWAPROFILEPUSHNAME WHERE ZJID IN (${sqlJids(people.flatMap((u) => u.jids))})`, opts.signal);
      const byJid = new Map(people.flatMap((u) => u.jids.map((j) => [j, u] as const)));
      for (const r of rows) {
        const name = cleanName(r.name);
        const unit = typeof r.jid === "string" ? byJid.get(r.jid) : undefined;
        if (unit !== undefined && name !== null && !unit.names.includes(name)) unit.names.push(name);
      }
    } catch (cause) {
      // no push-name table in this WhatsApp version
      missingOnly(cause);
    }
  }

  const words = skip.map((w) => w.trim().toLowerCase()).filter((w) => w !== "");
  const numbers = skip.map((w) => w.replace(/\D/g, "")).filter((d) => d.length >= 7);
  /** A name that holds a skip entry (any case), or a number that ends with a skip entry's 7+ digits. */
  const onSkipList = (names: string[], phone: string | null) => names.some((n) => words.some((w) => n.toLowerCase().includes(w))) || (phone !== null && numbers.some((d) => phone.endsWith(d)));
  const skipped = (u: StudyUnit) => onSkipList([...u.names, ...(u.title === null ? [] : [u.title])], u.phone);
  const kept = enough.filter((u) => !skipped(u));
  const chosen = [...kept].sort((a, b) => b.mine - a.mine || (b.last ?? 0) - (a.last ?? 0) || a.jid.localeCompare(b.jid)).slice(0, MAX_CHATS);

  // A group's members' names: their contact name and the names personNames finds (not the +digits stand-in).
  const groups = chosen.filter((u) => u.kind === "group");
  if (groups.length > 0) {
    const unitOf = new Map(groups.flatMap((u) => u.pks.map((pk) => [pk, u] as const)));
    const rows = await query<MemberRow>(sqlite3, chatDb, `SELECT ${memberColumns} FROM ZWAGROUPMEMBER WHERE ZCHATSESSION IN (${[...unitOf.keys()].join(",")}) ORDER BY Z_PK`, opts.signal);
    const members = rows.filter((m) => m.jid !== null && !own.has(m.jid));
    const found = await personNames(sqlite3, folder, chatDb, members.map((m) => m.jid).filter(isPersonJid), opts.signal, true);
    for (const m of members) {
      const unit = unitOf.get(Number(m.chat));
      if (unit === undefined) continue;
      for (const name of [cleanName(m.contact), m.jid === null ? undefined : found.get(m.jid)]) {
        if (name && !name.startsWith("+") && !unit.names.includes(name)) unit.names.push(name);
      }
    }
  }

  // Each chat's newest text messages of yours, with the text message just before each.
  const samples = new Map<StudyUnit, { at: number; pk: number; before: string | null; mine: string }[]>();
  const pks = chosen.flatMap((u) => u.pks);
  if (pks.length > 0) {
    const unitOf = new Map(chosen.flatMap((u) => u.pks.map((pk) => [pk, u] as const)));
    const rows = await query<{ chat: number; pk: number; text: unknown; before: unknown; beforeMine: number | null; beforeMember: number | null; at: number }>(
      sqlite3,
      chatDb,
      `SELECT chat, pk, text, before, beforeMine, beforeMember, at FROM (` +
        `SELECT ZCHATSESSION AS chat, Z_PK AS pk, ZISFROMME AS fromMe, substr(ZTEXT, 1, ${SAMPLE_CHARS}) AS text, ZMESSAGEDATE AS at,` +
        ` LAG(substr(ZTEXT, 1, ${SAMPLE_CHARS})) OVER (PARTITION BY ZCHATSESSION ORDER BY ZMESSAGEDATE, Z_PK) AS before,` +
        ` LAG(ZISFROMME) OVER (PARTITION BY ZCHATSESSION ORDER BY ZMESSAGEDATE, Z_PK) AS beforeMine,` +
        ` LAG(ZGROUPMEMBER) OVER (PARTITION BY ZCHATSESSION ORDER BY ZMESSAGEDATE, Z_PK) AS beforeMember,` +
        ` ROW_NUMBER() OVER (PARTITION BY ZCHATSESSION, ZISFROMME = 1 ORDER BY ZMESSAGEDATE DESC, Z_PK DESC) AS n` +
        ` FROM ZWAMESSAGE WHERE ZCHATSESSION IN (${pks.join(",")}) AND ${TEXT_ROW}` +
        `) WHERE fromMe = 1 AND n <= ${per}`,
      opts.signal,
    );
    // In a group, the message before may be by someone on the skip list: it is never sent. A
    // writer who can't be told apart counts as one while the skip list has anything on it, and a
    // writer whose number is unknown counts as one while the list holds a number.
    const inGroup = (r: (typeof rows)[number]) => unitOf.get(Number(r.chat))?.kind === "group" && Number(r.beforeMine) !== 1 && typeof r.before === "string";
    const writers = [...new Set(rows.filter(inGroup).map((r) => Number(r.beforeMember)).filter((pk) => Number.isInteger(pk) && pk > 0))];
    const skippedWriter = new Set<number>();
    if (skip.length > 0 && writers.length > 0) {
      const members = await query<MemberRow>(sqlite3, chatDb, `SELECT ${memberColumns} FROM ZWAGROUPMEMBER WHERE Z_PK IN (${writers.join(",")})`, opts.signal);
      const ids = members.map((m) => m.jid).filter(isPersonJid);
      const [found, lidPhone] = await Promise.all([personNames(sqlite3, folder, chatDb, ids, opts.signal, true), lidPhones(sqlite3, folder, ids.filter((j) => JID_LID.test(j)), opts.signal, true)]);
      const phoneOfMember = (j: string) => (JID_PHONE.test(j) ? j.slice(0, j.indexOf("@")) : (lidPhone.get(j) ?? null));
      // Every name they set for themselves, under their own id or their phone id: personNames gives one name only.
      const pushed = new Map<string, string[]>();
      const pushIds = [...ids, ...ids.flatMap((j) => (phoneOfMember(j) === null ? [] : [`${phoneOfMember(j)}@s.whatsapp.net`]))];
      if (pushIds.length > 0) {
        try {
          for (const r of await query<{ jid: unknown; name: unknown }>(sqlite3, chatDb, `SELECT ZJID AS jid, ZPUSHNAME AS name FROM ZWAPROFILEPUSHNAME WHERE ZJID IN (${sqlJids(pushIds)})`, opts.signal)) {
            const name = cleanName(r.name);
            if (typeof r.jid === "string" && name !== null) pushed.set(r.jid, [...(pushed.get(r.jid) ?? []), name]);
          }
        } catch (cause) {
          // no push-name table in this WhatsApp version
          missingOnly(cause);
        }
      }
      const known = new Set(members.map((m) => Number(m.pk)));
      for (const pk of writers) if (!known.has(pk)) skippedWriter.add(pk);
      for (const m of members) {
        if (m.jid === null) {
          skippedWriter.add(Number(m.pk));
          continue;
        }
        const phone = phoneOfMember(m.jid);
        const byPhone = phone === null ? [] : (pushed.get(`${phone}@s.whatsapp.net`) ?? []);
        const names = [cleanName(m.contact), found.get(m.jid), ...(pushed.get(m.jid) ?? []), ...byPhone].filter((n): n is string => typeof n === "string");
        if (onSkipList(names, phone) || (phone === null && numbers.length > 0)) skippedWriter.add(Number(m.pk));
      }
    }
    for (const r of rows) {
      const unit = unitOf.get(Number(r.chat));
      if (unit === undefined || typeof r.text !== "string") continue;
      const list = samples.get(unit) ?? [];
      samples.set(unit, list);
      const hidden = inGroup(r) && skip.length > 0 && (!(Number(r.beforeMember) > 0) || skippedWriter.has(Number(r.beforeMember)));
      list.push({ at: Number(r.at), pk: Number(r.pk), before: typeof r.before === "string" && !hidden ? cutSample(r.before) : null, mine: cutSample(r.text) });
    }
  }

  const iso = (t: number | null) => (t === null ? null : appleToIso(t));
  /** Past NAMES_MAX, the names the chat's samples mention (a word of 3+ letters) are kept first, for the leak check. */
  const cappedNames = (u: StudyUnit): string[] => {
    if (u.names.length <= NAMES_MAX) return u.names;
    const nameWords = (t: string) => (t.normalize("NFC").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []).filter((w) => [...w].length >= 3);
    const said = new Set((samples.get(u) ?? []).flatMap((x) => [x.before ?? "", x.mine]).flatMap(nameWords));
    const mentioned = (n: string) => nameWords(n).some((w) => said.has(w));
    return [...u.names.filter(mentioned), ...u.names.filter((n) => !mentioned(n))].slice(0, NAMES_MAX);
  };
  const chats = chosen.map((u) => ({
    kind: u.kind,
    phone: u.phone,
    jid: u.jid,
    title: u.title,
    names: cappedNames(u),
    mine: u.mine,
    theirs: u.theirs,
    firstAt: iso(u.first),
    lastAt: iso(u.last),
    samples: (samples.get(u) ?? [])
      .sort((a, b) => b.at - a.at || b.pk - a.pk)
      .slice(0, per)
      .map(({ before, mine }) => ({ before, mine })),
  }));
  const firsts = chosen.flatMap((u) => (u.first === null ? [] : [u.first]));
  const lasts = chosen.flatMap((u) => (u.last === null ? [] : [u.last]));
  return {
    chats,
    from: firsts.length === 0 ? null : iso(Math.min(...firsts)),
    to: lasts.length === 0 ? null : iso(Math.max(...lasts)),
    skipped: enough.length - kept.length,
    total: kept.length,
  };
}
