"""One send: the proven background flow of the probe's run_send_ax, with the text from the job
and the recipient from WhatsApp's own DB (promoted from the probe's sender.py).

Order is the safety property: app running, DB baseline, open the chat (the ladder in
_open_chat: already open, the chat URL, then rungs on the chat-list row, each proven by the
header rule, never by an AX return code), the box proven empty, the contents check (the open chat's last
bubbles against the DB's last messages for the recipient, sender.contents; a phone chat left
scrolled up is reopened by its URL once, _reopen; looked at again after the fill and right
before the pre-press gate), AX fill, wake (space plus delete to the WhatsApp pid), exact box
equality and the header check, the Send button, the pre-press gate
(the agent's pressing marker and fence), press, DB confirm. Every failure before the press
stops there and clears what it typed. After the press, no DB confirm gives `unknown`, never
`failed`. Every step is recorded with a fixed code; no names, numbers or text go in a result.

Result: {send_id, state, code, pressed, wa_pk, started, finished, steps}. state is "sent",
"failed" (nothing was pressed), "unknown" (a press may have happened, not confirmed) or "dry"
(a dry job passed every step up to the press, the box was cleared, code dry_stop). A reply
probe job (dry, `probe: "reply"`) stops right after the first contents check with code
probe_done and a `probe` block (sender.reply), nothing typed; probe_left_open when the probe
may have left a quote bar or a menu open (reply.left_open).

A job with `reply` (round 2f part 2) starts a real WhatsApp reply to the tagged message right
after the first contents check, before anything is typed (reply.start); its looks after that
tell the quote bar from the compose box, the filled and press looks also require the quote to
hold the tagged text (quote_lost otherwise), and every stop clears the box and then closes the
quote (_clear, reply.close), the dry stop and an exception too. The result gains "reply": true.
A job without `reply` runs exactly the steps above.

A new chat (rcpt["new"] from status.new_recipient, a job with `new_chat`) runs the same steps,
but each contents look requires an empty conversation, a unique name and still no message in
WhatsApp's DB (_look_new, chat_not_new when one landed), and the DB confirm and the input
check after a typed stop find the chat's sessions by its JID (ops.new_sessions) at every read.
"""
from __future__ import annotations

import subprocess
import time

from . import ax, common, contents, measure, reply, status

HEADER_TRIES = 3
CONFIRM_SECONDS = 30
OPEN_TRIES = 3
# The open-chat ladder (_open_chat; Dispatch rulings 2026-10-26). Defaults live here, never in
# the config: changing the user's config needs a person in that session. The click rung
# (axnative.click_row) is off (D-2026-10-26-05): it returns with the search-field round, with
# an aim rule that proves the point is on the visible row. Nothing in the ladder posts an event.
LADDER_RUNGS = ("already_open", "url", "frontmost", "chats_back", "chats_top", "press",
                "select", "selected_children")
LADDER_LEVELS = (0, 1, 2, 3)  # the press and select rungs, levels up from the row element
VERIFY_WAIT = 1.5  # seconds after a rung acted, before the one look that decides it
# Rung chats_top (2026-12-28): at most this many AXScrollUpByPage on the chat list per send,
# each followed after CHATS_TOP_WAIT seconds (the wait the live fix on the Air used) by one look.
CHATS_TOP_PAGES = 6
CHATS_TOP_WAIT = 1.2
# Why chats_top stopped scrolling: something carrying the header showed (row), the list did not
# move (top), the page cap (cap), no page plus a row rung fit the budget (budget), the look was
# not chat_not_open (look), the list was no longer there (no_list), the scroll was refused
# before acting (refused) or its call failed (failed).
CHATS_TOP_STOPS = ("row", "top", "cap", "budget", "look", "no_list", "refused", "failed")
OPEN_BUDGET = 45  # seconds of wall clock for the whole open_chat step
OPEN_CEILING = 60  # not enforced: the budget is checked only before a rung starts, so a rung
# already running (an AX call can block up to its 10 s timeout) can take the step past this
SNAP_EST, ACT_EST = 1.0, 0.5  # first estimates of a snapshot and a rung's AX call, raised
# to the slowest one seen in the step
# Rung codes after which the AX call or event did go to WhatsApp: a look must decide, since a
# Catalyst app may act and still answer with an error.
ACTED = ("ok", "press_failed", "select_failed", "set_failed", "raise_failed")
ROW_LADDER = ("press", "select", "selected_children")  # the rungs that act on the row's path
# A row rung's answer that the element at the row's path is no longer the recipient's row: no
# later rung can succeed on that path, so the row phase ends there.
TARGET_GONE = ("row_changed", "path_gone")
CONTENTS_TRIES = 3  # a check that does not match is read again (the DB may lag the screen)
# Unavailable for these reasons cannot change by looking again: the DB side is what it is.
CONTENTS_FINAL = ("few_expected", "non_text_tail")
FILL_HOWS = ("value", "selected")
CLEAR_SETTLE = 1  # seconds after the clear's wake, before its one read-back (as the fill waits)
# press_button codes that prove the AXPress never ran: the re-check refused before acting.
NOT_PRESSED = ("no_process", "no_accessibility", "path_gone", "not_button", "label_changed")
# A reply run's looks after the fill that also require the quote (_quote_look), and the step
# each records.
QUOTE_LOOKS = {"contents_filled": "quote_filled", "contents_press": "quote_press"}


class RealOps:
    """The real side effects. Tests pass a fake with the same methods."""

    def __init__(self, home=None, own_jid=None):
        self.home = home
        self.own_jid = own_jid  # the account's own number (config own_jid): no chat URL for it

    def app_running(self):
        return status.app_running()

    def wa_version(self):
        from . import axnative  # loaded here, as the AX calls load it
        return axnative.whatsapp_version()

    def wa_process(self):
        from . import axnative
        return axnative.whatsapp_process()

    def idle(self):
        from . import idle  # loaded here, as the AX calls load axnative
        return idle.read()

    def db_baseline(self):
        return status.read_db(common.wa_db_path(self.home), status.max_pk,
                              common.app_support(self.home))[0]

    def lookup_chat(self, jid):
        db = common.wa_db_path(self.home)
        # The name DBs are read next to WhatsApp's own DB, also when `p` is a snapshot copy.
        return status.read_db(db, lambda p, prm: status.lookup_chat(p, jid, prm,
                                                                    names_dir=db.parent,
                                                                    own_jid=self.own_jid),
                              common.app_support(self.home))[0]

    def lookup_new(self, jid):
        """A new chat's recipient (status.new_recipient), read fresh: the agent's lookup and
        every contents look of the run (_look_new)."""
        db = common.wa_db_path(self.home)
        return status.read_db(db, lambda p, prm: status.new_recipient(p, jid, names_dir=db.parent,
                                                                      own_jid=self.own_jid,
                                                                      params=prm),
                              common.app_support(self.home))[0]

    def new_sessions(self, jid):
        db = common.wa_db_path(self.home)
        return status.read_db(db, lambda p, prm: status.new_sessions(p, jid, names_dir=db.parent,
                                                                     params=prm),
                              common.app_support(self.home))[0]

    def recent_tail(self, chat_pk, n):
        return status.read_db(
            common.wa_db_path(self.home),
            lambda p, prm: status.recent_tail(p, chat_pk, n, prm),
            common.app_support(self.home))[0]

    def measure_tail(self, chat_pk):
        """The DB tail the measure block's grammar is read against (measure.TAIL_N rows)."""
        return self.recent_tail(chat_pk, measure.TAIL_N)

    def open_url(self, url):
        try:
            return subprocess.run(["/usr/bin/open", url], stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL, timeout=20).returncode == 0
        except subprocess.TimeoutExpired:
            return False

    def ax_snapshot(self):
        return ax.snapshot()

    def press_button(self, path, label):
        return ax.press_button(path, label)

    def press_scroll(self, button):
        return ax.press_scroll(button)

    def set_text(self, path, text, before, how):
        return ax.set_text(path, text, before, how)

    def clock(self):
        return time.monotonic()

    def make_frontmost(self):
        return ax.make_frontmost()

    def front_app(self):
        return ax.front_app()

    def app_runs(self, pid):
        return ax.app_runs(pid)

    def restore_front(self, pid):
        return ax.restore_front(pid)

    def row_act(self, path, header_name, digits, how, level):
        return ax.row_act(path, header_name, digits, how, level)

    def press_back(self, path):
        return ax.press_back(path)

    def select_child(self, path, header_name, digits):
        return ax.select_child(path, header_name, digits)

    def click_row(self, path, header_name, digits):
        return ax.click_row(path, header_name, digits)

    def ax_shape(self, snap, path):
        return ax.shape(snap, path)

    def wake(self, path, text):
        return ax.wake(path, text)

    def find_sent(self, after_pk, text, chat_pk):
        return status.read_db(
            common.wa_db_path(self.home),
            lambda p, prm: status.find_sent(p, after_pk, text, chat_pk, prm),
            common.app_support(self.home))[0]

    def outbound_since(self, baseline, chat_pk):
        return status.read_db(
            common.wa_db_path(self.home),
            lambda p, prm: status.outbound_since(p, baseline, chat_pk, prm),
            common.app_support(self.home))[0]

    def sleep(self, s):
        time.sleep(s)

    # the reply probe (reply.probe): DB read, AX reads and AX actions, never a posted event

    def reply_row(self, chat_pk, tag):
        return status.read_db(
            common.wa_db_path(self.home),
            lambda p, prm: status.reply_row(p, chat_pk, tag, prm),
            common.app_support(self.home))[0]

    def raw_actions(self, path):
        return ax.raw_actions(path)

    def perform(self, path, action, role, label=None):
        return ax.perform(path, action, role, label=label)

    def press_menu_item(self, title):
        return ax.press_menu_item(title)

    def menu_titles(self):
        return ax.menu_titles()

    def cancel_menu(self):
        return ax.cancel_menu()

    def menu_bar_items(self, menu):
        return ax.menu_bar_items(menu)

    def press_menu_bar(self, menu, item):
        return ax.press_menu_bar(menu, item)


class Run:
    def __init__(self, send_id):
        self.result = {"send_id": send_id, "started": common.now_iso(), "steps": [],
                       "state": "failed", "code": None, "pressed": False, "wa_pk": None}
        # the snapshots the measure block may be read from (_measure): the last contents
        # look's, the one the row rule judged in open_chat, open_chat's last look
        self.src = {}
        # (snapshot, box) of the look after the scroll press when its check matched: the press
        # takes the arrow's group out of the pane, so the box's path is read from there (_scroll)
        self.view = None
        # a reply run (reply.start), from right before the press that may open a quote:
        # {row, header, digits}. While set, every look tells the quote bar from the compose box
        # (ax.chat_view quote=True), the filled and press looks require reply.quote_ok, and
        # every clear closes the quote after the box (_clear). None: exactly today's run.
        self.quote = None

    def step(self, name, ok, code="ok", **extra):
        rec = {"step": name, "ok": bool(ok), "code": code}
        rec.update(extra)
        self.result["steps"].append(rec)
        return bool(ok)

    def done(self, state, code):
        self.result["state"], self.result["code"] = state, code
        self.result["finished"] = common.now_iso()
        return self.result


def chat_url(digits: str) -> str:
    """Opens the recipient's chat with no text: if macOS defers it while the session is
    switched out, firing later only switches the chat, it never leaves text behind."""
    if not common.JID.match(digits + "@s.whatsapp.net"):
        raise common.ConfigError("recipient digits invalid")
    return "whatsapp://send?phone=" + digits


def _start(run, ops):
    """app running and the DB baseline. Returns the baseline, or None when the run must stop."""
    running = ops.app_running()
    if not run.step("app_running", running, "ok" if running else "app_not_running"):
        run.done("failed", "app_not_running")
        return None
    try:
        baseline = ops.db_baseline()
    except Exception as e:  # noqa: BLE001  any DB failure means no send
        run.step("db_baseline", False, type(e).__name__)
        run.done("failed", "db_unreadable")
        return None
    run.step("db_baseline", True)
    return baseline


def _clear(run, ops, text, header, digits):
    """Empty the compose box again (_clear_box). On a reply run whose quote may be open
    (run.quote), the quote bar is closed right after, whatever the clear's own outcome
    (reply.close): no stop leaves a quote behind for the next send."""
    done = _clear_box(run, ops, text, header, digits)
    if run.quote is not None:
        reply.close(run, ops)
    return done


def _rescue(run, ops, job, rcpt):
    """An exception after a reply's quote may have opened: the box is cleared (only if it
    still holds the job's text) and then the quote closed, as at every stop. Never raises."""
    try:
        _clear(run, ops, job["text"], rcpt["header_name"], rcpt["digits"])
        return
    except Exception:  # noqa: BLE001
        pass
    reply.close(run, ops)


def _quoted(run) -> bool:
    return run.quote is not None


def _clear_box(run, ops, text, header, digits):
    """Empty the compose box again, but only if it still holds this job's text. Lenient on
    purpose (normalised compare, unlike the exact gate before the press): a box holding this
    text as WhatsApp altered it is still ours to empty."""
    snap = ops.ax_snapshot()
    if snap.get("blind") is True:
        # a blind tree says nothing about the box (ax.is_blind): never "nothing to clear"
        return run.step("clear", False, "ax_blind")
    ok, _, box = ax.chat_view(snap, header, digits, quote=_quoted(run))
    if not ok:
        # After a header mismatch the same rule finds no chat view (m1): then the one text box
        # holding this text, if exactly one does, is ours to empty wherever it is. The quote
        # bar of a reply run is never that box.
        bar = ax.quote_parts(snap)[0] if _quoted(run) else None
        mine = [e for e in snap.get("elements", []) if e.get("role") in ax.TEXT_ROLES
                and e is not bar
                and isinstance(e.get("value"), str) and ax._norm(e["value"]) == ax._norm(text)]
        ok, box = len(mine) == 1, (mine[0] if len(mine) == 1 else None)
    if not ok or not isinstance(box.get("value"), str) or ax._norm(box["value"]) != ax._norm(text):
        return run.step("clear", True, "nothing_to_clear")
    code = ops.set_text(box["path"], "", lambda b: isinstance(b.get("value"), str)
                        and ax._norm(b["value"]) == ax._norm(text), "value")
    if code != "ok":
        return run.step("clear", False, code)
    # The AX write empties the view only; WhatsApp's own draft would still hold the text (and
    # keep Send live behind an empty box) until its change handler runs: wake it (round 7).
    ops.sleep(0.5)
    wcode, _ = ops.wake(box["path"], "")
    if wcode != "ok":
        code = "wake_" + wcode
        return run.step("clear", False, code)
    ops.sleep(CLEAR_SETTLE)  # a slow change handler must not read as Send still live
    return _clear_read_back(run, ops, header, digits)


def _clear_read_back(run, ops, header, digits):
    """The clear counts as done only when a fresh look shows it (review I-2): the box reads
    empty and no Send button shows anywhere (ax.send_showing, strict: unsure reads as showing;
    Send live behind an empty box means WhatsApp's own draft still holds the text). One
    snapshot, nothing written, keyed or pressed. A look that cannot be read (blind, no chat
    view to locate Send in, or a box ax.box_state calls unreadable: no proof of text either
    way) is unverified, never ok and never "not empty". send_button is recorded only when the
    chat view was read."""
    snap = ops.ax_snapshot()
    if snap.get("blind") is True:
        return run.step("clear", False, "clear_unverified")
    ok, _, box = ax.chat_view(snap, header, digits, quote=_quoted(run))
    if not ok:
        return run.step("clear", False, "clear_unverified")
    send_live = ax.send_showing(snap)
    state = ax.box_state(box)
    if state == "unreadable":
        return run.step("clear", False, "clear_unverified", send_button=send_live)
    if state == "draft":
        return run.step("clear", False, "clear_box_not_empty", send_button=send_live)
    if send_live:
        return run.step("clear", False, "clear_send_live", send_button=True)
    return run.step("clear", True, "ok", send_button=False)


def _open_chat(run, ops, digits, header, url=True):
    """Make the recipient's chat the open conversation, climbing the ladder (LADDER_RUNGS) one rung
    at a time, each at most once, in rising order of how physical it is: already open, the chat
    URL (url: phone chats only, never an @lid chat or a group), WhatsApp made frontmost in its
    own session, the community view's "Chats" back button (chats_back) and the chat list
    scrolled to its top (chats_top), each only when the row is not found and each recorded as
    `chats_back` / `chats_top` too, AXPress on the row levels 0 to 3, AXSelected on the same
    levels, the row set as its list's selected child. No rung posts an event (the click rung is
    off, D-2026-10-26-05). An AX return code is not evidence: after every rung that acted, a
    fresh look with the same header rule (ax.chat_view) decides, and the first rung it passes
    for wins. The ladder goes on only while that look says chat_not_open; a rung that opens
    another chat is not a send risk, because the header check and the contents checks still
    stand before the compose box, and no rung types anything. The row is resolved once, before
    the first ladder rung, and every row rung gets that one path; a row rung answering
    row_changed or path_gone ends the row phase (no later row rung is asked). The step records
    `routes` (one record per rung), `shape` (the AX shape around the row, label-free, whenever
    the ladder climbs past the URL, and when already_open wins) and stays inside OPEN_BUDGET
    seconds: a rung that would cross it is skipped (`budget_hit`). When already_open wins while
    WhatsApp is not in front, the frontmost rung is asked there, once, and a fresh look decides
    (AO1).
    Returns (snap, box) or (None, None)."""
    t0 = ops.clock()
    tries, routes, extra = [], [], {}
    cur = {"snap": {}, "ok": False, "code": "ax_error", "box": None}
    est = {"snap": SNAP_EST, "act": ACT_EST}
    flags = {"budget_hit": False, "row_tried": False}
    # The row target, resolved ONCE before the first ladder rung and handed to every row rung
    # (D-2026-10-26-05): a rung never re-aims at whatever an earlier rung's panel put on the
    # screen. Each row rung's own re-check refuses (row_changed) when the element at the path
    # is no longer the recipient's row.
    target = {"path": None, "why": "row_not_found", "gone": None}  # gone: the refusing record

    def ms(t):
        return int(round((ops.clock() - t) * 1000))

    def look(n):
        for i in range(n):
            if i:
                ops.sleep(2)
            t = ops.clock()
            snap = ops.ax_snapshot()
            est["snap"] = max(est["snap"], ops.clock() - t)
            run.src["open"] = snap
            if snap.get("blind") is True:
                # still blind after ax.snapshot's recovery: stop here, never read it
                tries.append("ax_blind")
                cur.update(snap=snap, ok=False, code="ax_blind", box=None)
                break
            ok, code, box = ax.chat_view(snap, header, digits)
            tries.append(code)
            cur.update(snap=snap, ok=ok, code=code, box=box)
            if ok or code != "chat_not_open":
                break

    def going():
        return not cur["ok"] and cur["code"] == "chat_not_open"

    def rung(name, act, level=None, looks=1, wait=VERIFY_WAIT):
        """One rung inside the budget. act() gives (code, acted, more): acted when an AX call
        or an event went to WhatsApp, so a look must decide; more is merged into the record."""
        rec = {"rung": name}
        if level is not None:
            rec["level"] = level
        cost = wait + 2 * max(looks - 1, 0) + looks * est["snap"] + est["act"]
        if ops.clock() - t0 + cost > OPEN_BUDGET:
            flags["budget_hit"] = True
            rec.update(code="budget", acted=False, verify=False, ms=0)
            routes.append(rec)
            return False
        t = ops.clock()
        code, acted, more = act()
        est["act"] = max(est["act"], ops.clock() - t)
        rec.update(more)
        rec.update(code=code, acted=bool(acted))
        if acted and looks:  # looks 0: the rung took its own looks (chats_top)
            ops.sleep(wait)
            look(looks)
        rec.update(verify=bool(acted and cur["ok"]), ms=ms(t))
        routes.append(rec)
        return rec["verify"]

    def row_path():
        run.src["row"] = cur["snap"]
        row, rcode = ax.chat_row(cur["snap"], header, digits)
        return (row["path"], None) if row is not None else (None, rcode)

    def on_row(fn):
        def act():
            path = target["path"]
            return (target["why"], False, {}) if path is None else fn(path)
        return act

    def front():
        code, used, after = ops.make_frontmost()
        return code, used is not None, {"used": used, "front_after": after is True}

    def row_level(how, level):
        def fn(path):
            flags["row_tried"] = True
            code = ops.row_act(path, header, digits, how, level)
            return code, code in ACTED, {}
        return on_row(fn)

    def select_child(path):
        code, name, level = ops.select_child(path, header, digits)
        return code, code in ACTED, {"attr": name, "level": level}

    t = ops.clock()
    look(1)
    routes.append({"rung": "already_open", "code": cur["code"], "acted": False,
                   "verify": cur["ok"], "ms": ms(t)})
    how = "already_open"
    if cur["ok"]:
        # the one state where a compose box certainly exists: its shape, next to the search
        # field's, is what tells the two apart. Read from the snapshot already taken, with no
        # row path, so nothing is asked of WhatsApp; a failure here is an empty block, never a
        # different outcome.
        try:
            extra["shape"] = ax.shape(cur["snap"], None)
        except Exception:  # noqa: BLE001
            extra["shape"] = {}
    raised = False
    if cur["ok"] and cur["snap"].get("frontmost") is not True:
        # AO1 (D-2026-11-10-05): the chat is open but WhatsApp is behind, so the fill would run
        # in an app that is not in front and Send would not replace the mic. The frontmost
        # rung's own call brings it forward. What the look sees decides, not the code
        # (D-2026-11-10-06): a raise whose code is in ACTED gets a fresh look with the header
        # rule, and the chat counts as open only when that look passes and reads WhatsApp in
        # front; a raise that did not act gets no look. Otherwise nothing is typed and the step
        # climbs on as after a chat_not_open first look, without asking the ladder's frontmost
        # rung again.
        def raise_front():
            code, _, more = front()
            return code, code in ACTED, more
        raised = True
        rung("frontmost", raise_front)
        if not (routes[-1]["verify"] and cur["snap"].get("frontmost") is True):
            routes[-1]["verify"] = False
            # a blind fresh look stops the step ax_blind, like every other rung
            # (D-2026-11-10-08); it is never read, so it never climbs
            if cur["code"] != "ax_blind":
                cur.update(ok=False, code="chat_not_open", box=None)
    if going() and url:
        try:
            link = chat_url(digits)
        except common.ConfigError:
            run.step("open_chat", False, "bad_recipient")
            return None, None

        def open_link():
            extra["url_opened"] = bool(ops.open_url(link))
            return ("ok" if extra["url_opened"] else "open_failed"), extra["url_opened"], {}
        how = "url"
        rung("url", open_link, looks=OPEN_TRIES, wait=2)
    def resolve():
        path, why = row_path()
        target.update(path=path, why=why)
        extra["row"] = "ok" if path is not None else why
        # how many candidates were refused (a count, never a label): 0 means none carried the
        # header, so an empty shape `levels` reads one way or the other
        extra["row_refused"] = ax.row_refused(cur["snap"], header, digits)
        # why the row was or was not found: role, frame, depth and the dropping step's code of
        # every row-shaped element and header carrier, with totals; never a label (rowfind)
        extra["row_census"] = ax.row_census(cur["snap"], header, digits)
        # a refused candidate (row_not_in_list, such as the sidebar profile button) is read for
        # the shape only, so the next measurement shows its ancestry; no rung is handed it
        probe = path if path is not None else (
            ax.row_candidate_path(cur["snap"], header, digits) if why == "row_not_in_list"
            else None)
        extra["shape"] = ops.ax_shape(cur["snap"], probe)

    def back_out():
        """Rung chats_back (2026-12-23): WhatsApp left inside a community shows no chat list,
        so the row cannot be found. Only then, and only when the latest look holds WhatsApp's
        own "Chats" back button where it was measured (ax.chats_back), that button is pressed
        once, re-read first (ops.press_back); the fresh look after it is where the row is
        looked for again. The rung is skipped (no record) when either does not hold."""
        if target["path"] is not None or target["why"] != "row_not_found":
            return None
        back = ax.chats_back(cur["snap"])
        if back is None:
            return None

        def act():
            code = ops.press_back(back)
            return code, code in ACTED, {}
        return act

    def scroll_top():
        """Rung chats_top (2026-12-28): WhatsApp's chat list left scrolled down does not render
        the newer chats, so the row cannot be found. Only then, and only when the latest look
        holds exactly one "List of chats" group (ax.chats_list) that offers AXScrollUpByPage,
        that group is scrolled up one page at a time (ops.perform, which re-reads its role and
        description first), each page followed by one fresh look, until something carrying the
        header shows, the list stops moving (its top), or CHATS_TOP_PAGES or the budget (a
        page plus one row rung must still fit) is reached. The rung presses, selects and types
        nothing; the row is looked for again in its last look and the row rungs go on as
        before. Skipped (no record) when either does not hold. The record gains `pages` (how
        many scrolls may have acted) and `stop` (CHATS_TOP_STOPS)."""
        if target["path"] is not None or target["why"] != "row_not_found":
            return None
        path = ax.chats_list(cur["snap"])
        if path is None or ax.SCROLL_UP not in ops.raw_actions(path):
            return None
        info = {"pages": 0, "stop": "cap"}

        def fits():
            page = CHATS_TOP_WAIT + est["snap"] + est["act"]
            after = VERIFY_WAIT + est["snap"] + est["act"]
            return ops.clock() - t0 + page + after <= OPEN_BUDGET

        def act():
            code, here = "ok", path
            for _ in range(CHATS_TOP_PAGES):
                if not fits():
                    flags["budget_hit"] = True
                    info["stop"] = "budget"
                    if not info["pages"]:
                        code = "budget"
                    break
                before = ax.list_view(cur["snap"], here)
                t = ops.clock()
                got = ops.perform(here, ax.SCROLL_UP, "AXGroup", ax.CHATS_LIST)
                est["act"] = max(est["act"], ops.clock() - t)
                if got not in ("ok", "failed"):  # refused before acting: nothing was done
                    code, info["stop"] = got, "refused"
                    break
                info["pages"] += 1
                ops.sleep(CHATS_TOP_WAIT)
                look(1)
                if got != "ok":  # the call failed but may have scrolled: looked at, then stop
                    code, info["stop"] = got, "failed"
                    break
                if not going():
                    info["stop"] = "look"
                    break
                if ax.chat_row(cur["snap"], header, digits)[1] != "row_not_found":
                    info["stop"] = "row"
                    break
                now = ax.chats_list(cur["snap"])
                if now is None:
                    info["stop"] = "no_list"
                    break
                if now == here and ax.list_view(cur["snap"], here) == before:
                    info["stop"] = "top"
                    break
                here = now
            return code, info["pages"] > 0, dict(info)
        return act

    if going():
        resolve()
        ladder = [] if raised else [("frontmost", front, None)]
        ladder += [("chats_back", None, None), ("chats_top", None, None)]
        ladder += [("press", row_level("press", lv), lv) for lv in LADDER_LEVELS]
        ladder += [("select", row_level("select", lv), lv) for lv in LADDER_LEVELS]
        ladder += [("selected_children", on_row(select_child), None)]
        for name, act, level in ladder:
            if not going():
                break
            if name == "chats_back":
                act = back_out()
                if act is None:
                    continue
                rung(name, act)
                extra["chats_back"] = routes[-1]["code"]
                if routes[-1]["acted"]:
                    how = name
                    if going():
                        resolve()  # the fresh look after the press decides the row
                continue
            if name == "chats_top":
                act = scroll_top()
                if act is None:
                    continue
                rung(name, act, looks=0, wait=0)  # its own looks, one after each page
                extra["chats_top"] = routes[-1]["code"]
                if routes[-1]["acted"]:
                    how = name
                    if going():
                        resolve()  # the last look after the scrolling decides the row
                continue
            if name in ROW_LADDER and target["gone"]:
                continue  # the pinned row is gone: no later row rung asks for its path
            rung(name, act, level)
            if routes[-1]["acted"]:
                how = name
            if name in ROW_LADDER and routes[-1]["code"] in TARGET_GONE:
                target["gone"] = routes[-1]
        acted = [r for r in routes if r["rung"] in ("press", "select") and r["acted"]]
        if target["gone"]:
            # the row phase ended because the pinned row was gone: say so, with the rung that
            # found it gone, never that the row cannot be pressed
            gone = target["gone"]
            extra.update(row_open=gone["code"], row_how=gone["rung"], row_level=gone.get("level"))
        elif acted:
            last = acted[-1]
            extra.update(row_open="ok" if last["verify"] else (
                "no_switch" if last["code"] == "ok" else last["code"]),
                row_how=last["rung"], row_level=last["level"])
        elif flags["row_tried"]:
            # a press or select level was asked of the found row and none acted; a ladder that
            # stopped before them, had them cut by the budget or never found the row says
            # nothing about the row's actions
            extra.update(row_open="row_not_pressable", row_how=None, row_level=None)
    if not run.step("open_chat", cur["ok"], cur["code"], how=how, tries=tries, routes=routes,
                    budget_hit=flags["budget_hit"], ms=ms(t0), **extra):
        return None, None
    return cur["snap"], cur["box"]


def _check_header(ops, header, text, digits, quote=False):
    ok, code, box, snap, codes = False, "ax_error", None, {}, []
    for attempt in range(HEADER_TRIES):
        snap = ops.ax_snapshot()
        if snap.get("blind") is True:
            ok, code, box = False, "ax_blind", None
            codes.append(code)
            break
        ok, code, box = ax.header_check(snap, header, text, digits, quote=quote)
        codes.append(code)
        if ok or code not in ("box_mismatch", "header_not_found"):
            break
        if attempt < HEADER_TRIES - 1:
            ops.sleep(2)
    return ok, code, box, snap, codes


def _contents(run, ops, name, rcpt, snap=None, scroll=False):
    """One contents look (_look). An exception inside it says nothing about which chat is open,
    so it is neither a mismatch nor a check that could not be made: the step records
    `exception` and the class name only, and the run stops `internal_error` (the code the agent
    gives any unexpected failure), never with the name fallback. Every caller after the fill
    clears the box on any stop code, so the job's text never stays typed (Reviewer M5)."""
    try:
        stop = _look(run, ops, name, rcpt, snap, scroll)
        if stop is None and _quoted(run) and name in QUOTE_LOOKS:
            stop = _quote_look(run, name)
        return stop
    except Exception as e:  # noqa: BLE001
        run.step(name, False, "exception", error=type(e).__name__)
        return "internal_error"


def _quote_look(run, name):
    """A reply run's filled and press looks: the snapshot the contents check just passed on
    (run.src["contents"]; no new look) must still show the quote bar holding the tagged text
    above the compose box (reply.quote_ok), else the run stops quote_lost (the instructor clicked in
    WhatsApp, the quote closed or changed). Records step QUOTE_LOOKS[name], ok or quote_lost.
    The caller's stop clears the box and closes any quote (_clear)."""
    snap, ctx = run.src.get("contents"), run.quote
    held = False
    if isinstance(snap, dict) and snap.get("blind") is not True:
        ok, _, box = ax.chat_view(snap, ctx["header"], ctx["digits"], quote=True)
        held = ok and reply.quote_ok(snap, box, ctx["row"], ctx["others"])
    run.step(QUOTE_LOOKS[name], held, "ok" if held else "quote_lost")
    return None if held else "quote_lost"


def _look(run, ops, name, rcpt, snap=None, scroll=False):
    """Confirm the open chat by what it says (sender.contents): the last N bubbles on screen
    against the last N messages for the recipient in WhatsApp's DB (TAIL_N rows are read, so a
    chat left scrolled up can be told). Records one step `name` with codes and counts only.
    Returns None when the run may go on, else the result code that stops it:
    contents_mismatch (the open chat is not the recipient's), not_at_newest (WhatsApp shows an
    older part of the recipient's chat, not its newest messages), contents_unavailable (the
    check cannot be made and the recipient's name is not proven unique, or the DB cannot be
    read). `snap`: a snapshot taken a moment ago, used for the first look.
    A mismatch is sticky across the tries (Reviewer I1): only a later full match clears it. A
    later try that cannot be made is no evidence for the right chat, so it never turns the
    mismatch into a names-only pass. not_at_newest is sticky the same way, below a mismatch:
    it is never a names-only pass either (D-2026-10-27-02).
    `scroll` (the run's first look, before anything is typed): a look that would refuse on what
    the screen shows (every refusal but CONTENTS_FINAL, which the DB alone decides) may press
    WhatsApp's scroll-to-newest button once and decide on one new snapshot (_scroll,
    D-2026-10-27-03 and -04); the later looks never press. When the verdict is still
    not_at_newest after that, a phone chat is reopened by its URL once and ONE new look decides
    (_reopen, 2026-12-21); the later looks never reopen.
    A new chat (rcpt["new"], status.new_recipient) has no messages to compare: _look_new."""
    if rcpt.get("new") is True:
        return _look_new(run, ops, name, rcpt, snap)
    header, digits, chat_pk = rcpt["header_name"], rcpt["digits"], rcpt["chat_pk"]
    tries, v = [], {"result": "unavailable", "reason": "ax_error", "expected": 0, "observed": 0,
                    "matched": 0}
    wrong = None  # the latest mismatch seen in this look
    behind = None  # the latest not_at_newest seen in this look
    last = None  # (snap, box, rows, verdict) when the latest try ran the check
    for attempt in range(CONTENTS_TRIES):
        if attempt:
            ops.sleep(2)
        last = None
        snap = snap if (attempt == 0 and snap is not None) else ops.ax_snapshot()
        run.src["contents"] = snap
        if snap.get("blind") is True:
            # still blind after ax.snapshot's recovery: stop, never a reading of it
            tries.append("ax_blind")
            run.step(name, False, "ax_blind", tries=tries)
            return "ax_blind"
        ok, _, box = ax.chat_view(snap, header, digits, quote=_quoted(run))
        if not ok:
            # The recipient's header is not above a compose box any more: another chat is open.
            v = wrong = {"result": "mismatch", "reason": "chat_changed", "expected": 0,
                         "observed": 0, "matched": 0}
            tries.append("chat_changed")
            continue
        try:
            rows = ops.recent_tail(chat_pk, contents.TAIL_N)
        except Exception as e:  # noqa: BLE001  the DB must be readable: fail closed
            if wrong is None and behind is None:
                run.step(name, False, "db_unreadable", error=type(e).__name__, tries=tries)
                return "contents_unavailable"
            tries.append("db_unreadable")
            break
        v = contents.check(rows, snap, box, header, digits)
        last = (snap, box, rows, v)
        tries.append(v["result"] if v["result"] == "match" else v["reason"])
        if v["result"] == "match":
            break
        if v["result"] == "mismatch":
            wrong = v
        elif v["result"] == "not_at_newest":
            behind = v
        elif v["reason"] in CONTENTS_FINAL:
            break
    if v["result"] != "match":
        v = wrong or behind or v
    # Never for a group: subjects repeat across seasons, so a group is sent to on a contents
    # match only (D-2026-10-23-18).
    fallback = v["result"] == "unavailable" and rcpt.get("name_unique") is True \
        and rcpt.get("group") is not True
    ok = v["result"] == "match" or fallback
    more = {}
    if not ok and scroll and last is not None and last[3]["reason"] not in CONTENTS_FINAL:
        after, more = _scroll(run, ops, header, digits, last)
        if after == "ax_blind":
            run.step(name, False, "ax_blind", tries=tries, **more)
            return "ax_blind"
        if after is not None:
            v, ok = after, after["result"] == "match"
        if not ok and v["result"] == "not_at_newest":
            stop, after, extra = _reopen(run, ops, rcpt, last[2])
            more.update(extra)
            if stop is not None:
                run.step(name, False, extra["reopen_check"], tries=tries, **more)
                return stop
            if after is not None:
                v, ok = after, after["result"] == "match"
    run.step(name, ok, v["result"], reason=v["reason"], expected=v["expected"],
             observed=v["observed"], matched=v["matched"], need=contents.N, tries=tries,
             names_only=fallback, **more)
    if ok:
        return None
    if v["result"] == "mismatch":
        return "contents_mismatch"
    if v["result"] == "not_at_newest":
        return "not_at_newest"
    return "contents_unavailable"


def new_jid(rcpt) -> str:
    """A new chat's phone JID, from the digits WhatsApp's DB gave (status.new_recipient)."""
    return rcpt["digits"] + "@s.whatsapp.net"


def _look_new(run, ops, name, rcpt, snap=None):
    """One contents look for a new chat (round 2f part 2): there is nothing to compare, so the
    open chat must prove it is empty. One snapshot (`snap` when given), no retry, no scroll
    press and no reopen. In order: the recipient's header above a compose box (else
    contents_mismatch, chat_changed); WhatsApp's DB read again for the JID (ops.lookup_new: a
    visible message there now stops the run chat_not_new, any other refusal or a DB that
    cannot be read contents_unavailable); no bubble on screen (contents.observe: any bubble is
    contents_mismatch; no conversation pane found, contents.pane_found, or a look it cannot read
    contents_unavailable); and the recipient's name
    proven unique, as given to the run and as read again (else contents_unavailable: with no
    contents to match there is nothing else to tell two chats apart by). Records one step
    `name` with codes and counts only, `new` True. Returns None or the stop code."""
    header, digits = rcpt["header_name"], rcpt["digits"]
    snap = snap if snap is not None else ops.ax_snapshot()
    run.src["contents"] = snap
    if snap.get("blind") is True:
        run.step(name, False, "ax_blind", new=True)
        return "ax_blind"
    ok, _, box = ax.chat_view(snap, header, digits, quote=_quoted(run))
    if not ok:
        run.step(name, False, "mismatch", reason="chat_changed", new=True)
        return "contents_mismatch"
    try:
        fresh = ops.lookup_new(new_jid(rcpt))
    except status.ChatError as e:
        run.step(name, False, e.code, new=True)
        return "chat_not_new" if e.code == "chat_not_new" else "contents_unavailable"
    except Exception as e:  # noqa: BLE001  the DB must be readable: fail closed
        run.step(name, False, "db_unreadable", error=type(e).__name__, new=True)
        return "contents_unavailable"
    if not contents.pane_found(snap, box):
        # observe reads no bubble where it finds no conversation pane (a narrow window hiding
        # the chat list, a box out of its measured place): no proof the chat is empty
        run.step(name, False, "unavailable", reason="no_pane", new=True)
        return "contents_unavailable"
    reason, bubbles = contents.observe(snap, box, header, digits)
    if reason is None:
        run.step(name, False, "mismatch", reason="bubbles", observed=len(bubbles), new=True)
        return "contents_mismatch"
    if reason != "no_bubbles":
        run.step(name, False, "unavailable", reason=reason, new=True)
        return "contents_unavailable"
    if rcpt.get("name_unique") is not True or fresh.get("name_unique") is not True:
        run.step(name, False, "unavailable", reason="name_not_unique", new=True)
        return "contents_unavailable"
    run.step(name, True, "no_bubbles", new=True)
    return None


def _scroll(run, ops, header, digits, last):
    """The one press of WhatsApp's scroll-to-newest button a run may make (D-2026-10-27-03 and
    -04), after a look that would refuse on what the screen shows. `last`: the snapshot, box,
    DB rows and verdict of that look's latest try. The button is told apart by its measured
    shape only (ax.scroll_button); exactly one match is pressed with the row rung's press
    (ops.press_scroll), then, after the settle time a rung gets (VERIFY_WAIT), ONE new snapshot
    is checked against the same DB rows. Returns (verdict, step fields): verdict None when
    nothing was pressed or the press provably never ran (the look's own refusal stands),
    "ax_blind" when the new snapshot is blind, else the new check's verdict, where a refusal
    while the button still shows is not_at_newest. Only a match lets the run go on (never a
    names-only pass after a press). Step fields: `scroll` (none, one, many), `scroll_pressed`,
    `scroll_press` (the press's code) and `scroll_check` (the new check's code), codes only."""
    snap, box, rows, _ = last
    found, button = ax.scroll_button(snap, box)
    more = {"scroll": found, "scroll_pressed": False}
    if button is None:
        return None, more
    code = ops.press_scroll(button)
    more["scroll_press"] = code
    if code not in ACTED:
        return None, more
    more["scroll_pressed"] = True
    run.src["scrolled"] = True
    ops.sleep(VERIFY_WAIT)
    snap = ops.ax_snapshot()
    run.src["contents"] = snap
    if snap.get("blind") is True:
        more["scroll_check"] = "ax_blind"
        return "ax_blind", more
    ok, _, box = ax.chat_view(snap, header, digits)
    v = contents.check(rows, snap, box, header, digits) if ok else {
        "result": "mismatch", "reason": "chat_changed", "expected": 0, "observed": 0,
        "matched": 0}
    more["scroll_check"] = v["result"] if v["result"] == "match" else v["reason"]
    if v["result"] == "match":
        run.view = (snap, box)
    elif ok and ax.scroll_button(snap, box)[0] == "one":
        v = dict(v, result="not_at_newest", reason="not_at_newest")
    return v, more


def _reopen(run, ops, rcpt, rows):
    """The one reopen of the recipient's chat by its URL a run may make (2026-12-21, the MacBook
    Air: a chat left one message above the newest shows no scroll button, so every run stopped
    not_at_newest). Asked only by the run's first look, before anything is typed, when its
    verdict is still not_at_newest after _scroll. Only a phone chat (rcpt url exactly True and
    no group flag, as the ladder's URL rung: never an @lid chat, never a group). The chat's URL
    (chat_url, the URL rung's own link, with no text: it switches the chat and lands on its
    newest message, it never pastes or types) is opened once with ops.open_url; an open that
    failed gets no look and the refusal stands. Else, after the URL rung's wait, the ladder's
    header rule (ax.chat_view, up to OPEN_TRIES looks while chat_not_open) proves the chat is
    still the recipient's; then ONE new snapshot is checked against the same DB rows. Returns
    (stop, verdict, step fields): stop "ax_blind" when a snapshot is blind, "chat_not_open" when
    the header rule fails (the code the run gives when open_chat fails), else None; verdict None
    when nothing was looked at (the look's own refusal stands), else the new check's. Only a
    match lets the run go on (never a names-only pass after a reopen). Step fields: `reopen`
    (none, url), `reopen_open` (the open's code) and `reopen_check` (the header code when that
    check failed, else the new check's code), codes only."""
    header, digits = rcpt["header_name"], rcpt["digits"]
    if rcpt.get("url") is not True or rcpt.get("group") is True:
        return None, None, {"reopen": "none"}
    try:
        link = chat_url(digits)
    except common.ConfigError:
        return None, None, {"reopen": "none", "reopen_open": "bad_recipient"}
    more = {"reopen": "url"}
    opened = bool(ops.open_url(link))
    more["reopen_open"] = "ok" if opened else "open_failed"
    if not opened:
        return None, None, more
    ops.sleep(2)  # the URL rung's wait
    for i in range(OPEN_TRIES):
        if i:
            ops.sleep(2)
        snap = ops.ax_snapshot()
        run.src["contents"] = snap
        if snap.get("blind") is True:
            more["reopen_check"] = "ax_blind"
            return "ax_blind", None, more
        ok, code, box = ax.chat_view(snap, header, digits)
        if ok or code != "chat_not_open":
            break
    if not ok:
        more["reopen_check"] = code
        return "chat_not_open", None, more
    snap = ops.ax_snapshot()
    run.src["contents"] = snap
    if snap.get("blind") is True:
        more["reopen_check"] = "ax_blind"
        return "ax_blind", None, more
    ok, _, box = ax.chat_view(snap, header, digits)
    v = contents.check(rows, snap, box, header, digits) if ok else {
        "result": "mismatch", "reason": "chat_changed", "expected": 0, "observed": 0,
        "matched": 0}
    more["reopen_check"] = v["result"] if v["result"] == "match" else v["reason"]
    if v["result"] == "match":
        run.view = (snap, box)
    return None, v, more


def _after_typed_stop(run, ops, header, digits, chat_pk, baseline, jid=None):
    """The person's keys may have reached the client's box while WhatsApp was in front: look
    for a row they sent and for text left in the box. Nothing is pressed, typed or cleared.
    jid: a new chat's JID, whose sessions are looked up at every read (ops.new_sessions); none
    yet means nothing went out in it."""
    sent, deadline = False, CONFIRM_SECONDS  # one number for "did it go out", as the confirm loop
    while True:
        try:
            pks = [chat_pk] if jid is None else ops.new_sessions(jid)
            sent = any(ops.outbound_since(baseline, pk) for pk in pks)
        except Exception:  # noqa: BLE001  an unreadable DB cannot say nothing went out
            run.step("input_check", False, "db_unreadable")
            return run.done("unknown", "user_input_maybe_sent")
        if sent or deadline <= 0:
            break
        ops.sleep(1)
        deadline -= 1
    if sent:
        run.step("input_check", False, "new_outbound")
        return run.done("unknown", "user_input_maybe_sent")
    snap = ops.ax_snapshot()
    ok, box = False, None
    if snap.get("blind") is not True:
        ok, _, box = ax.chat_view(snap, header, digits, quote=_quoted(run))
    if not ok:
        run.step("input_check", False, "box_unreadable")
        return run.done("unknown", "user_input_maybe_sent")
    state = ax.box_state(box)
    if state == "unreadable":
        run.step("input_check", False, "box_unreadable")
        return run.done("unknown", "user_input_maybe_sent")
    if state == "draft":
        run.step("input_check", False, "box_changed")
        return run.done("unknown", "user_input_maybe_sent")
    run.step("input_check", True, "no_change")
    return run.done("failed", "user_input_during_send")


def _press_and_confirm(run, ops, text, header, digits, chat_pk, baseline, snap, box,
                       before_press, dry=False, rcpt=None):
    def tidy():
        _clear(run, ops, text, header, digits)

    # A new chat (rcpt["new"]) has no session before the press: its sessions (the phone chat's
    # and any @lid chat tied to the number) are looked up at every read after it
    # (ops.new_sessions), with the same waits. Found in any of them is found.
    jid = new_jid(rcpt) if rcpt is not None and rcpt.get("new") is True else None
    button, label = ax.find_send_button(snap, box)
    if button is None:
        run.step("send", False, "send_button_not_found", **ax.send_button_diag(snap, box))
        tidy()
        return run.done("failed", "send_button_not_found")
    stop = _contents(run, ops, "contents_press", rcpt)  # the last look, nothing between it and the gate
    if stop:
        tidy()
        return run.done("failed", stop)
    gate = before_press()
    if not run.step("pre_press", gate == "ok", gate):
        tidy()
        if gate == "user_input_during_send":
            return _after_typed_stop(run, ops, header, digits, chat_pk, baseline, jid)
        return run.done("failed", gate)
    if dry:
        # Everything up to the press has run and passed: empty the box, stop, press nothing.
        tidy()
        run.step("dry_stop", True, "no_press")
        return run.done("dry", "dry_stop")

    sent = ops.press_button(button["path"], label)
    if sent in NOT_PRESSED:
        run.step("send", False, sent)
        tidy()
        return run.done("failed", "press_refused")
    run.result["pressed"] = True
    if not run.step("send", sent == "ok", sent):
        tidy()  # touches the box only if it still holds exactly this text
        return run.done("unknown", "press_uncertain")

    found, wa_pk, elsewhere = False, None, False
    deadline = CONFIRM_SECONDS
    while True:
        try:
            if jid is None:
                found, wa_pk, elsewhere = ops.find_sent(baseline, text, chat_pk)
            else:
                found, wa_pk, elsewhere = _find_new(ops, baseline, text, ops.new_sessions(jid))
        except Exception as e:  # noqa: BLE001
            run.step("db_confirm", False, type(e).__name__)
            return run.done("unknown", "confirm_unreadable")
        if found or deadline <= 0:
            break
        ops.sleep(1)
        deadline -= 1
    if found:
        run.result["wa_pk"] = wa_pk if isinstance(wa_pk, int) else None
        run.step("db_confirm", True, "ok")
        return run.done("sent", "ok")
    code = "sent_to_other_chat" if elsewhere else "not_in_db"
    run.step("db_confirm", False, code)
    return run.done("unknown", code)


def run_send(job: dict, rcpt: dict, ops, before_press=lambda: "ok") -> dict:
    """Background-safe send of job["text"] to the chat rcpt describes (status.lookup_chat:
    chat_pk, header_name, digits, url, all from WhatsApp's DB; url must be exactly True for
    the chat URL to be used). before_press() runs after every
    check and right before the press; anything but "ok" stops the run there (its code is the
    result's code) and clears the box."""
    run = Run(job["send_id"])
    try:
        return _run_send(run, job, rcpt, ops, before_press)
    except Exception:
        if _quoted(run):
            _rescue(run, ops, job, rcpt)  # the box cleared, then the quote closed
        raise
    finally:
        _measure(run, ops, rcpt)


def _measure(run, ops, rcpt):
    """The run's `measure` block (sender.measure), from the snapshot behind the step that ended
    it: the last contents look's when the run reached one, else the one the row rule judged in
    open_chat, else open_chat's last look. No snapshot, no block. Read from that snapshot and
    the recipient's DB tail only (ops.measure_tail, when ops has it); it never changes the
    run's outcome or steps, and any failure leaves {"error": <class name>}."""
    try:
        key = next((k for k in ("contents", "row", "open")
                    if isinstance(run.src.get(k), dict)), None)
        if key is None:
            return
        snap = run.src[key]
        fn = getattr(ops, "measure_tail", None)
        chat_pk = rcpt.get("chat_pk")
        blk = measure.block(snap, rcpt, (lambda: fn(chat_pk)) if callable(fn) else None)
        if "error" not in blk:
            # the scroll press came before the block's snapshot: the run pressed it, and the
            # snapshot is a contents look's (every contents snapshot after the press follows it)
            blk["scrolled"] = key == "contents" and run.src.get("scrolled") is True
        run.result["measure"] = measure.fit(run.result, blk)
    except Exception as e:  # noqa: BLE001
        run.result["measure"] = {"error": type(e).__name__}


def _find_new(ops, baseline, text, pks):
    """find_sent over a new chat's sessions: found in the first that holds the text; elsewhere
    only when the text is in a chat that is none of them. No session yet: find_sent with None,
    which finds nothing there and tells whether the text went to any chat at all."""
    if not pks:
        return ops.find_sent(baseline, text, None)
    out = [ops.find_sent(baseline, text, pk) for pk in pks]
    hit = next((r for r in out if r[0]), None)
    if hit is not None:
        return hit[0], hit[1], False
    return False, None, all(r[2] for r in out)


def _run_send(run, job, rcpt, ops, before_press):
    text = job["text"]
    digits, header, chat_pk = rcpt["digits"], rcpt["header_name"], rcpt["chat_pk"]

    baseline = _start(run, ops)
    if baseline is None:
        return run.result

    snap, box = _open_chat(run, ops, digits, header, url=rcpt.get("url") is True)
    if box is None:
        blind = run.result["steps"][-1].get("code") == "ax_blind"
        return run.done("failed", "ax_blind" if blind else "chat_not_open")
    if ax.quote_parts(snap)[0] is not None or ax.quote_near(snap, box):
        # A quote bar already open (or something shaped like one: quote_near) (left by an earlier run or by hand) would turn this message
        # into a reply to whatever it quotes: refuse before anything is typed or pressed, and
        # leave it alone (it is not this run's to close).
        run.step("quote_open", False, "quote_open")
        return run.done("failed", "quote_open")

    def diag(snap, box):
        return ax.compose_diag(snap, text, header, digits, chosen=box)

    state = ax.box_state(box)
    if state != "empty":
        # Never overwrite a draft someone typed, nor a box whose emptiness is not proven.
        code = "box_unreadable" if state == "unreadable" else "box_not_empty"
        run.step("fill", False, code, compose=diag(snap, box))
        return run.done("failed", "box_not_empty")

    stop = _contents(run, ops, "contents", rcpt, snap, scroll=True)
    if stop:
        return run.done("failed", stop)  # nothing typed yet
    if run.view is not None:
        snap, box = run.view  # after the scroll press: the box where the second check matched
    if job.get("probe") == "reply" and job.get("dry") is True:
        # The reply probe (dry only): measures how WhatsApp offers Reply, types nothing and
        # never reaches the fill or the Send button. Its AX actions are its own to undo.
        if run.result["steps"][-1].get("code") == "match":
            reply.probe(run, ops, rcpt, job, snap, box)
        else:
            run.result["probe"] = {"skipped": "contents_not_matched"}
        # a quote bar (or menu) the probe may have left open is the run's outcome, never a
        # plain probe_done: a real send after it would go out as a reply
        bad = reply.left_open(run.result["probe"])
        run.step("probe", not bad, "probe_left_open" if bad else "ok")
        # nothing was typed: the clear is its read-back, the proof the box is empty and no
        # Send shows
        _clear_read_back(run, ops, header, digits)
        return run.done("dry", "probe_left_open" if bad else "probe_done")
    if isinstance(job.get("reply"), dict):
        # A real WhatsApp reply (reply.start), before anything is typed: from here on, while
        # run.quote is set, every look tells the quote bar from the box, the filled and press
        # looks require it, and every stop clears the box and then closes the quote.
        stop, snap, box = reply.start(run, ops, rcpt, job, snap, box)
        if stop:
            return run.done("failed", stop)  # nothing typed; any quote it opened is closed

    attempts, filled, blind = [], False, False
    for how in FILL_HOWS:
        rc = ops.set_text(box["path"], text, ax.is_empty_box, how)
        attempts.append(how + ":" + rc)
        if rc == "box_changed":
            break  # the live box is no longer empty: someone is typing, touch nothing more
        if rc == "ok":
            ops.sleep(1)
            snap = ops.ax_snapshot()
            if snap.get("blind") is True:
                blind = True
                break
            ok, _, now_box = ax.chat_view(snap, header, digits, quote=_quoted(run))
            if ok and isinstance(now_box.get("value"), str) and now_box["value"] == text:
                box, filled = now_box, True
                break
            if not (ok and ax.is_empty_box(now_box)):
                box = now_box if ok else None
                break  # the box holds something else now: stop, clear below
            box = now_box
    if blind:
        run.step("fill", False, "ax_blind", tries=attempts)
        _clear(run, ops, text, header, digits)
        return run.done("failed", "ax_blind")
    if not run.step("fill", filled, "ok" if filled else "fill_failed", tries=attempts,
                    compose=diag(snap, box)):
        _clear(run, ops, text, header, digits)
        return run.done("failed", "fill_failed")

    # WhatsApp (UIKit) does not run its change handler for an AX write (round 7): its own
    # draft keeps what it held before, so it shows the mic, or keeps an OLD draft behind a
    # Send button. One space and one delete to its pid, into the focused box, make its draft
    # equal the box. Always, not only when Send is missing; the header check re-reads the box.
    before = ax.send_button_diag(snap, box)
    code, how = ops.wake(box["path"], text)
    found = False
    if code == "ok":
        ops.sleep(1)
        snap = ops.ax_snapshot()
        if snap.get("blind") is True:
            run.step("wake", False, "ax_blind", how=how, before=before)
            _clear(run, ops, text, header, digits)
            return run.done("failed", "ax_blind")
        ok, _, now_box = ax.chat_view(snap, header, digits, quote=_quoted(run))
        found = ok and ax.find_send_button(snap, now_box)[0] is not None
    if not run.step("wake", code == "ok", code, how=how, send_button=found, before=before):
        _clear(run, ops, text, header, digits)
        return run.done("failed", "wake_failed")

    ok, code, box, snap, codes = _check_header(ops, header, text, digits, quote=_quoted(run))
    if code == "ax_blind":
        run.step("header_check", False, "ax_blind", tries=codes)
        _clear(run, ops, text, header, digits)
        return run.done("failed", "ax_blind")
    if not run.step("header_check", ok, code, frontmost=bool(snap.get("frontmost")),
                    truncated=bool(snap.get("truncated")),
                    elements=len(snap.get("elements", [])), tries=codes,
                    compose=ax.compose_diag(snap, text, header, digits)):
        _clear(run, ops, text, header, digits)
        return run.done("failed", "header_mismatch")
    stop = _contents(run, ops, "contents_filled", rcpt, snap)
    if stop:
        _clear(run, ops, text, header, digits)
        return run.done("failed", stop)
    return _press_and_confirm(run, ops, text, header, digits, chat_pk, baseline, snap, box,
                              before_press, dry=job.get("dry") is True, rcpt=rcpt)
