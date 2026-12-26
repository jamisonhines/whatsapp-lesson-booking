"""The Create walk, ported from the board (whatsapp-board efb0885,
tools/measure/create_test_group.py), less its test gate (board.create_gate, the fixed test name
and members, the plan file): group_walk's walk, the plan's members selected in turn, the name
set and read back, then ONE Create press, proven in WhatsApp's DB. Nothing is ever typed into a
chat and nothing is sent. Any case other than the proven path backs out without pressing
Create.

make-groups Task 3: the prechecks before any press (prechecks: the create-proven WhatsApp
version, the DB readable, the account's own number known from config own_jid, no member that
number, the name not already a group's), and the DB proof returning the new group's full JID,
the account set aside by own_jid."""
from __future__ import annotations

import sqlite3
import unicodedata
from collections import namedtuple

from . import common, vguard
from .group_walk import (
    SETTLE, TEXT_FIELDS, Walk, creates, digits_match, expect_of, flow_sheet, inside, norm,
    result_rows, row_text, rows_code, selected_count, selected_strip, CHIP_FIELDS, control, find,
    ro, GROUP_SETTLE)

# name: the group name as the job gives it; members: the "+<digits>" numbers in order; dry:
# the job's dry flag (walk to the name step, never press Create), False when not given.
Plan = namedtuple("Plan", "name members dry", defaults=(False,))
CREATE_WORDS = frozenset(norm(w) for w in ("create", "create group", "შექმნა", "создать"))
DB_READS = 30
DB_GAP = 1.0
FRESH_SLACK = 120  # seconds a new group's creation date may sit before the run start
CORE_DATA_EPOCH = 978307200  # 2001-01-01 in Unix seconds
MIN_MEMBERS, MAX_MEMBERS, NAME_MAX = 1, 9, 100  # the spec: 1 to 9 numbers, a name of 100


def plan_sanity(plan):
    """The sanity code refusing a plan, or None."""
    n = len(plan.members)
    if n < MIN_MEMBERS:
        return "too_few_members"
    if n > MAX_MEMBERS:
        return "too_many_members"
    if len(set(plan.members)) != n:
        return "duplicate_member"
    if not isinstance(plan.name, str) or not plan.name.strip():
        return "name_empty"
    if len(plan.name) > NAME_MAX:
        return "name_too_long"
    return None


def strict(v) -> str:
    return unicodedata.normalize("NFKC", v) if isinstance(v, str) else ""


def own_number(own_jid):
    """"+<digits>" of config own_jid (a phone JID), or None when it is not one."""
    m = common.JID.fullmatch(own_jid) if isinstance(own_jid, str) else None
    return "+" + m.group(1) if m else None


def name_used(state, name) -> bool:
    """True when any group session in state has name, compared after NFKC, case folding and
    whitespace collapsing (group_walk.norm), so a name differing only in case or width counts
    as used."""
    key = norm(name)
    return any(norm(g.get("name")) == key for g in state["groups"] if g.get("name"))


def db_checks(state, plan, own_jid):
    """The prechecks that read the DB and config, in order: db_unreadable, own_number_unknown,
    member_is_own_number, name_already_used; or None."""
    if state is None:
        return "db_unreadable"
    own = own_number(own_jid)
    if own is None:
        return "own_number_unknown"
    if own in set(plan.members):
        return "member_is_own_number"
    if name_used(state, plan.name):
        return "name_already_used"
    return None


def prechecks(state, plan, own_jid, version, vstate):
    """The code refusing a create job before anything is pressed, or None, checked in this
    order: version_unproven (a real job only: the WhatsApp version now has no clean create dry
    run on record, vguard.is_create_proven; a version proven for sends does not count; skipped
    for a dry job), db_unreadable, own_number_unknown, member_is_own_number, name_already_used.

    state: db_state(db, phones_of), the DB read now, None when unreadable. The caller reads it
    as db_state(db, status.AllNames(db.parent).phones_of) with db = common.wa_db_path(home)
    (AllNames raising status.ChatError reads as None), and passes the same reader to create()
    as its `read`.
    plan: Plan(name, members, dry) from the create job (create_job.parse: name, members, dry).
    own_jid: config own_jid ("<digits>@s.whatsapp.net", or None when not set).
    version: the WhatsApp version now (vguard.snapshot(ops)["version"], None when unreadable).
    vstate: the state.json path (common.state_path(home)), where the create_proven list is."""
    if not plan.dry and not vguard.is_create_proven(vstate, version):
        return "version_unproven"
    return db_checks(state, plan, own_jid)


def refusal(snap, state, plan, own_jid=None):
    """The code that refuses before any press, or None. snap is one read-only snapshot, state
    the DB read (None when unreadable), plan the group to create, own_jid config own_jid. The
    DB checks are prechecks' own (db_checks), run again on create()'s own read."""
    if snap.get("frontmost") is not True:
        return "not_frontmost"
    code = plan_sanity(plan)
    if code:
        return code
    return db_checks(state, plan, own_jid)


def chip_key(c):
    return tuple(str(c.get(f) or "") for f in CHIP_FIELDS)


def already_ticked(row, chips, typed) -> bool:
    """The searched number's one row is already a chip (a contact with two numbers, both in
    the plan: the second search finds the first's row, ticked). Pressing it would untick it.
    The same tests as the member proof: a chip reading the row's name, or carrying the typed
    number's digits."""
    name = norm(row.get("desc"))
    return any((bool(name) and any(norm(c.get(f)) == name for f in CHIP_FIELDS))
               or digits_match(row, c, typed) for c in chips)


class CreateWalk(Walk):
    """Walk, then each further member, the name, and Create in a separate call. walk_to_name
    walks to the name step and reads the name back (every member ticked and proven); Create goes
    only through press_create, which refuses unless walk_to_name proved every member and the
    name, re-reads the name step first, and refuses any second call."""

    def __init__(self, native, plan=None, may_press=None):
        super().__init__(native)
        self.plan = plan
        self.may_press = may_press  # a last gate before Create is counted: None, or a code
        self.proven = set()
        self.create_presses = 0
        self.create_el = None  # the one Create control of the proven name step

    def walk_to_name(self, plan=None) -> dict:
        """Steps 0 to 8: the walk, every member of plan in order, Next, the name typed and read
        back, and the one Create control found. {stopped_at, code}; stopped_at None when all
        of it was proven. Nothing here presses Create."""
        if plan is not None:
            self.plan = plan
        stopped, code = self.run(self.plan.members[0])
        return {"stopped_at": stopped, "code": code}

    def press_create(self) -> dict:
        """Step 9, the one Create press: only after walk_to_name proved every member and the
        name, on the name step re-read now (one subject field holding the name, exactly one
        Create control, the one proven), never twice. Then one read of the screen Create left,
        recorded; nothing is pressed after it. {stopped_at, code}."""
        if self.create_presses >= 1:
            return {"stopped_at": 9, "code": "create_already_pressed"}
        need = {"member_%d" % n for n in range(1, len(self.plan.members) + 1)} | {"name"}
        if self.proven != need or self.create_el is None:
            return {"stopped_at": 9, "code": "create_not_proven"}
        s, els = self.snap()
        kind, sheet = flow_sheet(els, self.typed)
        live = [e for e in inside(els, sheet) if e.get("role") in TEXT_FIELDS] \
            if kind == "name" else []
        cr = creates(inside(els, sheet)) if kind == "name" else []
        if not (len(live) == 1 and strict(live[0].get("value")) == self.plan.name and
                len(cr) == 1 and expect_of(cr[0]) == expect_of(self.create_el)):
            self.record(9, "create_screen_changed", s, kind=kind)
            return {"stopped_at": 9, "code": "create_screen_changed"}
        gate = self.may_press() if self.may_press else None
        if gate:
            self.record(9, gate, s)  # refused before the count: the walk backs out, failed
            return {"stopped_at": 9, "code": gate}
        self.create_presses += 1
        self.attempted = True
        code = self.n.press_create(cr[0]["path"], expect_of(cr[0]))
        if code != "ok":
            self.record(9, code, s)
            return {"stopped_at": 9, "code": code}
        self.n.sleep(SETTLE)
        s, els, kind, _, r = self.settle(lambda k, _sh, _e: k == "none")
        self.record(9, "ok", s, kind_after=kind, settle_reads=r)
        return {"stopped_at": None, "code": "ok"}

    def left_open(self) -> bool:
        """After Create: one read only, nothing pressed. True unless the main window shows no
        sheet and its new chat control (the name sheet still up, an alert, an unreadable
        screen)."""
        s, els = self.snap()
        kind, _ = flow_sheet(els, self.typed)
        ok = s.get("ok") is not False and kind == "none" and find(els, "new_chat")[1] == "ok"
        self.record(10, "ok" if ok else "left_open", s, kind=kind)
        return not ok

    def select_member(self, n, s, els):
        """Member n: exactly one result row (none is number_not_found, several stop too), the
        count reads n-1 and n-1 chips, and the row is not already a chip (a contact with two
        numbers: member_already_ticked); the row's text pressed; proof is the count n AND
        exactly n chips AND exactly one new chip that passes the saved rule (norm equal to the
        row's desc) or digits_match."""
        kind, sheet = flow_sheet(els, self.typed)
        if kind != "picker":
            return self.stop(5, "screen_not_reached", s, member=n)
        rows, code = result_rows(els, sheet, self.typed)
        if code == "ok" and len(rows) != 1:
            code = rows_code(rows)
        count0, _ = selected_count(els, sheet, self.typed)
        chips = selected_strip(els, sheet, self.typed)
        chips0 = [chip_key(c) for c in chips]
        if code == "ok" and (count0 != n - 1 or len(chips0) != n - 1):
            code = "count_not_%d" % (n - 1)
        if code == "ok" and already_ticked(rows[0], chips, self.typed):
            code = "member_already_ticked"
        if code != "ok":
            return self.stop(5, code, s, member=n, rows_found=len(rows))
        row = rows[0]
        text, code = row_text(els, row)
        if code == "ok":
            code = self.press(5, "picker_text", text, els, row=row)
        if code != "ok":
            return self.stop(5, code, s, member=n)
        s, els, kind, sheet, r = self.settle(
            lambda k, sh, e: k == "picker" and self.member_proof(n, e, sh, row, chips0)[0])
        ok, info = self.member_proof(n, els, sheet, row, chips0) if kind == "picker" \
            else (False, {"kind_after": kind})
        if not ok:
            return self.stop(5, "member_%d_not_proven" % n, s, member=n, **info)
        self.proven.add("member_%d" % n)
        self.record(5, "ok", s, member=n, settle_reads=r, **info)
        return None, "ok", s, els

    def member_proof(self, n, els, sheet, row, chips0):
        count, _ = selected_count(els, sheet, self.typed)
        chips = selected_strip(els, sheet, self.typed)
        left = list(chips0)
        new = []
        for c in chips:
            k = chip_key(c)
            if k in left:
                left.remove(k)
            else:
                new.append(c)
        name = norm(row.get("desc"))
        passes = len(new) == 1 and (
            (bool(name) and any(norm(new[0].get(f)) == name for f in CHIP_FIELDS))
            or digits_match(row, new[0], self.typed))
        ok = count == n and len(chips) == n and len(new) == 1 and passes
        return ok, {"count_after": count, "chips": len(chips), "new_chips": len(new),
                    "new_chip_passes": passes}

    def stop(self, step, code, s, **info):
        self.record(step, code, s or {}, **info)
        return step, code, s, None

    def select(self, s, els):
        """Member 1 (already searched by run), then each further member searched and selected
        in plan order, then Next and the name step."""
        members = self.plan.members
        for n in range(1, len(members) + 1):
            if n > 1:
                kind, sheet = flow_sheet(els, self.typed)
                stopped, code, s, els = self.measure(members[n - 1], sheet, els)
                if stopped is not None:
                    return stopped, code
            stopped, code, s, els = self.select_member(n, s, els)
            if stopped is not None:
                return stopped, code
        kind, sheet = flow_sheet(els, self.typed)
        nxt, code = control(els, sheet, "next", self.typed)
        if nxt is None:
            return self.stop(6, code, s)[:2]
        code = self.press(6, "next", nxt, els)
        s, els, kind, sheet, r = self.settle(lambda k, _sh, _e: k == "name")
        if code == "ok" and kind != "name":
            code = "screen_not_reached"
        if code != "ok":
            return self.stop(6, code, s, settle_reads=r)[:2]
        self.record(6, "ok", s, settle_reads=r)
        return self.name_step(s, els, sheet)

    def name_step(self, s, els, sheet):
        """Step 8: exactly one subject field, the plan's name written, the wake (only when the
        field is proven focused, else stop), then the strict NFKC read back, and exactly one
        Create control on the step (kept for press_create, never pressed here)."""
        fields = [e for e in inside(els, sheet) if e.get("role") in TEXT_FIELDS]
        if len(fields) != 1:
            return self.stop(8, "subject_field_not_one", s, fields=len(fields))[:2]
        path = fields[0]["path"]
        name = self.plan.name
        code = self.n.set_value(path, name)
        if code != "ok":
            return self.stop(8, "name_" + code, s)[:2]
        if self.n.focused_is(path) is not True:
            return self.stop(8, "name_field_not_focused", s, wake="skipped_not_focused")[:2]
        wake = self.n.wake_search(path, name)
        if wake != "ok":
            return self.stop(8, "name_wake_" + str(wake), s)[:2]
        self.n.sleep(SETTLE)
        s, els, kind, sheet, r = self.settle(lambda k, _sh, _e: k == "name")
        live = [e for e in inside(els, sheet) if e.get("role") in TEXT_FIELDS] \
            if kind == "name" else []
        same = len(live) == 1 and strict(live[0].get("value")) == name
        if not same:
            return self.stop(8, "name_readback_mismatch", s, settle_reads=r)[:2]
        cr = creates(inside(els, sheet))
        if len(cr) != 1:
            return self.stop(8, "create_not_one", s, creates=len(cr))[:2]
        self.proven.add("name")
        self.create_el = cr[0]
        self.record(8, "ok", s, wake=wake, read_back_equal=True)
        return None, "ok"


def phone_jid_number(jid):
    """The number of a phone JID: "+" and its user part when that is all digits, else None."""
    user, at, server = str(jid or "").partition("@")
    return "+" + user if at and server == "s.whatsapp.net" and user.isdigit() else None


def is_self(g, m, mine) -> bool:
    """A member row that is the account itself, in any JID form: the creator or owner JID (the
    group was just made by this account), a row whose numbers include the account's number
    (mine, from config own_jid), or a phone JID with exactly its digits.
    Nobody else is ever set aside (STOP LINE, brief 2026-11-01 create member fix)."""
    if m in {g.get("creator"), g.get("owner")} - {None}:
        return True
    if mine & set(g["phones"].get(m) or ()):
        return True
    return phone_jid_number(m) in mine


def members_proof(g, plan, own_jid):
    """(equal, info, non-self rows) for one group session: the account itself in any JID form
    aside (is_self, the account's number from config own_jid; none when own_jid is not set, so
    nothing but the creator or owner JID is set aside), exactly one active row per plan number,
    resolving to the plan's numbers, one distinct number each (the same number from two rows
    counts once, live send run 1). An inactive non-self row fails; so does the account's number
    equal to a plan number."""
    members = plan.members
    own = own_number(own_jid)
    mine = {own} if own else set()
    others = [m for m in g["members"] if not is_self(g, m, mine)]
    phones = [sorted(set(g["phones"].get(m) or [])) for m in others]
    flat = [p for ps in phones for p in ps]
    inactive = [m for m in others if g["active"].get(m) != 1]
    info = {"self_rows": len(g["members"]) - len(others), "inactive_rows": len(inactive)}
    equal = len(phones) == len(members) and all(len(p) == 1 for p in phones) and \
        sorted(flat) == sorted(members) and not inactive and not mine & set(members)
    return equal, info, len(phones)


def db_proof(before, read, sleep, start, plan, own_jid):
    """{ok, code, group_jid, info} over up to DB_READS reads DB_GAP apart: group count up
    exactly 1, exactly one new @g.us session (a group already in before, whatever its name, is
    never counted), its name equal to plan.name, fresh against start (created at most
    FRESH_SLACK seconds before it), its JID a group JID, and its members (the account itself in
    any JID form aside, is_self, by own_jid) exactly the plan's numbers, one active row each.
    An inactive non-self row stops (fails closed); so does the account's number equal to a plan
    number. ok is True only with code "ok", and only then is group_jid the new group's full
    JID (else None). info holds counts, booleans and the pk only."""
    old = {g["pk"] for g in before["groups"]}
    code, info = "create_db_no_new_session", {}

    def done(c, jid=None):
        return {"ok": c == "ok", "code": c, "group_jid": jid if c == "ok" else None,
                "info": info}
    for i in range(DB_READS):
        if i:
            sleep(DB_GAP)
        after = read()
        if after is None:
            code, info = "db_unreadable", {}
            continue
        new = [g for g in after["groups"] if g["pk"] not in old]
        info = {"groups_before": len(before["groups"]), "groups_after": len(after["groups"]),
                "new_sessions": len(new), "reads": i + 1}
        if not new:
            code = "create_db_no_new_session"
            continue
        if len(after["groups"]) != len(before["groups"]) + 1:
            return done("create_db_count_not_plus_one")
        if len(new) != 1:
            return done("create_db_no_new_session")
        g = new[0]
        info["pk"] = g["pk"]
        info["name_equal"] = g.get("name") == plan.name
        if not info["name_equal"]:
            return done("create_db_name_mismatch")
        info["fresh"] = g.get("created") is not None and g["created"] >= start - FRESH_SLACK
        if not info["fresh"]:
            return done("create_db_not_fresh")
        info["jid_ok"] = common.is_group(g.get("jid"))
        if not info["jid_ok"]:
            return done("create_db_bad_jid")
        info["members_equal"], extra, n = members_proof(g, plan, own_jid)
        info.update(extra)
        if not info["members_equal"]:
            if i + 1 < DB_READS and n < len(plan.members):
                continue  # members may land a moment after the session
            return done("create_db_members_mismatch")
        return done("ok", g["jid"])
    return done(code)


GROUPS_SQL = (
    "SELECT s.Z_PK, s.ZCONTACTJID, s.ZPARTNERNAME, gi.ZCREATIONDATE, s.ZLASTMESSAGEDATE, "
    "gi.ZCREATORJID, gi.ZOWNERJID FROM ZWACHATSESSION s LEFT JOIN ZWAGROUPINFO gi "
    "ON gi.Z_PK = s.ZGROUPINFO WHERE s.ZCONTACTJID LIKE '%@g.us'")
MEMBERS_SQL = "SELECT ZCHATSESSION, ZMEMBERJID, ZISACTIVE FROM ZWAGROUPMEMBER"


def db_state(db, phones_of):
    """Read only: every group session with pk, JID, name, creation (Unix seconds; NULL falls
    back to the last message date), creator and owner JIDs and their numbers, member JIDs,
    each member's ZISACTIVE and numbers through phones_of. None when the DB cannot be read."""
    try:
        con = ro(db)
        try:
            rows = con.execute(GROUPS_SQL).fetchall()
            mem = con.execute(MEMBERS_SQL).fetchall()
        finally:
            con.close()
    except sqlite3.Error:
        return None
    by, active = {}, {}
    for sess, jid, act in mem:
        by.setdefault(sess, []).append(jid)
        active.setdefault(sess, {})[jid] = act
    groups = []
    for pk, jid, name, cd, lm, creator, owner in rows:
        t = cd if cd is not None else lm
        ms = by.get(pk, [])
        groups.append({"pk": pk, "jid": jid, "name": name, "creator": creator, "owner": owner,
                       "creator_phones": list(phones_of(creator)) + list(phones_of(owner)),
                       "created": None if t is None else t + CORE_DATA_EPOCH, "members": ms,
                       "active": active.get(pk, {}),
                       "phones": {m: list(phones_of(m)) for m in ms}})
    return {"groups": groups}


def create(native, read, now, plan, dry: bool, own_jid=None, may_press=None) -> dict:
    """One create job. Refuses before any press (refusal, with the prechecks' DB checks on this
    read and own_jid); otherwise walk_to_name and, unless dry, the one Create press, then the
    DB proof. Before Create, the back out runs in a finally whenever anything was pressed. Once
    Create was pressed nothing is pressed at all: the finally only reads the screen
    (left_open). {result, create_presses, stopped_at, walk, backout, steps, left_open, db};
    result ok means made (real, DB proven, nothing left open) or walked to the name and backed
    out (dry). db is None until Create was pressed, then the proof's info plus group_jid (the
    new group's full JID when the proof passed, else None). Codes, counts, booleans and the
    group JID only. may_press (the job's age, from the agent) is asked right before Create is
    counted; a code from it stops the walk there and backs out, nothing pressed."""
    out = {"result": None, "create_presses": 0, "stopped_at": None, "walk": None,
           "backout": "not_needed", "steps": [], "left_open": False, "db": None}
    if native.pid() is None:
        return dict(out, result="whatsapp_not_running")
    before = read()
    first = native.snapshot()
    code = refusal(first, before, plan, own_jid)
    if code:
        return dict(out, result=code)
    start = now()
    w = CreateWalk(native, plan, may_press)
    stopped, code, back, left_open = "exception", "exception", "not_needed", False
    try:
        got = w.walk_to_name(plan)
        stopped, code = got["stopped_at"], got["code"]
        if stopped is None and not dry:
            got = w.press_create()
            stopped, code = got["stopped_at"], got["code"]
    except Exception:  # noqa: BLE001  the code says exception; the finally still runs
        stopped, code = "exception", "exception"
    finally:
        if w.create_presses:
            back = "not_run_after_create"
            try:
                left_open = w.left_open()
            except Exception:  # noqa: BLE001  the screen could not be read: assume open
                left_open = True
        elif w.attempted:
            try:
                back = w.back_out()
            except Exception:  # noqa: BLE001
                back = "backout_exception"
            left_open = back not in ("ok", "not_needed")
    out.update(stopped_at=stopped, walk=code, backout=back, create_presses=w.create_presses,
               steps=w.steps, left_open=left_open)
    if w.create_presses:
        native.sleep(GROUP_SETTLE)
        proof = db_proof(before, read, native.sleep, start, plan, own_jid)
        out["db"] = dict(proof["info"], group_jid=proof["group_jid"])
        out["result"] = proof["code"] if code == "ok" else code
        if out["result"] == "ok" and left_open:
            out["result"] = "create_left_open"
    elif code != "ok":
        out["result"] = code
    elif left_open:
        out["result"] = back
    else:
        out["result"] = "ok" if dry else "create_not_pressed"
    return out


def native_press_create(real, path, expect):
    """RealNative's Create press, kept apart from press(): the live element must be an
    AXButton whose whole label is a create word, the very element the snapshot proved, with
    AXPress among its actions."""
    a = real.ax
    _, lib = a._libs()

    def act(el):
        els = real.live_els(el, path)
        live = els[0]
        if live.get("role") != "AXButton":
            return "role_changed"
        labels = [norm(live.get(k)) for k in ("desc", "title", "name")]
        if not any(x in CREATE_WORDS for x in labels if x):
            return "control_changed"
        if expect is not None and expect_of(live) != expect:
            return "control_moved"
        if "AXPress" not in a.action_names(el):
            return "no_action"
        return "ok" if lib.AXUIElementPerformAction(el, a.cfstr("AXPress")) == a.AX_OK \
            else "press_failed"
    pid = a.whatsapp_pid()
    return "no_process" if pid is None else a.at_path(pid, path, act)


def bind(real):
    """Gives a RealNative its press_create, with a per-run counter refusing a second call."""
    count = [0]

    def press_create(path, expect=None):
        if count[0]:
            return "create_already_pressed"
        count[0] += 1
        return native_press_create(real, path, expect)
    real.press_create = press_create
    return real
