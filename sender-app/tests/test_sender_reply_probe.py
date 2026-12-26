"""The reply probe (round 2f part 2, Task 2): a dry run that measures how WhatsApp exposes
Reply on this Mac, never typing and never pressing Send. Its pieces: status.reply_row (the
tagged message's row in WhatsApp's DB), contents.find_bubble (its bubble on screen), reply.
action_word (an AX action name reduced to a fixed word) and reply.probe (the measurement). Fake
AX and a fixture DB only."""
from __future__ import annotations

import json
import re
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import helpers
import sender_helpers as ph
from contents_helpers import READ_DAY, T0, bubbles, chat_tree, msgs
from sender import ax, contents, reply, sender, status
from sender_helpers import el
from test_sender_contents import M, BubbleWa
from test_sender_flow import LRM, names, step, steps

BAND_PATH = [0, 1, 60]
CLOSE_PATH = [0, 1, 60, 1]
CUSTOM_REPLY = "Name:Reply\nTarget:0x600000c1\nSelector:(null)"
# a custom action carrying the chat's name: never reaches a result
CUSTOM_NAMED = "Name:Reply to Nika\nTarget:0x600000c2\nSelector:(null)"


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()


def tag(message):
    me, ts, text = message
    return {"from_me": bool(me), "at": iso(ts), "text": text[:200]}


def probe_job(message, **over):
    return dict(ph.job(), dry=True, probe="reply", reply=tag(message), **over)


class DbCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"

    def tearDown(self):
        self._tmp.cleanup()


class ReplyRowTest(DbCase):
    def rows(self, extra=()):
        return [(1, 1, 0, T0, "Hello there, the lesson is at 10"),
                (2, 1, 1, T0, "Hello there, the lesson is at 10"),  # same text, other side
                (3, 1, 0, T0 + 5, "Hello there, the lesson is at 10"),  # five seconds later
                (4, 2, 0, T0, "Hello there, the lesson is at 10"),  # another chat
                (5, 1, 0, T0, "Hello there photo", 1)] + list(extra)  # a photo's caption

    def find(self, rows, r):
        self.n = getattr(self, "n", 0) + 1
        db = ph.make_db(self.home / str(self.n), rows)
        try:
            return status.reply_row(db, 1, r)
        except status.ChatError as e:
            return e.code

    def test_the_one_row_by_side_second_and_text_prefix(self):
        got = self.find(self.rows(), {"from_me": False, "at": iso(T0), "text": "Hello there"})
        self.assertEqual(got["pk"], 1)
        self.assertEqual((got["from_me"], got["text"]), (False, "Hello there, the lesson is at 10"))
        self.assertAlmostEqual(got["at"], T0, places=3)
        mine = self.find(self.rows(), {"from_me": True, "at": iso(T0), "text": "Hello"})
        self.assertEqual(mine["pk"], 2)

    def test_a_z_time_with_milliseconds_inside_the_second(self):
        at = datetime.fromtimestamp(T0 + 0.4, timezone.utc).isoformat().replace("+00:00", "Z")
        got = self.find(self.rows(), {"from_me": False, "at": at, "text": "Hello there"})
        self.assertEqual(got["pk"], 1)

    def test_none_is_reply_not_found(self):
        for r in ({"from_me": False, "at": iso(T0), "text": "Goodbye"},  # another text
                  {"from_me": False, "at": iso(T0 + 2), "text": "Hello"},  # another second
                  {"from_me": False, "at": iso(T0), "text": "Hello there photo"}):  # not text
            with self.subTest(r=r):
                self.assertEqual(self.find(self.rows(), r), "reply_not_found")

    def test_two_is_reply_ambiguous(self):
        rows = self.rows([(6, 1, 0, T0 + 0.5, "Hello there, see you")])
        self.assertEqual(self.find(rows, {"from_me": False, "at": iso(T0), "text": "Hello there"}),
                         "reply_ambiguous")

    def test_apple_seconds(self):
        self.assertEqual(status.apple_seconds("2001-01-01T00:00:10+00:00"), 10)
        self.assertEqual(status.apple_seconds("2001-01-01T04:00:10+04:00"), 10)


class FindBubbleTest(unittest.TestCase):
    def row(self, message, pk=1):
        me, ts, text = message
        return {"pk": pk, "from_me": bool(me), "text": text, "at": float(ts)}

    def find(self, screen, message):
        snap = chat_tree(screen)
        ok, _, box = ax.chat_view(snap, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok)
        return contents.find_bubble(snap, box, ph.HEADER, ph.DIGITS, self.row(message),
                                    today=READ_DAY)

    def test_the_path_of_the_one_matching_bubble(self):
        self.assertEqual(self.find(M, M[2]), ("ok", [0, 1, 26]))
        self.assertEqual(self.find(M, M[1]), ("ok", [0, 1, 23]))

    def test_the_other_side_does_not_count(self):
        me, ts, text = M[2]
        self.assertEqual(self.find(M, (not me, ts, text)), ("reply_not_on_screen", None))

    def test_two_same_text_same_minute_bubbles_are_ambiguous(self):
        screen = [(False, T0, "ok"), (True, T0 + 30, "see you"), (False, T0 + 10, "ok")]
        self.assertEqual(self.find(screen, screen[0]), ("reply_ambiguous", None))

    def test_a_row_older_than_the_screen_shows_is_not_on_screen(self):
        older = (False, T0 - 3600, "An older question")
        self.assertEqual(self.find(M, older), ("reply_not_on_screen", None))

    def test_observe_with_paths_adds_the_path_and_without_is_unchanged(self):
        snap = chat_tree(M)
        _, _, box = ax.chat_view(snap, ph.HEADER, ph.DIGITS)
        plain = contents.observe(snap, box, ph.HEADER, ph.DIGITS)
        withp = contents.observe(snap, box, ph.HEADER, ph.DIGITS, paths=True)
        self.assertEqual(plain[0], withp[0])
        self.assertEqual([b[:2] for b in withp[1]], plain[1])
        self.assertTrue(all(len(b) == 2 for b in plain[1]))
        self.assertEqual([b[2] for b in withp[1]], [[0, 1, 20 + 3 * i] for i in range(len(M))])


class ActionWordTest(unittest.TestCase):
    def test_words(self):
        self.assertEqual(reply.action_word("AXShowMenu"), "AXShowMenu")
        self.assertEqual(reply.action_word("AXPress"), "AXPress")
        self.assertEqual(reply.action_word("Name:Reply\nTarget:0x1\nSelector:x"), "custom:Reply")
        self.assertEqual(reply.action_word("Name:Reply privately\nTarget:0x1\nSelector:x"),
                         "custom:Reply privately")
        self.assertEqual(reply.action_word("Name:Show Menu\nTarget:0x1"), "custom:Show Menu")
        # only a fixed set of names (controller ruling): a plain ASCII name outside it is "?"
        self.assertEqual(reply.action_word("Name:Message Nika\nTarget:0x1"), "custom:?")
        self.assertEqual(reply.action_word("Name:Gamarjoba\nTarget:0x1"), "custom:?")
        self.assertEqual(reply.action_word("Name:Open link\nTarget:0x1"), "custom:?")
        self.assertEqual(reply.action_word("Name:Call 555\nTarget:0x1"), "custom:?")
        self.assertEqual(reply.action_word("Name:" + "a" * 31 + "\nTarget:0x1"), "custom:?")
        self.assertEqual(reply.action_word("Name:გამარჯობა\nTarget:0x1"), "custom:?")
        self.assertEqual(reply.action_word("Name:\nTarget:0x1"), "custom:?")
        self.assertEqual(reply.action_word("something else"), "other")
        self.assertEqual(reply.action_word(None), "other")


def band(text):
    """The quote bar WhatsApp shows above the box while a reply is started: the quoted text
    with its writer's name, and a close button (U+200E-marked, as WhatsApp's own strings)."""
    return [el("AXGroup", 340, 600, 740, 80, path=BAND_PATH),
            el("AXStaticText", 350, 610, 600, 30, desc=LRM + ph.HEADER + ", " + text,
               path=BAND_PATH + [0]),
            el("AXButton", 1040, 620, 30, 30, desc=LRM + "Cancel reply", path=CLOSE_PATH)]


class ProbeWa(BubbleWa):
    """BubbleWa with the reply surfaces a probe measures. custom: the bubbles carry a custom
    Reply action (and one carrying the chat's name). menu: the titles of the menu AXShowMenu
    opens on a bubble (None: no menu opens). last_menu: the menu bar's Chat menu holds Reply to
    Last Message. The quote bar (band) shows while `quote` holds a text. The DB is a fixture
    built from `db`, read by status.reply_row."""
    made = 0  # fixture DBs built, each in its own folder under the fake HOME

    def __init__(self, custom=False, menu=("Reply privately", LRM + "Reply", "Forward", "Copy",
                                           ph.HEADER), last_menu=True, closes=True,
                 custom_works=True, raise_after_quote=0, **kw):
        super().__init__(**kw)
        self.raise_after_quote = raise_after_quote  # snapshots that raise once a quote shows
        self.custom, self.menu, self.last_menu, self.closes = custom, menu, last_menu, closes
        self.custom_works = custom_works
        self.quote, self.menu_open, self.menu_of = None, False, None
        ProbeWa.made += 1
        self.db_path = ph.make_db(helpers.FAKE_HOME / "probe" / str(ProbeWa.made),
                                  [(i + 1, 1, me, ts, text) for i, (me, ts, text)
                                   in enumerate(self.db)])

    def _bubble(self, path):
        p = list(path)
        for i in range(len(self.screen)):
            if p == [0, 1, 20 + 3 * i]:
                return i
        return None

    def reply_row(self, chat_pk, r):
        self.calls.append(("reply_row", chat_pk))
        return status.reply_row(self.db_path, chat_pk, r)

    def ax_snapshot(self):
        if self.quote is not None and self.raise_after_quote > 0:
            self.raise_after_quote -= 1
            raise RuntimeError("the AX read failed")
        snap = super().ax_snapshot()
        if self.open and self.quote is not None:
            snap["elements"] = list(snap["elements"]) + band(self.quote)
        return snap

    def raw_actions(self, path):
        self.calls.append(("raw_actions", tuple(path)))
        out = ["AXShowMenu", "AXScrollToVisible"]
        if self.custom and self._bubble(path) is not None:
            out += [CUSTOM_NAMED, CUSTOM_REPLY]
        return out

    def perform(self, path, action, role, label=None):
        self.calls.append(("perform", tuple(path), action, role))
        if label is not None:  # ax.perform's label re-check (a reply send's AXShowMenu)
            now = next((e for e in bubbles(self.screen, self.fmt, gap=self.gap)
                        if e["path"] == list(path)), None)
            if now is None or ax._norm(now["desc"]) != label:
                return "gone" if now is None else "label_changed"
        i = self._bubble(path)
        if action == CUSTOM_REPLY and self.custom and i is not None:
            if self.custom_works:
                self.quote = self.screen[i][2]
            return "ok"
        if action == "AXShowMenu" and i is not None and self.menu is not None:
            self.menu_open, self.menu_of = True, i
            return "ok"
        if action == "AXPress" and list(path) == CLOSE_PATH and self.quote is not None:
            if self.closes:
                self.quote = None
            return "ok"
        return "failed"

    def menu_titles(self):
        self.calls.append(("menu_titles",))
        return list(self.menu) if self.menu_open else None

    def press_menu_item(self, title):
        self.calls.append(("press_menu_item", title))
        if not self.menu_open:
            return "no_menu"
        if title not in [t.replace(LRM, "") for t in self.menu]:
            return "no_item"
        self.menu_open = False
        if title == "Reply":
            self.quote = self.screen[self.menu_of][2]
        return "ok"

    def cancel_menu(self):
        self.calls.append(("cancel_menu",))
        was, self.menu_open = self.menu_open, False
        return "ok" if was else "no_menu"

    def menu_bar_items(self, menu):
        self.calls.append(("menu_bar_items", menu))
        if menu != "Chat":
            return None
        return [LRM + "Archive Chat"] + ([LRM + "Reply to Last Message"] if self.last_menu else [])

    def press_menu_bar(self, menu, item):
        self.calls.append(("press_menu_bar", menu, item))
        if not (self.last_menu and menu == "Chat" and item == "Reply to Last Message"):
            return "no_item"
        self.quote = self.db[-1][2]
        return "ok"


def probe(ops, message, rcpt=None):
    return sender.run_send(probe_job(message), rcpt or ph.rcpt(), ops)


def acted(ops):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in (
        "perform", "press_menu_item", "press_menu_bar", "cancel_menu", "press_button",
        "set_text", "wake")]


class ProbeTest(unittest.TestCase):
    def test_a_custom_reply_action_records_how_custom_then_closes_the_quote(self):
        ops = ProbeWa(custom=True)
        res = probe(ops, M[2])
        p = res["probe"]
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "probe_done", False))
        self.assertEqual((p["row"], p["bubble"], p["how"]), ("ok", "ok", "custom"))
        self.assertIn("custom:Reply", p["actions"])
        self.assertIn("AXShowMenu", p["actions"])
        self.assertIn("custom:?", p["actions"])  # the action carrying the chat's name
        self.assertEqual(len(p["actions_up"]), 2)
        self.assertEqual((p["quote"]["holds_text"], p["quote"]["buttons"], p["quote"]["box_dy"]),
                         (True, ["Cancel reply"], 0))
        self.assertTrue(p["quote"]["band"])
        self.assertIs(p["closed"], True)
        self.assertIsNone(ops.quote)  # no quote bar left behind
        self.assertIn(("perform", (0, 1, 26), CUSTOM_REPLY, "AXStaticText"), ops.calls)
        self.assertIn(("perform", tuple(CLOSE_PATH), "AXPress", "AXButton"), ops.calls)
        self.assertNotIn("press_menu_item", names(ops))
        self.assertNotIn(("perform", (0, 1, 26), "AXShowMenu", "AXStaticText"), ops.calls)

    def test_the_menu_path_presses_reply_never_reply_privately(self):
        ops = ProbeWa()
        res = probe(ops, M[2])
        p = res["probe"]
        self.assertEqual(p["how"], "menu")
        self.assertEqual([c for c in ops.calls if c[0] == "press_menu_item"],
                         [("press_menu_item", "Reply")])
        self.assertEqual(p["menu_items"], ["Reply privately", "Reply", "Forward", "Copy", "other"])
        self.assertEqual((p["quote"]["holds_text"], p["closed"]), (True, True))
        self.assertIsNone(ops.quote)
        self.assertFalse(ops.menu_open)

    def test_a_custom_action_that_shows_nothing_falls_to_the_menu(self):
        ops = ProbeWa(custom=True, custom_works=False)
        p = probe(ops, M[2])["probe"]
        self.assertEqual(p["how"], "menu")
        self.assertEqual([(t["how"], t["code"], t["shown"]) for t in p["tries"]],
                         [("custom", "ok", False), ("menu", "ok", True)])
        self.assertEqual([c for c in ops.calls if c[0] == "press_menu_item"],
                         [("press_menu_item", "Reply")])
        self.assertIs(p["left_open"], False)

    def test_a_menu_without_reply_is_cancelled_and_how_is_none(self):
        ops = ProbeWa(menu=("Forward", "Copy"))
        res = probe(ops, M[2])
        p = res["probe"]
        self.assertEqual((p["how"], p["quote"], p["closed"]), ("none", None, None))
        self.assertIn(("cancel_menu",), ops.calls)
        self.assertFalse(ops.menu_open)

    def test_the_newest_message_tries_reply_to_last_message(self):
        ops = ProbeWa(menu=None)
        res = probe(ops, M[-1])  # the newest, from the client
        p = res["probe"]
        self.assertIs(p["last_menu"], True)
        self.assertEqual((p["last_menu_newest"], p["last_menu_side"], p["last_menu_press"]),
                         (True, "in", "ok"))
        self.assertEqual((p["last_menu_quote"]["holds_text"], p["last_menu_quote"]["closed"]),
                         (True, True))
        self.assertIn(("press_menu_bar", "Chat", "Reply to Last Message"), ops.calls)
        self.assertIsNone(ops.quote)
        # the bubble's AXShowMenu failed: the probe still cancels any menu it may have opened
        self.assertIn(("cancel_menu",), ops.calls)

    def test_an_older_message_never_presses_the_menu_bar(self):
        ops = ProbeWa()
        p = probe(ops, M[2])["probe"]
        self.assertIs(p["last_menu"], True)
        self.assertIs(p["last_menu_newest"], False)
        self.assertNotIn("press_menu_bar", names(ops))

    def test_no_reply_to_last_message_item_is_false_and_never_pressed(self):
        ops = ProbeWa(last_menu=False)
        p = probe(ops, M[-1])["probe"]
        self.assertEqual((p["last_menu"], p["last_menu_newest"], p["last_menu_press"]),
                         (False, True, None))
        self.assertNotIn("press_menu_bar", names(ops))

    def test_a_close_that_does_not_close_is_recorded(self):
        ops = ProbeWa(custom=True, closes=False)
        res = probe(ops, M[2])
        p = res["probe"]
        self.assertIs(p["closed"], False)
        self.assertIs(p["left_open"], True)
        # the run's outcome says so: never a plain probe_done
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("dry", "probe_left_open", False))
        self.assertEqual((step(res, "probe")["ok"], step(res, "probe")["code"]),
                         (False, "probe_left_open"))

    def test_a_probe_that_closed_everything_ends_probe_done(self):
        for ops, message in ((ProbeWa(custom=True), M[2]), (ProbeWa(), M[2]),
                             (ProbeWa(menu=None), M[-1]), (ProbeWa(), (False, T0, "Never"))):
            with self.subTest(message=message):
                res = probe(ops, message)
                self.assertIs(res["probe"]["left_open"], False)
                self.assertEqual(res["code"], "probe_done")
                self.assertEqual((step(res, "probe")["ok"], step(res, "probe")["code"]),
                                 (True, "ok"))

    def test_an_exception_after_the_quote_opened_still_closes_it(self):
        ops = ProbeWa(custom=True, raise_after_quote=1)  # the look after the action raises
        res = probe(ops, M[2])
        p = res["probe"]
        self.assertEqual(p["error"], "RuntimeError")
        self.assertIn(("perform", tuple(CLOSE_PATH), "AXPress", "AXButton"), ops.calls)
        self.assertEqual(p["rescue_close"], "ok")
        self.assertIsNone(ops.quote)  # the quote bar was closed after all
        self.assertEqual(res["code"], "probe_left_open")  # an error is never a clean probe

    def test_an_unclosed_last_message_quote_stops_before_the_bubble(self):
        ops = ProbeWa(custom=True, closes=False)
        res = probe(ops, M[-1])
        p = res["probe"]
        self.assertIs(p["last_menu_quote"]["closed"], False)
        self.assertEqual((p["how"], p["tries"], p["actions"]), ("none", [], []))
        self.assertFalse([c for c in ops.calls if c[0] in ("raw_actions", "perform")
                          and c[1] != tuple(CLOSE_PATH)])
        self.assertIs(p["left_open"], True)
        self.assertEqual(res["code"], "probe_left_open")

    def test_a_tag_not_in_the_db_acts_on_nothing(self):
        ops = ProbeWa(custom=True)
        res = probe(ops, (False, T0 - 7200, "Never written"))
        p = res["probe"]
        self.assertEqual((res["state"], res["code"]), ("dry", "probe_done"))
        self.assertEqual((p["row"], p["bubble"], p["how"]), ("reply_not_found", None, "none"))
        self.assertEqual(acted(ops), [])

    def test_a_tag_older_than_the_screen_acts_on_nothing(self):
        db = msgs((False, "An older question"), start=T0 - 7200) + M
        ops = ProbeWa(custom=True, db=db)
        p = probe(ops, db[0])["probe"]
        self.assertEqual((p["row"], p["bubble"], p["how"]), ("ok", "reply_not_on_screen", "none"))
        self.assertEqual(acted(ops), [])

    def test_a_probe_never_types_and_never_presses_send(self):
        for ops in (ProbeWa(custom=True), ProbeWa(), ProbeWa(menu=None)):
            for message in (M[2], M[-1]):
                with self.subTest(ops=ops, message=message):
                    ops.calls = []
                    res = probe(ops, message)
                    self.assertNotIn("set_text", names(ops))
                    self.assertNotIn("wake", names(ops))
                    self.assertNotIn("press_button", names(ops))
                    self.assertFalse(res["pressed"])
                    self.assertEqual(steps(res)[-2:], ["probe", "clear"])
                    self.assertEqual((step(res, "clear")["ok"], step(res, "clear")["code"]),
                                     (True, "ok"))

    def test_the_result_holds_no_message_text_name_or_number(self):
        secrets = {ph.HEADER, ph.DIGITS, ph.JID, ph.TEXT}
        for _, _, text in M:
            secrets.add(text)
            secrets.update(w for w in re.findall(r"[^\W\d_]{4,}", text))
        secrets.update(re.findall(r"[^\W\d_]{4,}", ph.HEADER))
        secrets.add("Nika")
        for ops in (ProbeWa(custom=True), ProbeWa(), ProbeWa(menu=None)):
            for message in (M[2], M[-1]):
                with self.subTest(message=message):
                    res = probe(ops, message)
                    blob = json.dumps(res, ensure_ascii=False)
                    found = [s for s in secrets if s in blob]
                    self.assertEqual(found, [])

    def test_only_a_dry_probe_job_runs_the_probe(self):
        res = sender.run_send(dict(ph.job(), dry=True), ph.rcpt(), ProbeWa(custom=True))
        self.assertEqual(res["code"], "dry_stop")
        self.assertNotIn("probe", res)
        # a probe key on a job that is not dry (job.parse refuses it) never probes
        ops = ProbeWa(custom=True)
        res = sender.run_send(dict(ph.job(), dry=False, probe="reply", reply=tag(M[2])),
                              ph.rcpt(), ops)
        self.assertNotIn("probe", res)
        self.assertNotIn("raw_actions", names(ops))


if __name__ == "__main__":
    unittest.main()
