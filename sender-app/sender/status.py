"""WhatsApp DB reads for the sender, and its status snapshot (promoted from probe status.py).

The DB is opened with a `mode=ro` URI and `PRAGMA query_only=ON`. The status queries select
counts and dates only. Two send-time reads touch more and keep it in memory: lookup_chat reads
the chat's name and JID (the header check needs them), find_sent compares the text in SQL and
returns a row id. Neither value is ever written to a result, the status file or a log.
"""
from __future__ import annotations

import os
import sqlite3
import subprocess
import time
from datetime import datetime
from pathlib import Path

from board import reader as names  # the board's own name rules: one version (I1-lid)

from . import ax, common

REQUIRED = {"ZWAMESSAGE": ["Z_PK", "ZISFROMME", "ZMESSAGEDATE"]}
# The send confirm also matches on text and chat. It compares in SQL. The recipient lookup
# reads every name source a chat's header may come from (lookup_chat).
REQUIRED_SEND = {"ZWAMESSAGE": ["Z_PK", "ZISFROMME", "ZTEXT", "ZCHATSESSION", "ZPUSHNAME"],
                 "ZWACHATSESSION": ["Z_PK", "ZCONTACTJID", "ZPARTNERNAME", "ZSESSIONTYPE"],
                 "ZWAPROFILEPUSHNAME": ["ZJID", "ZPUSHNAME"]}
# The recipient lookup also tells which rows can never be the open chat (never_open).
# Group members' names and push names count for their own chats (m-j).
REQUIRED_LOOKUP = {**REQUIRED_SEND,
                   "ZWACHATSESSION": REQUIRED_SEND["ZWACHATSESSION"] + ["ZREMOVED"],
                   "ZWAMESSAGE": REQUIRED_SEND["ZWAMESSAGE"] + ["ZGROUPMEMBER"],
                   "ZWAGROUPMEMBER": ["Z_PK", "ZMEMBERJID", "ZCONTACTNAME", "ZFIRSTNAME"]}


class SchemaError(Exception):
    pass


class ChatError(Exception):
    """`code` is a fixed string: chat_not_found, chat_ambiguous, name_unknown (another chat's
    header cannot be told) or name_source_unavailable (LID.sqlite or ContactsV2.sqlite cannot
    be read); for the recipient itself header_push_name (its header would be a client-chosen name, which the board shows
    as "~Name": not proven on WhatsApp's header, S6 question) or header_unknown (no name, or
    its numbers disagree)."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# sqlite messages are fixed strings, but some carry a path or a table name, so only the kind
# found here is ever written out.
_KINDS = (("file is not a database", "notadb"), ("malformed", "corrupt"),
          ("unable to open", "cantopen"), ("readonly", "readonly"), ("read-only", "readonly"),
          ("locked", "locked"), ("busy", "busy"), ("disk i/o", "ioerr"),
          ("no such table", "no_such_table"), ("not authorized", "auth"),
          ("authorization", "auth"), ("permission", "perm"), ("encrypted", "encrypted"))
SQLITE_MAGIC = b"SQLite format 3\x00"


def error_code(e: BaseException) -> str:
    if isinstance(e, SchemaError):
        return "SchemaError"
    if isinstance(e, OSError):
        import errno
        return "OSError:" + errno.errorcode.get(e.errno or 0, "unknown")
    msg = str(e).lower()
    kind = next((k for needle, k in _KINDS if needle in msg), "other")
    return f"{type(e).__name__}:{kind}"


def _uri(db: Path, params: str) -> str:
    return "file:" + str(db).replace("?", "%3F").replace("#", "%23") + "?" + params


def connect_ro(db: Path, required: dict = REQUIRED, params: str = "mode=ro") -> sqlite3.Connection:
    con = sqlite3.connect(_uri(db, params), uri=True, timeout=5)
    con.execute("PRAGMA query_only=ON")
    names.register_sql(con)  # the board's push-name queries (reader._MSG_PUSH, _PUSH) need them
    for table, cols in required.items():
        have = {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
        missing = [c for c in cols if c not in have]
        if missing:
            con.close()
            raise SchemaError(f"{table} lacks {', '.join(missing)}")
    return con


def db_counts(db: Path, now: float, params: str = "mode=ro") -> dict:
    """Counts and the newest message time. `now` is unix seconds."""
    con = connect_ro(db, params=params)
    try:
        hour_ago = now - 3600 - common.APPLE_EPOCH
        total, newest = con.execute(
            "SELECT COUNT(*), MAX(ZMESSAGEDATE) FROM ZWAMESSAGE").fetchone()
        last_hour, in_last_hour = con.execute(
            "SELECT COUNT(*), COALESCE(SUM(ZISFROMME = 0), 0) FROM ZWAMESSAGE"
            " WHERE ZMESSAGEDATE > ?", (hour_ago,)).fetchone()
    finally:
        con.close()
    newest_iso = None
    if newest is not None:
        newest_iso = common.now_iso(datetime.fromtimestamp(newest + common.APPLE_EPOCH))
    return {"messages_total": total, "messages_last_hour": last_hour,
            "incoming_last_hour": in_last_hour, "newest_message_at": newest_iso}


SNAPSHOT_EVERY = 120  # seconds between snapshot copies for the status file
_last_snapshot = {"t": 0.0, "counts": None}


def via_snapshot(db: Path, fn, work_dir: Path | None = None):
    """Copy the main file and its WAL into a fresh 0700 folder in this user's Application
    Support, run fn(copy, params) on the copy, delete the copy. WhatsApp's own files are only
    read. Used when the in-place read-only open fails."""
    import shutil
    import tempfile
    base = work_dir or common.app_support()
    base.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = Path(tempfile.mkdtemp(prefix="snap-", dir=str(base)))
    try:
        for suffix in ("", "-wal"):
            src = Path(str(db) + suffix)
            if src.exists():
                shutil.copyfile(src, tmp / (common.DB_NAME + suffix))
        return fn(tmp / common.DB_NAME, "mode=rw")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def read_db(db: Path, fn, work_dir: Path | None = None):
    """(result, mode). In place read-only first; on an sqlite error, a snapshot copy. A schema
    mismatch is not retried: it fails closed either way."""
    try:
        return fn(db, "mode=ro"), "ro"
    except sqlite3.Error:
        return via_snapshot(db, fn, work_dir), "snapshot"


def max_pk(db: Path, params: str = "mode=ro") -> int:
    con = connect_ro(db, REQUIRED_SEND, params)
    try:
        return con.execute("SELECT COALESCE(MAX(Z_PK), 0) FROM ZWAMESSAGE").fetchone()[0]
    finally:
        con.close()


def load_names(folder: Path):
    """The board's NameSources for the folder holding WhatsApp's name databases, read fresh.
    Each must read: the board drops a source it cannot read and shows the next name, but the
    sender cannot tell then what a header holds, so it refuses (I1-lid)."""
    src = names.NameSources(folder, ttl=0).refresh()
    if any(v != "ok" for v in src.status().values()):
        raise ChatError("name_source_unavailable")
    return src


class AllNames:
    """Every name and number LID.sqlite and ContactsV2.sqlite hold for each key, from every
    row (I1-lid-b), and every name on a row carrying a given number, whatever its key, also
    none (m-j: a phone-book entry with ZLID NULL). The board's NameSources keeps one row per
    key, the first non-empty name by Z_PK, which is right for display; WhatsApp's header may
    show any row, so the clash check reads them all. The same tables and columns as the board
    (reader.NAME_DBS), read-only. Missing, unreadable or changed: the job is refused
    (name_source_unavailable)."""

    def __init__(self, folder: Path):
        self._names, self._phones, self._by_number = {}, {}, {}
        for fname, table, (kcol, ncol, pcol) in names.NAME_DBS.values():
            path = Path(folder) / fname
            if not path.is_file():
                raise ChatError("name_source_unavailable")
            try:
                con = names.open_ro(path)
                try:
                    names.check_schema(con, {table: [kcol, ncol, pcol]})
                    rows = con.execute(f"SELECT {kcol}, {ncol}, {pcol} FROM {table}").fetchall()
                finally:
                    con.close()
            except (sqlite3.Error, names.SchemaError):
                raise ChatError("name_source_unavailable") from None
            for key, name, phone in rows:
                phone = names.as_phone(phone)
                if isinstance(name, str):
                    if key is not None:
                        self._names.setdefault(key, []).append(name)
                    if phone:
                        self._by_number.setdefault(phone, []).append(name)
                if phone and key is not None:
                    self._phones.setdefault(key, []).append(phone)

    def names_of(self, jid) -> list:
        return list(self._names.get(jid, ())) if jid else []

    def phones_of(self, jid) -> list:
        return list(self._phones.get(jid, ())) if jid else []

    def names_by_number(self, phone) -> list:
        """Every name on a row whose number is `phone` ("+" and digits, reader.as_phone)."""
        return list(self._by_number.get(phone, ())) if phone else []


def _forms(raw) -> list:
    """A name as it may be shown: cleaned and whole (WhatsApp's header), and cut the ways the
    board cuts it (clean_name at 100 and at 60, the push-name cut, also for values the board no longer shows). The cut is display-only; the whole
    name is what a safety comparison needs (I1-lid-b)."""
    out = []
    for n in (names.clean_name(raw, None), names.clean_name(raw), names.clean_name(raw, 60)):
        if n and n not in out:
            out.append(n)
    return out


def shown_names(jid, partner, stype, pushes, every, by_jid=None) -> list | None:
    """Every label a chat's header may show, whichever WhatsApp picks: a group's subject; for
    any other chat the partner name (a name or a number), every address-book name and every
    LID display name of the chat (every row, AllNames), each push name the client used in the
    chat (`pushes`), and its numbers: the JID's, every LID.sqlite and ContactsV2.sqlite row's,
    a number-only partner name (the board's contact_phone). Then, for each of those numbers,
    every name on a name-DB row carrying it, and for the JID and the phone JID of each number,
    every name in `by_jid` (profile push names, group members' contact names, first names and
    push names; m-j). Each name whole and in the board's cut forms (_forms). A push name
    counts as written; _name_key ignores the "~" the board adds. None when no source gives
    anything: what that header shows cannot be told."""
    if stype == names.GROUP:
        return _forms(partner) or None
    by_jid = by_jid or {}
    numbers = [names.phone_of(jid), *every.phones_of(jid)]
    if names.clean_name(partner) and names.number_only(names.clean_name(partner)):
        numbers.append(names.as_phone(partner))
    numbers = list(dict.fromkeys(n for n in numbers if n))
    jids = list(dict.fromkeys([jid] + [n[1:] + "@s.whatsapp.net" for n in numbers]))
    raws = [*every.names_of(jid), *pushes]
    for n in numbers:
        raws += every.names_by_number(n)
    for j in jids:
        raws += by_jid.get(j, []) if j else []
    out = list(_forms(partner))
    for raw in raws:
        out += _forms(raw)
    out += numbers
    out = [n for n in out if n]
    return out or None


STATUS_JID = "status@broadcast"


def never_open(jid, stype, removed) -> bool:
    """A row WhatsApp never shows as a conversation, so it can never be the open chat or a
    chat-list row (m-h): a removed chat (ZREMOVED = 1: the board hides it, reader.py
    _CHAT_SQL; tests/test_server.py) and the status feed, identified by WhatsApp's fixed
    status JID whatever its ZSESSIONTYPE (the real account files it as type 2, census
    2026-10-25; "type 3 only" was a fixture assumption; job.py refuses the JID). Only these
    exact shapes: anything not proven, including broadcast lists, other ZREMOVED values and a
    JID only resembling the status JID, still counts. `stype` is kept for the callers."""
    return removed == 1 or jid == STATUS_JID


# What another chat row is to a send (classify_row).
NEVER_OPEN, SUBJECTLESS, UNKNOWN, NAMED = "never_open", "subjectless_group", "name_unknown", "named"


def classify_row(jid, partner, stype, removed, chat_pushes, every, by_jid) -> tuple:
    """(kind, names) for another chat row, THE rule for which rows refuse and which only make
    names not unique (lookup_chat and name_census both read it):
    - NEVER_OPEN: never the open chat (never_open). Its names are the status posters' push
      names (a reply opens the poster's chat, F3), none for a removed chat.
    - SUBJECTLESS: a counted group (ZSESSIONTYPE 1 under a group JID, common.is_group) whose
      subject is NULL, empty or cleans to nothing. Its header cannot be predicted, so it cannot
      be ruled out as a clash: the recipient's name is not unique (brief 2026-10-25 REQ 2), it
      does not refuse. Every real type 1 row is g.us (census 2026-10-25); a type 1 row under
      any other JID, a malformed one ending "@g.us" included, or none, is unproven and refuses
      as UNKNOWN (m4, review m1).
    - UNKNOWN: any other counted row whose header cannot be told (shown_names None): refuses.
    - NAMED: every name its header may show (shown_names)."""
    if never_open(jid, stype, removed):
        return NEVER_OPEN, ([n for raw in chat_pushes for n in _forms(raw)]
                            if jid == STATUS_JID else [])
    if stype == names.GROUP and common.is_group(jid) and not _forms(partner):
        return SUBJECTLESS, []
    shown = shown_names(jid, partner, stype, chat_pushes, every, by_jid)
    if shown is None:
        return UNKNOWN, []
    return NAMED, shown


# A JID's kind is the part after its last "@"; only these known kinds reach a census label.
JID_KINDS = frozenset(("s.whatsapp.net", "lid", "g.us", "broadcast", "status", "lid.status",
                       "newsletter", "call"))
CENSUS_KEYS = {UNKNOWN: "name_unknown", SUBJECTLESS: "subjectless_groups"}


def shape(stype, jid) -> str:
    """A row's shape as a fixed label "<ZSESSIONTYPE>:<JID kind>", and nothing else from the
    row: a type that is not a small integer is "other" (NULL "null"), a kind not in JID_KINDS
    "other", no "@" at all "none". No JID, name, number or text can reach it."""
    if isinstance(stype, int) and not isinstance(stype, bool) and 0 <= stype <= 99:
        t = str(stype)
    else:
        t = "null" if stype is None else "other"
    if not isinstance(jid, str) or "@" not in jid:
        return t + ":none"
    kind = jid.rsplit("@", 1)[1]
    return t + ":" + (kind if kind in JID_KINDS else "other")


def census_rows(rows, pushes, every, by_jid) -> tuple:
    """(census, named) over chat rows (Z_PK, JID, partner, ZSESSIONTYPE, ZREMOVED), by
    classify_row: census counts by shape every row that refuses ("name_unknown") and every
    subjectless group ("subjectless_groups"); named holds, for each other row, the names that
    may clash. lookup_chat decides with it and name_census reports it: one home (REQ 5)."""
    census = {key: {} for key in CENSUS_KEYS.values()}
    named = []
    for pk, jid, partner, stype, removed in rows:
        kind, shown = classify_row(jid, partner, stype, removed, pushes.get(pk, []), every,
                                   by_jid)
        if kind in CENSUS_KEYS:
            bucket = census[CENSUS_KEYS[kind]]
            label = shape(stype, jid)
            bucket[label] = bucket.get(label, 0) + 1
        else:
            named.append(shown)
    return census, named


def _name_key(s: str) -> str:
    """Two labels with the same key read the same to a person. A phone number, in any of the
    ways it is written or shown ("+1 (555) 000-1111", "1.555.000.1111", with direction marks or
    no-break spaces), is its digits; anything else is its cleaned name, case and whitespace
    insensitive, without a leading "~" (how the board shows a push name)."""
    d = ax.phone_digits(s)
    if d is not None:
        return "tel:" + d
    return "name:" + "".join(ax._norm(s).lstrip("~ ").casefold().split())


def names_clash(other: str, header_name: str, digits: str) -> bool:
    """THE same-name rule (C1, I1-new), the only place it lives: another chat's display name
    clashes with the recipient's header when the two have the same _name_key (equal names, or
    the same number written in two ways: a saved name equal to another chat's number as
    WhatsApp shows it is the I1-new case), or when it would pass the header rule itself (for a
    recipient whose header is its own number: any label carrying exactly its digits). A clash
    means the header cannot tell the two chats apart: the recipient's name is not unique
    (lookup_chat's name_unique False), so the sender sends only on a contents match, never on
    the name rules alone (D-2026-10-24-01, which superseded the ambiguous_name refusal)."""
    if _name_key(other) == _name_key(header_name):
        return True
    return bool(digits) and len(digits) >= 8 and ax.phone_digits(header_name) == digits \
        and ax._digits(other) == digits


def recipient_header(jid, partner, pushes, src, own_jid=None):
    """(header, digits, url) for the recipient's row: the header is the board's contact_name.
    A saved or address-book name is the header as is. A number is matched on its digits: a
    phone JID's own; for an @lid chat the number-only partner name's, which LID.sqlite or the
    address book must not contradict. url: the chat may be opened by its number (phone JIDs
    only, and never the account's own number, own_jid: its chat URL opens Settings, not the
    chat). A push-name header, or anything else that cannot be told, refuses."""
    phone = common.JID.match(jid or "")
    if not phone and not common.LID_JID.match(jid or ""):
        raise ChatError("chat_not_found")
    header, is_push = names.contact_name(partner, jid, pushes, src)
    if is_push:
        raise ChatError("header_push_name")
    if phone:
        return header, phone.group(1), jid != own_jid
    if not header or header == jid:  # the board's last resort: the JID itself, no name at all
        raise ChatError("header_unknown")
    if not names.number_only(header):
        return header, None, False
    digits = ax.phone_digits(header)
    known = src.phone(jid)
    if digits is None or (known and ax.phone_digits(known) != digits):
        raise ChatError("header_unknown")
    return header, digits, False


def group_header(subject, stype):
    """(header, digits, url) for a group recipient (D-2026-10-23-18): its header is the group's
    subject as WhatsApp's DB holds it, whole (the board's display cut is not applied: the pane
    shows the whole subject), cleaned as the board cleans names. No digits and never a URL: a
    group is opened from the chat list. A row that is not a group refuses chat_not_found, a
    subject with nothing in it header_unknown."""
    if stype != names.GROUP:
        raise ChatError("chat_not_found")
    header = names.clean_name(subject, None)
    if not header or not ax._visible(header):
        raise ChatError("header_unknown")
    return header, None, False


_PUSHES = ("SELECT ZCHATSESSION, ZPUSHNAME FROM ZWAMESSAGE WHERE ZISFROMME = 0"
           " AND COALESCE(ZPUSHNAME, '') <> '' GROUP BY ZCHATSESSION, ZPUSHNAME")
# Every push name a group member used, by the member's JID (reader.py _MSG_PUSH reads the same).
_MEMBER_PUSHES = ("SELECT gm.ZMEMBERJID, m.ZPUSHNAME FROM ZWAMESSAGE m JOIN ZWAGROUPMEMBER gm"
                  " ON gm.Z_PK = m.ZGROUPMEMBER WHERE m.ZISFROMME = 0"
                  " AND COALESCE(m.ZPUSHNAME, '') <> '' GROUP BY gm.ZMEMBERJID, m.ZPUSHNAME")


def _name_inputs(con) -> tuple:
    """(pushes by chat, names by JID): every push name a chat's incoming rows carry, and for a
    JID every profile push name and group member contact name, first name and push name."""
    pushes, by_jid = {}, {}
    for chat, push in con.execute(_PUSHES):
        pushes.setdefault(chat, []).append(push)
    for pjid, push in con.execute("SELECT ZJID, ZPUSHNAME FROM ZWAPROFILEPUSHNAME"):
        by_jid.setdefault(pjid, []).append(push)
    for mjid, cname, fname in con.execute(
            "SELECT ZMEMBERJID, ZCONTACTNAME, ZFIRSTNAME FROM ZWAGROUPMEMBER"):
        by_jid.setdefault(mjid, []).extend((cname, fname))
    for mjid, push in con.execute(_MEMBER_PUSHES):
        by_jid.setdefault(mjid, []).append(push)
    return pushes, by_jid


_ROWS = "SELECT Z_PK, ZCONTACTJID, ZPARTNERNAME, ZSESSIONTYPE, ZREMOVED FROM ZWACHATSESSION"


def lookup_chat(db: Path, jid: str, params: str = "mode=ro", names_dir: Path | None = None,
                own_jid: str | None = None, detail: bool = False) -> dict:
    """The recipient as WhatsApp itself knows the JID: its chat row, the name its header shows
    (the board's contact_name for that row: the saved name, the address-book name, or the
    number, which the header rule then matches on the digits) and the digits, from the row,
    not from the job. Every other chat in the DB that can be the open chat (not never_open) is
    held to names_clash under every name it may be shown under (shown_names): one that the
    header could mistake for the recipient makes the name not unique (name_unique False), as
    does a group without a subject, and any other one whose header cannot be told refuses
    (name_unknown; classify_row holds the rule). A name that is not unique no
    longer refuses here (Q1, D-2026-10-24-01: the open chat's contents identify it even when
    names clash): the sender's contents check becomes mandatory, with no fallback to the name
    rules. names_dir: the folder holding
    LID.sqlite and ContactsV2.sqlite (WhatsApp's own, also when `db` is a snapshot copy).
    detail: also return name_clash (True when any names_clash hit over the other chats) and
    subjectless_groups (the census total, an int), for the measure send tool only
    (tools/measure/send_test_text.py); the board's sender never asks and its result is as before."""
    folder = Path(names_dir) if names_dir is not None else Path(db).parent
    src = load_names(folder)
    every = AllNames(folder)
    con = connect_ro(db, REQUIRED_LOOKUP, params)
    try:
        rows = con.execute(
            "SELECT c.Z_PK, c.ZCONTACTJID, c.ZPARTNERNAME, "
            + names._MSG_PUSH.format(col="ZCHATSESSION", key="c.Z_PK") + ", "
            + names._PUSH.format(col="c.ZCONTACTJID")
            + ", c.ZSESSIONTYPE FROM ZWACHATSESSION c WHERE c.ZCONTACTJID = ?", (jid,)).fetchall()
        others = con.execute(_ROWS + " WHERE ZCONTACTJID IS NOT ?", (jid,)).fetchall()
        pushes, by_jid = _name_inputs(con)
    finally:
        con.close()
    if not rows:
        raise ChatError("chat_not_found")
    if len(rows) > 1:
        raise ChatError("chat_ambiguous")
    pk, row_jid, name, msg_push, profile_push, stype = rows[0]
    group = common.is_group(row_jid)
    if group:
        header, digits, url = group_header(name, stype)
    else:
        header, digits, url = recipient_header(row_jid, name, (msg_push, profile_push), src,
                                               own_jid)
    unique, clash, subjectless = _unique(others, pushes, every, by_jid, header, digits)
    # unique: no other chat can be mistaken for this one by name (names_clash over every name
    # each may be shown under). Only then may the contents check fall back to the name rules,
    # and never for a group (`group`, present and True for a group only: sender._look).
    return {"chat_pk": pk, "header_name": header, "digits": digits, "url": url,
            "name_unique": unique, **({"group": True} if group else {}),
            **({"name_clash": clash, "subjectless_groups": subjectless} if detail else {})}


def _unique(others, pushes, every, by_jid, header, digits) -> tuple:
    """(unique, clash, subjectless) for a recipient whose header is `header`, over the other
    chat rows (census_rows, the one rule lookup_chat and new_recipient share): a row whose
    header cannot be told refuses (name_unknown); a subjectless group or a names_clash hit
    makes the name not unique. clash: any names_clash hit; subjectless: the census total."""
    census, named = census_rows(others, pushes, every, by_jid)
    if census["name_unknown"]:
        raise ChatError("name_unknown")
    clash = any(names_clash(n, header, digits) for shown in named for n in shown)
    subjectless = sum(census["subjectless_groups"].values())
    return not subjectless and not clash, clash, subjectless


_VISIBLE_IN = ("SELECT 1 FROM ZWAMESSAGE m WHERE m.ZCHATSESSION = ? AND " + names.VISIBLE
               + " LIMIT 1")


def new_recipient(db: Path, jid: str, names_dir: Path | None = None, own_jid: str | None = None,
                  params: str = "mode=ro") -> dict:
    """The recipient of a job with `new_chat` (round 2f part 2): a phone JID WhatsApp holds no
    conversation with. No chat row for the JID, or one row with no visible message (the board's
    rule, reader.VISIBLE: hidden and system rows do not count), and no visible message in an
    @lid chat that LID.sqlite or ContactsV2.sqlite ties to the same number. Any visible message
    refuses chat_not_new; two rows chat_ambiguous; anything but a phone JID, or the account's
    own number (its URL opens Settings), chat_not_found. The header and digits are
    recipient_header's for the JID with no names from messages (the row's saved name, the
    address book, a profile push name, else the number), url True (the chat is opened by its
    number only), name_unique by the census lookup_chat applies (_unique).
    {chat_pk: the row's Z_PK or None, header_name, digits, url: True, name_unique, new: True}."""
    if not common.JID.match(jid or "") or jid == own_jid:
        raise ChatError("chat_not_found")
    folder = Path(names_dir) if names_dir is not None else Path(db).parent
    src = load_names(folder)
    every = AllNames(folder)
    con = connect_ro(db, {**REQUIRED_LOOKUP, "ZWAMESSAGE": REQUIRED_LOOKUP["ZWAMESSAGE"]
                          + ["ZMESSAGEDATE", "ZMESSAGETYPE"]}, params)
    try:
        rows = con.execute(
            "SELECT c.Z_PK, c.ZPARTNERNAME, " + names._PUSH.format(col="c.ZCONTACTJID")
            + " FROM ZWACHATSESSION c WHERE c.ZCONTACTJID = ?", (jid,)).fetchall()
        others = con.execute(_ROWS + " WHERE ZCONTACTJID IS NOT ?", (jid,)).fetchall()
        tied = _tied(others, jid, every)
        same = [r[0] for r in tied]
        # The person's own @lid chats are not other chats: proven empty below, they carry no
        # name of their own, so they are left out of the census (an empty one would clash on
        # its number, or refuse name_unknown).
        others = [r for r in others if r not in tied]
        if len(rows) > 1:
            raise ChatError("chat_ambiguous")
        if any(con.execute(_VISIBLE_IN, (pk,)).fetchone() for pk in [r[0] for r in rows] + same):
            raise ChatError("chat_not_new")
        if rows:
            pk, partner, profile_push = rows[0]
        else:
            pk, partner = None, None
            profile_push = con.execute(
                "SELECT " + names._PUSH.format(col="?"), (jid,)).fetchone()[0]
        pushes, by_jid = _name_inputs(con)
    finally:
        con.close()
    header, digits, _ = recipient_header(jid, partner, (None, profile_push), src, own_jid)
    unique, _, _ = _unique(others, pushes, every, by_jid, header, digits)
    return {"chat_pk": pk, "header_name": header, "digits": digits, "url": True,
            "name_unique": unique, "new": True}


def _tied(rows, jid, every) -> list:
    """The chat rows (_ROWS shape) that are @lid chats LID.sqlite or ContactsV2.sqlite tie to
    the phone JID's number (AllNames.phones_of): the same person's other chats."""
    number = names.phone_of(jid)
    return [r for r in rows if isinstance(r[1], str) and common.LID_JID.match(r[1])
            and number in every.phones_of(r[1])]


def new_sessions(db: Path, jid: str, names_dir: Path | None = None,
                 params: str = "mode=ro") -> list:
    """Every chat row Z_PK a new chat's text may land in, in Z_PK order: the phone JID's rows
    and the @lid rows tied to its number (_tied, as new_recipient reads them). Empty before
    WhatsApp made the chat. A new chat's confirm reads it after the press."""
    every = AllNames(Path(names_dir) if names_dir is not None else Path(db).parent)
    con = connect_ro(db, REQUIRED_LOOKUP, params)
    try:
        rows = con.execute(_ROWS).fetchall()
    finally:
        con.close()
    return sorted({r[0] for r in rows if r[1] == jid} | {r[0] for r in _tied(rows, jid, every)})


def name_census(db: Path, params: str = "mode=ro", names_dir: Path | None = None) -> dict:
    """{"name_unknown": {shape: n}, "subjectless_groups": {shape: n}} over every chat row in
    the DB, by census_rows, the rule lookup_chat applies. Shape labels and counts only. A name
    source that cannot be read raises ChatError("name_source_unavailable") (AllNames)."""
    folder = Path(names_dir) if names_dir is not None else Path(db).parent
    every = AllNames(folder)
    con = connect_ro(db, REQUIRED_LOOKUP, params)
    try:
        rows = con.execute(_ROWS).fetchall()
        pushes, by_jid = _name_inputs(con)
    finally:
        con.close()
    return census_rows(rows, pushes, every, by_jid)[0]


def take_census(home: Path | None = None) -> dict:
    """This user's census for status.json (agent.serve runs it at start and after each job):
    {"at": time, **name_census} or {"at": time, "error": fixed code}. Never raises. The name
    DBs are read next to WhatsApp's own DB, also when the DB is read from a snapshot copy."""
    at = common.now_iso()
    db = common.wa_db_path(home)
    if not db.is_file():
        return {"at": at, "error": "db_not_found"}
    try:
        counts = read_db(db, lambda p, prm: name_census(p, prm, names_dir=db.parent),
                         common.app_support(home))[0]
    except ChatError as e:
        return {"at": at, "error": e.code}
    except Exception as e:  # noqa: BLE001  a code, never a message that may carry a path
        return {"at": at, "error": error_code(e)}
    return {"at": at, **counts}


REQUIRED_TAIL = {"ZWAMESSAGE": ["Z_PK", "ZCHATSESSION", "ZISFROMME", "ZMESSAGEDATE", "ZTEXT",
                                "ZMESSAGETYPE"]}


LINK_TYPE = 7  # ZMESSAGETYPE of a text message WhatsApp holds a link preview for


def _link_preview(con, pk):
    """(title, summary or None) of the link preview WhatsApp's DB holds for the message `pk`, or
    None when it cannot be told. Read on WhatsApp 26.49.75 (2026-12-30, all 442 rows of type 7 on
    the Pro): one ZWAMEDIAITEM row whose ZTITLE is the title, and one ZWAMESSAGEDATAITEM row per
    link, exactly one of them with a title (the same one) and, in 315 of them, a ZSUMMARY. Any
    other make-up, or a table that cannot be read, is None: the contents check then reads the
    label as without a preview and refuses it, so a changed schema never opens it."""
    try:
        media = con.execute("SELECT ZTITLE FROM ZWAMEDIAITEM WHERE ZMESSAGE = ?", (pk,)).fetchall()
        items = con.execute("SELECT ZTITLE, ZSUMMARY FROM ZWAMESSAGEDATAITEM WHERE ZMESSAGE = ?"
                            " AND (ZTITLE IS NOT NULL OR ZSUMMARY IS NOT NULL)", (pk,)).fetchall()
    except sqlite3.Error:
        return None
    if len(media) != 1 or len(items) != 1 or items[0][0] != media[0][0]:
        return None
    title, summary = items[0]
    if not isinstance(title, str) or not title or not isinstance(summary, (str, type(None))):
        return None  # a summary that is not text is not the same as no summary
    return title, summary or None


def recent_tail(db: Path, chat_pk: int, n: int, params: str = "mode=ro") -> list:
    """The chat's newest `n` messages the board would show (reader.VISIBLE: system rows 6 and
    10 and system-looking unknown types are not rows of the conversation), newest first, as
    (from_me, unix_time, kind, text): kind is the board's visible_type ("text", "image",
    "deleted", ...). A message with a link preview (LINK_TYPE) has a fifth field, (title,
    summary or None), when _link_preview can tell it. Held in memory for one comparison with the
    screen; never written out."""
    con = connect_ro(db, REQUIRED_TAIL, params)
    try:
        rows = con.execute(
            "SELECT m.ZISFROMME, m.ZMESSAGEDATE, m.ZMESSAGETYPE, m.ZTEXT, m.Z_PK FROM ZWAMESSAGE m"
            " WHERE m.ZCHATSESSION = ? AND " + names.VISIBLE
            + " ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT ?", (chat_pk, n)).fetchall()
        previews = {pk: _link_preview(con, pk) for _, _, t, _, pk in rows if t == LINK_TYPE}
    finally:
        con.close()
    return [(bool(me), None if d is None else d + common.APPLE_EPOCH, names.visible_type(t), txt)
            + ((previews[pk],) if previews.get(pk) else ())
            for me, d, t, txt, pk in rows]


def apple_seconds(iso: str) -> float:
    """An ISO time with a zone (a job's reply `at`, job.parse checked it) as WhatsApp's
    ZMESSAGEDATE: unix seconds less common.APPLE_EPOCH."""
    t = iso[:-1] + "+00:00" if iso.endswith("Z") else iso
    return datetime.fromisoformat(t).timestamp() - common.APPLE_EPOCH


def reply_row(db: Path, chat_pk: int, reply: dict, params: str = "mode=ro") -> dict:
    """The one message a job's `reply` names in the chat `chat_pk`: same side (ZISFROMME),
    within a second of its time, a plain text row (ZMESSAGETYPE 0) whose text starts with the
    tag's text (the board keeps the first 200 characters). {pk, from_me, text, at}: at in unix
    seconds, text the whole DB text, both held in memory only. None: ChatError
    reply_not_found; more than one: reply_ambiguous (never a guess)."""
    want = reply["text"]
    if want and "\ud800" <= want[-1] <= "\udfff":
        want = want[:-1]  # the board's 200 cut may split an emoji (UTF-16): drop the half
    t = apple_seconds(reply["at"])
    con = connect_ro(db, REQUIRED_TAIL, params)
    try:
        rows = con.execute(
            "SELECT Z_PK, ZMESSAGEDATE, ZTEXT FROM ZWAMESSAGE WHERE ZCHATSESSION = ?"
            " AND ZISFROMME = ? AND ZMESSAGETYPE = 0 AND ZMESSAGEDATE > ? AND ZMESSAGEDATE < ?",
            (chat_pk, 1 if reply["from_me"] else 0, t - 1.0, t + 1.0)).fetchall()
    finally:
        con.close()
    hits = [r for r in rows if isinstance(r[2], str) and want and r[2].startswith(want)
            and abs(r[1] - t) < 1.0]
    if not hits:
        raise ChatError("reply_not_found")
    if len(hits) > 1:
        raise ChatError("reply_ambiguous")
    pk, d, text = hits[0]
    return {"pk": pk, "from_me": bool(reply["from_me"]), "text": text,
            "at": d + common.APPLE_EPOCH}


def find_sent(db: Path, after_pk: int, text: str, chat_pk: int, params: str = "mode=ro"):
    """(found, wa_pk, elsewhere): an outgoing row newer than `after_pk` with exactly `text` in
    the chat `chat_pk` (its Z_PK), and whether the same text went to any other chat instead."""
    con = connect_ro(db, REQUIRED_SEND, params)
    try:
        rows = con.execute(
            "SELECT Z_PK, ZCHATSESSION = ? FROM ZWAMESSAGE WHERE Z_PK > ? AND ZISFROMME = 1"
            " AND ZTEXT = ? ORDER BY Z_PK", (chat_pk, after_pk, text)).fetchall()
    finally:
        con.close()
    mine = [r[0] for r in rows if r[1] == 1]
    return bool(mine), (mine[0] if mine else None), any(r[1] != 1 for r in rows)


def outbound_since(db: Path, after_pk: int, chat_pk: int, params: str = "mode=ro") -> bool:
    """True when the chat `chat_pk` holds an outgoing row newer than `after_pk`, whatever its
    text: something went out of this chat since the baseline (the input check after a typed stop)."""
    con = connect_ro(db, REQUIRED_SEND, params)
    try:
        return con.execute(
            "SELECT 1 FROM ZWAMESSAGE WHERE Z_PK > ? AND ZISFROMME = 1 AND ZCHATSESSION = ?"
            " LIMIT 1", (after_pk, chat_pk)).fetchone() is not None
    finally:
        con.close()


def app_running(uid: int | None = None) -> bool:
    """WhatsApp running in THIS user (pgrep scoped to our uid, so another user's copy never counts)."""
    uid = os.getuid() if uid is None else uid
    r = subprocess.run(["/usr/bin/pgrep", "-x", "-U", str(uid), common.APP_NAME],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return r.returncode == 0


def console_is_me() -> bool | None:
    """True when this user owns the screen, False when it runs in the background."""
    try:
        return os.stat("/dev/console").st_uid == os.getuid()
    except OSError:
        return None


def snapshot(home: Path | None = None, now: float | None = None, running=app_running,
             console=console_is_me) -> dict:
    now = time.time() if now is None else now
    db = common.wa_db_path(home)
    out = {"updated": common.now_iso(datetime.fromtimestamp(now)),
           "app_running": running(), "session_on_screen": console(),
           "db_found": db.is_file(), "db_readable": False, "db_error": None,
           "messages_total": None, "messages_last_hour": None, "incoming_last_hour": None,
           "newest_message_at": None}
    if out["db_found"]:
        try:
            out.update(db_counts(db, now))
            out["db_readable"] = True
            out["db_mode"] = "ro"
        except (sqlite3.Error, SchemaError, OSError) as e:
            out["db_error"] = error_code(e)
            if not isinstance(e, sqlite3.Error):
                return out
            try:
                if now - _last_snapshot["t"] >= SNAPSHOT_EVERY or _last_snapshot["counts"] is None:
                    _last_snapshot["counts"] = via_snapshot(
                        db, lambda p, prm: db_counts(p, now, prm),
                        common.app_support(home))
                    _last_snapshot["t"] = now
                out.update(_last_snapshot["counts"])
                out["db_readable"] = True
                out["db_mode"] = "snapshot"
            except (sqlite3.Error, SchemaError, OSError) as e2:
                out["db_snapshot_error"] = error_code(e2)
    return out
