"""Helpers for the sender tests (ported from tests/probe_helpers.py on probe/kestrel-user).

Every database is a synthetic fixture under a fake HOME; WhatsApp and AX are always faked."""
from __future__ import annotations

import json

import sqlite3
from datetime import datetime
from pathlib import Path

import helpers  # noqa: F401  sets the fake HOME before anything else runs

from sender import common  # noqa: E402

SCHEMA = Path(__file__).resolve().parent / "fixture" / "schema.sql"
DIGITS = "99955500077"
JID = DIGITS + "@s.whatsapp.net"
HEADER = "Nika Client"
NOW = datetime(2026, 10, 23, 14, 5, 9)
TEXT = "Gamarjoba, your lesson is at 10:00 tomorrow"
CHAT_PK = 1


def job(text=TEXT, send_id="41", jid=JID, created_at="2026-10-23T12:00:00+04:00"):
    """created_at is the agent tests' clock start (NOON in test_sender_agent): a fresh job."""
    return {"send_id": send_id, "chat_jid": jid, "text": text, "created_at": created_at}


def created_ts(body) -> float:
    """The job's created_at as unix seconds (agent tests run their clock from it)."""
    return datetime.fromisoformat(body["created_at"]).timestamp()


def rcpt(header=HEADER, digits=DIGITS, chat_pk=CHAT_PK, url=True, name_unique=True):
    """What the sender derives from WhatsApp's own DB for the job's JID. url: the chat may be
    opened by its number (a phone JID; never an @lid chat). name_unique: no other chat can be
    mistaken for it by name (status.lookup_chat only returns when that holds)."""
    return {"header_name": header, "digits": digits, "chat_pk": chat_pk, "url": url,
            "name_unique": name_unique}


def lookup_outcome(fn, *a, **kw):
    """status.lookup_chat's refusal code; "name_not_unique" when it returns a recipient that
    another chat may be mistaken for by name (name_unique False). Q1, D-2026-10-24-01: a name
    clash no longer refuses at lookup, it makes the contents check mandatory. Else the result."""
    from sender import status
    try:
        r = fn(*a, **kw)
    except status.ChatError as e:
        return e.code
    return "name_not_unique" if isinstance(r, dict) and r.get("name_unique") is False else r


def make_db(home: Path, rows, chats=None, pushes=(), profile_pushes=(), lid_accounts=(),
            book=(), name_dbs=True, members=(), member_pushes=()) -> Path:
    """rows: (pk, chat_pk, from_me, unix_time, text[, ZMESSAGETYPE, default 0 text]). chats: {chat_pk: (jid, partner name)} or
    (jid, partner name, ZSESSIONTYPE); by default chat 1 is JID with HEADER, any other chat a
    fake @lid with a secret name. The name sources next to the DB, as the board reads them:
    pushes (chat_pk, ZPUSHNAME) as incoming rows, profile_pushes (jid, ZPUSHNAME) in
    ZWAPROFILEPUSHNAME, lid_accounts (ZIDENTIFIER, ZPHONENUMBER, ZDISPLAYNAME) in LID.sqlite,
    book (ZLID, ZFULLNAME, ZPHONENUMBER) in ContactsV2.sqlite. name_dbs=False leaves the two
    name databases out. A chat spec may carry a fourth item, ZREMOVED, and a fifth, ZHIDDEN. members (chat_pk,
    ZMEMBERJID, ZCONTACTNAME, ZFIRSTNAME) in ZWAGROUPMEMBER; member_pushes (chat_pk,
    ZMEMBERJID, ZPUSHNAME) as incoming rows from that member (the member row is added when
    missing)."""
    db = common.wa_db_path(home)
    db.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(db)
    con.executescript(SCHEMA.read_text())
    chats = dict(chats or {})
    for chat in sorted({r[1] for r in rows} | {1} | set(chats)):
        spec = chats.get(chat, (JID, HEADER) if chat == 1 else
                         (f"7777000{chat}@lid", f"Secret Name {chat}"))
        jid, name, stype, removed, hidden = (tuple(spec) + (0, None, None)[len(spec) - 2:])[:5]
        con.execute("INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZSESSIONTYPE,"
                    " ZREMOVED, ZHIDDEN) VALUES (?, ?, ?, ?, ?, ?)",
                    (chat, jid, name, stype, removed, hidden))
    for row in rows:
        pk, chat, me, t, text = row[:5]
        con.execute("INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZMESSAGEDATE, ZTEXT,"
                    " ZMESSAGETYPE) VALUES (?, ?, ?, ?, ?, ?)",
                    (pk, chat, me, t - common.APPLE_EPOCH, text, row[5] if len(row) > 5 else 0))
    for i, (chat, push) in enumerate(pushes):
        con.execute("INSERT INTO ZWAMESSAGE (ZCHATSESSION, ZISFROMME, ZMESSAGEDATE, ZTEXT,"
                    " ZMESSAGETYPE, ZPUSHNAME) VALUES (?, 0, ?, 'hi', 0, ?)",
                    (chat, 800000000 + i, push))
    for jid, push in profile_pushes:
        con.execute("INSERT INTO ZWAPROFILEPUSHNAME (ZJID, ZPUSHNAME) VALUES (?, ?)", (jid, push))
    for chat, mjid, cname, fname in members:
        con.execute("INSERT INTO ZWAGROUPMEMBER (ZCHATSESSION, ZMEMBERJID, ZCONTACTNAME,"
                    " ZFIRSTNAME, ZISADMIN, ZISACTIVE) VALUES (?, ?, ?, ?, 0, 1)",
                    (chat, mjid, cname, fname))
    for i, (chat, mjid, push) in enumerate(member_pushes):
        gm = con.execute("SELECT Z_PK FROM ZWAGROUPMEMBER WHERE ZCHATSESSION = ? AND"
                         " ZMEMBERJID = ?", (chat, mjid)).fetchone()
        if gm is None:
            gm = (con.execute("INSERT INTO ZWAGROUPMEMBER (ZCHATSESSION, ZMEMBERJID, ZISADMIN,"
                              " ZISACTIVE) VALUES (?, ?, 0, 1)", (chat, mjid)).lastrowid,)
        con.execute("INSERT INTO ZWAMESSAGE (ZCHATSESSION, ZISFROMME, ZMESSAGEDATE, ZTEXT,"
                    " ZMESSAGETYPE, ZGROUPMEMBER, ZPUSHNAME) VALUES (?, 0, ?, 'hi', 0, ?, ?)",
                    (chat, 800100000 + i, gm[0], push))
    con.commit()
    con.close()
    if name_dbs:
        make_name_dbs(db.parent, lid_accounts, book)
    return db


def make_name_dbs(folder: Path, lid_accounts=(), book=()) -> None:
    """LID.sqlite and ContactsV2.sqlite with the columns the board's reader reads."""
    lid = sqlite3.connect(Path(folder) / "LID.sqlite")
    lid.execute("CREATE TABLE IF NOT EXISTS ZWAZACCOUNT (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER,"
                " Z_OPT INTEGER, ZIDENTIFIER VARCHAR, ZPHONENUMBER VARCHAR, ZDISPLAYNAME VARCHAR,"
                " ZUSERNAME VARCHAR)")
    lid.executemany("INSERT INTO ZWAZACCOUNT (ZIDENTIFIER, ZPHONENUMBER, ZDISPLAYNAME)"
                    " VALUES (?, ?, ?)", lid_accounts)
    lid.commit()
    lid.close()
    ab = sqlite3.connect(Path(folder) / "ContactsV2.sqlite")
    ab.execute("CREATE TABLE IF NOT EXISTS ZWAADDRESSBOOKCONTACT (Z_PK INTEGER PRIMARY KEY,"
               " Z_ENT INTEGER, Z_OPT INTEGER, ZFULLNAME VARCHAR, ZGIVENNAME VARCHAR,"
               " ZLASTNAME VARCHAR, ZBUSINESSNAME VARCHAR, ZLID VARCHAR, ZPHONENUMBER VARCHAR)")
    ab.executemany("INSERT INTO ZWAADDRESSBOOKCONTACT (ZLID, ZFULLNAME, ZPHONENUMBER)"
                   " VALUES (?, ?, ?)", book)
    ab.commit()
    ab.close()


def el(role, x, y, w, h, value=None, title=None, desc=None, path=None, identifier=None):
    e = {"path": path or [0, 1], "role": role, "title": title, "value": value, "desc": desc,
         "pos": [x, y], "size": [w, h]}
    if identifier is not None:
        e["identifier"] = identifier
    return e


SEND_ID = "ChatBar_SendButton"


def good_tree(text=TEXT, header=HEADER, extra=()):
    """A WhatsApp-like window: chat list on the left (x 0 to 300) with a row of the same name,
    conversation pane on the right with the header above the compose box and a Send button.
    The pane is an element, as measured (sends 34 to 36, the one-to-one outline): the compose
    box's parent, from the chat list's right edge to the window's, the whole height, holding the
    bubbles (contents_helpers.bubbles) and the compose bar (contents._pane). The chat list is a
    group too, [0, 0, 6] (a path no test's own elements use), holding one unlabelled row of the
    measured row's shape ([0, 0, 6, 0], 69 px high, its parent's full width, ax._row_shaped):
    the pane is shown to hold no part of the chat list only against a chat-list row the
    snapshot holds (scroll fix 3, contents._list_rows)."""
    return {"ok": True, "frontmost": True, "truncated": False, "windows": 1, "elements": [
        el("AXWindow", 0, 0, 1200, 800, title="WhatsApp", path=[0]),
        el("AXStaticText", 20, 100, 260, 20, value=header, path=[0, 0, 1]),
        el("AXStaticText", 20, 140, 260, 20, value="Other Chat", path=[0, 0, 2]),
        el("AXStaticText", 340, 20, 300, 30, value=header, path=[0, 1, 0]),
        el("AXTextArea", 330, 720, 760, 40, value=text, path=[0, 1, 5]),
        el("AXButton", 1110, 725, 30, 30, desc="Send", path=[0, 1, 6], identifier=SEND_ID),
        el("AXGroup", 300, 0, 900, 800, path=[0, 1]),
        el("AXGroup", 0, 0, 300, 800, path=[0, 0, 6]),
        el("AXGroup", 0, 180, 300, 69, path=[0, 0, 6, 0]),
    ] + list(extra)}


WA_VERSION = "99.0.1"  # the fakes' WhatsApp version (no test reads the real app)
WA_PROCESS = {"pid": 4242, "start": 1792735200.0}  # the fakes' running WhatsApp (pid, start)


def prove_version(home, version=WA_VERSION):
    """state.json with `version` proven by a dry run, so a real send passes the version guard."""
    from sender import common
    p = common.state_path(home)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps({"sends": [], "proven": [
        {"version": version, "at": "2026-10-23T11:00:00+04:00", "send_id": "proof"}]}))


def _front_rule(name, fn):
    """D-2026-11-10-07, one rule for every fake: a raise (make_frontmost) whose code is in
    sender.ACTED and whose front_after is True makes every later snapshot the fake builds read
    `frontmost` True, until the fake says otherwise (it sets raised_front back to False). A fake
    never claims a raise worked while its snapshots show WhatsApp behind: that is the shape of
    the live defect (D-2026-11-10-05). FakeOps applies it to its own make_frontmost and
    ax_snapshot and to every subclass's, so no fake can opt out by overriding one. A blind
    snapshot is left as it is; a reading already True is left as it is (no copy)."""
    if getattr(fn, "front_rule", False):
        return fn
    if name == "make_frontmost":
        def wrapped(self, *a, **kw):
            from sender.sender import ACTED
            got = fn(self, *a, **kw)
            if isinstance(got, tuple) and len(got) == 3 and got[0] in ACTED and got[2] is True:
                self.raised_front = True
            return got
    else:
        def wrapped(self, *a, **kw):
            snap = fn(self, *a, **kw)
            if (getattr(self, "raised_front", False) and isinstance(snap, dict)
                    and snap.get("blind") is not True and snap.get("frontmost") is not True):
                snap = dict(snap, frontmost=True)
            return snap
    wrapped.front_rule = True
    wrapped.__name__, wrapped.__doc__ = fn.__name__, fn.__doc__
    return wrapped


class FakeOps:
    """Records every call in order. Each knob makes one step fail. The raise rule
    (_front_rule, D-2026-11-10-07) holds for this class and every subclass."""

    def __init_subclass__(cls, **kw):
        super().__init_subclass__(**kw)
        for name in ("make_frontmost", "ax_snapshot"):
            if name in cls.__dict__:
                setattr(cls, name, _front_rule(name, cls.__dict__[name]))

    def __init__(self, tree=None, running=True, baseline=10, opened=True, press="ok",
                 sent=(True, 11), baseline_error=None, baseline_step=0):
        self.calls = []
        self.raised_front = False  # set by a raise that worked (_front_rule)
        self.tree = good_tree() if tree is None else tree
        self.running, self.baseline, self.opened = running, baseline, opened
        self.press, self.sent, self.baseline_error = press, sent, baseline_error
        # db_baseline grows by this much on every call after the first (0: the same every time)
        self.baseline_step, self.baseline_reads = baseline_step, 0
        self.urls = []
        self.tail = []  # status.recent_tail rows for the contents check; none: unavailable
        self.t = 0.0  # the fake clock: only sleeps move it (a test may move it elsewhere)
        self.version = WA_VERSION
        # the idle reading (sender.idle.read's shape): well past idle, so a flow that does not
        # test the wait is unchanged. A list is consumed one reading per call (the last repeats).
        self.idle_readings = {"any": 999.0, "key": 999.0, "click": 999.0}
        self.idle_reads = 0
        # sender.idle.touched's age, read once when a dry run failed: long ago by default. None is
        # unreadable, an Exception is raised.
        self.touched_age = 999.0
        self.touched_reads = 0
        # the outgoing-row reads after a typed stop (RealOps.outbound_since): False, True, an
        # Exception to raise, a list consumed one per read (the last repeats), or a function of
        # (baseline, chat_pk) that decides from the baseline it is given
        self.outbound = False
        self.outbound_reads = 0
        # round 3, the app in front: front is the pid the reads give (an int, None, an Exception
        # to raise, or a list consumed one per read, the last repeating). The default is
        # WhatsApp's own pid, so a flow that does not test the restore reads `not_needed`. Reads
        # and restores are not in calls (flows assert their exact calls): front_log keeps them.
        self.front = WA_PROCESS["pid"]
        self.front_reads = 0
        self.alive = True        # app_runs: a bool, an Exception to raise
        self.restore_result = True  # restore_front: a bool, an Exception to raise
        self.front_log = []

    def outbound_since(self, baseline, chat_pk):
        self.calls.append(("outbound_since", baseline, chat_pk))
        self.outbound_reads += 1
        r = self.outbound
        if isinstance(r, list):
            r = r[min(self.outbound_reads, len(r)) - 1]
        if isinstance(r, Exception):
            raise r
        if callable(r):
            return r(baseline, chat_pk)
        return r

    def front_app(self):
        self.front_reads += 1
        self.front_log.append("front_app")
        r = self.front
        if isinstance(r, list):
            r = r[min(self.front_reads, len(r)) - 1]
        if isinstance(r, Exception):
            raise r
        return r

    def app_runs(self, pid):
        self.front_log.append(("app_runs", pid))
        if isinstance(self.alive, Exception):
            raise self.alive
        return self.alive

    def restore_front(self, pid):
        self.front_log.append(("restore_front", pid))
        if isinstance(self.restore_result, Exception):
            raise self.restore_result
        return self.restore_result

    def idle(self):
        self.idle_reads += 1  # not in calls: flows assert their exact calls
        r = self.idle_readings
        if isinstance(r, list):
            r = r[min(self.idle_reads, len(r)) - 1]
        return r

    def touched(self):
        self.touched_reads += 1  # not in calls, as idle
        if isinstance(self.touched_age, Exception):
            raise self.touched_age
        return self.touched_age

    def menu_titles(self):
        return None  # no menu open (the stray step's read, sender._stray); not a call either

    def wa_version(self):
        return self.version  # not a call: flows assert their exact calls

    def wa_process(self):
        return WA_PROCESS  # the same running WhatsApp on every read, not a call either

    def app_running(self):
        self.calls.append("app_running")
        return self.running

    def db_baseline(self):
        self.calls.append("db_baseline")
        if self.baseline_error:
            raise self.baseline_error
        self.baseline_reads += 1
        return self.baseline + self.baseline_step * (self.baseline_reads - 1)

    def recent_tail(self, chat_pk, n):
        self.calls.append(("recent_tail", chat_pk, n))
        if isinstance(self.tail, Exception):
            raise self.tail
        return self.tail

    def open_url(self, url):
        self.calls.append("open_url")
        self.urls.append(url)
        return self.opened

    def ax_snapshot(self):
        self.calls.append("ax_snapshot")
        return self.tree

    def press_button(self, path, label):
        self.calls.append(("press_button", tuple(path), label))
        return self.press

    def press_scroll(self, button):
        self.calls.append(("press_scroll", tuple(button["path"])))
        return "ok"

    def wake(self, path, text):
        self.calls.append(("wake", tuple(path), text))
        return "ok", "focused"

    def find_sent(self, after_pk, text, chat_pk):
        """(found in that chat, its Z_PK or None, found in another chat)"""
        self.calls.append(("find_sent", after_pk, text, chat_pk))
        found, pk = self.sent
        return (found, pk if found else None, False)

    def clock(self):
        return self.t

    def make_frontmost(self):
        self.calls.append("make_frontmost")
        return "ok", "frontmost", True

    def row_act(self, path, header_name, digits, how, level):
        self.calls.append(("row_act", tuple(path), how, level))
        return "no_action"

    def select_child(self, path, header_name, digits):
        self.calls.append(("select_child", tuple(path)))
        return "no_container", None, None

    def click_row(self, path, header_name, digits):
        self.calls.append(("click_row", tuple(path)))
        return "too_small", None

    def ax_shape(self, snap, path):
        from sender import ax
        self.calls.append("ax_shape")
        return ax.shape(snap, None)

    def sleep(self, s):
        self.t += s


for _name in ("make_frontmost", "ax_snapshot"):
    setattr(FakeOps, _name, _front_rule(_name, FakeOps.__dict__[_name]))
