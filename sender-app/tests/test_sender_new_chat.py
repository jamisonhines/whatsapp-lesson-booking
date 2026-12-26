"""Send starts a new private chat (round 2f part 2, Task 5): a job with `new_chat` goes to a
phone number that has never written. The recipient comes from WhatsApp's DB as for any send
(status.new_recipient: no chat row, or one with no visible message), the chat is opened by its
URL and proven by the header rule, and every contents look requires an empty conversation on
screen, a name no other chat can be mistaken for, and still no visible message in the DB
(ops.lookup_new, read again at every look). After the press the new chat's session is looked up
again and the text confirmed there; not found in time is `unknown`, never a retry. Fake AX and
fixture DBs only."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import sender_helpers as ph
from sender import sender, status
from test_sender_agent import AgentCase, AgentOps
from test_sender_contents import M, BubbleWa
from test_sender_flow import FLOW, Wa, keys, names, step, steps

NEW_DIGITS = "99955500088"
NEW_JID = NEW_DIGITS + "@s.whatsapp.net"
T = 1_790_000_000


def new_rcpt(header=ph.HEADER, digits=ph.DIGITS, name_unique=True, chat_pk=None):
    """What status.new_recipient gives: no chat row yet (chat_pk None), opened by its URL."""
    return {"chat_pk": chat_pk, "header_name": header, "digits": digits, "url": True,
            "name_unique": name_unique, "new": True}


def new_job(**over):
    return dict(ph.job(), new_chat=True, **over)


class NewRecipientTest(unittest.TestCase):
    """status.new_recipient on fixture DBs."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.n = 0

    def tearDown(self):
        self._tmp.cleanup()

    def db(self, rows=(), chats=None, **kw):
        self.n += 1
        return ph.make_db(Path(self._tmp.name) / f"h{self.n}", list(rows), chats=chats, **kw)

    def code(self, db, jid=NEW_JID, **kw):
        try:
            status.new_recipient(db, jid, **kw)
        except status.ChatError as e:
            return e.code
        return "new"

    def test_a_number_with_no_row_is_new_and_opened_by_its_url(self):
        db = self.db([(1, 1, 0, T, "Hello")])  # chat 1: another client with a message
        self.assertEqual(status.new_recipient(db, NEW_JID),
                         {"chat_pk": None, "header_name": "+" + NEW_DIGITS, "digits": NEW_DIGITS,
                          "url": True, "name_unique": True, "new": True})

    def test_the_signature_reads_the_names_next_to_the_db(self):
        db = self.db()
        r = status.new_recipient(db, NEW_JID, names_dir=db.parent, own_jid=None)
        self.assertIs(r["new"], True)

    def test_a_row_with_only_hidden_rows_is_new(self):
        db = self.db([(1, 1, 0, T, "Hello"), (2, 2, 0, T, None, 10), (3, 2, 1, T + 60, None, 6)],
                     chats={2: (NEW_JID, None)})
        r = status.new_recipient(db, NEW_JID)
        self.assertEqual((r["chat_pk"], r["new"], r["digits"]), (2, True, NEW_DIGITS))

    def test_a_row_with_a_visible_message_is_not_new(self):
        for me, kind in ((0, 0), (1, 0), (0, 1), (0, 14)):
            db = self.db([(2, 2, me, T, "Hi there", kind)], chats={2: (NEW_JID, None)})
            self.assertEqual(self.code(db), "chat_not_new", (me, kind))

    def test_an_lid_chat_of_the_same_number_with_a_message_is_not_new(self):
        lid = "77770003@lid"
        db = self.db([(2, 3, 0, T, "Hi there")], chats={3: (lid, None)},
                     lid_accounts=[(lid, "+" + NEW_DIGITS, None)])
        self.assertEqual(self.code(db), "chat_not_new")

    def test_another_chat_that_may_show_the_same_number_makes_it_not_unique(self):
        db = self.db(chats={2: ("77770002@lid", "+999 555 00088")})
        self.assertIs(status.new_recipient(db, NEW_JID)["name_unique"], False)
        db = self.db(chats={2: ("77770002@lid", "Someone Else")})
        self.assertIs(status.new_recipient(db, NEW_JID)["name_unique"], True)

    def test_same_census_as_lookup_chat(self):
        # an unnamed counted row refuses there, so it refuses here too
        db = self.db(chats={2: ("77770002@lid", None)})
        self.assertEqual(self.code(db), ph.lookup_outcome(status.lookup_chat, db, ph.JID))

    def test_only_a_phone_jid_can_be_new(self):
        db = self.db()
        for jid in ("77770002@lid", "120363000000000001@g.us"):
            self.assertEqual(self.code(db, jid), "chat_not_found", jid)

    def test_never_the_accounts_own_number(self):
        db = self.db()
        self.assertEqual(self.code(db, own_jid=NEW_JID), "chat_not_found")

    def test_new_sessions(self):
        db = self.db([(1, 1, 0, T, "Hello")], chats={2: (NEW_JID, None)})
        self.assertEqual(status.new_sessions(db, NEW_JID), [2])
        self.assertEqual(status.new_sessions(db, "99955500099@s.whatsapp.net"), [])

    def test_new_sessions_include_the_lid_chats_tied_to_the_number(self):
        lid = "77770003@lid"
        db = self.db(chats={2: (NEW_JID, None), 3: (lid, None), 4: ("77770004@lid", "Other")},
                     lid_accounts=[(lid, "+" + NEW_DIGITS, None)])
        self.assertEqual(status.new_sessions(db, NEW_JID), [2, 3])
        db = self.db(chats={3: (lid, None)}, book=[(lid, None, "+" + NEW_DIGITS)])
        self.assertEqual(status.new_sessions(db, NEW_JID), [3])

    def test_review_fix_an_empty_lid_row_tied_to_the_number_never_refuses_or_clashes(self):
        """An empty @lid chat of the same person (Open in WhatsApp, a dry run or a refused new
        chat can leave one): no message, so no name of its own to clash with."""
        lid = "77770003@lid"
        for kw in ({"lid_accounts": [(lid, "+" + NEW_DIGITS, None)]},
                   {"book": [(lid, None, "+" + NEW_DIGITS)]}):
            db = self.db([(1, 1, 0, T, "Hello"), (2, 3, 0, T, None, 10)], chats={3: (lid, None)}, **kw)
            r = status.new_recipient(db, NEW_JID)
            self.assertEqual((r["chat_pk"], r["name_unique"], r["new"]), (None, True, True), kw)

    def test_real_ops_reads_the_users_db(self):
        home = Path(self._tmp.name) / "real"
        ph.make_db(home, [(1, 1, 0, T, "Hello")])
        ops = sender.RealOps(home)
        self.assertEqual(ops.lookup_new(NEW_JID)["digits"], NEW_DIGITS)
        self.assertEqual(ops.new_sessions(NEW_JID), [])
        self.assertEqual(ops.new_sessions(ph.JID), [1])
        with self.assertRaises(status.ChatError) as e:
            ops.lookup_new(ph.JID)
        self.assertEqual(e.exception.code, "chat_not_new")


class NewChat:
    """The new-chat reads on a fake WhatsApp: lookup_new answers `fresh` (one item per read,
    the last repeating; a dict or an Exception to raise); the chat's sessions (`sessions`, the
    phone chat's and any @lid chat's tied to the number) exist only once the text was sent
    (session_after False: never)."""

    def setup_new(self, fresh=None, session_after=True, sessions=(ph.CHAT_PK,)):
        self.fresh, self.session_after, self.lookups = list(fresh or [new_rcpt()]), session_after, 0
        self.sessions = list(sessions)

    def lookup_new(self, jid):
        self.calls.append(("lookup_new", jid))
        self.lookups += 1
        r = self.fresh[min(self.lookups, len(self.fresh)) - 1]
        if isinstance(r, Exception):
            raise r
        return dict(r)

    def new_sessions(self, jid):
        self.calls.append(("new_sessions", jid))
        return list(self.sessions) if (self.sent_text is not None and self.session_after) else []


class NewWa(NewChat, Wa):
    """A chat with no messages: closed at start, opened by its URL, no bubbles on screen."""

    def __init__(self, fresh=None, session_after=True, sessions=(ph.CHAT_PK,), **kw):
        kw.setdefault("open", False)
        super().__init__(**kw)
        self.setup_new(fresh, session_after, sessions)

    def recent_tail(self, chat_pk, n):
        raise AssertionError("a new chat never reads a DB tail")


class NewBubbleWa(NewChat, BubbleWa):
    def __init__(self, fresh=None, **kw):
        super().__init__(**kw)
        self.setup_new(fresh)


def go(ops, rcpt=None, job=None, before_press=lambda: "ok"):
    return sender.run_send(job or new_job(), rcpt or new_rcpt(), ops, before_press=before_press)


def typed(ops):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] == "set_text" and c[2] != ""]


class NewChatFlowTest(unittest.TestCase):
    def test_an_empty_pane_passes_and_sends_once(self):
        ops = NewWa()
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True))
        self.assertEqual(steps(res), FLOW)
        self.assertEqual(len(keys(ops)), 1)
        self.assertEqual(ops.urls, ["whatsapp://send?phone=" + ph.DIGITS])
        self.assertEqual(ops.sent_text, ph.TEXT)
        for name in ("contents", "contents_filled", "contents_press"):
            self.assertEqual((step(res, name)["ok"], step(res, name)["code"]), (True, "no_bubbles"))
        # every look reads the DB again: still nothing there for the number
        self.assertEqual([c for c in ops.calls if isinstance(c, tuple) and c[0] == "lookup_new"],
                         [("lookup_new", ph.JID)] * 3)
        self.assertNotIn("recent_tail", names(ops))

    def test_confirm_finds_the_new_session(self):
        ops = NewWa()
        res = go(ops)
        self.assertEqual(res["wa_pk"], 77)
        after = names(ops)[names(ops).index("press_button"):]
        self.assertIn("new_sessions", after)
        self.assertIn(("find_sent", 10, ph.TEXT, ph.CHAT_PK), ops.calls)

    def test_confirm_finds_the_text_in_an_lid_chat_tied_to_the_number(self):
        """WhatsApp may file the new chat under the number's @lid: the confirm looks in every
        session new_sessions gives, still one confirm and one press."""
        ops = NewWa(sessions=(5, ph.CHAT_PK))  # 5: the phone chat, empty; CHAT_PK: the @lid one
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["wa_pk"]), ("sent", "ok", 77))
        self.assertEqual(len(keys(ops)), 1)
        self.assertIn(("find_sent", 10, ph.TEXT, 5), ops.calls)
        self.assertIn(("find_sent", 10, ph.TEXT, ph.CHAT_PK), ops.calls)

    def test_no_session_after_the_press_is_unknown_never_a_retry(self):
        ops = NewWa(session_after=False)
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("unknown", "not_in_db", True))
        self.assertEqual(len(keys(ops)), 1)
        self.assertEqual(step(res, "db_confirm")["ok"], False)
        self.assertEqual(ops.t >= sender.CONFIRM_SECONDS, True)  # the same waits as find_sent

    def test_any_bubble_refuses_contents_mismatch_nothing_typed(self):
        ops = NewBubbleWa(screen=M[-1:], db=[])
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "contents_mismatch", False))
        self.assertEqual(typed(ops), [])
        self.assertEqual(keys(ops), [])
        self.assertNotIn("press_scroll", names(ops))
        self.assertEqual(ops.urls, [])  # the chat was already open: no reopen either

    def test_a_name_clash_makes_it_contents_unavailable(self):
        for rcpt, fresh in ((new_rcpt(name_unique=False), None),
                            (new_rcpt(), [new_rcpt(name_unique=False)])):
            ops = NewWa(fresh=fresh)
            res = go(ops, rcpt=rcpt)
            self.assertEqual((res["code"], res["pressed"]), ("contents_unavailable", False))
            self.assertEqual(typed(ops), [])

    def test_a_truncated_snapshot_is_unavailable_never_a_pass(self):
        class Truncated(NewWa):
            def ax_snapshot(self):
                snap = super().ax_snapshot()
                return dict(snap, truncated=True) if self.open else snap
        ops = Truncated()
        res = go(ops)
        self.assertEqual((res["code"], res["pressed"]), ("contents_unavailable", False))
        self.assertEqual(typed(ops), [])

    def test_review_fix_no_chat_list_means_no_pane_never_an_empty_chat(self):
        """A narrow WhatsApp window hides the chat list: contents.observe finds no pane and so no
        bubble, though the chat is full of messages. That is no proof of an empty chat."""
        class NoList(NewChat, BubbleWa):
            def __init__(self, **kw):
                super().__init__(**kw)
                self.setup_new()

            def ax_snapshot(self):
                snap = super().ax_snapshot()
                return dict(snap, elements=[e for e in snap["elements"]
                                            if e.get("path")[:3] != [0, 0, 6]])
        ops = NoList(screen=M, db=[])
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "contents_unavailable", False))
        self.assertEqual(step(res, "contents")["code"], "unavailable")
        self.assertEqual(step(res, "contents")["reason"], "no_pane")
        self.assertEqual(typed(ops), [])
        self.assertEqual(keys(ops), [])

    def test_review_fix_a_blind_look_refuses_nothing_read_or_typed(self):
        ops = NewWa(open=True)
        run = sender.Run("41")
        stop = sender._look_new(run, ops, "contents", new_rcpt(), {"ok": True, "blind": True, "elements": []})
        self.assertEqual(stop, "ax_blind")
        self.assertEqual((run.result["steps"][-1]["ok"], run.result["steps"][-1]["code"]), (False, "ax_blind"))
        self.assertEqual(ops.calls, [])

        class Blind(NewWa):
            def ax_snapshot(self):
                self.calls.append("ax_snapshot")
                return {"ok": True, "blind": True, "elements": []}
        ops = Blind(open=True)
        run = sender.Run("42")
        self.assertEqual(sender._look_new(run, ops, "contents_press", new_rcpt()), "ax_blind")
        self.assertEqual(typed(ops), [])
        self.assertNotIn("lookup_new", names(ops))

    def test_a_message_before_typing_stops_chat_not_new_nothing_typed(self):
        ops = NewWa(fresh=[status.ChatError("chat_not_new")])
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "chat_not_new", False))
        self.assertEqual(typed(ops), [])

    def test_review_focus_5_a_message_lands_before_the_press(self):
        """The chat gets a message between the page's read and the press: the press look's DB
        read stops the run chat_not_new, the box is cleared and nothing is pressed."""
        ops = NewWa(fresh=[new_rcpt(), new_rcpt(), status.ChatError("chat_not_new")])
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "chat_not_new", False))
        self.assertEqual(keys(ops), [])
        self.assertNotIn("find_sent", names(ops))
        self.assertEqual(step(res, "contents_press")["code"], "chat_not_new")
        self.assertEqual((step(res, "clear")["ok"], ops.value, ops.model), (True, "", ""))
        self.assertNotIn("pre_press", steps(res))

    def test_an_unreadable_db_is_unavailable(self):
        ops = NewWa(fresh=[OSError("gone")])
        res = go(ops)
        self.assertEqual((res["code"], res["pressed"]), ("contents_unavailable", False))
        self.assertEqual(typed(ops), [])

    def test_a_dry_run_stops_before_the_press(self):
        ops = NewWa()
        res = go(ops, job=new_job(dry=True))
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False))
        self.assertEqual(keys(ops), [])


class NewAgentOps(NewChat, AgentOps):
    def __init__(self, fresh=None, **kw):
        super().__init__(**kw)
        self.setup_new(fresh)


class NewChatAgentTest(AgentCase):
    def test_a_new_chat_job_uses_new_recipient_and_sends(self):
        ops = NewAgentOps()
        res = self.handle(self.put(new_job()), ops)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"))
        self.assertEqual(ops.calls[0], ("lookup_new", ph.JID))
        self.assertNotIn("lookup_chat", names(ops))

    def test_a_job_without_new_chat_uses_lookup_chat_as_before(self):
        ops = NewAgentOps()
        res = self.handle(self.put(), ops)
        self.assertEqual(res["state"], "sent")
        self.assertEqual(ops.calls[0], ("lookup_chat", ph.JID))
        self.assertNotIn("lookup_new", names(ops))

    def test_not_new_at_the_lookup_is_refused_before_whatsapp_is_touched(self):
        ops = NewAgentOps(fresh=[status.ChatError("chat_not_new")])
        res = self.handle(self.put(new_job()), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "chat_not_new", False))
        self.assertEqual(ops.calls, [("lookup_new", ph.JID)])

    def test_a_new_chat_never_carries_a_reply(self):
        reply = {"from_me": False, "at": "2026-12-21T10:00:00+04:00", "text": "Hi"}
        ops = NewAgentOps()
        res = self.handle(self.put(new_job(reply=reply)), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "bad_new_chat", False))
        self.assertEqual(ops.calls, [])

    def test_review_focus_5_through_the_agent(self):
        ops = NewAgentOps(fresh=[new_rcpt(), new_rcpt(), new_rcpt(), status.ChatError("chat_not_new")])
        res = self.handle(self.put(new_job()), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "chat_not_new", False))
        self.assertEqual(keys(ops), [])
        self.assertFalse(self.marker().exists())
        self.assertEqual(self.sends(), [])


if __name__ == "__main__":
    unittest.main()
