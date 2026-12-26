"""Read-only access to WhatsApp desktop's ChatStorage.sqlite.

Every connection (ChatStorage.sqlite and the two name databases next to it) uses a `mode=ro` URI and `PRAGMA query_only=ON`, so nothing here can write
to WhatsApp's files or mark a chat read. Every connection first checks that the tables and
columns this module relies on exist; if WhatsApp changes its schema the reader fails closed
with SchemaError instead of guessing. The name databases fail closed one by one: a missing or
changed LID.sqlite or ContactsV2.sqlite only drops that name source, it never stops the board.
"""
from __future__ import annotations

import logging
import re
import sqlite3
import threading
import time
import unicodedata
import urllib.parse
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

APPLE_EPOCH = 978307200  # seconds between 1970-01-01 and 2001-01-01

REQUIRED = {
    "ZWACHATSESSION": ["Z_PK", "ZPARTNERNAME", "ZCONTACTJID", "ZSESSIONTYPE", "ZUNREADCOUNT",
                       "ZLASTMESSAGEDATE", "ZREMOVED"],
    "ZWAMESSAGE": ["Z_PK", "ZCHATSESSION", "ZISFROMME", "ZMESSAGEDATE", "ZTEXT", "ZMESSAGETYPE",
                   "ZMEDIAITEM", "ZGROUPMEMBER", "ZPUSHNAME"],
    "ZWAPROFILEPUSHNAME": ["Z_PK", "ZJID", "ZPUSHNAME"],
    "ZWAMEDIAITEM": ["Z_PK", "ZMEDIALOCALPATH"],
    "ZWAGROUPMEMBER": ["Z_PK", "ZCHATSESSION", "ZCONTACTNAME", "ZFIRSTNAME", "ZMEMBERJID",
                       "ZISADMIN", "ZISACTIVE"],
}

# ZSESSIONTYPE: 0 = 1:1, 1 = group. Others (status, broadcast lists) are not shown.
DM, GROUP = 0, 1

# ZMESSAGETYPE. 0 and 1 are proven on a real DB; the rest follow public WhatsApp iOS notes.
# Real counts (brief 4): 0: 1519, 10: 1360, 6: 1351, 1: 39, 14: 23, 3: 19, 4: 18, 7: 17, 2: 10,
# 15: 3, 27: 3, 8: 2. TYPES is the allowlist of client-visible types.
TYPES = {0: "text", 1: "image", 2: "video", 3: "audio", 4: "contact", 5: "location", 7: "text",
         8: "document", 11: "gif", 14: "deleted", 15: "sticker"}
# 6 (group events: joined, left, subject changed) and 10 (system notices: encryption, calls)
# are WhatsApp's own rows, not client text: never shown, never previewed, never polled.
HIDDEN_TYPES = (6, 10)
# Any other type (27 today, whatever WhatsApp adds later) is shown as a bare "Message" only when
# its text does not look like system data: JSON or a list, a JID, or non-text bytes.
_SYSTEM_LOOKING = re.compile(r"^\s*[\[{]|@(?:s\.whatsapp\.net|g\.us|lid|broadcast|newsletter)\b")


def visible_row(mtype, text) -> int:
    """1 if a ZWAMESSAGE row may be shown, previewed and polled; registered as an SQL function."""
    t = 0 if mtype is None else mtype
    if t in TYPES:
        return 1
    if t in HIDDEN_TYPES:
        return 0
    if text is None:
        return 1
    return 0 if not isinstance(text, str) or _SYSTEM_LOOKING.search(text) else 1


VISIBLE = "wa_visible(m.ZMESSAGETYPE, m.ZTEXT)"
LABELS = {"image": "Photo", "video": "Video", "audio": "Voice message", "contact": "Contact",
          "location": "Location", "document": "Document", "gif": "GIF", "deleted": "Message deleted",
          "sticker": "Sticker", "other": "Message", "text": "Message"}

# Preview for a chat whose rows are all hidden system rows (a new group: "created", "added").
NO_MESSAGES_LABEL = "No messages yet"

# Pinned chats carry a far-future session date (real DB: 1.6e11 to 2.2e11 against about 8e8).
PIN_MARGIN = 365 * 86400

# Push names: only values push_name_ok accepts, so an encoded or binary value never hides
# the newest real name in the same source (live 2026-10-23: 90 chats showed "~IAA=").
_PUSH = ("(SELECT p.ZPUSHNAME FROM ZWAPROFILEPUSHNAME p WHERE p.ZJID = {col}"
         " AND wa_push_ok(p.ZPUSHNAME) ORDER BY p.Z_PK DESC LIMIT 1)")
# @lid chats never match ZWAPROFILEPUSHNAME (keyed by phone JIDs). Their push name is on the
# client's own messages: the newest incoming ZPUSHNAME of the chat or group member that is a
# name, on a client row (visible_row): WhatsApp's own system rows (6, 10) are not the client's.
_MSG_PUSH = ("(SELECT pm.ZPUSHNAME FROM ZWAMESSAGE pm WHERE pm.{col} = {key} AND pm.ZISFROMME = 0"
             " AND wa_visible(pm.ZMESSAGETYPE, pm.ZTEXT) AND wa_push_ok(pm.ZPUSHNAME)"
             " ORDER BY pm.ZMESSAGEDATE DESC, pm.Z_PK DESC LIMIT 1)")

log = logging.getLogger(__name__)

# The two name databases next to ChatStorage.sqlite: (file, table, (key, name, phone) columns).
# LID.sqlite: the account behind each @lid jid, with the name the client set (ZDISPLAYNAME).
# ContactsV2.sqlite: the phone's address book; ZFULLNAME is a name the account saved.
NAME_DBS = {
    "lid": ("LID.sqlite", "ZWAZACCOUNT", ("ZIDENTIFIER", "ZDISPLAYNAME", "ZPHONENUMBER")),
    "contacts": ("ContactsV2.sqlite", "ZWAADDRESSBOOKCONTACT", ("ZLID", "ZFULLNAME", "ZPHONENUMBER")),
}
NAMES_TTL = 30  # seconds a loaded name source is reused


class ReaderError(RuntimeError):
    """The WhatsApp database cannot be read. The message never contains chat content."""


class SchemaError(ReaderError):
    """Expected tables or columns are missing: fail closed."""


def ro_uri(path) -> str:
    return "file:" + urllib.parse.quote(str(path)) + "?mode=ro"


def open_ro(path):
    """A read-only connection: `mode=ro` URI plus query_only, so no statement can write."""
    conn = sqlite3.connect(ro_uri(path), uri=True, timeout=5)
    try:
        conn.execute("PRAGMA query_only=ON")
    except sqlite3.Error:
        conn.close()
        raise
    return conn


def iso(apple_ts):
    if apple_ts is None:
        return None
    return datetime.fromtimestamp(float(apple_ts) + APPLE_EPOCH).astimezone().isoformat(timespec="seconds")


def phone_of(jid):
    if jid and jid.endswith("@s.whatsapp.net"):
        return "+" + jid.split("@", 1)[0]
    return None


def as_phone(raw):
    """'+999 555 01 15' or '9995550115' -> '+9995550115'; None when there are no digits."""
    if not raw or not isinstance(raw, str):
        return None
    digits = re.sub(r"\D", "", raw)
    return "+" + digits if digits else None


_SAFE_REASONS = ("database is locked", "unable to open database file", "file is not a database",
                 "database disk image is malformed", "disk I/O error", "no such table", "no such column")


def _sqlite_reason(e):
    """A fixed phrase from SQLite's own error, never free text that could hold data."""
    msg = str(e)
    return next((r for r in _SAFE_REASONS if msg.startswith(r)), "other")


def check_schema(conn, required=REQUIRED) -> None:
    missing = []
    for table, cols in required.items():
        have = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        if not have:
            missing.append(table)
            continue
        missing += [f"{table}.{c}" for c in cols if c not in have]
    if missing:
        raise SchemaError("WhatsApp database schema changed, refusing to read. Missing: "
                          + ", ".join(missing))


# Date and preview come from the newest visible message, never from the session row:
# ZLASTMESSAGEDATE is far-future for pinned chats and ZLASTMESSAGETEXT can hold base64 junk.
_CHAT_SQL = """SELECT c.Z_PK, c.ZCONTACTJID, c.ZPARTNERNAME, c.ZSESSIONTYPE, c.ZUNREADCOUNT,
                      c.ZLASTMESSAGEDATE, lm.ZMESSAGEDATE, lm.ZTEXT, lm.ZMESSAGETYPE, """ + \
    _MSG_PUSH.format(col="ZCHATSESSION", key="c.Z_PK") + ", " + _PUSH.format(col="c.ZCONTACTJID") + """,
                      (SELECT MAX(am.ZMESSAGEDATE) FROM ZWAMESSAGE am WHERE am.ZCHATSESSION = c.Z_PK)
               FROM ZWACHATSESSION c
               LEFT JOIN ZWAMESSAGE lm ON lm.Z_PK = (
                   SELECT m.Z_PK FROM ZWAMESSAGE m WHERE m.ZCHATSESSION = c.Z_PK AND """ + VISIBLE + """
                   ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT 1)
               WHERE c.ZSESSIONTYPE IN (0, 1) AND COALESCE(c.ZREMOVED, 0) = 0"""

_MSG_SQL = """SELECT m.Z_PK, m.ZCHATSESSION, m.ZISFROMME, m.ZMESSAGETYPE, m.ZTEXT, m.ZMESSAGEDATE,
                     mi.ZMEDIALOCALPATH, gm.ZMEMBERJID, gm.ZCONTACTNAME, gm.ZFIRSTNAME,
                     NULLIF(m.ZPUSHNAME, ''), """ + _MSG_PUSH.format(col="ZGROUPMEMBER", key="gm.Z_PK") + \
    ", " + _PUSH.format(col="gm.ZMEMBERJID") + """, c.ZSESSIONTYPE
              FROM ZWAMESSAGE m
              JOIN ZWACHATSESSION c ON c.Z_PK = m.ZCHATSESSION
              LEFT JOIN ZWAMEDIAITEM mi ON mi.Z_PK = m.ZMEDIAITEM
              LEFT JOIN ZWAGROUPMEMBER gm ON gm.Z_PK = m.ZGROUPMEMBER"""


NAME_CAP = 100  # WhatsApp's own limit for group subjects


def clean_name(raw, cap=NAME_CAP):
    """A name made safe to display: control and format characters (newlines, NUL, bidi
    overrides, zero-width) removed, whitespace collapsed, length capped. Still untrusted text:
    rendered as text, and only ever inside the drafter's transcript."""
    if not raw or not isinstance(raw, str):
        return ""
    # line breaks and other controls become a space; bidi and zero-width marks go entirely
    kept = "".join(" " if unicodedata.category(ch) in ("Cc", "Zl", "Zp") else ch
                   for ch in raw if unicodedata.category(ch) != "Cf")
    return " ".join(kept.split())[:cap]


# Base64 as it shows up in name columns: padded ("IAA=" is the bytes 0x20 0x00), or a long
# unbroken token mixing upper case, lower case and digits. A short unpadded word ("Nika",
# "Anna") is valid base64 too, so it is never judged by the alphabet alone.
_B64_PADDED = re.compile(r"[A-Za-z0-9+/]+={1,2}")
_B64_TOKEN = re.compile(r"[A-Za-z0-9+/_-]{24,}={0,2}")


def looks_encoded(s) -> bool:
    """True for text that is encoded data, not a name: base64-like (padded to a multiple of
    four, or a long mixed token)."""
    s = s.strip() if isinstance(s, str) else ""
    if _B64_PADDED.fullmatch(s) and len(s) % 4 == 0:
        return True
    return bool(_B64_TOKEN.fullmatch(s) and re.search(r"\d", s) and re.search(r"[a-z]", s)
                and re.search(r"[A-Z]", s))


def push_name_ok(raw) -> int:
    """1 if a client-chosen value (push name, LID display name) is a name a person chose;
    registered as an SQL function. Not a name: not text (raw bytes), the replacement mark of
    undecodable bytes, nothing left once clean_name strips control and format characters
    (" \x00" is the bytes 0x20 0x00 as text), base64-like data (looks_encoded), or nothing with
    a letter, digit or symbol (emoji) in it. A real name with a stray control character keeps
    its cleaned form, as before."""
    if not isinstance(raw, str) or "\ufffd" in raw:
        return 0
    name = clean_name(raw, None)
    if not name or looks_encoded(name):
        return 0
    return 1 if any(unicodedata.category(ch)[0] in "LNS" for ch in name) else 0


def clean_push(raw):
    """A client-chosen push name: clean_name with WhatsApp's 60-character push-name cap, or ""
    when push_name_ok rejects it, so the next name source is used."""
    return clean_name(raw, 60) if push_name_ok(raw) else ""


def register_sql(conn) -> None:
    """The SQL functions the queries here use (wa_visible, wa_push_ok), on any connection
    that runs them (the board's and the sender's)."""
    conn.create_function("wa_visible", 2, visible_row, deterministic=True)
    conn.create_function("wa_push_ok", 1, push_name_ok, deterministic=True)


def number_only(name):
    return not name or re.fullmatch(r"[+\d\s().-]+", name.strip()) is not None


def contact_name(saved, jid, pushes=(), names=None):
    """(display name, is_push), in WhatsApp's order: a saved name (ZPARTNERNAME or group
    contact name when it is not just a number, else the address book's ZFULLNAME) plain;
    else ~ plus the first usable client-chosen name (pushes in order, then the LID display
    name); else the number. Every client-chosen name goes through clean_push."""
    if isinstance(pushes, str) or pushes is None:
        pushes = (pushes,)
    saved = clean_name(saved)  # saved names and group contact names get the same cleaning
    if saved and not number_only(saved):
        return saved, False
    book = clean_push(names.book_name(jid)) if names else ""
    if book:
        return book, False
    for raw in tuple(pushes) + ((names.lid_name(jid),) if names else ()):
        p = clean_push(raw)
        if p:
            return "~" + p, True
    return saved or phone_of(jid) or jid or "", False


def contact_phone(jid, saved=None, names=None):
    """The number to show and dial: from a phone jid, else the LID or address-book row,
    else a number-only saved name."""
    return (phone_of(jid) or (names.phone(jid) if names else None)
            or (as_phone(saved) if saved and number_only(saved) else None))


def visible_type(mtype):
    return TYPES.get(0 if mtype is None else mtype, "other")


def shown_text(mtype, text):
    """Message text as shown: never the text of an unknown type, which shows as "Message"."""
    return None if visible_type(mtype) == "other" else text


def label_of(mtype, text=None):
    kind = visible_type(mtype)
    return None if kind == "text" and text is not None else LABELS[kind]


def _chat_row(r, now_apple, names=None) -> dict:
    pk, jid, name, stype, unread, session_date, last, text, mtype, msg_push, push, any_row = r
    if stype == GROUP:
        display, is_push = clean_name(name) or jid or "", False  # members can change the subject
    else:
        display, is_push = contact_name(name, jid, (msg_push, push), names)
    pinned = session_date is not None and float(session_date) > now_apple + PIN_MARGIN
    preview = None
    if last is not None:
        text = shown_text(mtype, text)
        preview = text if text is not None else label_of(mtype)
    elif any_row is not None:  # only system rows: never their text
        # WhatsApp sorts these by the session date; the link sync stamps fresh system rows on
        # old groups, so the newest row counts only when that date is missing or the pin sentinel.
        last = session_date if session_date is not None and not pinned else any_row
        preview = NO_MESSAGES_LABEL
    return {"id": pk, "jid": jid, "name": display, "name_is_push": is_push,
            "is_group": stype == GROUP, "phone": None if stype == GROUP else contact_phone(jid, name, names),
            "unread": unread or 0, "pinned": pinned, "last_message_at": iso(last), "preview": preview,
            "_sort": (1 if pinned else 0, float(session_date) if pinned else 0.0,
                      float(last) if last is not None else float("-inf"), pk)}


def _member(jid, cname, fname, pushes, names) -> dict:
    return {"jid": jid, "name": contact_name(cname or fname, jid, pushes, names)[0],
            "phone": contact_phone(jid, None, names)}


def _msg_row(r, dm_sender, names=None) -> dict:
    (pk, chat, me, mtype, text, date, local, mjid, cname, fname, own_push, member_push, profile_push,
     stype) = r
    if me:
        sender = None
    elif stype == GROUP:
        sender = _member(mjid, cname, fname, (own_push, member_push, profile_push), names)
    else:
        sender = dm_sender
    return {"id": pk, "chat_id": chat, "from_me": bool(me), "sender": sender,
            "type": visible_type(mtype), "text": shown_text(mtype, text),
            "label": label_of(mtype, shown_text(mtype, text)),
            "media_url": f"/api/media/{pk}" if local else None, "sent_at": iso(date)}


def _now_apple():
    return datetime.now().timestamp() - APPLE_EPOCH


def _strip_sort(c):
    c.pop("_sort", None)
    return c


class NameSources:
    """Names from LID.sqlite and ContactsV2.sqlite, loaded read-only and reused for `ttl`
    seconds. Each database fails closed on its own: missing, unreadable or with changed
    columns, it just gives no names. Logs carry the file, a status and an error class only."""

    def __init__(self, folder, ttl=NAMES_TTL):
        self.folder = Path(folder)
        self.ttl = ttl
        self._lock = threading.Lock()
        self._loaded_at = None
        self._maps = {key: {} for key in NAME_DBS}
        self._status = {key: "missing" for key in NAME_DBS}

    def _load(self, key):
        fname, table, (kcol, ncol, pcol) = NAME_DBS[key]
        path = self.folder / fname
        if not path.is_file():
            return "missing", {}, None
        try:
            conn = open_ro(path)
        except sqlite3.Error as e:
            return "unavailable", {}, e
        try:
            check_schema(conn, {table: [kcol, ncol, pcol]})
            rows = conn.execute(f"SELECT {kcol}, {ncol}, {pcol} FROM {table}"
                                f" WHERE {kcol} IS NOT NULL ORDER BY Z_PK").fetchall()
        except SchemaError as e:
            return "schema_changed", {}, e
        except sqlite3.Error as e:
            return "unavailable", {}, e
        finally:
            conn.close()
        found = {}
        for k, name, phone in rows:
            have = found.setdefault(k, [None, None])
            have[0] = have[0] or (name if push_name_ok(name) else None)  # a bogus first row hides nothing
            have[1] = have[1] or as_phone(phone)
        return "ok", found, None

    def refresh(self):
        with self._lock:
            if self._loaded_at is not None and time.monotonic() - self._loaded_at < self.ttl:
                return self
            for key in NAME_DBS:
                status, found, err = self._load(key)
                if status != self._status[key]:  # once per change, not on every refresh
                    log.log(logging.INFO if status == "ok" else logging.WARNING, "name source %s: %s%s",
                            NAME_DBS[key][0], status, f" ({err.__class__.__name__})" if err else "")
                self._status[key], self._maps[key] = status, found
            self._loaded_at = time.monotonic()
        return self

    def status(self):
        return dict(self._status)

    def _get(self, key, jid, i):
        row = self._maps[key].get(jid) if jid else None
        return row[i] if row else None

    def book_name(self, jid):
        return self._get("contacts", jid, 0)

    def lid_name(self, jid):
        return self._get("lid", jid, 0)

    def phone(self, jid):
        return self._get("lid", jid, 1) or self._get("contacts", jid, 1)


class Reader:
    def __init__(self, db_path, message_dir=None, last_message_id=None, names_ttl=NAMES_TTL):
        self.db_path = Path(db_path)
        self.message_dir = Path(message_dir) if message_dir else self.db_path.parent / "Message"
        self.last_message_id = last_message_id
        self.last_poll_at = None
        self.names = NameSources(self.db_path.parent, names_ttl)

    def name_sources(self) -> dict:
        """{"lid": status, "contacts": status}; status is ok, missing, unavailable or schema_changed."""
        return self.names.refresh().status()

    @contextmanager
    def connect(self):
        if not self.db_path.is_file():
            raise ReaderError(f"cannot open WhatsApp database: no file at {self.db_path}")
        try:
            conn = sqlite3.connect(ro_uri(self.db_path), uri=True, timeout=5)
        except sqlite3.Error as e:
            raise ReaderError(f"cannot open WhatsApp database ({e.__class__.__name__}); if this is "
                              "a launchd job, check the macOS 'access data from other apps' prompt")
        try:
            conn.execute("PRAGMA query_only=ON")
            register_sql(conn)
            check_schema(conn)
            yield conn
        except sqlite3.Error as e:  # every error after open too: locked, malformed, missing sidecars
            raise ReaderError(f"WhatsApp database read failed ({e.__class__.__name__}: "
                              f"{_sqlite_reason(e)})")
        finally:
            conn.close()

    def chats(self) -> list:
        with self.connect() as conn:
            rows = conn.execute(_CHAT_SQL).fetchall()
        now, names = _now_apple(), self.names.refresh()
        chats = sorted((_chat_row(r, now, names) for r in rows), key=lambda c: c["_sort"], reverse=True)
        return [_strip_sort(c) for c in chats]  # pinned first (most recently pinned on top), then newest

    def chat(self, chat_id):
        with self.connect() as conn:
            r = conn.execute(_CHAT_SQL + " AND c.Z_PK = ?", (chat_id,)).fetchone()
        return _strip_sort(_chat_row(r, _now_apple(), self.names.refresh())) if r else None

    def messages(self, chat_id, before=None, limit=50):
        """(page oldest-first, next_before or None). Paged backwards from the newest."""
        sql = _MSG_SQL + " WHERE m.ZCHATSESSION = ? AND " + VISIBLE
        args = [chat_id]
        if before is not None:
            sql += " AND m.Z_PK < ?"
            args.append(before)
        sql += " ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT ?"
        args.append(limit + 1)
        with self.connect() as conn:
            rows = conn.execute(sql, args).fetchall()
            c = conn.execute(_CHAT_SQL + " AND c.Z_PK = ?", (chat_id,)).fetchone()
        names = self.names.refresh()
        dm_sender = None
        if c is not None and c[3] != GROUP:
            chat = _chat_row(c, _now_apple(), names)  # 1:1 senders carry the chat's own name
            dm_sender = {"jid": chat["jid"], "name": chat["name"], "phone": chat["phone"]}
        more = len(rows) > limit
        page = [_msg_row(r, dm_sender, names) for r in reversed(rows[:limit])]
        return page, (page[0]["id"] if more and page else None)

    def recent_messages(self, chat_id, n: int) -> list:
        return self.messages(chat_id, limit=n)[0]

    def members(self, chat_id) -> list:
        with self.connect() as conn:
            c = conn.execute("SELECT ZSESSIONTYPE FROM ZWACHATSESSION WHERE Z_PK = ?", (chat_id,)).fetchone()
            if not c or c[0] != GROUP:
                raise ValueError("not_a_group")
            rows = conn.execute("SELECT gm.ZMEMBERJID, gm.ZCONTACTNAME, gm.ZFIRSTNAME, gm.ZISADMIN,"
                                " gm.ZISACTIVE, " + _MSG_PUSH.format(col="ZGROUPMEMBER", key="gm.Z_PK") +
                                ", " + _PUSH.format(col="gm.ZMEMBERJID") +
                                " FROM ZWAGROUPMEMBER gm WHERE gm.ZCHATSESSION = ? ORDER BY gm.Z_PK",
                                (chat_id,)).fetchall()
        names = self.names.refresh()
        return [dict(_member(j, cn, fn, (mpush, push), names), is_admin=bool(a), is_active=bool(act))
                for j, cn, fn, a, act, mpush, push in rows]

    def media_local_path(self, message_id):
        """WhatsApp's stored relative path for a message's media, or None. Not yet trusted."""
        with self.connect() as conn:
            r = conn.execute("SELECT mi.ZMEDIALOCALPATH FROM ZWAMESSAGE m JOIN ZWAMEDIAITEM mi"
                             " ON mi.Z_PK = m.ZMEDIAITEM JOIN ZWACHATSESSION c ON c.Z_PK = m.ZCHATSESSION"
                             " WHERE m.Z_PK = ? AND c.ZSESSIONTYPE IN (0, 1) AND COALESCE(c.ZREMOVED, 0) = 0",
                             (message_id,)).fetchone()
        return r[0] if r and r[0] else None

    def advance_to(self, message_id) -> None:
        """Move the cursor after the caller has handled every message up to message_id."""
        if self.last_message_id is None or message_id > self.last_message_id:
            self.last_message_id = message_id

    def poll(self, advance=True) -> list:
        """New messages since the last poll, as id-only dicts. The first poll sets the baseline.
        With advance=False the cursor stays put until advance_to(), so a failed hand-off is
        offered again on the next poll."""
        with self.connect() as conn:
            if self.last_message_id is None:
                top = conn.execute("SELECT COALESCE(MAX(Z_PK), 0) FROM ZWAMESSAGE").fetchone()[0]
                self.last_message_id = top
                self.last_poll_at = datetime.now().astimezone().isoformat(timespec="seconds")
                return []
            rows = conn.execute(
                "SELECT m.Z_PK, m.ZCHATSESSION, m.ZISFROMME, c.ZSESSIONTYPE FROM ZWAMESSAGE m"
                " JOIN ZWACHATSESSION c ON c.Z_PK = m.ZCHATSESSION"
                " WHERE m.Z_PK > ? AND c.ZSESSIONTYPE IN (0, 1) AND " + VISIBLE + " ORDER BY m.Z_PK",
                (self.last_message_id,)).fetchall()
        if rows and advance:
            self.last_message_id = rows[-1][0]
        self.last_poll_at = datetime.now().astimezone().isoformat(timespec="seconds")
        return [{"id": pk, "chat_id": chat, "from_me": bool(me), "is_group": st == GROUP}
                for pk, chat, me, st in rows]

    def find_outgoing(self, chat_id, text, after, exclude=()):
        """The id of the first message sent from this account's number in this chat with exactly this
        text, dated at or after `after` (an aware datetime), skipping the ids in `exclude`; or
        None. The send hand-off uses it to settle a send whose result was `unknown`."""
        with self.connect() as conn:
            rows = conn.execute("SELECT Z_PK FROM ZWAMESSAGE WHERE ZCHATSESSION = ? AND ZISFROMME = 1"
                                " AND ZTEXT = ? AND ZMESSAGEDATE >= ? ORDER BY Z_PK",
                                (chat_id, text, after.timestamp() - APPLE_EPOCH)).fetchall()
        return next((pk for (pk,) in rows if pk not in exclude), None)
