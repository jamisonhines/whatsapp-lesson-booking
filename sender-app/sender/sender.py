"""One send: the proven background flow of the probe's run_send_ax, with the text from the job
and the recipient from WhatsApp's own DB (promoted from the probe's sender.py).

Order is the safety property: app running, DB baseline, open the chat (a stray menu, sheet,
search left open or sidebar tab closed first, _stray; then the ladder in _open_chat: already open, the chat
URL, then rungs on the chat-list row, each proven by the header rule, never by an AX return
code; when the row is not on screen, the chat list's search box is typed with the chat's
number or name and the row is read from WhatsApp's "Search results" group only), the search
cleared when one was typed (step search_cleared: proven empty, then a fresh look must still
show the chat; a clear that fails stops the run search_not_cleared), the box proven empty,
the contents check (the open chat's last bubbles against the DB's last messages for the
recipient, sender.contents; a phone chat left
scrolled up is reopened by its URL once, _reopen, any other chat by Chat > Jump to End and then
through another chat, _reopen_other; looked at again after the fill and right before the
pre-press gate), AX fill, wake (space plus delete to the WhatsApp pid), exact box
equality and the header check, the Send button, the pre-press gate
(the agent's pressing marker and fence), press, DB confirm. Every failure before the press
stops there and clears what it typed. After the press, no DB confirm gives `unknown`, never
`failed`. Every step is recorded with a fixed code; no names, numbers or text go in a result.

Result: {send_id, state, code, pressed, wa_pk, started, finished, steps}. state is "sent",
"failed" (nothing was pressed), "unknown" (a press may have happened, not confirmed) or "dry"
(a dry job passed every step up to the press, the box was cleared, code dry_stop). A reply
probe job (dry, `probe: "reply"`) stops right after the first contents check with code
probe_done and a `probe` block (sender.reply), nothing typed; probe_left_open when the probe
may have left a quote bar or a menu open (reply.left_open). A search probe job (dry,
`probe: "search"`) stops right after the DB baseline: it measures the chat list's search box,
opens it, types only the chat's name into it and cancels the search (_search_probe), ending
probe_done, or probe_left_open when the box could not be proven clear.

On a spare Mac (RealOps.spare, config `spare`: the Air, never the Pro) a first open step that
ends ax_blind, or on a search press WhatsApp ignored (search_press_ignored), relaunches WhatsApp
once (_relaunch: any search it typed cleared first, then step `relaunch`), and the open step
starts again from its top with a fresh DB baseline; never after the fill, never in a create job.
A job that would pass its age limit within one more open step (STALE_AHEAD) ends `stale`
before that second open step, and before an other-chat reopen, nothing typed.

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

from . import ax, common, contents, group_walk, measure, reply, status

HEADER_TRIES = 3
CONFIRM_SECONDS = 30
OPEN_TRIES = 3
# The open-chat ladder (_open_chat; Dispatch rulings 2026-10-26). Defaults live here, never in
# the config: changing the user's config needs a person in that session. The search route is on
# (D-2026-12-29-01): the search rung types the chat's number or name into the chat list's
# search box, and it is the only rung that posts events (unicode keys to WhatsApp's pid only,
# the box proven focused before every key, axnative.type_box). The click rung
# (axnative.click_row) stays off (D-2026-10-26-05): no mouse event is ever posted.
LADDER_RUNGS = ("already_open", "url", "frontmost", "chats_back", "chats_top", "search",
                "chats_down", "press", "select", "selected_children")
LADDER_LEVELS = (0, 1, 2, 3)  # the press and select rungs, levels up from the row element
VERIFY_WAIT = 1.5  # seconds after a rung acted, before the one look that decides it
# The most pages chats_down (below) scrolls; here because chats_top's cap comes from it.
CHATS_DOWN_PAGES = 20
# Rung chats_top (2026-12-28): at most this many AXScrollUpByPage on the chat list per send,
# each followed after CHATS_TOP_WAIT seconds (the wait the live fix on the Air used) by one look.
# One more than chats_down's pages, so it can always undo what a run's chats_down left behind.
CHATS_TOP_PAGES = CHATS_DOWN_PAGES + 1
CHATS_TOP_WAIT = 1.2
# Why chats_top stopped scrolling: something carrying the header showed (row), the list did not
# move (top), the page cap (cap), no page plus a row rung fit the budget (budget), the look was
# not chat_not_open (look), the list was no longer there (no_list), the scroll was refused
# before acting (refused) or its call failed (failed).
CHATS_TOP_STOPS = ("row", "top", "cap", "budget", "look", "no_list", "refused", "failed")
# Rung chats_down: the same, a page down at a time (AXScrollDownByPage), for a chat older than
# the ones on screen; "bottom" is the list not moving.
CHATS_DOWN_WAIT = 1.2
CHATS_DOWN_STOPS = ("row", "bottom", "cap", "budget", "look", "no_list", "refused", "failed")
OPEN_BUDGET = 90  # seconds of wall clock for the whole open_chat step
OPEN_CEILING = 110  # not enforced: the budget is checked only before a rung starts, so a rung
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
# The chat-list search box (reach any chat, Task 3b): RealOps.open_search, type_search and
# cancel_search answer one of SEARCH_CODES (search_failed: no WhatsApp, no grant or an unknown
# answer); _search_write adds search_field_moved (the latest look no longer shows the box at
# the path, nothing opened). The clear cancels at most SEARCH_CLEAR_TRIES times, each followed
# by one look; the search probe records the box's AX actions only from SEARCH_ACTIONS (any other
# name, a custom one above all, is "other").
SEARCH_CODES = ax.SEARCH_CODES
SEARCH_CLEAR_TRIES = 2
# Rung search (Task 4): seconds after the last typed key before the one look that reads the
# results (measured: drawn by 1.5 s, the same at 3 s). Its outcome, the open step's `search`:
# "ok" (one row in "Search results" carries the header: the row rungs press it), an open or
# type code (SEARCH_CODES), search_field_not_found or search_field_ambiguous (no box in the
# latest look: nothing done), or one of SEARCH_RESULT_CODES. search_look_stopped: the open
# and the typing went, but the look after the typing stopped the ladder (blind, or anything
# but chat_not_open), so no results were read; the caller clears. Every other outcome but
# "ok" and search_ambiguous clears the search and lets chats_down go on.
SEARCH_WAIT = 1.5
# The search rung's typing allowance, seconds per character on top of the rung's AX-call
# estimate (axnative.post_char: two key events 0.03 s apart, 0.15 s after, the box's focus
# re-read before each key). chats_top keeps back the whole search rung and one row rung after
# it when a search will follow (final review I1), so a list left far down never uses up the
# budget the search needs.
SEARCH_KEY_EST = 0.3
SEARCH_RESULT_CODES = ("search_no_results", "search_ambiguous", "search_row_not_found",
                       "search_look_stopped")
# The reopen of an @lid chat or a group left scrolled up (Task 5, _reopen_other): first the
# menu item that jumps to the newest message (measured on WhatsApp 26.49), then the other chat.
JUMP_TO_END = ("Chat", "Jump to End")
# A stray screen fixed right before the ladder of every open step (Task 6, _stray), in this
# order, each only when present, each followed by its own fresh look, at most one of each per
# send (Run.stray): an open menu, a sheet left open, a search left open (final review M2:
# else the ladder reads the hidden "List of chats"), the sidebar showing another tab. The step
# `stray` records `closed` (the last kind closed, or None), `closed_all` when more than one, and
# its code: ok, stray_ambiguous (something there that cannot be told apart: left alone) or
# stray_left (still there after its fix, or there again after this send's one fix). The run
# goes on whatever the code.
STRAY_KINDS = ("menu", "sheet", "search", "tab")
STRAY_CODES = ("ok", "stray_ambiguous", "stray_left")
# A spare Mac's WhatsApp relaunch (Task 7, _relaunch; config `spare`, set only by install.py
# --spare: the Air, never the Pro). RealOps.relaunch quits WhatsApp by its own menu item, sends
# SIGTERM to its own pid only after RELAUNCH_QUIT_WAIT seconds (and waits as long again), opens
# it with `open -b`, then waits up to RELAUNCH_WINDOW_WAIT seconds, a look and a DB read every
# RELAUNCH_POLL seconds, for a window that reads and is not blind and a DB that reads. Its
# answer is one of RELAUNCH_CODES.
RELAUNCH_QUIT_WAIT = 15
RELAUNCH_WINDOW_WAIT = 30
RELAUNCH_POLL = 1
RELAUNCH_CODES = ("ok", "quit_failed", "open_failed", "no_window")
# The most a relaunch and the open step after it may take (the quit wait twice: the menu item,
# then SIGTERM). A job that would pass its age limit (job.MAX_AGE) within this is never
# relaunched (the agent's can_relaunch): it could not be pressed anyway. The open step then
# records relaunch "too_late" and ends with its own code.
RELAUNCH_NEEDS = 2 * RELAUNCH_QUIT_WAIT + RELAUNCH_WINDOW_WAIT + OPEN_CEILING
# A job that would pass its age limit (job.MAX_AGE, the agent's stale callback) within this
# many seconds is ended `stale`, nothing typed, before an open step that comes after the
# first: the second open step after a relaunch (step `expiry`) and an other-chat reopen
# (_reopen_other). One open step's budget: past it the pre-press gate would refuse anyway,
# and the run would outlast the board's wait and be reported as maybe sent (final review M4).
STALE_AHEAD = OPEN_BUDGET
# The test switch close_window acts only on a spare Mac (D-2026-12-29-01): elsewhere its step
# says not_spare and WhatsApp's window is never touched.
CLOSE_WINDOW_CODES = ax.CLOSE_WINDOW_CODES + ("not_spare",)
SEARCH_ACTIONS = ("AXPress", "AXConfirm", "AXCancel", "AXShowMenu", "AXRaise", "AXPick",
                  "AXIncrement", "AXDecrement", "AXScrollToVisible", "AXShowDefaultUI",
                  "AXShowAlternateUI")


class RealOps:
    """The real side effects. Tests pass a fake with the same methods."""

    def __init__(self, home=None, own_jid=None, spare=False):
        self.home = home
        self.own_jid = own_jid  # the account's own number (config own_jid): no chat URL for it
        # a spare Mac (config spare, strictly true): the open step may relaunch WhatsApp there
        self.spare = spare is True
        # ax.snapshot's soft reopens; a dry run with the test switch hard_recovery turns them
        # off for that run only (run_send), so the relaunch is what brings the window back
        self.recover = True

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

    def touched(self):
        from . import idle
        return idle.touched()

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
        return ax.snapshot(recover=self.recover)

    def close_window(self):
        return ax.close_window()

    def relaunch(self):
        """Quit WhatsApp and open it again (a spare Mac only; _relaunch decides when): one of
        RELAUNCH_CODES. quit_failed: it still runs after its menu item and SIGTERM, nothing
        opened; open_failed: `open -b` failed; no_window: no look that reads and is not blind,
        or no DB read, within RELAUNCH_WINDOW_WAIT seconds. Looks without the soft reopens."""
        from . import axnative
        pid = axnative.whatsapp_pid()
        if pid is not None and \
                axnative.quit_whatsapp(pid, wait=RELAUNCH_QUIT_WAIT) == "quit_failed":
            return "quit_failed"
        if not axnative.reopen_front():  # /usr/bin/open -b <bundle id>, a fixed argv
            return "open_failed"
        end = self.clock() + RELAUNCH_WINDOW_WAIT
        while True:
            if _usable(ax.snapshot(recover=False)) and self._db_reads():
                return "ok"
            if self.clock() >= end:
                return "no_window"
            self.sleep(RELAUNCH_POLL)

    def _db_reads(self):
        try:
            self.db_baseline()
        except Exception:  # noqa: BLE001
            return False
        return True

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

    # the chat-list search box (reach any chat, Task 3b): press, typed keys, cancel, each
    # after the box's live re-check (axnative.SearchBox); answers in SEARCH_CODES

    def open_search(self, path):
        return ax.open_search(path)

    def type_search(self, path, text):
        return ax.type_search(path, text)

    def cancel_search(self, path):
        return ax.cancel_search(path)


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
        # the search rung, from right before its first action on the search box:
        # {path, typed, cleared}; cleared None while the search may still be active, then the
        # clear's outcome (_search_cleared). None: no search was typed.
        self.search = None
        # the job's test switches (job.TEST_SWITCHES, a dry job's only), for every open step
        self.test = frozenset()
        # the stray kinds (STRAY_KINDS) this send already acted on: at most one of each per
        # send, the reopen's second open step included (_stray)
        self.stray = set()
        # stale(ahead): True when the job would pass its age limit `ahead` seconds from now
        # (run_send's stale, the agent's job.is_stale); never stale by default
        self.stale = lambda ahead=0: False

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


def _usable(snap) -> bool:
    return isinstance(snap, dict) and snap.get("ok") is True and snap.get("blind") is not True


def _sheets(snap) -> list:
    """Every sheet or dialog in the snapshot (group_walk.sheets)."""
    return group_walk.sheets([e for e in snap.get("elements") or [] if isinstance(e, dict)])


def _stray(run, ops):
    """Step `stray` (Task 6): what a person or an earlier run left on WhatsApp's screen, fixed
    gently right before the open-chat ladder, in this order, each only when present and at most
    once per send (run.stray; present again after that: stray_left, nothing done):
    1. an open menu (ops.menu_titles): ops.cancel_menu, VERIFY_WAIT, then a fresh menu read;
    2. then one look; a sheet or dialog on screen: when it is the one AXSheet in the window
       (ax.stray_sheet), AXCancel on it when it offers that (ops.raw_actions), else AXPress on
       the one close button in its header (ax.sheet_close, role and description re-checked);
       anything else is left alone (stray_ambiguous). VERIFY_WAIT, then a fresh look;
    3. a search left open (a "Search results" group on screen, ax.search_results: a person's,
       or a run's that stopped search_not_cleared): the box (ax.chat_search_field) is cancelled
       through the search clear (_clear_search: AXCancel after the box's live check, proven
       empty by its own read and a look); no box in the look: left alone (stray_ambiguous).
       VERIFY_WAIT, then a fresh look: no results group there is closed;
    4. no chat list (ax.chats_list) and a Tab Bar on screen (ax.tab_bar, R10): AXPress on its
       one Chats radio button (ax.chats_tab, role re-checked), else left alone
       (stray_ambiguous). VERIFY_WAIT, then a fresh look.
    A press code is never the proof: the fresh look decides (the menu, the sheet or the missing
    list still there: stray_left). Nothing is typed, the compose box and the conversation pane
    are never acted on. The step records `closed` (the last kind closed, or None), `closed_all`
    when more than one, and the action codes (`menu_code`, `sheet_how`, `sheet_code`,
    `search_code`, `tab_code`), codes and fixed words only. Returns (snapshot, seconds it took): the latest
    look, which the ladder's first look reuses, so a screen with nothing stray costs no look."""
    rec, closed, codes = {}, [], set()

    def again(kind):
        """True (stray_left, nothing done) when this send already acted on this kind."""
        if kind in run.stray:
            codes.add("stray_left")
            return True
        return False

    def fresh():
        """The fresh look after a fix: (snapshot, seconds it took)."""
        ops.sleep(VERIFY_WAIT)
        t = ops.clock()
        return ops.ax_snapshot(), ops.clock() - t

    if ops.menu_titles() is not None and not again("menu"):
        run.stray.add("menu")
        got = ops.cancel_menu()
        rec["menu_code"] = got if got in ("ok", "no_menu", "failed") else "failed"
        ops.sleep(VERIFY_WAIT)
        if ops.menu_titles() is None:
            closed.append("menu")
        else:
            codes.add("stray_left")
    t = ops.clock()
    snap = ops.ax_snapshot()
    took = ops.clock() - t
    if _usable(snap) and _sheets(snap) and not again("sheet"):
        sheet, how = ax.stray_sheet(snap), None
        close = ax.sheet_close(snap, sheet)[0] if sheet is not None else None
        if sheet is not None and "AXCancel" in ops.raw_actions(sheet):
            how = ("cancel", sheet, "AXCancel", "AXSheet", None)
        elif close is not None:
            how = ("close", close, "AXPress", "AXButton", ax.desc_label(snap, close))
        if how is None:
            codes.add("stray_ambiguous")
        else:
            run.stray.add("sheet")
            rec["sheet_how"], rec["sheet_code"] = how[0], ops.perform(*how[1:])
            snap, took = fresh()
            if _usable(snap) and not _sheets(snap):
                closed.append("sheet")
            else:
                codes.add("stray_left")
    if _usable(snap) and ax.search_results(snap) is not None and not again("search"):
        box = ax.chat_search_field(snap)[0]
        if box is None:
            codes.add("stray_ambiguous")
        else:
            run.stray.add("search")
            cleared, rec["search_code"] = _clear_search(ops, box, None, snap)
            snap, took = fresh()
            if cleared and _usable(snap) and ax.search_results(snap) is None:
                closed.append("search")
            else:
                codes.add("stray_left")
    if _usable(snap) and ax.chats_list(snap) is None and ax.tab_bar(snap) and \
            not again("tab"):
        tab = ax.chats_tab(snap)
        if tab is None:
            codes.add("stray_ambiguous")
        else:
            run.stray.add("tab")
            rec["tab_code"] = ops.perform(tab, "AXPress", "AXRadioButton",
                                          ax.desc_label(snap, tab))
            snap, took = fresh()
            if _usable(snap) and ax.chats_list(snap) is not None:
                closed.append("tab")
            else:
                codes.add("stray_left")
    code = next((c for c in reversed(STRAY_CODES) if c in codes), "ok")
    if len(closed) > 1:
        rec["closed_all"] = closed
    run.step("stray", code == "ok", code, closed=closed[-1] if closed else None, **rec)
    return snap, took


def _open_chat(run, ops, digits, header, url=True, search=None, test=frozenset(),
               relaunch=False):
    """Make the recipient's chat the open conversation, climbing the ladder (LADDER_RUNGS) one rung
    at a time, each at most once, in rising order of how physical it is: already open, the chat
    URL (url: phone chats only, never an @lid chat or a group), WhatsApp made frontmost in its
    own session, the community view's "Chats" back button (chats_back), the chat list
    scrolled to its top (chats_top), the chat list's search box typed with `search` (the
    search rung, _search_text; skipped with no text or the test switch no_search), then the
    list scrolled down page by page (chats_down; skipped with the test switch no_scroll), each
    only when the row is not found and each recorded as `chats_back` / `chats_top` / `search`
    / `chats_down` too, AXPress on the row levels 0 to 3, AXSelected on the same levels, the
    row set as its list's selected child. Only the search rung posts events (typed keys into
    the proven focused search box); the click rung is off (D-2026-10-26-05). While a search is
    active (run.search), the row is read from the "Search results" group only, and the caller
    clears the search (_search_cleared) right after this step, whatever its outcome. An AX
    return code is not evidence: after every rung that acted, a
    fresh look with the same header rule (ax.chat_view) decides, and the first rung it passes
    for wins. The ladder goes on only while that look says chat_not_open; a rung that opens
    another chat is not a send risk, because the header check and the contents checks still
    stand before the compose box, and no rung types into a compose box (the search rung types
    only into the chat list's search box). The row is resolved once, before
    the first ladder rung, and every row rung gets that one path. A row rung answering
    row_changed or path_gone pressed nothing; the row is then looked for afresh once (rung
    row_again, 2026-12-30), then through the search if that was not asked yet, and gone once
    more ends the row phase (row_gone). The step records
    `routes` (one record per rung), `shape` (the AX shape around the row, label-free, whenever
    the ladder climbs past the URL, and when already_open wins) and stays inside OPEN_BUDGET
    seconds: a rung that would cross it is skipped (`budget_hit`). When already_open wins while
    WhatsApp is not in front, the frontmost rung is asked there, once, and a fresh look decides
    (AO1).
    Before the first look, step `stray` (_stray) closes a menu, a sheet or another sidebar tab
    left on the screen; its latest look is the already_open look.
    relaunch (a spare Mac's first open step of a send, _run_send): a search press WhatsApp
    ignored (search_press_ignored) ends the ladder there, with the step's `search` saying so and
    the search left for the caller to clear: the caller relaunches WhatsApp (_relaunch) instead
    of climbing on through rungs whose presses would be ignored too.
    Returns (snap, box) or (None, None)."""
    t0 = ops.clock()
    tries, routes, extra = [], [], {}
    cur = {"snap": {}, "ok": False, "code": "ax_error", "box": None}
    est = {"snap": SNAP_EST, "act": ACT_EST}
    flags = {"budget_hit": False, "row_tried": False}
    # The row target, resolved ONCE before the first ladder rung and handed to every row rung
    # (D-2026-10-26-05): a rung never re-aims at whatever an earlier rung's panel put on the
    # screen. Each row rung's own re-check refuses (row_changed) when the element at the path
    # is no longer the recipient's row; only row_gone then resolves it again, by the same rule.
    target = {"path": None, "why": "row_not_found", "gone": None}  # gone: the refusing record
    within = {"path": None}  # the "Search results" group the row is read from, while searching

    def ms(t):
        return int(round((ops.clock() - t) * 1000))

    def look(n, first=None):
        """n looks while chat_not_open; first: (snapshot, seconds) already taken, the first."""
        for i in range(n):
            if i:
                ops.sleep(2)
            t = ops.clock()
            snap, took = first if (first and not i) else (ops.ax_snapshot(), None)
            est["snap"] = max(est["snap"], ops.clock() - t if took is None else took)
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

    def rung(name, act, level=None, looks=1, wait=VERIFY_WAIT, more_cost=0, timed=True):
        """One rung inside the budget. act() gives (code, acted, more): acted when an AX call
        or an event went to WhatsApp, so a look must decide; more is merged into the record.
        more_cost: seconds the rung needs beyond one AX call (the search's typing). timed
        False: act() is many calls (a chats scroll's pages and looks, the search's keys), so
        its whole time is never taken as one AX call's estimate (the scroll times its own
        calls)."""
        rec = {"rung": name}
        if level is not None:
            rec["level"] = level
        cost = wait + 2 * max(looks - 1, 0) + looks * est["snap"] + est["act"] + more_cost
        if ops.clock() - t0 + cost > OPEN_BUDGET:
            flags["budget_hit"] = True
            rec.update(code="budget", acted=False, verify=False, ms=0)
            routes.append(rec)
            return False
        t = ops.clock()
        code, acted, more = act()
        if timed:
            est["act"] = max(est["act"], ops.clock() - t)
        rec.update(more)
        rec.update(code=code, acted=bool(acted))
        if acted and looks:  # looks 0: the rung took its own looks (a chats scroll)
            ops.sleep(wait)
            look(looks)
        rec.update(verify=bool(acted and cur["ok"]), ms=ms(t))
        routes.append(rec)
        return rec["verify"]

    def row_path():
        run.src["row"] = cur["snap"]
        row, rcode = ax.chat_row(cur["snap"], header, digits, within=within["path"])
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

    first = _stray(run, ops)
    t = ops.clock() - first[1]
    look(1, first)  # the stray step's latest look is the already_open look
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
        w = within["path"]
        extra["row_refused"] = ax.row_refused(cur["snap"], header, digits, within=w)
        # why the row was or was not found: role, frame, depth and the dropping step's code of
        # every row-shaped element and header carrier, with totals; never a label (rowfind)
        extra["row_census"] = ax.row_census(cur["snap"], header, digits, within=w)
        # a refused candidate (row_not_in_list, such as the sidebar profile button) is read for
        # the shape only, so the next measurement shows its ancestry; no rung is handed it
        probe = path if path is not None else (
            ax.row_candidate_path(cur["snap"], header, digits, within=w)
            if why == "row_not_in_list" else None)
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

    def row_cost():
        """One row rung's budget cost (rung, looks 1, VERIFY_WAIT)."""
        return VERIFY_WAIT + est["snap"] + est["act"]

    def typing():
        return SEARCH_KEY_EST * len(search) if search else 0

    def search_follows():
        """The search rung will be asked after chats_top: a search text, no test switch
        no_search, and a search box in the latest look."""
        return bool(search) and "no_search" not in test and \
            ax.chat_search_field(cur["snap"])[0] is not None

    def keep_for_search():
        """What chats_top keeps back beyond one row rung (final review I1): the search rung
        (SEARCH_WAIT, its look, its AX call, the typing) when a search will follow, else 0."""
        if not search_follows():
            return 0
        return SEARCH_WAIT + est["snap"] + est["act"] + typing()

    def scroll_chats(action, pages, pause, end, keep=lambda: 0):
        """The body of chats_top and chats_down: WhatsApp's chat list scrolled by `action`, at
        most `pages` times, `pause` seconds before each page's look; `end` is the stop reason
        when the list no longer moves. A page is scrolled only while it, one row rung and
        keep() more seconds still fit the budget."""
        if target["path"] is not None or target["why"] != "row_not_found":
            return None
        path = ax.chats_list(cur["snap"])
        if path is None or action not in ops.raw_actions(path):
            return None
        info = {"pages": 0, "stop": "cap"}

        def fits():
            page = pause + est["snap"] + est["act"]
            return ops.clock() - t0 + page + row_cost() + keep() <= OPEN_BUDGET

        def act():
            code, here = "ok", path
            for _ in range(pages):
                if not fits():
                    flags["budget_hit"] = True
                    info["stop"] = "budget"
                    if not info["pages"]:
                        code = "budget"
                    break
                before = ax.list_view(cur["snap"], here)
                t = ops.clock()
                got = ops.perform(here, action, "AXGroup", ax.CHATS_LIST)
                est["act"] = max(est["act"], ops.clock() - t)
                if got not in ("ok", "failed"):  # refused before acting: nothing was done
                    code, info["stop"] = got, "refused"
                    break
                info["pages"] += 1
                ops.sleep(pause)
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
                    info["stop"] = end
                    break
                here = now
            return code, info["pages"] > 0, dict(info)
        return act

    def scroll_top():
        """Rung chats_top (2026-12-28): WhatsApp's chat list left scrolled down does not render
        the newer chats, so the row cannot be found. Only then, and only when the latest look
        holds exactly one "List of chats" group (ax.chats_list) that offers AXScrollUpByPage,
        that group is scrolled up one page at a time (ops.perform, which re-reads its role and
        description first), each page followed by one fresh look, until something carrying the
        header shows, the list stops moving (its top), or CHATS_TOP_PAGES or the budget (a
        page plus one row rung must still fit, and the search rung too when a search will
        follow, keep_for_search) is reached. The rung presses, selects and types
        nothing; the row is looked for again in its last look and the row rungs go on as
        before. Skipped (no record) when either does not hold. The record gains `pages` (how
        many scrolls may have acted) and `stop` (CHATS_TOP_STOPS)."""
        return scroll_chats(ax.SCROLL_UP, CHATS_TOP_PAGES, CHATS_TOP_WAIT, "top",
                            keep=keep_for_search)

    def scroll_down():
        """Rung chats_down: an older chat is not rendered until the list is scrolled to it.
        chats_top's contract, downwards (AXScrollDownByPage), up to CHATS_DOWN_PAGES or the
        list's bottom; `stop` is one of CHATS_DOWN_STOPS."""
        return scroll_chats(ax.SCROLL_DOWN, CHATS_DOWN_PAGES, CHATS_DOWN_WAIT, "bottom")

    def search_act():
        """Rung search (Task 4): the row is not on screen after chats_top. The latest look must
        hold exactly one chat-list search box (ax.chat_search_field), else the rung is skipped
        (no record; the step's `search` says why). Then run.search is set, before anything is
        done, and _search_write presses the box and types the text (focus re-proven before
        every key); the rung waits SEARCH_WAIT and takes one look. The record gains `open` and
        `type` (codes; type None when the box never opened)."""
        if target["path"] is not None or target["why"] != "row_not_found":
            return None
        path, fcode = ax.chat_search_field(cur["snap"])
        if path is None:
            extra["search"] = fcode
            return None

        def act():
            run.search = {"path": path, "typed": search, "cleared": None}
            opened, typed = _search_write(ops, path, search, cur["snap"])
            if opened == "search_field_moved":  # the gate refused: nothing was done
                run.search = None
            code = opened if opened != "ok" else typed
            return code, run.search is not None, {"open": opened, "type": typed}
        return act

    def searched():
        """After the search rung acted: read the one "Search results" group in its look. One
        row there carrying the header is the row target (resolve, within that group only);
        two or more end the row phase, search_ambiguous; anything else clears the search here
        (_search_cleared, so chats_down scrolls the real list again, from a fresh look). A
        look after the typing that stopped the ladder reads no results: search_look_stopped,
        and the caller clears. Returns False when the ladder must stop (ambiguous, or a clear
        that failed)."""
        rec = routes[-1]
        code = rec["code"]
        if not rec["acted"]:  # the gate refused before the box was touched: nothing to clear
            extra["search"] = code
            return True
        if code == "ok" and not going():
            # the look after the typing stopped the ladder: no results were read
            code = rec["results"] = "search_look_stopped"
        elif code == "ok":
            res = ax.search_results(cur["snap"])
            if res is None:
                code = "search_no_results"
            else:
                rec["rows"], rec["header_rows"] = ax.list_rows(cur["snap"], res, header, digits)
                found, rcode = ax.chat_row(cur["snap"], header, digits, within=res)
                code = ("ok" if found is not None else
                        "search_ambiguous" if rcode == "row_ambiguous" else
                        "search_row_not_found")
                if found is not None:
                    within["path"] = res
                    resolve()
            rec["results"] = code
        extra["search"] = code
        if code == "ok" or not going():
            return True  # the caller clears: after the row phase, or after a look that stopped
        stop = _search_cleared(run, ops, header, digits, cur["snap"])[0]
        if stop or code == "search_ambiguous":
            return False
        look(1)  # the list as it is after the clear: chats_down's starting look
        if going():
            resolve()
        return True

    def row_gone(rows):
        """A row rung found another element at the row's path (TARGET_GONE) and pressed nothing.
        Measured on the Pro (2026-12-30, 13:51, WhatsApp 26.49.75): the row was found, WhatsApp
        came to the front, and the look just before the press saw another element there; the
        step ended although the chat list had only moved. The rungs to go on with: the first
        time, one fresh look (rung row_again) in which the row is resolved again by the same
        rule, then `rows` (the refused rung and those after it) on that path; no row there, the
        search, then chats_down. A row gone again goes to the search, once per step. Two rows
        carrying the header, a budget that is spent, or no search left: none, the row phase
        ends."""
        asked = [x["rung"] for x in routes]
        every = [x for x in ladder if x[0] in ROW_LADDER]
        search_on = [x for x in ladder if x[0] == "search"] if run.search is None else []
        if "row_again" not in asked:
            def act():
                look(1)
                if going():
                    resolve()
                return (target["why"] or "ok") if going() else cur["code"], False, {}
            rung("row_again", act, looks=0, wait=0, more_cost=est["snap"], timed=False)
            if routes[-1]["code"] == "budget":
                return []
            if cur["ok"]:
                # the chat opened by itself meanwhile: the record says nothing about the row
                target["gone"], flags["row_tried"] = None, False
                return []
            if target["path"] is not None:
                return rows
            if target["why"] != "row_not_found" or run.search is not None:
                return []
            return search_on + [x for x in ladder if x[0] == "chats_down"] + every
        if "search" in asked or not search_on or not search_follows():
            return []
        target.update(path=None, why="row_not_found")  # what the search rung asks for
        return search_on + every

    if going():
        resolve()
        ladder = [] if raised else [("frontmost", front, None)]
        ladder += [("chats_back", None, None), ("chats_top", None, None)]
        if search and "no_search" not in test:
            ladder += [("search", None, None)]
        if "no_scroll" not in test:
            ladder += [("chats_down", None, None)]
        ladder += [("press", row_level("press", lv), lv) for lv in LADDER_LEVELS]
        ladder += [("select", row_level("select", lv), lv) for lv in LADDER_LEVELS]
        ladder += [("selected_children", on_row(select_child), None)]
        todo = list(ladder)
        while todo and going():
            name, act, level = todo.pop(0)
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
            if name == "search":
                act = search_act()
                if act is None:
                    continue
                rung(name, act, wait=SEARCH_WAIT, more_cost=typing(), timed=False)
                if routes[-1]["acted"]:
                    how = name
                if relaunch and going() and routes[-1].get("open") == "search_press_ignored":
                    extra["search"] = "search_press_ignored"
                    break  # the caller clears the search and relaunches WhatsApp (_relaunch)
                if routes[-1]["code"] != "budget" and not searched():
                    break
                continue
            if name in ("chats_top", "chats_down"):
                act = scroll_top() if name == "chats_top" else scroll_down()
                if act is None:
                    continue
                rung(name, act, looks=0, wait=0, timed=False)  # its own looks and calls
                extra[name] = routes[-1]["code"]
                if routes[-1]["acted"]:
                    how = name
                    if going():
                        resolve()  # the last look after the scrolling decides the row
                continue
            rung(name, act, level)
            if routes[-1]["acted"]:
                how = name
            if name in ROW_LADDER and routes[-1]["code"] in TARGET_GONE:
                target["gone"] = routes[-1]
                todo = row_gone([(name, act, level)] + todo)
            elif name in ROW_LADDER and routes[-1]["acted"]:
                target["gone"] = None  # a later look found the row and it was acted on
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
    (_reopen, 2026-12-21); an @lid chat or a group gets Chat > Jump to End and, still not a
    match, another chat and its own chat again (_reopen_other, Task 5); the later looks never
    reopen.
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
    check failed, else the new check's code), codes only.
    Any other chat (an @lid chat, a group: no link) is reopened by _reopen_other (Task 5)."""
    header, digits = rcpt["header_name"], rcpt["digits"]
    if rcpt.get("url") is not True or rcpt.get("group") is True:
        return _reopen_other(run, ops, rcpt, rows)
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


def _reopen_other(run, ops, rcpt, rows):
    """The one reopen of an @lid chat or a group (no link) left scrolled up a run may make
    (Task 5), asked as _reopen is: the run's first look, before anything is typed, its verdict
    still not_at_newest after _scroll. At most one menu press and one other chat per send.
    1. The menu item Chat > Jump to End (JUMP_TO_END, ops.press_menu_bar, ruling R7). A code
       that proves nothing was pressed (reply.BAR_UNPRESSED) gets no look; any other, after
       VERIFY_WAIT, ONE look (_reopen_look): the code is never the proof. A match goes on.
    2. Else the other chat: the topmost read row of the chat list that is not the recipient's
       (ax.other_row from the latest contents look, ruling R8; none: reopen_no_other_row, the
       run stops) is opened by the row rungs (_leave). Nothing is typed while it is open.
       Leaving failed: the refusal stands (other_not_open). Then _open_chat for the recipient
       (no URL, the search rung allowed, cleared right after, _open_done; it fails: the run
       stops with its code and the other chat stays open), and ONE new look decides.
    Returns (stop, verdict, contents step fields) as _reopen: `reopen` (jump_to_end,
    other_chat: the route that decided) and `reopen_check`. Records step `reopen` (ok on a
    match; code the reopen_check) with `how`, `jump` (the menu's code), `jump_check`, `other`
    (ok, reopen_no_other_row, other_not_open, ax_blind, a row rung's code), `other_how`,
    `other_level` and `open` (ok or the open's stop code), codes only.
    A job that would pass its age limit within STALE_AHEAD seconds (run.stale) ends here
    `stale`, before the menu press (how "none"): any search left is cleared, nothing typed."""
    header, digits = rcpt["header_name"], rcpt["digits"]
    rec = {"how": "jump_to_end"}

    def done(stop, v, code):
        run.step("reopen", v is not None and v["result"] == "match", code, **rec)
        return stop, v, {"reopen": rec["how"], "reopen_check": code}

    if run.stale(STALE_AHEAD):
        _clear_left_search(run, ops, header, digits)
        rec["how"] = "none"
        return done("stale", None, "stale")

    got = ops.press_menu_bar(*JUMP_TO_END)
    rec["jump"] = got if got in ax.MENU_BAR_CODES else "failed"
    if rec["jump"] not in reply.BAR_UNPRESSED:
        ops.sleep(VERIFY_WAIT)
        stop, v, code = _reopen_look(run, ops, header, digits, rows)
        rec["jump_check"] = code
        if stop or v["result"] == "match":
            return done(stop, v, code)
    rec["how"] = "other_chat"
    path, label = ax.other_row(run.src.get("contents"), header, digits)
    if path is None:
        rec["other"] = "reopen_no_other_row"
        return done("reopen_no_other_row", None, "reopen_no_other_row")
    rec["other"], rec["other_how"], rec["other_level"] = _leave(ops, path, label, header,
                                                                 digits)
    if rec["other"] == "ax_blind":
        return done("ax_blind", None, "ax_blind")
    if rec["other"] != "ok":
        return done(None, None, rec["other"])
    try:
        snap, box = _open_chat(run, ops, digits, header, url=False, search=_search_text(rcpt),
                               test=run.test)
        stop, snap, box = _open_done(run, ops, header, digits, snap, box)
    except Exception:
        # _contents turns this into internal_error, so run_send's own clear never sees it
        _clear_left_search(run, ops, header, digits)
        raise
    rec["open"] = stop or "ok"
    if stop:
        return done(stop, None, stop)
    return done(*_reopen_look(run, ops, header, digits, rows))


def _reopen_look(run, ops, header, digits, rows):
    """ONE new look of a reopen (_reopen_other): one snapshot checked against the first look's
    DB rows. Returns (stop, verdict, code): stop "ax_blind" for a blind look (never read), else
    None; the verdict a mismatch (chat_changed) when the recipient's header is not above a
    compose box; code the verdict's result on a match, else its reason. A match is the view the
    fill uses (run.view)."""
    snap = ops.ax_snapshot()
    run.src["contents"] = snap
    if snap.get("blind") is True:
        return "ax_blind", None, "ax_blind"
    ok, _, box = ax.chat_view(snap, header, digits)
    v = contents.check(rows, snap, box, header, digits) if ok else {
        "result": "mismatch", "reason": "chat_changed", "expected": 0, "observed": 0,
        "matched": 0}
    if v["result"] == "match":
        run.view = (snap, box)
    return None, v, v["result"] if v["result"] == "match" else v["reason"]


def _leave(ops, path, label, header, digits):
    """Open the other chat at path (_reopen_other) by the row rungs: AXPress on LADDER_LEVELS,
    AXSelected on the same, then the selected child, each re-checked live against the row's
    own `label` (as the ladder holds the recipient's row to its header). After a rung that
    acted, VERIFY_WAIT, then one look decides: the recipient's chat is no longer the open one
    (ax.chat_view chat_not_open). That is a weak proof when the recipient's chat was already
    not open (the jump look was chat_changed): the first rung that acts then reads "ok" whether
    or not the other chat opened. Still safe: nothing is typed, and the recipient's chat must
    be opened again and fully matched by the reopen's last look. Returns (code, how, level):
    "ok" with the rung that left,
    "ax_blind" (a blind look: stop), the rung's code when the row is gone (TARGET_GONE), else
    "other_not_open" (no rung left the recipient's chat). Nothing is typed."""
    rungs = [("press", lv) for lv in LADDER_LEVELS] + [("select", lv) for lv in LADDER_LEVELS]
    for how, level in rungs + [("selected_children", None)]:
        if how == "selected_children":
            code, _, level = ops.select_child(path, label, None)
        else:
            code = ops.row_act(path, label, None, how, level)
        if code in TARGET_GONE:
            return code, how, level
        if code not in ACTED:
            continue
        ops.sleep(VERIFY_WAIT)
        snap = ops.ax_snapshot()
        if snap.get("blind") is True:
            return "ax_blind", how, level
        ok, vcode, _ = ax.chat_view(snap, header, digits)
        if not ok and vcode == "chat_not_open":
            return "ok", how, level
    return "other_not_open", None, None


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


def _search_chain(snap, path) -> list:
    """The search field's role and its ancestors' roles, nearest first, up to the window
    (ax._ax_role: a role outside ax.AX_ROLES, or an ancestor the snapshot lacks, is "other")."""
    roles = {}
    for e in snap.get("elements", []):
        p = ax._index_path(e.get("path")) if isinstance(e, dict) else None
        if p is not None:
            roles.setdefault(p, e.get("role"))
    p = tuple(path)
    return [ax._ax_role(roles.get(p[:n])) for n in range(len(p), 0, -1)][:ax.SHAPE_CHAIN]


def _search_empty(snap, path) -> bool:
    """A fresh look shows the chat-list search box at path empty: it is still the one search
    box (ax.chat_search_field) and its value is none or exactly "" (a space, even a no-break
    one, is text)."""
    if not isinstance(snap, dict) or snap.get("blind") is True:
        return False
    if ax.chat_search_field(snap)[0] != list(path):
        return False
    el = next((e for e in snap.get("elements", []) if isinstance(e, dict)
               and ax._index_path(e.get("path")) == tuple(path)), None)
    return el is not None and (el.get("value") is None or el.get("value") == "")


def _search_code(code) -> str:
    return code if code in SEARCH_CODES else ax.SEARCH_FAIL


def _search_write(ops, path, text, snap) -> tuple:
    """Search for text in the chat-list search box at path: (open code, type code). Only when
    `snap`, the latest look, still shows the box at path (ax.chat_search_field); else nothing
    is done, ("search_field_moved", None): the path alone is never proof, a shifted sidebar
    puts another element at it. Then ops.open_search (press, the box proven focused) and, only
    when that is "ok", ops.type_search (one key per character, focus re-proven before each, the
    box then holding exactly text); type code None when not reached. Codes in SEARCH_CODES. A
    caller clears with _clear_search from the first open on, whatever the codes."""
    if ax.chat_search_field(snap)[0] != list(path):
        return "search_field_moved", None
    opened = _search_code(ops.open_search(path))
    if opened != "ok":
        return opened, None
    return opened, _search_code(ops.type_search(path, text))


def _clear_search(ops, path, typed, snap=None) -> tuple:
    """(cleared, code): clear the chat-list search box found at path, which may hold `typed`.
    Each try starts from the latest look (`snap`, else a new one) and re-finds the box there
    (ax.chat_search_field with `typed`: any path it gives). When that look cannot place the box
    at all (search mode: the results list replaces the chat list, or the box's description goes
    while it holds text), the cancel still goes to the last known path: the native live check
    (role AXStaticText, subrole AXSearchField at the path) decides whether anything is done.
    ops.cancel_search sends AXCancel and proves the box empty and unfocused by its own fresh
    read; then one look, which is also the next try's latest look; at most SEARCH_CLEAR_TRIES
    cancels. Cleared only when the cancel said "ok" and that look (not blind) does not
    contradict it: the box it places is empty (_search_empty), or it places no box. Codes: "ok",
    search_field_changed (the element at the path is not the box: stopped at once, nothing
    done), search_not_cleared (the tries ran out)."""
    path = list(path)
    for _ in range(SEARCH_CLEAR_TRIES):
        if snap is None:
            snap = ops.ax_snapshot()
        path = ax.chat_search_field(snap, typed)[0] or path
        code = _search_code(ops.cancel_search(path))
        if code == "search_field_changed":
            return False, code
        ops.sleep(CLEAR_SETTLE)
        snap = ops.ax_snapshot()
        if code == "ok" and snap.get("blind") is not True:
            now = ax.chat_search_field(snap)[0]
            if now is None or _search_empty(snap, now):
                return True, "ok"
    return False, "search_not_cleared"


def _search_text(rcpt):
    """What the search rung types: the chat's number for a phone chat (url exactly True and not
    a group, as the URL rung), else its header name (an @lid chat, a group). None, no search,
    when that is not a non-empty string."""
    phone = rcpt.get("url") is True and not rcpt.get("group")
    text = rcpt.get("digits") if phone else rcpt.get("header_name")
    return text if isinstance(text, str) and text else None


def _search_cleared(run, ops, header, digits, snap=None, view=False):
    """Clear the search the open step typed (run.search) and record step search_cleared, once
    per search (the run's open step, and the open step of an other-chat reopen, _reopen_other):
    _clear_search from `snap` (the latest look, else a new one). Not cleared: step
    code search_not_cleared (`cancel`: the clear's own code), stop search_not_cleared, and
    nothing is typed after it. view (the chat opened through the search): whether cancelling
    the search changes the open chat is not measured, so one fresh look after the clear must
    still show the recipient's chat (ax.chat_view, recorded as `view`); when it does not, the
    step's code is that look's and the stop is chat_not_open (ax_blind for a blind look).
    Returns (stop, snap, box): stop None when the run may go on; snap and box are the fresh
    look's when view, else None."""
    s = run.search
    cleared, code = _clear_search(ops, s["path"], s["typed"], snap)
    s["cleared"] = cleared
    if not cleared:
        run.step("search_cleared", False, "search_not_cleared", cleared=False, cancel=code)
        return "search_not_cleared", None, None
    if not view:
        run.step("search_cleared", True, "ok", cleared=True, cancel=code)
        return None, None, None
    snap = ops.ax_snapshot()
    run.src["open"] = snap
    box = None
    if snap.get("blind") is True:
        vcode = "ax_blind"
    else:
        ok, vcode, box = ax.chat_view(snap, header, digits)
        box = box if ok else None
    run.step("search_cleared", box is not None, "ok" if box is not None else vcode,
             cleared=True, cancel=code, view=vcode)
    if box is None:
        return ("ax_blind" if vcode == "ax_blind" else "chat_not_open"), None, None
    return None, snap, box


def _clear_left_search(run, ops, header, digits):
    """After an exception: a search an open step typed and nobody cleared yet is cleared
    (_search_cleared), as at every stop. Never raises: it never masks the first error."""
    if run.search is not None and run.search["cleared"] is None:
        try:
            _search_cleared(run, ops, header, digits)
        except Exception:  # noqa: BLE001
            pass


def _open_done(run, ops, header, digits, snap, box):
    """Right after an _open_chat step (the run's, or an other-chat reopen's) gave (snap, box):
    a search it left active is cleared here, before anything is read or typed; when the chat
    opened through it, the fresh look after the clear decides from here on (_search_cleared,
    view). Returns (stop, snap, box): stop search_not_cleared (a clear that failed, here or in
    the step), search_ambiguous (the step ended on it), ax_blind or chat_not_open when the chat
    is not open, else None with the look to go on from."""
    opened = run.result["steps"][-1]
    if run.search is not None and run.search["cleared"] is None:
        stop, now, now_box = _search_cleared(run, ops, header, digits,
                                             snap if box is not None else None,
                                             view=box is not None)
        if stop:
            return stop, None, None
        if box is not None:
            snap, box = now, now_box
    elif run.search is not None and run.search["cleared"] is False:
        return "search_not_cleared", None, None
    if box is None:
        if opened.get("search") == "search_ambiguous":
            return "search_ambiguous", None, None
        return ("ax_blind" if opened.get("code") == "ax_blind" else "chat_not_open"), None, None
    return None, snap, box


def _search_probe(run, ops, header, digits):
    """The search probe (reach any chat, Tasks 3 and 3b; a dry job with probe "search", right
    after the DB baseline): measures WhatsApp's chat-list search box on this Mac for the search
    rung. WhatsApp is made frontmost first when the look reads it behind (the frontmost rung's
    own call, ops.make_frontmost, then a fresh look; the agent's restore_front puts the app that
    was in front back after the run). It finds the box (ax.chat_search_field), reads its role
    chain and its AX actions (SEARCH_ACTIONS), counts the list's rows (ax.list_rows), opens the
    box and types the chat's header name only (never the compose box, never the message; from
    the look that found it, _search_write), counts the rows and those carrying the header again
    in the "Search results" group (ax.search_results; the chat list when none is drawn), then
    clears the box from that later look (_clear_search). The clear and the step run also
    after an exception, which still propagates; a clear that raises is cleared false, never a
    second error. The block run.result["probe"] holds codes, counts and booleans only: open and
    type (codes; type "skipped" when the box never opened), typed (every key went), value_matches
    (the box then held exactly the name), cancel (the clear's code). Ends dry probe_done, or
    probe_left_open when the box could not be proven clear."""
    blk = {"field": "ax_blind", "cleared": True}
    run.result["probe"] = blk
    snap = ops.ax_snapshot()
    if snap.get("frontmost") is not True:
        ops.make_frontmost()
        snap = ops.ax_snapshot()
    blk["frontmost"] = snap.get("frontmost") is True
    path, after = None, None
    if snap.get("blind") is not True:
        path, blk["field"] = ax.chat_search_field(snap)
    try:
        if path is not None:
            names = [n for n in ops.raw_actions(path) if isinstance(n, str)]
            blk.update(chain=_search_chain(snap, path),
                       actions=list(dict.fromkeys(n if n in SEARCH_ACTIONS else "other"
                                                  for n in names))[:len(SEARCH_ACTIONS) + 1],
                       rows_before=ax.list_rows(snap, ax.chats_list(snap), header, digits)[0],
                       rows_after=0, header_rows=0, open="skipped", type="skipped",
                       typed=False, value_matches=False)
            blk["cleared"] = False  # from the open on, the box may hold the name
            blk["open"], typed = _search_write(ops, path, header, snap)
            if typed is not None:
                blk.update(type=typed, typed=typed in ("ok", "search_text_mismatch"),
                           value_matches=typed == "ok")
            ops.sleep(VERIFY_WAIT)
            after = ops.ax_snapshot()
            now = ax.search_results(after) or ax.chats_list(after)
            if now is not None:
                blk["rows_after"], blk["header_rows"] = ax.list_rows(after, now, header, digits)
    finally:
        if path is not None:
            try:
                blk["cleared"], blk["cancel"] = _clear_search(ops, path, header, after)
            except Exception:  # noqa: BLE001  never masks the first error, never skips the step
                blk["cleared"], blk["cancel"] = False, ax.SEARCH_FAIL
        bad = blk["cleared"] is not True
        run.step("probe", not bad, "probe_left_open" if bad else "ok")
    return run.done("dry", "probe_left_open" if bad else "probe_done")


def run_send(job: dict, rcpt: dict, ops, before_press=lambda: "ok",
             relaunched=lambda: True, can_relaunch=lambda: True,
             stale=lambda ahead=0: False) -> dict:
    """Background-safe send of job["text"] to the chat rcpt describes (status.lookup_chat:
    chat_pk, header_name, digits, url, all from WhatsApp's DB; url must be exactly True for
    the chat URL to be used). before_press() runs after every
    check and right before the press; anything but "ok" stops the run there (its code is the
    result's code) and clears the box. relaunched() runs right after this run relaunched
    WhatsApp itself (_relaunch, a spare Mac): the agent's version guard reads the reopened
    process there, and False (another version, or unreadable) stops the run version_changed at
    once. can_relaunch() is asked before a relaunch: False (the job would pass its age limit
    within RELAUNCH_NEEDS seconds) means no relaunch. stale(ahead) is True when the job
    would pass its age limit `ahead` seconds from now: asked with STALE_AHEAD before the second
    open step after a relaunch and before an other-chat reopen, True ends the run `stale` with
    nothing typed. The test switch hard_recovery (a dry job's only) turns ops.recover off for
    this run (RealOps.ax_snapshot: no soft reopens), and back on after it."""
    run = Run(job["send_id"])
    hard = "hard_recovery" in (job.get("test") or ())
    if hard:
        ops.recover = False
    try:
        run.stale = stale
        return _run_send(run, job, rcpt, ops, before_press, relaunched, can_relaunch)
    except Exception:
        _clear_left_search(run, ops, rcpt.get("header_name"), rcpt.get("digits"))
        if _quoted(run):
            _rescue(run, ops, job, rcpt)  # the box cleared, then the quote closed
        raise
    finally:
        if hard:
            ops.recover = True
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


def _wants_relaunch(run) -> bool:
    """The open step just recorded ended ax_blind, or on a search press WhatsApp ignored."""
    st = run.result["steps"][-1]
    return st.get("step") == "open_chat" and not st.get("ok") and (
        st.get("code") == "ax_blind" or st.get("search") == "search_press_ignored")


def _relaunch(run, ops, header, digits):
    """A spare Mac's relaunch (Task 7, R11), right after the send's first open step ended
    ax_blind or on search_press_ignored, before anything is typed into a compose box; once per
    send (the caller's second open step never asks again). A search the step typed and nobody
    cleared is cleared first (_search_cleared, step search_cleared); a clear that fails is no
    stop here, since a relaunch empties WhatsApp's search. Then ops.relaunch (RELAUNCH_CODES),
    step `relaunch` with its code and `ms`, codes and counts only. On "ok" the send's stray
    memory is emptied, once, so _stray may press the Chats tab again (the relaunched WhatsApp
    opened on the Updates tab on the Air), and no search is active. Returns None when the open
    step may start again, else the stop code: ax_blind after no_window, app_not_running after
    open_failed; after quit_failed (WhatsApp still runs as before) search_not_cleared when the
    search could not be cleared, else the code the open step ended with (ax_blind or
    chat_not_open)."""
    opened = run.result["steps"][-1]
    if run.search is not None and run.search["cleared"] is None:
        _search_cleared(run, ops, header, digits)
    t = ops.clock()
    code = ops.relaunch()
    run.step("relaunch", code == "ok", code, ms=int(round((ops.clock() - t) * 1000)))
    if code == "ok":
        run.stray = set()
        run.search = None
        return None
    if code == "no_window":
        return "ax_blind"
    if code == "open_failed":
        return "app_not_running"
    if run.search is not None and run.search["cleared"] is False:
        return "search_not_cleared"
    return "ax_blind" if opened.get("code") == "ax_blind" else "chat_not_open"


def _run_send(run, job, rcpt, ops, before_press, relaunched=lambda: True,
              can_relaunch=lambda: True):
    text = job["text"]
    digits, header, chat_pk = rcpt["digits"], rcpt["header_name"], rcpt["chat_pk"]

    baseline = _start(run, ops)
    if baseline is None:
        return run.result
    if job.get("probe") == "search" and job.get("dry") is True:
        return _search_probe(run, ops, header, digits)

    run.test = job.get("test") or frozenset()
    # A spare Mac (RealOps.spare strictly true; the Pro never is) may relaunch WhatsApp once,
    # inside this open step only (_relaunch): never after the fill, never in a create job.
    spare = getattr(ops, "spare", False) is True
    if "close_window" in run.test:
        # a dry run's test switch, on a spare Mac only: WhatsApp's main window closed by AX
        # before the open step (CLOSE_WINDOW_CODES)
        code = ops.close_window() if spare else "not_spare"
        run.step("close_window", code == "ok", code)
        if code == "ok":
            ops.sleep(VERIFY_WAIT)

    def open_step(relaunch):
        return _open_chat(run, ops, digits, header, url=rcpt.get("url") is True,
                          search=_search_text(rcpt), test=run.test, relaunch=relaunch)
    snap, box = open_step(spare)
    if spare and _wants_relaunch(run) and not can_relaunch():
        run.result["steps"][-1]["relaunch"] = "too_late"  # the open step's own code stands
    elif spare and _wants_relaunch(run):
        stop = _relaunch(run, ops, header, digits)
        if stop:
            return run.done("failed", stop)
        if relaunched() is False:
            return run.done("failed", "version_changed")  # it could not be pressed anyway
        if run.stale(STALE_AHEAD):
            # one more open step would take the job past its age limit: stop before it
            _clear_left_search(run, ops, header, digits)
            run.step("expiry", False, "stale")
            return run.done("failed", "stale")
        baseline = _start(run, ops)  # the open step again from its top, a fresh baseline
        if baseline is None:
            return run.result
        snap, box = open_step(False)
    stop, snap, box = _open_done(run, ops, header, digits, snap, box)
    if stop:
        return run.done("failed", stop)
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
        # A dry run's code says which: only a draft is a person's to clear (src/repair.ts).
        return run.done("failed", code if job.get("dry") is True else "box_not_empty")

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
