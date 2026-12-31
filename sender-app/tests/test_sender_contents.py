"""Contents check in the send flow (sender.sender._contents): before anything is typed, after
the fill and right before the press, the open chat must say what WhatsApp's DB says its last
messages are. A mismatch refuses before any typing (`contents_mismatch`); a check that cannot
be made falls back to the name checks only for a name proven unique, else
`contents_unavailable`. A fake WhatsApp with bubbles on screen and a DB tail."""
from __future__ import annotations

import json
import unittest
from pathlib import Path

import sender_helpers as ph
from contents_helpers import T0, bubbles, hhmm, msgs, tail_rows
from sender import contents, sender
from test_sender_exact import ALTERED
from test_sender_flow import (LRM, Wa, assert_no_press, blind_tree, keys, names, run, step,
                              steps, wa_tree, wrong_header)
from test_sender_same_name import OTHER_JID, Agent

M = msgs((False, "Hello, is the lesson still on?"), (True, "Yes, 10:00 at the lift"),
         (False, "Great"), (True, "See you there"), (False, "Thanks!"))
OTHER = msgs((False, "Order is ready?"), (True, "Yes, pickup at 5"), (False, "ok"),
             (True, "Bring the card"), (False, "Will do"))


class BubbleWa(Wa):
    """Wa with the conversation's bubbles on screen and a DB tail. `screen` and `db` are lists
    of (from_me, unix_time, text); `kinds` overrides a DB row's kind by index from the newest
    (0 = newest). hooks: {"wake": fn(ops)} runs when WhatsApp is woken, {"snap": {n: fn(ops)}}
    before the n-th snapshot (1-based)."""

    def __init__(self, screen=M, db=M, fmt="24", hooks=None, **kw):
        super().__init__(**kw)
        self.screen, self.db, self.fmt, self.hooks = list(screen), list(db), fmt, hooks or {}
        self.kinds, self.snaps, self.tails = {}, 0, 0
        self.gap = 30  # px between stacked bubbles (contents_helpers.bubbles)
        self.db_lag = 0  # recent_tail calls that still answer the old tail
        self.lagged = None

    def ax_snapshot(self):
        self.snaps += 1
        fn = self.hooks.get("snap", {}).get(self.snaps)
        if fn:
            fn(self)
        snap = super().ax_snapshot()
        if self.open:
            snap["elements"] = list(snap["elements"]) + bubbles(self.screen, self.fmt, gap=self.gap)
        return snap

    def wake(self, path, text):
        out = super().wake(path, text)
        if self.hooks.get("wake"):
            self.hooks["wake"](self)
        return out

    def recent_tail(self, chat_pk, n):
        self.calls.append(("recent_tail", chat_pk, n))
        self.tails += 1
        if isinstance(self.tail, Exception):
            raise self.tail
        if self.db_lag > 0:
            self.db_lag -= 1
            return tail_rows(self.lagged)[:n]
        rows = tail_rows(self.db)
        for i, kind in self.kinds.items():
            rows[i] = (rows[i][0], rows[i][1], kind, rows[i][3])
        return rows[:n]


def go(ops, rcpt=None, **kw):
    return run(ops, rcpt=rcpt, **kw)


def typed(ops):
    return [c for c in ops.calls if isinstance(c, tuple) and c[0] in ("set_text", "wake")
            and (c[0] == "wake" or c[2] != "")]


class RightChatTest(unittest.TestCase):
    def test_the_right_chat_passes_all_three_looks_and_sends(self):
        ops = BubbleWa()
        res = go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True), res)
        for name in ("contents", "contents_filled", "contents_press"):
            s = step(res, name)
            self.assertEqual((s["ok"], s["code"], s["reason"], s["matched"], s["need"],
                              s["names_only"]), (True, "match", "ok", 4, 4, False), name)
        self.assertEqual(steps(res)[4:6], ["contents", "fill"])

    def test_the_expected_tail_is_asked_for_the_recipients_chat_and_n_messages(self):
        ops = BubbleWa()
        go(ops, rcpt=ph.rcpt(chat_pk=1))
        # turn 3: the last 8 rows, so not_at_newest can find an older run (REQ 2)
        self.assertIn(("recent_tail", 1, contents.TAIL_N), ops.calls)

    def test_twelve_hour_screen(self):
        res = go(BubbleWa(fmt="12"))
        self.assertEqual(res["code"], "ok")

    def test_georgian_and_emoji_conversation(self):
        ms = msgs((False, "გამარჯობა, გაკვეთილი ხვალ ჯერ კიდევ ძალაშია?"), (True, "დიახ 👍🏽"),
                  (False, "მადლობა 🙏"), (True, "ნახვამდის ✌️"))
        res = go(BubbleWa(screen=ms, db=ms))
        self.assertEqual((res["code"], step(res, "contents")["code"]), ("ok", "match"))

    def test_db_and_screen_that_differ_only_by_unicode_normalisation_send(self):
        from test_contents_ax import NORM_DB, NORM_SCREEN
        res = go(BubbleWa(screen=NORM_SCREEN, db=NORM_DB))
        self.assertEqual((res["code"], step(res, "contents")["code"]), ("ok", "match"))

    def test_messages_that_end_in_a_time_are_matched_as_messages(self):
        from test_contents_ax import TIMES
        res = go(BubbleWa(screen=TIMES, db=TIMES), rcpt=ph.rcpt(name_unique=False))
        self.assertEqual((res["code"], step(res, "contents")["code"]), ("ok", "match"))

    def test_an_edited_message_shows_its_new_text(self):
        # the DB holds the edited text; the screen shows it with an "Edited" mark
        class Edited(BubbleWa):
            def ax_snapshot(self):
                snap = super().ax_snapshot()
                snap["elements"] += bubbles(self.screen[3:4], self.fmt, edited=(0,))[2:]
                return snap
        res = go(Edited())
        self.assertEqual((res["code"], step(res, "contents")["code"]), ("ok", "match"))


class MismatchTest(unittest.TestCase):
    def test_another_chat_with_the_same_name_is_refused_before_anything_is_typed(self):
        ops = BubbleWa(screen=OTHER)  # same header on screen, different conversation
        res = go(ops)
        assert_no_press(self, ops, res, "contents_mismatch")
        self.assertEqual(typed(ops), [])
        self.assertEqual(steps(res), ["app_running", "db_baseline", "stray", "open_chat",
                                      "contents"])
        s = step(res, "contents")
        self.assertEqual((s["ok"], s["code"], s["reason"]), (False, "mismatch", "differs"))
        self.assertEqual(ops.value, "")

    def test_the_same_words_on_the_other_side(self):
        ops = BubbleWa(screen=[(not me, ts, t) for me, ts, t in M])
        assert_no_press(self, ops, go(ops), "contents_mismatch")
        self.assertEqual(typed(ops), [])

    def test_the_same_words_a_minute_later(self):
        ops = BubbleWa(screen=[(me, ts + 60, t) for me, ts, t in M])
        assert_no_press(self, ops, go(ops), "contents_mismatch")

    def test_a_mismatch_is_looked_at_again_before_it_refuses(self):
        ops = BubbleWa(screen=OTHER)
        res = go(ops)
        self.assertEqual(step(res, "contents")["tries"], ["differs"] * sender.CONTENTS_TRIES)
        self.assertEqual(ops.sleeps.count(2), sender.CONTENTS_TRIES - 1)

    def test_a_refusal_does_not_depend_on_the_name_being_unique(self):
        ops = BubbleWa(screen=OTHER)
        assert_no_press(self, ops, go(ops, rcpt=ph.rcpt(name_unique=True)), "contents_mismatch")
        ops = BubbleWa(screen=OTHER)
        assert_no_press(self, ops, go(ops, rcpt=ph.rcpt(name_unique=False)), "contents_mismatch")

    def test_the_result_carries_no_message_text_name_or_number(self):
        res = go(BubbleWa(screen=OTHER))
        blob = json.dumps(res, ensure_ascii=False)
        for secret in ("Order is ready", "Hello, is the lesson", "Thanks!", ph.DIGITS, "Bring the card"):
            self.assertNotIn(secret, blob)
        self.assertNotIn(ph.HEADER, blob)


class UnavailableTest(unittest.TestCase):
    def test_a_media_tail_falls_back_to_the_name_checks_when_the_name_is_unique(self):
        ops = BubbleWa()
        ops.kinds = {0: "image"}
        res = go(ops)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"))
        s = step(res, "contents")
        self.assertEqual((s["ok"], s["code"], s["reason"], s["names_only"]),
                         (True, "unavailable", "non_text_tail", True))
        self.assertEqual(ops.tails, 3)  # not read again: the DB side does not change by looking

    def test_a_media_tail_with_a_name_not_proven_unique_is_refused_before_typing(self):
        ops = BubbleWa()
        ops.kinds = {0: "image"}
        res = go(ops, rcpt=ph.rcpt(name_unique=False))
        assert_no_press(self, ops, res, "contents_unavailable")
        self.assertEqual(typed(ops), [])

    def test_a_job_without_the_unique_flag_is_treated_as_not_unique(self):
        ops = BubbleWa()
        ops.kinds = {0: "image"}
        r = ph.rcpt()
        del r["name_unique"]
        assert_no_press(self, ops, go(ops, rcpt=r), "contents_unavailable")

    def test_a_new_chat_with_fewer_messages_than_n(self):
        ops = BubbleWa(screen=M[:2], db=M[:2])
        res = go(ops, rcpt=ph.rcpt(name_unique=False))
        assert_no_press(self, ops, res, "contents_unavailable")
        self.assertEqual(step(res, "contents")["reason"], "few_expected")
        ops = BubbleWa(screen=M[:2], db=M[:2])
        self.assertEqual(go(ops)["code"], "ok")

    def test_deleted_message_in_the_window(self):
        ops = BubbleWa()
        ops.kinds = {2: "deleted"}
        res = go(ops, rcpt=ph.rcpt(name_unique=False))
        assert_no_press(self, ops, res, "contents_unavailable")
        self.assertEqual(step(res, "contents")["reason"], "non_text_tail")

    def test_ax_cannot_read_any_bubble(self):
        ops = BubbleWa(screen=[])
        res = go(ops, rcpt=ph.rcpt(name_unique=False))
        assert_no_press(self, ops, res, "contents_unavailable")
        self.assertEqual(step(res, "contents")["reason"], "no_bubbles")
        self.assertEqual(go(BubbleWa(screen=[]))["code"], "ok")

    def test_an_ax_reading_problem_is_looked_at_again(self):
        # only the newest three bubbles readable: fewer than N (turn 3: the OLDEST three
        # with the newest missing is a chat left scrolled up, not_at_newest)
        ops = BubbleWa(screen=M[-3:])
        res = go(ops, rcpt=ph.rcpt(name_unique=False))
        self.assertEqual(step(res, "contents")["tries"], ["few_observed"] * sender.CONTENTS_TRIES)

    def test_an_unreadable_time_label_in_the_right_chat_is_unavailable(self):
        # Reviewer I2 in the flow. Turn 3: the time inside the newest bubble's description
        # reads "14h05", a shape no time token has.
        class EditedLabel(BubbleWa):
            def ax_snapshot(self):
                snap = super().ax_snapshot()
                for e in snap["elements"]:
                    if ", " + self.screen[-1][2] + ", " in (e.get("desc") or ""):
                        e["desc"] = e["desc"].replace(hhmm(self.screen[-1][1]), "14h05")
                return snap
        res = go(EditedLabel(), rcpt=ph.rcpt(name_unique=True))
        s = step(res, "contents")
        self.assertEqual((s["code"], s["reason"], s["names_only"]),
                         ("unavailable", "label_unreadable", True))
        self.assertEqual(res["code"], "ok")
        ops = EditedLabel()
        assert_no_press(self, ops, go(ops, rcpt=ph.rcpt(name_unique=False)),
                        "contents_unavailable")

    def test_a_photo_older_than_the_window_does_not_stop_the_check(self):
        from test_contents_ax import photo

        class Photo(BubbleWa):
            def ax_snapshot(self):
                snap = super().ax_snapshot()
                snap["elements"] += photo(60, 96)
                return snap
        res = go(Photo(), rcpt=ph.rcpt(name_unique=False))
        self.assertEqual((res["code"], step(res, "contents")["code"]), ("ok", "match"))

    def test_an_unreadable_db_is_always_a_refusal_even_for_a_unique_name(self):
        ops = BubbleWa()
        ops.tail = OSError("locked")
        res = go(ops)
        assert_no_press(self, ops, res, "contents_unavailable")
        self.assertEqual(step(res, "contents")["code"], "db_unreadable")
        self.assertEqual(typed(ops), [])
        self.assertNotIn("locked", json.dumps(res))


class ChangeBetweenLooksTest(unittest.TestCase):
    def swap(self, ops):
        ops.screen = list(OTHER)

    def test_the_chat_changes_after_the_fill_the_press_is_refused_and_the_box_cleared(self):
        ops = BubbleWa(hooks={"wake": self.swap})
        res = go(ops)
        assert_no_press(self, ops, res, "contents_mismatch")
        self.assertEqual(steps(res)[-2:], ["contents_filled", "clear"])
        self.assertEqual((ops.value, ops.model), ("", ""))

    def test_the_chat_changes_between_the_last_header_check_and_the_press(self):
        # snapshots: 1 open, 2 the raise's look, 3 fill read, 4 after wake, 5 header check, then
        # contents_press reads
        ops = BubbleWa(hooks={"snap": {6: self.swap}})  # 6, was 5: the raise's look (D-2026-11-10-07)
        res = go(ops)
        assert_no_press(self, ops, res, "contents_mismatch")
        self.assertEqual(steps(res)[-2:], ["contents_press", "clear"])
        self.assertEqual(ops.value, "")

    def test_the_gate_is_not_reached_when_the_last_look_refuses(self):
        gate = []
        ops = BubbleWa(hooks={"snap": {6: self.swap}})  # 6, was 5: the raise's look (D-2026-11-10-07)
        go(ops, before_press=lambda: gate.append(1) or "ok")
        self.assertEqual(gate, [])

    def test_a_message_arriving_in_the_chat_between_the_looks_is_still_that_chat(self):
        new = (False, T0 + 150 * 5, "One more thing")

        def arrive(ops):
            ops.screen.append(new)
            ops.db.append(new)
        ops = BubbleWa(hooks={"wake": arrive})
        res = go(ops)
        self.assertEqual(res["code"], "ok", res)
        self.assertEqual(step(res, "contents_filled")["code"], "match")

    def test_a_message_the_screen_shows_before_the_db_does_is_waited_for_then_accepted(self):
        new = (False, T0 + 150 * 5, "One more thing")

        def arrive(ops):
            ops.lagged = list(ops.db)
            ops.screen.append(new)
            ops.db.append(new)
            ops.db_lag = 1  # the next DB read still answers the old tail
        ops = BubbleWa(hooks={"wake": arrive})
        res = go(ops)
        self.assertEqual(res["code"], "ok", res)
        s = step(res, "contents_filled")
        self.assertEqual((s["code"], len(s["tries"])), ("match", 2))

    def test_a_message_the_db_never_shows_is_a_refusal(self):
        new = (False, T0 + 150 * 5, "One more thing")

        def arrive(ops):
            ops.lagged = list(ops.db)
            ops.screen.append(new)
            ops.db_lag = 99
        ops = BubbleWa(hooks={"wake": arrive})
        res = go(ops)
        assert_no_press(self, ops, res, "contents_mismatch")

    def test_a_wrong_first_read_is_read_again_from_a_fresh_snapshot(self):
        # snapshot 2 (the raise's look, which the contents check reads first) caught the screen
        # mid-switch; the next one is right. 2 and 3, were 1 and 2 (D-2026-11-10-07)
        ops = BubbleWa(hooks={"snap": {2: lambda o: setattr(o, "screen", list(OTHER)),
                                       3: lambda o: setattr(o, "screen", list(M))}})
        res = go(ops)
        self.assertEqual(res["code"], "ok", res)
        self.assertEqual(step(res, "contents")["tries"], ["differs", "match"])

    def test_the_chat_is_no_longer_open_at_the_last_look(self):
        def close(ops):
            ops.open = False
        ops = BubbleWa(hooks={"snap": {6: close}})  # 6, was 5: the raise's look (D-2026-11-10-07)
        res = go(ops)
        assert_no_press(self, ops, res, "contents_mismatch")
        self.assertEqual(step(res, "contents_press")["reason"], "chat_changed")


class StickyMismatchTest(unittest.TestCase):
    """Reviewer I1: across the retries of one look, only a later full match clears an earlier
    mismatch. A later look that cannot be made never turns proof of the wrong chat into a
    names-only pass, whatever the name check says."""

    @staticmethod
    def blank(ops):
        ops.screen = []

    def test_wrong_chat_then_no_bubbles_twice_is_refused(self):
        # The Reviewer's exact sequence, on a name proven unique (the fallback must not apply).
        # 2 and 3, were 1 and 2: the raise's look (D-2026-11-10-07)
        ops = BubbleWa(hooks={"snap": {2: lambda o: setattr(o, "screen", list(OTHER)),
                                       3: self.blank}})
        res = go(ops, rcpt=ph.rcpt(name_unique=True))
        assert_no_press(self, ops, res, "contents_mismatch")
        self.assertEqual(typed(ops), [])
        s = step(res, "contents")
        self.assertEqual((s["ok"], s["code"], s["reason"], s["names_only"], s["tries"]),
                         (False, "mismatch", "differs", False,
                          ["differs", "no_bubbles", "no_bubbles"]))

    def test_chat_changed_then_unreadable_is_still_refused(self):
        # snapshots: 1 open, 2 the raise's look, 3 fill read, 4 after wake, 5 header check, 6 to 8
        # contents_press; 6 and 7, were 5 and 6 (D-2026-11-10-07)
        def close(ops):
            ops.open = False

        def back_blank(ops):
            ops.open, ops.screen = True, []
        ops = BubbleWa(hooks={"snap": {6: close, 7: back_blank}})
        res = go(ops)
        assert_no_press(self, ops, res, "contents_mismatch")
        s = step(res, "contents_press")
        self.assertEqual((s["code"], s["reason"], s["names_only"], s["tries"]),
                         ("mismatch", "chat_changed", False,
                          ["chat_changed", "no_bubbles", "no_bubbles"]))
        self.assertEqual(ops.value, "")

    def test_wrong_chat_then_a_media_tail_is_still_refused(self):
        def media(ops):
            ops.kinds = {0: "image"}
        ops = BubbleWa(screen=OTHER, hooks={"snap": {3: media}})  # 3, was 2 (D-2026-11-10-07)
        res = go(ops)
        assert_no_press(self, ops, res, "contents_mismatch")
        self.assertEqual(step(res, "contents")["tries"], ["differs", "non_text_tail"])

    def test_wrong_chat_then_an_unreadable_db_is_still_a_mismatch(self):
        def locked(ops):
            ops.tail = OSError("locked")
        ops = BubbleWa(screen=OTHER, hooks={"snap": {3: locked}})  # 3, was 2 (D-2026-11-10-07)
        res = go(ops)
        assert_no_press(self, ops, res, "contents_mismatch")
        s = step(res, "contents")
        self.assertEqual((s["code"], s["tries"]), ("mismatch", ["differs", "db_unreadable"]))

    def test_a_later_full_match_clears_an_earlier_mismatch(self):
        # 2 to 4, were 1 to 3: the raise's look (D-2026-11-10-07)
        ops = BubbleWa(hooks={"snap": {2: lambda o: setattr(o, "screen", list(OTHER)),
                                       3: self.blank,
                                       4: lambda o: setattr(o, "screen", list(M))}})
        res = go(ops)
        self.assertEqual(res["code"], "ok", res)
        self.assertEqual(step(res, "contents")["tries"], ["differs", "no_bubbles", "match"])


class LookFailureTest(unittest.TestCase):
    """Reviewer M5: a DB row without a time is not readable (non_text_tail), and any exception
    inside a look after the fill clears the typed text before the run ends: internal_error."""

    @staticmethod
    def newest_time(value):
        def hook(ops):
            me, _, text = ops.db[-1]
            ops.db[-1] = (me, value, text)
        return hook

    def test_a_row_without_a_time_after_the_fill_is_unreadable_not_a_crash(self):
        ops = BubbleWa(hooks={"wake": self.newest_time(None)})
        res = go(ops)
        s = step(res, "contents_filled")
        self.assertEqual((s["code"], s["reason"], s["names_only"]),
                         ("unavailable", "non_text_tail", True))
        self.assertEqual(res["code"], "ok", res)  # the name is unique: the name checks decide

    def test_an_exception_in_the_look_after_the_fill_clears_the_box(self):
        ops = BubbleWa(hooks={"wake": self.newest_time("not a time")})
        res = go(ops)
        assert_no_press(self, ops, res, "internal_error")
        self.assertEqual(steps(res)[-2:], ["contents_filled", "clear"])
        s = step(res, "contents_filled")
        self.assertEqual((s["ok"], s["code"], s["error"]), (False, "exception", "TypeError"))
        self.assertEqual(step(res, "clear")["code"], "ok")
        self.assertEqual((ops.value, ops.model), ("", ""))

    def test_an_exception_in_the_look_before_the_press_clears_the_box(self):
        # 6, was 5: the raise's look (D-2026-11-10-07)
        ops = BubbleWa(hooks={"snap": {6: self.newest_time("not a time")}})
        res = go(ops)
        assert_no_press(self, ops, res, "internal_error")
        self.assertEqual(steps(res)[-2:], ["contents_press", "clear"])
        self.assertEqual(step(res, "clear")["code"], "ok")
        self.assertEqual((ops.value, ops.model), ("", ""))

    def test_an_exception_before_the_fill_types_nothing(self):
        ops = BubbleWa()
        ops.db[-1] = (ops.db[-1][0], "not a time", ops.db[-1][2])
        res = go(ops)
        assert_no_press(self, ops, res, "internal_error")
        self.assertEqual(typed(ops), [])
        self.assertNotIn("not a time", json.dumps(res))


class SameNameQ1Test(Agent):
    """Q1, D-2026-10-24-01 ("contents identify a chat even when names clash"): two chats carry
    the recipient's name. The lookup no longer refuses; the contents check is mandatory. The
    REAL lookup and the REAL DB tail over a fixture DB, a fake screen."""

    def setUp(self):
        super().setUp()
        rows = [(10 + i, 1, me, ts, t) for i, (me, ts, t) in enumerate(M)]
        rows += [(30 + i, 2, me, ts, t) for i, (me, ts, t) in enumerate(OTHER)]
        ph.make_db(self.home, rows, chats={1: (ph.JID, ph.HEADER), 2: (OTHER_JID, ph.HEADER)})

    def ops(self, screen, **kw):
        home = self.home

        class Real(BubbleWa):
            def lookup_chat(self, jid):
                self.calls.append(("lookup_chat", jid))
                return sender.RealOps(home).lookup_chat(jid)

            def recent_tail(self, chat_pk, n):
                self.calls.append(("recent_tail", chat_pk, n))
                return sender.RealOps(home).recent_tail(chat_pk, n)
        return Real(screen=screen, **kw)

    def test_the_lookup_marks_the_name_not_unique_instead_of_refusing(self):
        r = sender.RealOps(self.home).lookup_chat(ph.JID)
        self.assertEqual((r["chat_pk"], r["name_unique"]), (1, False))

    def test_the_right_chat_open_with_matching_contents_is_sent_to(self):
        ops = self.ops(M)
        res = self.handle(ops, ph.JID)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True), res)
        for name in ("contents", "contents_filled", "contents_press"):
            s = step(res, name)
            self.assertEqual((s["code"], s["names_only"]), ("match", False), name)

    def test_the_other_same_name_chat_open_is_refused_before_typing(self):
        for jid, screen in ((ph.JID, OTHER), (OTHER_JID, M)):
            with self.subTest(jid=jid):
                self.setUp()
                ops = self.ops(screen)
                res = self.handle(ops, jid)
                assert_no_press(self, ops, res, "contents_mismatch")
                self.assertEqual(typed(ops), [])

    def test_a_check_that_cannot_be_made_refuses_with_no_name_fallback(self):
        ops = self.ops([])  # AX reads no bubble
        res = self.handle(ops, ph.JID)
        assert_no_press(self, ops, res, "contents_unavailable")
        s = step(res, "contents")
        self.assertEqual((s["reason"], s["names_only"]), ("no_bubbles", False))
        self.assertEqual(typed(ops), [])

    def test_a_unique_name_still_falls_back_to_the_name_checks(self):
        from sender import common
        common.wa_db_path(self.home).unlink()
        ph.make_db(self.home, [], chats={1: (ph.JID, ph.HEADER), 2: (OTHER_JID, "Taylor")})
        res = self.handle(self.ops([]), ph.JID)
        self.assertEqual((res["code"], step(res, "contents")["names_only"]), ("ok", True))

class DryRunTest(unittest.TestCase):
    def test_a_dry_run_records_expected_against_observed_as_codes_and_counts(self):
        res = go(BubbleWa(), job=dict(ph.job(), dry=True))
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"))
        s = step(res, "contents_press")
        self.assertEqual((s["code"], s["expected"], s["observed"], s["matched"], s["need"]),
                         ("match", 4, 5, 4, 4))
        for v in s.values():
            self.assertIsInstance(v, (str, int, bool, list))
        self.assertNotIn("Thanks", json.dumps(res))

    def test_a_dry_run_on_the_wrong_chat_records_how_many_agree(self):
        res = go(BubbleWa(screen=OTHER), job=dict(ph.job(), dry=True))
        self.assertEqual(res["code"], "contents_mismatch")
        s = step(res, "contents")
        self.assertEqual((s["expected"], s["observed"], s["matched"]), (4, 5, 0))

    def test_a_dry_run_that_cannot_read_bubbles_says_so(self):
        res = go(BubbleWa(screen=[]), job=dict(ph.job(), dry=True))
        s = step(res, "contents")
        self.assertEqual((s["code"], s["reason"], s["observed"]), ("unavailable", "no_bubbles", 0))


class StackedBubblesFlowTest(unittest.TestCase):
    """Reviewer I-1 in the send flow, for a name that is not unique (the contents check
    decides alone, D-2026-10-24-01)."""

    def test_stacked_bubbles_in_the_right_chat_are_sent_to(self):
        from test_contents_ax import STACK_DIFF, STACK_SAME
        for name, chat in (("same minute", STACK_SAME), ("other minute", STACK_DIFF)):
            for gap in (2, 0):
                ops = BubbleWa(screen=chat, db=chat)
                ops.gap = gap
                with self.subTest(seq=name, gap=gap):
                    res = go(ops, rcpt=ph.rcpt(name_unique=False))
                    self.assertEqual((res["state"], res["code"], res["pressed"]),
                                     ("sent", "ok", True), res)
                    s = step(res, "contents")
                    self.assertEqual((s["code"], s["reason"], s["matched"]), ("match", "ok", 4))


class TruncatedSnapshotFlowTest(unittest.TestCase):
    """Reviewer M-1 in the send flow."""

    def test_a_truncated_snapshot_in_the_right_chat_is_unavailable_not_a_mismatch(self):
        class Truncated(BubbleWa):
            def ax_snapshot(self):
                snap = super().ax_snapshot()
                snap["truncated"] = True
                return snap
        res = go(Truncated(), rcpt=ph.rcpt(name_unique=True))
        s = step(res, "contents")
        self.assertEqual((s["code"], s["reason"], s["names_only"]),
                         ("unavailable", "snapshot_truncated", True))
        self.assertEqual(res["code"], "ok")
        ops = Truncated()
        assert_no_press(self, ops, go(ops, rcpt=ph.rcpt(name_unique=False)),
                        "contents_unavailable")
        self.assertEqual(step(go(Truncated(), rcpt=ph.rcpt(name_unique=False)),
                              "contents")["reason"], "snapshot_truncated")


class ClearSiteWa(BubbleWa):
    """BubbleWa for the clear's call sites (review I-2). `leave_send`: the clear's own wake (text
    "") does not reach WhatsApp's draft, which holds the job's text, so the read-back finds Send
    live behind an empty box (clear_send_live); the label is the real one again. `fail_wake`: the
    wake that carries the job's text fails, the clear's does not. `after`: {("set_text"|"wake", n):
    fn(snapshot)} rewrites the n-th snapshot (1-based) taken after the first text-bearing set_text
    or wake."""

    def __init__(self, leave_send=False, fail_wake=False, after=None, **kw):
        super().__init__(**kw)
        self.leave_send, self.fail_wake, self.after = leave_send, fail_wake, after or {}
        self.since = {}

    def ax_snapshot(self):
        snap = super().ax_snapshot()
        for kind in list(self.since):
            self.since[kind] += 1
            fn = self.after.get((kind, self.since[kind]))
            if fn:
                snap = fn(snap)
        return snap

    def set_text(self, path, text, before, how):
        if text:
            self.since.setdefault("set_text", 0)
        return super().set_text(path, text, before, how)

    def wake(self, path, text):
        if text:
            self.since.setdefault("wake", 0)
        if text == "" and self.leave_send:
            self.calls.append(("wake", tuple(path), text))
            self.wakes.append(text)
            self.model, self.send_label = ph.TEXT, LRM + "Send"
            return "ok", "focused"
        code = self.wake_code
        if text and self.fail_wake:
            self.wake_code = "keys_failed"
        try:
            return super().wake(path, text)
        finally:
            self.wake_code = code


class ClearNeverChangesTheFinalStateTest(unittest.TestCase):
    """The clear's read-back is a look, not a decision: on every one of the eight call sites
    (_press_and_confirm's tidy at six stops, and the seven clears in _run_send's fill, wake,
    header and contents stops) a clear that ends clear_send_live leaves the run's final state
    and code, pressed and wa_pk, every other step and every call exactly as a clear that ends
    ok (design 2026-11-03 section 2, round 1, ruling clause 2)."""

    def swap(self, ops):
        ops.screen = list(OTHER)

    def scenarios(self):
        altered_job, altered_box = ALTERED["line break collapsed"]
        return [
            # name, ops kwargs, job, before_press, expected (state, code, pressed)
            ("tidy: send_button_not_found", {"send_label": "Nope"}, None, None,
             ("failed", "send_button_not_found", False)),
            # 6, was 5: the raise's look (D-2026-11-10-07)
            ("tidy: contents_mismatch at the press", {"hooks": {"snap": {6: self.swap}}}, None,
             None, ("failed", "contents_mismatch", False)),
            ("tidy: pre_press gate", {}, None, lambda: "version_changed",
             ("failed", "version_changed", False)),
            ("tidy: dry_stop", {}, dict(ph.job(), dry=True), None, ("dry", "dry_stop", False)),
            ("tidy: press_refused", {"press": "not_button"}, None, None,
             ("failed", "press_refused", False)),
            ("tidy: press_uncertain", {"press": "press_failed"}, None, None,
             ("unknown", "press_uncertain", True)),
            ("fill blind", {"after": {("set_text", 1): blind_tree}}, None, None,
             ("failed", "ax_blind", False)),
            ("fill_failed", {"mangle": lambda t: altered_box}, ph.job(text=altered_job), None,
             ("failed", "fill_failed", False)),
            ("wake blind", {"after": {("wake", 1): blind_tree}}, None, None,
             ("failed", "ax_blind", False)),
            ("wake_failed", {"fail_wake": True}, None, None, ("failed", "wake_failed", False)),
            ("header blind", {"after": {("wake", 2): blind_tree}}, None, None,
             ("failed", "ax_blind", False)),
            ("header_mismatch", {"after": {("wake", 2): wrong_header, ("wake", 3): wrong_header,
                                           ("wake", 4): wrong_header}}, None, None,
             ("failed", "header_mismatch", False)),
            ("contents_filled stop", {"hooks": {"wake": self.swap}}, None, None,
             ("failed", "contents_mismatch", False)),
        ]

    def go(self, kw, job, before_press, leave_send):
        ops = ClearSiteWa(leave_send=leave_send, **kw)
        res = run(ops, job=job, before_press=before_press or (lambda: "ok"))
        return ops, res

    def test_clear_never_changes_the_final_state(self):
        for name, kw, job, before_press, expected in self.scenarios():
            with self.subTest(name):
                good_ops, good = self.go(kw, job, before_press, False)
                bad_ops, bad = self.go(kw, job, before_press, True)
                self.assertEqual((good["state"], good["code"], good["pressed"]), expected)
                self.assertEqual((step(good, "clear")["ok"], step(good, "clear")["code"]),
                                 (True, "ok"))
                self.assertEqual((step(bad, "clear")["ok"], step(bad, "clear")["code"],
                                  step(bad, "clear")["send_button"]),
                                 (False, "clear_send_live", True))
                for key in ("state", "code", "pressed", "wa_pk"):
                    self.assertEqual(bad.get(key), good.get(key), key)
                other = lambda res: [s for s in res["steps"] if s["step"] != "clear"]
                self.assertEqual(other(bad), other(good))
                self.assertEqual(names(bad_ops), names(good_ops), "no extra call")
                self.assertEqual(keys(bad_ops), keys(good_ops), "no extra key or press")
                self.assertEqual(bad_ops.sent_text, good_ops.sent_text)

    def test_every_call_site_of_the_clear_is_covered(self):
        # 6 tidy() stops in _press_and_confirm and 7 direct clears in _run_send: one scenario
        # each, so a new site cannot slip in unpinned.
        text = Path(sender.__file__).read_text()
        tidy = text.count("tidy()") - 1  # minus `def tidy():`
        direct = text.count("_clear(run, ops, text, header, digits)") - 2  # minus the def, tidy
        self.assertEqual((tidy, direct), (6, 7))
        self.assertEqual(len(self.scenarios()), tidy + direct)


if __name__ == "__main__":
    unittest.main()
