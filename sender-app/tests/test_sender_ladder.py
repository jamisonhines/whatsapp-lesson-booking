"""The open-chat ladder in sender._open_chat (Dispatch rulings 2026-10-26): rungs in rising
order of how physical they are, each at most once, each proven by a fresh look with the header
rule rather than by its AX return code, a `routes` record per rung, a label-free `shape`, and
a 90 second budget on a fake clock. A stateful fake WhatsApp (test_sender_flow.Wa) stands in;
nothing touches AX, an event or WhatsApp."""
from __future__ import annotations

import unittest

import sender_helpers as ph
from sender import sender
from test_sender_flow import ROW_PATH, Wa, list_only_tree, names, run, step, wa_tree

ROW_RUNGS = [("press", 0), ("press", 1), ("press", 2), ("press", 3),
             ("select", 0), ("select", 1), ("select", 2), ("select", 3)]
# The click rung is off (D-2026-10-26-05): selected_children is the last rung.
LADDER = ([("already_open", None), ("url", None), ("frontmost", None)] + ROW_RUNGS
          + [("selected_children", None)])


def rungs(st):
    return [(r["rung"], r.get("level") if r["rung"] in ("press", "select") else None)
            for r in st["routes"]]


def ladder_calls(ops):
    return [c for c in ops.calls if (c if isinstance(c, str) else c[0]) in (
        "open_url", "make_frontmost", "row_act", "select_child", "click_row")]


class LadderOrderTest(unittest.TestCase):
    def test_every_rung_once_in_order_until_the_one_that_verifies(self):
        ops = Wa(open=False, url_opens=False, opens_at=("selected_children", None))
        res = run(ops)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        st = step(res, "open_chat")
        self.assertEqual(rungs(st), LADDER)
        self.assertEqual(ladder_calls(ops), ["open_url", "make_frontmost"]
                         + [("row_act", tuple(ROW_PATH), h, lv) for h, lv in ROW_RUNGS]
                         + [("select_child", tuple(ROW_PATH))])
        self.assertEqual(st["how"], "selected_children")
        self.assertEqual([r["verify"] for r in st["routes"]], [False] * (len(LADDER) - 1) + [True])
        self.assertEqual([r["code"] for r in st["routes"]],
                         ["chat_not_open", "ok", "ok"] + ["no_action"] * 8 + ["ok"])
        self.assertEqual([r["acted"] for r in st["routes"]],
                         [False, True, True] + [False] * 8 + [True])
        self.assertEqual(st["routes"][2]["used"], "frontmost")
        self.assertIs(st["routes"][2]["front_after"], True)
        self.assertEqual((st["routes"][-1]["level"], st["routes"][-1]["attr"]),
                         (2, "AXSelectedChildren"))
        for r in st["routes"]:
            self.assertIsInstance(r["ms"], int)
            self.assertNotIsInstance(r["ms"], bool)

    def test_each_rung_can_win_and_nothing_after_it_runs(self):
        for at in [("frontmost", None), ("press", 2), ("select", 1), ("selected_children", None)]:
            with self.subTest(at=at):
                ops = Wa(open=False, url_opens=False, opens_at=at)
                res = run(ops)
                self.assertEqual(res["state"], "sent", res)
                st = step(res, "open_chat")
                self.assertEqual(st["how"], at[0])
                self.assertEqual(rungs(st)[-1], at)
                self.assertEqual(rungs(st), LADDER[:LADDER.index(at) + 1])
                self.assertIs(st["routes"][-1]["verify"], True)

    def test_the_ladder_ends_at_selected_children_and_nothing_in_it_clicks(self):
        # D-2026-10-26-05: the click rung is off until the search-field round re-attaches it
        # with an aim rule. Nothing opens the chat, so every rung the ladder has is asked once.
        ops = Wa(open=False, url_opens=False, opens_at=None)
        res = run(ops)
        st = step(res, "open_chat")
        self.assertEqual((res["code"], st["code"]), ("chat_not_open", "chat_not_open"))
        self.assertEqual(rungs(st), LADDER)
        self.assertEqual(rungs(st)[-1], ("selected_children", None))
        self.assertEqual(ladder_calls(ops)[-1], ("select_child", tuple(ROW_PATH)))
        self.assertNotIn("click_row", names(ops))
        self.assertEqual(sender.LADDER_RUNGS, ("already_open", "url", "frontmost", "chats_back",
                                               "chats_top", "search", "chats_down", "press",
                                               "select",
                                               "selected_children"))

    def test_already_open_and_the_url_keep_todays_behaviour(self):
        res = run(Wa())
        st = step(res, "open_chat")
        # AO1: Wa's snapshots read WhatsApp behind, so the already_open win raises it and looks
        # again (D-2026-11-10-05)
        self.assertEqual((st["how"], rungs(st), st["tries"]),
                         ("already_open", [("already_open", None), ("frontmost", None)],
                          ["ok", "ok"]))
        self.assertEqual(st["shape"]["levels"], [])  # search-field round REQ 2: recorded here too
        ops = Wa(open=False)
        st = step(run(ops), "open_chat")
        self.assertEqual((st["how"], st["url_opened"], rungs(st)), ("url", True, LADDER[:2]))
        self.assertEqual(ops.urls, ["whatsapp://send?phone=" + ph.DIGITS])
        self.assertNotIn("shape", st)
        self.assertEqual(ops.sleeps[:1], [2])  # 2 s after the URL, as before

    def test_a_chat_without_a_url_starts_the_ladder_at_frontmost(self):
        ops = Wa(open=False, opens_at=("press", 1))
        res = run(ops, rcpt=ph.rcpt(url=False))
        st = step(res, "open_chat")
        self.assertEqual(rungs(st), [("already_open", None), ("frontmost", None), ("press", 0),
                                     ("press", 1)])
        self.assertEqual(ops.urls, [])


class LadderVerifyTest(unittest.TestCase):
    def test_an_ok_press_that_does_not_switch_is_no_switch_and_the_ladder_climbs_on(self):
        # The S6 run s3: AXPress answered ok and the conversation did not change.
        ops = Wa(open=False, url_opens=False, wrong_chat=True, opens_at=("press", 0))
        res = run(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "chat_not_open", False))
        self.assertNotIn("set_text", names(ops))
        st = step(res, "open_chat")
        self.assertEqual((st["ok"], st["code"]), (False, "chat_not_open"))
        press0 = st["routes"][3]
        self.assertEqual((press0["rung"], press0["level"], press0["code"], press0["acted"],
                          press0["verify"]), ("press", 0, "ok", True, False))
        self.assertEqual((st["row_open"], st["row_how"], st["row_level"]), ("no_switch", "press", 0))
        self.assertEqual(rungs(st), LADDER)  # every rung was tried
        self.assertEqual(st["how"], "press")  # the last rung that acted

    def test_row_not_pressable_only_when_the_row_rungs_were_tried(self):
        # Every press and select level refused before acting: the row is not pressable.
        st = step(run(Wa(open=False, url_opens=False, opens_at=("selected_children", None))),
                  "open_chat")
        self.assertEqual((st["how"], st.get("row_open"), "row_how" in st, st.get("row_level")),
                         ("selected_children", "row_not_pressable", True, None))
        # frontmost opened the chat: no row rung ran, so nothing may be said about the row's
        # actions (the S6 reading of row_open would otherwise be "the row cannot be pressed").
        st = step(run(Wa(open=False, url_opens=False, opens_at=("frontmost", None))), "open_chat")
        self.assertEqual((st["ok"], st["how"], st["row"]), (True, "frontmost", "ok"))
        for key in ("row_open", "row_how", "row_level"):
            self.assertNotIn(key, st)

    def test_an_error_code_after_the_app_acted_is_still_looked_at(self):
        # A Catalyst app may switch the chat and still answer with an AX error.
        class Acts(Wa):
            def row_act(self, path, h, d, how, level):
                self.calls.append(("row_act", tuple(path), how, level))
                if (how, level) == ("press", 1):
                    self.open = True
                    return "press_failed"
                return "no_action"
        res = run(Acts(open=False, url_opens=False))
        st = step(res, "open_chat")
        self.assertEqual((res["state"], st["how"], st["routes"][-1]["code"],
                          st["routes"][-1]["verify"]), ("sent", "press", "press_failed", True))

    def test_a_rung_that_did_not_act_is_not_looked_at(self):
        ops = Wa(open=False, url_opens=False, opens_at=("selected_children", None))
        run(ops)
        n = names(ops)
        between = n[n.index("make_frontmost"):n.index("select_child")]
        self.assertEqual(between.count("ax_snapshot"), 1)  # frontmost's look; none after a no_action
        self.assertEqual(n[n.index("select_child") + 1], "ax_snapshot")

    def test_a_look_that_is_not_chat_not_open_stops_the_ladder(self):
        class Ambiguous(Wa):
            def make_frontmost(self):
                self.calls.append("make_frontmost")
                self.ambiguous = True
                return "ok", "raise", False

            def ax_snapshot(self):
                self.calls.append("ax_snapshot")
                t = list_only_tree(self.rows)
                if getattr(self, "ambiguous", False):
                    t["elements"].append(dict(t["elements"][-1], path=[0, 1, 9]))
                    t["elements"][3] = dict(t["elements"][3], value=ph.HEADER)
                    t["elements"].append(dict(t["elements"][3], path=[0, 1, 8], pos=[340, 640]))
                return t
        ops = Ambiguous(open=False, url_opens=False)
        res = run(ops)
        st = step(res, "open_chat")
        self.assertEqual((res["code"], st["code"]), ("chat_not_open", "box_ambiguous"))
        self.assertEqual(rungs(st), LADDER[:3])
        self.assertNotIn("row_act", names(ops))

    def test_no_row_means_the_row_rungs_act_on_nothing(self):
        ops = Wa(open=False, url_opens=False, rows=0)
        res = run(ops)
        st = step(res, "open_chat")
        self.assertEqual((res["code"], st["row"]), ("chat_not_open", "row_not_found"))
        self.assertEqual([r["code"] for r in st["routes"][3:]], ["row_not_found"] * 9)
        self.assertEqual([r["acted"] for r in st["routes"][3:]], [False] * 9)
        self.assertNotIn("row_act", names(ops))
        self.assertNotIn("click_row", names(ops))
        self.assertNotIn("row_open", st)

    def test_a_moved_row_is_refused_then_looked_for_afresh_once(self):
        # The Pro, 2026-12-30 13:51: the row moves after frontmost. The next rung asks for the
        # ORIGINAL path, whose element is no longer the recipient's row, and refuses
        # (row_changed, the native re-check). The row is then looked for once in a fresh look,
        # by the same header rule, and only that proven path is pressed.
        class Moves(Wa):
            def make_frontmost(self):
                self.calls.append("make_frontmost")
                self.moved = True
                return "ok", "frontmost", True

            def ax_snapshot(self):
                self.calls.append("ax_snapshot")
                t = list_only_tree(self.rows) if not self.open else wa_tree(self.value, bool(self.model))
                if getattr(self, "moved", False) and not self.open:
                    t["elements"][1] = dict(t["elements"][1], path=[0, 0, 4])
                return t

            def row_act(self, path, h, d, how, level):
                self.calls.append(("row_act", tuple(path), how, level))
                here = (0, 0, 4) if getattr(self, "moved", False) else tuple(ROW_PATH)
                if tuple(path) != here:
                    return "row_changed"
                return self.row if self._rung((how, level)) else "no_action"
        ops = Moves(open=False, url_opens=False, opens_at=("press", 0))
        res = run(ops)
        st = step(res, "open_chat")
        self.assertEqual((res["state"], st["row"], st["row_open"]), ("sent", "ok", "ok"), res)
        self.assertEqual(ladder_calls(ops), ["open_url", "make_frontmost",
                                             ("row_act", tuple(ROW_PATH), "press", 0),
                                             ("row_act", (0, 0, 4), "press", 0)])
        self.assertEqual(rungs(st)[3:], [("press", 0), ("row_again", None), ("press", 0)])
        again = st["routes"][4]
        self.assertEqual((again["code"], again["acted"], again["verify"]), ("ok", False, False))
        press0 = st["routes"][3]
        self.assertEqual((press0["rung"], press0["level"], press0["code"], press0["acted"],
                          press0["verify"]), ("press", 0, "row_changed", False, False))

    def test_a_row_gone_a_second_time_ends_the_row_phase(self):
        # REQ 3 and 2026-12-30: a row rung answering row_changed or path_gone gets one fresh
        # look and is asked once more; gone again, with no search to go on to (this tree has no
        # search box), no later row rung is asked.
        for code in ("row_changed", "path_gone"):
            for at in [("press", 0), ("press", 3), ("select", 2)]:
                with self.subTest(code=code, at=at):
                    class Gone(Wa):
                        def row_act(self, path, h, d, how, level, code=code, at=at):
                            self.calls.append(("row_act", tuple(path), how, level))
                            return code if (how, level) == at else "no_action"
                    ops = Gone(open=False, url_opens=False, opens_at=None)
                    res = run(ops)
                    st = step(res, "open_chat")
                    self.assertEqual((res["code"], st["code"], st["budget_hit"]),
                                     ("chat_not_open", "chat_not_open", False))
                    self.assertEqual(rungs(st), LADDER[:LADDER.index(at) + 1]
                                     + [("row_again", None), at])
                    self.assertEqual((st["routes"][-1]["code"], st["routes"][-1]["acted"]),
                                     (code, False))
                    self.assertEqual(ladder_calls(ops)[-1], ("row_act", tuple(ROW_PATH)) + at)
                    self.assertNotIn("select_child", names(ops))
                    self.assertEqual(names(ops).count("row_act"), LADDER.index(at) - 1)


    def test_a_vanished_row_is_reported_as_gone_never_as_not_pressable(self):
        # The row phase ended because the pinned row was gone: row_open carries the refusal
        # code, row_how the rung that found it gone, row_level that rung's level where it has
        # one. Never row_not_pressable, which would say the row cannot be pressed.
        for code in ("row_changed", "path_gone"):
            for at, acted_first in [(("press", 0), False), (("select", 2), False),
                                    (("press", 1), True), (("selected_children", None), False)]:
                with self.subTest(code=code, at=at, acted_first=acted_first):
                    class Gone(Wa):
                        def row_act(self, path, h, d, how, level, code=code, at=at,
                                    acted_first=acted_first):
                            self.calls.append(("row_act", tuple(path), how, level))
                            if (how, level) == at:
                                return code
                            # acted_first: press 0 answers ok and the chat does not switch
                            return "ok" if acted_first and (how, level) == ("press", 0) \
                                else "no_action"

                        def select_child(self, path, h, d, code=code, at=at):
                            self.calls.append(("select_child", tuple(path)))
                            return (code, None, None) if at == ("selected_children", None) \
                                else ("no_container", None, None)
                    st = step(run(Gone(open=False, url_opens=False, opens_at=None)), "open_chat")
                    self.assertEqual(rungs(st)[-1], at)
                    self.assertEqual((st["row_open"], st["row_how"], st["row_level"]),
                                     (code, at[0], at[1]))


class LadderShapeTest(unittest.TestCase):
    def test_the_shape_is_recorded_when_every_rung_fails(self):
        ops = Wa(open=False, url_opens=False, wrong_chat=True)
        st = step(run(ops), "open_chat")
        self.assertEqual(st["code"], "chat_not_open")
        # 6: list_only_tree holds the chat list container since the row-defects round
        self.assertEqual((st["shape"]["elements"], st["shape"]["windows"]), (6, 1))
        self.assertEqual(st["shape"]["text_boxes"]["count"], 1)

    def test_the_shape_is_taken_once_before_the_first_ladder_rung(self):
        ops = Wa(open=False, url_opens=False, opens_at=None)
        run(ops)
        n = names(ops)
        self.assertEqual(n.count("ax_shape"), 1)
        self.assertLess(n.index("ax_shape"), n.index("make_frontmost"))
        self.assertGreater(n.index("ax_shape"), n.index("open_url"))


class SlowWa(Wa):
    """Wa whose every snapshot takes `snap_s` seconds of the fake clock (a list: the next one
    each time, the last one repeated). Nothing sleeps for real."""

    def __init__(self, snap_s=0.0, **kw):
        super().__init__(**kw)
        self.snap_s = list(snap_s) if isinstance(snap_s, (list, tuple)) else [snap_s]

    def ax_snapshot(self):
        self.t += self.snap_s.pop(0) if len(self.snap_s) > 1 else self.snap_s[0]
        return super().ax_snapshot()


class LadderBudgetTest(unittest.TestCase):
    """REQ 8: the open_chat step stays inside OPEN_BUDGET (90 s) and never passes OPEN_CEILING
    (110 s). A rung whose estimated cost would cross the budget is skipped with its own record
    and budget_hit on the step."""

    def test_rungs_that_would_cross_the_budget_are_skipped_and_recorded(self):
        ops = SlowWa(17.0, open=False, url_opens=False, opens_at=None)
        res = run(ops)
        st = step(res, "open_chat")
        self.assertEqual((res["code"], st["code"], st["budget_hit"]), ("chat_not_open", "chat_not_open", True))
        self.assertEqual(rungs(st), LADDER)  # every rung has a record
        skipped = st["routes"][2:]
        self.assertEqual({(r["code"], r["acted"], r["verify"], r["ms"]) for r in skipped},
                         {("budget", False, False, 0)})
        self.assertNotIn("make_frontmost", names(ops))
        self.assertNotIn("select_child", names(ops))
        self.assertEqual(st["ms"], 74000)
        self.assertLessEqual(st["ms"], sender.OPEN_BUDGET * 1000)

    def test_a_slow_first_look_skips_even_the_url(self):
        ops = SlowWa(30.0, open=False)
        st = step(run(ops), "open_chat")
        self.assertEqual(st["routes"][1], {"rung": "url", "code": "budget", "acted": False,
                                           "verify": False, "ms": 0})
        self.assertEqual(ops.urls, [])
        self.assertNotIn("url_opened", st)
        self.assertIs(st["budget_hit"], True)

    def test_no_budget_hit_when_the_ladder_fits(self):
        st = step(run(SlowWa(0.5, open=False, url_opens=False,
                             opens_at=("selected_children", None))), "open_chat")
        self.assertIs(st["budget_hit"], False)
        self.assertEqual((st["how"], rungs(st)), ("selected_children", LADDER))

    def test_inside_the_budget_for_any_steady_snapshot_time(self):
        for snap_s in (0, 0.2, 0.5, 1, 2, 3, 5, 8, 13, 20, 30, 44):
            with self.subTest(snap_s=snap_s):
                for kw in (dict(), dict(wrong_chat=True)):
                    st = step(run(SlowWa(snap_s, open=False, url_opens=False, **kw)), "open_chat")
                    self.assertLessEqual(st["ms"], sender.OPEN_BUDGET * 1000)

    def test_never_past_the_ceiling_when_snapshots_keep_getting_slower(self):
        for start, grow in ((0.5, 0.5), (1, 1), (2, 2), (1, 3)):
            with self.subTest(start=start, grow=grow):
                times = [start + grow * i for i in range(40)]
                st = step(run(SlowWa(times, open=False, url_opens=False, wrong_chat=True)), "open_chat")
                self.assertLessEqual(st["ms"], sender.OPEN_CEILING * 1000)


class FrontWa(Wa):
    """Wa whose snapshots read WhatsApp in front (Wa's own read it behind)."""

    def ax_snapshot(self):
        t = super().ax_snapshot()
        t["frontmost"] = True
        return t


class RaiseFailsWa(Wa):
    """Wa whose make_frontmost answers `front` (code, used, front_after); `closes`: the raise
    leaves another chat open, so the fresh look after it says chat_not_open; `reads_front`:
    what every snapshot after the raise reads as `frontmost` (None: the raise rule decides,
    D-2026-11-10-07). A `reads_front` of False is the fake saying otherwise on purpose: the
    raise answers that it worked and WhatsApp stays behind, the case ruling C must refuse."""

    def __init__(self, front=("no_accessibility", None, False), closes=False, reads_front=None,
                 **kw):
        super().__init__(**kw)
        self.front_answer, self.closes, self.reads_front = front, closes, reads_front
        self.raised = False

    def make_frontmost(self):
        self.calls.append("make_frontmost")
        self.raised = True
        if self.closes:
            self.open = False
        return self.front_answer

    def ax_snapshot(self):
        t = super().ax_snapshot()
        if self.raised and self.reads_front is not None:
            t["frontmost"] = self.reads_front
            self.raised_front = self.reads_front is True  # this knob overrides the raise rule
        return t


def open_calls(ops):
    """The calls up to the first fill (set_text), the fill included."""
    n = names(ops)
    return n[:n.index("set_text") + 1] if "set_text" in n else n


class AlreadyOpenFrontTest(unittest.TestCase):
    """Round AO1 (D-2026-11-10-05): a chat that is already open while WhatsApp is behind. The
    already_open win brings WhatsApp to the front with the frontmost rung's own call and a fresh
    look with the header rule decides, before anything is typed."""

    def test_already_open_behind_raises_whatsapp_before_the_fill(self):
        class NoFlag(Wa):  # a snapshot without the flag is "not True" too
            def ax_snapshot(self):
                t = super().ax_snapshot()
                t.pop("frontmost")
                return t
        for case, ops in (("frontmost_false", Wa()), ("frontmost_missing", NoFlag())):
            with self.subTest(case=case):
                res = run(ops)
                self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
                st = step(res, "open_chat")
                self.assertEqual(rungs(st), [("already_open", None), ("frontmost", None)])
                self.assertEqual((st["ok"], st["code"], st["how"]), (True, "ok", "already_open"))
                self.assertEqual(st["tries"], ["ok", "ok"])  # the first look, then the fresh one
                raise_rec = st["routes"][1]
                self.assertEqual({k: raise_rec[k] for k in ("code", "acted", "verify", "used",
                                                            "front_after")},
                                 {"code": "ok", "acted": True, "verify": True,
                                  "used": "frontmost", "front_after": True})
                self.assertIsInstance(raise_rec["ms"], int)
                self.assertEqual(names(ops).count("make_frontmost"), 1)
                self.assertEqual(open_calls(ops),
                                 ["app_running", "db_baseline", "ax_snapshot", "make_frontmost",
                                  "ax_snapshot", "recent_tail", "set_text"])

    def test_already_open_in_front_does_not_raise(self):
        ops = FrontWa()
        res = run(ops)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        st = step(res, "open_chat")
        self.assertEqual((rungs(st), st["how"], st["tries"]),
                         ([("already_open", None)], "already_open", ["ok"]))
        self.assertNotIn("make_frontmost", names(ops))

    def test_already_open_raise_failed_types_nothing_and_climbs(self):
        cases = {
            # the raise did not act: no look can decide, so the first look does not count
            "not_acted": dict(front=("no_accessibility", None, False)),
            "no_window": dict(front=("no_window", None, False)),
            # the raise acted and answered a failure, and its passing look still reads WhatsApp
            # behind: the chat does not count as open either
            "raise_failed": dict(front=("raise_failed", "raise", False)),
            # the raise answered ok and the fresh look did not pass
            "look_fails": dict(front=("ok", "frontmost", True), closes=True),
            # AO1b ruling C (D-2026-11-10-06): the raise answered ok and its fresh look passes
            # but still reads WhatsApp behind: what the look sees decides, not the code
            "ok_reads_behind": dict(front=("ok", "frontmost", True), reads_front=False),
        }
        # AO1b ruling C: a raise answering raise_failed whose fresh look passes AND reads
        # WhatsApp in front counts, whatever the code: no URL, no row rung, the fill follows
        ops = RaiseFailsWa(front=("raise_failed", "raise", True), reads_front=True)
        res = run(ops)
        st = step(res, "open_chat")
        with self.subTest(case="raise_failed_reads_front"):
            self.assertEqual(rungs(st), [("already_open", None), ("frontmost", None)])
            self.assertEqual((st["ok"], st["how"], st["tries"]), (True, "already_open", ["ok", "ok"]))
            self.assertEqual({k: st["routes"][1][k] for k in ("code", "acted", "verify")},
                             {"code": "raise_failed", "acted": True, "verify": True})
            self.assertEqual(ops.urls, [])
            self.assertEqual(open_calls(ops), ["app_running", "db_baseline", "ax_snapshot",
                                               "make_frontmost", "ax_snapshot", "recent_tail",
                                               "set_text"])
            self.assertEqual(res["state"], "sent", res)
        for case, kw in cases.items():
            with self.subTest(case=case):
                ops = RaiseFailsWa(**kw)
                res = run(ops)
                st = step(res, "open_chat")
                self.assertEqual(rungs(st)[:3], [("already_open", None), ("frontmost", None),
                                                 ("url", None)])
                self.assertIs(st["routes"][1]["verify"], False)
                self.assertEqual(st["routes"][1]["code"], kw["front"][0])
                self.assertEqual((st["ok"], st["how"]), (True, "url"))
                self.assertEqual(names(ops).count("make_frontmost"), 1, "not asked again")
                n = open_calls(ops)
                # nothing is typed before the URL's look passed
                self.assertEqual(n[n.index("make_frontmost"):],
                                 ["make_frontmost"]
                                 + (["ax_snapshot"] if kw["front"][0] in sender.ACTED else [])
                                 + ["open_url", "ax_snapshot", "recent_tail", "set_text"])
                self.assertEqual(res["state"], "sent", res)
        # an @lid chat (no URL), the raise did not act: the row is resolved on the first look's
        # snapshot (this fixture's open chat holds no list row), every row rung acts on nothing,
        # the ladder's own frontmost rung is not asked, and nothing is typed at all
        ops = RaiseFailsWa(**cases["not_acted"])
        res = run(ops, rcpt=ph.rcpt(url=False))
        st = step(res, "open_chat")
        self.assertEqual((res["state"], res["code"], st["ok"]), ("failed", "chat_not_open", False))
        self.assertEqual(rungs(st), [("already_open", None), ("frontmost", None)] + LADDER[3:])
        self.assertEqual(names(ops).count("make_frontmost"), 1, "not asked again")
        self.assertNotIn("set_text", names(ops))
        # an @lid chat whose fresh look fails: the row ladder opens it, without its own
        # frontmost rung
        for case in ("look_fails",):
            with self.subTest(case=case, url=False):
                ops = RaiseFailsWa(opens_at=("press", 0), **cases[case])
                res = run(ops, rcpt=ph.rcpt(url=False))
                st = step(res, "open_chat")
                self.assertEqual(rungs(st), [("already_open", None), ("frontmost", None),
                                             ("press", 0)])
                self.assertEqual((st["ok"], st["how"]), (True, "press"))
                self.assertEqual(names(ops).count("make_frontmost"), 1, "not asked again")
                self.assertEqual(ops.urls, [])
                n = open_calls(ops)
                self.assertEqual(n[-4:], ["row_act", "ax_snapshot", "recent_tail", "set_text"])

    def test_already_open_raise_blind_look_stops_ax_blind(self):
        # D-2026-11-10-08 ruling 2: a blind fresh look after the raise ends open_chat ax_blind,
        # like every other rung (BlindStepsTest): no URL, no row rung, nothing typed. The blind
        # snapshot still holds the chat view, so only the blind mark tells it apart.
        from test_sender_flow import blind_holding_view

        class BlindAfterRaise(Wa):
            raised = False

            def make_frontmost(self):
                self.raised = True
                return super().make_frontmost()

            def ax_snapshot(self):
                t = super().ax_snapshot()
                return blind_holding_view(t) if self.raised else t
        for url in (True, False):
            with self.subTest(url=url):
                ops = BlindAfterRaise()
                res = run(ops, rcpt=ph.rcpt(url=url))
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("failed", "ax_blind", False), res)
                st = step(res, "open_chat")
                self.assertEqual((st["ok"], st["code"], st["how"]),
                                 (False, "ax_blind", "already_open"))
                self.assertEqual(rungs(st), [("already_open", None), ("frontmost", None)])
                self.assertEqual(st["tries"], ["ok", "ax_blind"])
                self.assertEqual({k: st["routes"][1][k] for k in ("code", "acted", "verify")},
                                 {"code": "ok", "acted": True, "verify": False})
                self.assertEqual(names(ops).count("make_frontmost"), 1)
                for name in ("open_url", "row_act", "select_child", "set_text"):
                    self.assertNotIn(name, names(ops))

    def test_already_open_raise_then_restore_front_puts_the_app_back(self):
        from test_sender_front import WA, PREV, FrontCase, FrontOps

        class Raising(FrontOps):
            """The raise brings WhatsApp in front: the front reads give WhatsApp's pid after it."""

            def make_frontmost(self):
                r = super().make_frontmost()
                self.front = WA
                return r

        class Case(FrontCase):
            def runTest(self):
                pass
        case = Case()
        case.setUp()
        try:
            case.fresh()
            ops = case.ops(base=Raising, events=case.events, front=PREV)
            res = case.run_job(ops, dict(ph.job(), dry=True))
            self.assertEqual((res["state"], res["code"], res["pressed"]),
                             ("dry", "dry_stop", False), res)
            st = step(res, "open_chat")
            self.assertEqual((rungs(st), st["how"]),
                             ([("already_open", None), ("frontmost", None)], "already_open"))
            self.assertEqual(res["steps"][-1], {"step": "restore_front", "ok": True, "code": "ok"})
            self.assertEqual(case.restores(ops), [("restore_front", PREV)])
            n = names(ops)
            self.assertLess(n.index("make_frontmost"), n.index("restore_front"))
        finally:
            case.doCleanups()
            case.tearDown()


GEORGIAN = "\u10dc\u10d8\u10dc\u10dd \u10d7\u10dd\u10d5\u10da\u10d8"
PHONE = "+999 555 12 34 56"
MESSAGE = "Gamarjoba, the lesson moves to 11:00 at the Zermatt base"


class LabelledNative:
    """axnative.chain_shape as a careless native side could answer: labels everywhere."""

    def whatsapp_pid(self):
        return 7

    def chain_shape(self, pid, path):
        lv = {"role": "AXCell", "actions": ["AXPress", PHONE, "AX" + GEORGIAN[:3], MESSAGE],
              "selected_settable": True, "frame": [0, 90, 300, 64], "title": GEORGIAN,
              "value": MESSAGE, "desc": PHONE, "identifier": PHONE, "help": MESSAGE,
              "lists": {"AXRows": {"present": True, "settable": False, "value": MESSAGE}}}
        return {"levels": [dict(lv, level=i, role=(GEORGIAN if i == 2 else "AXCell"))
                           for i in range(7)], "hidden": False, "name": GEORGIAN}


class NoLabelLeaksTest(unittest.TestCase):
    """REQ 6: a fixture whose labels carry a phone number, a Georgian name and message text;
    none of it reaches the result file, status.json or the log, while the ladder fails and
    records its shape."""

    def test_nothing_of_the_labels_reaches_the_result_status_or_log(self):
        import json
        import logging
        from sender import agent, ax, common
        from test_sender_agent import AgentCase, AgentOps, FakeNative, snap_fn

        def labelled(tree):
            for e in tree["elements"]:
                if e.get("value") == "Other Chat":
                    e["value"] = PHONE
                if e.get("value") == ph.HEADER:
                    e["value"] = GEORGIAN  # the recipient's row
                if e.get("role") == "AXTextArea":
                    e["value"] = MESSAGE
            tree["elements"].append(dict(tree["elements"][1], value=None, title=MESSAGE,
                                         desc=PHONE, path=[0, 0, 7], pos=[20, 500]))
            return tree

        class Labelled(AgentOps):
            def ax_snapshot(self):
                self.calls.append("ax_snapshot")
                return labelled(list_only_tree(self.rows))

            def ax_shape(self, snap, path):
                self.calls.append("ax_shape")
                return ax.shape(snap, path, native=LabelledNative())

        case = AgentCase("run")
        case.setUp()
        try:
            rcpt = ph.rcpt(header=GEORGIAN)
            with self.assertLogs("lessons-sender", logging.DEBUG) as logs:
                logging.getLogger("lessons-sender").debug("start")
                res = case.handle(case.put(ph.job(text=MESSAGE)),
                                  Labelled(rcpt=rcpt, open=False, url_opens=False,
                                           wrong_chat=True))
                agent.write_status(case.home, native=FakeNative(), snap=snap_fn(), last=res)
            stored = case.result()
            st = step(stored, "open_chat")
            self.assertEqual(stored["code"], "chat_not_open")
            self.assertEqual(len(st["shape"]["levels"]), 7)  # recorded although every rung failed
            self.assertEqual(st["shape"]["levels"][2]["role"], "other")
            self.assertEqual(st["shape"]["levels"][0]["actions"], ["AXPress"])
            blobs = [json.dumps(stored, ensure_ascii=False), "\n".join(logs.output),
                     common.status_path(case.home).read_text()]
            for b in blobs:
                for secret in (GEORGIAN, GEORGIAN[:4], PHONE, "999", "555 12", MESSAGE,
                               "Gamarjoba", "Zermatt"):
                    self.assertNotIn(secret, b)
        finally:
            case.tearDown()


class LadderDryRunTest(unittest.TestCase):
    """REQ 9: the fixture dry run still reaches dry_stop with the three contents looks matching
    (matched 4, names_only false), with the chat already open and with it opened by a rung."""

    def test_dry_stop_with_three_matching_looks_however_the_chat_was_opened(self):
        from test_sender_contents import BubbleWa
        from test_sender_dry import DRY_STEPS
        for kw in (dict(), dict(open=False, url_opens=False, opens_at=("press", 0)),
                   dict(open=False, url_opens=False, opens_at=("select", 3)),
                   dict(open=False, url_opens=False, opens_at=("selected_children", None))):
            with self.subTest(kw=kw):
                res = run(BubbleWa(**kw), job=dict(ph.job(), dry=True), rcpt=ph.rcpt(name_unique=False))
                self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False))
                self.assertEqual([x["step"] for x in res["steps"]], DRY_STEPS)
                for name in ("contents", "contents_filled", "contents_press"):
                    st = step(res, name)
                    self.assertEqual((st["ok"], st["code"], st["matched"], st["names_only"]),
                                     (True, "match", 4, False), name)

    def test_the_first_contents_look_reads_the_snapshot_the_ladder_verified(self):
        # _open_chat hands back the snapshot its winning look passed, not another one: the first
        # contents look uses it as is and matches at once. A wrong snapshot would only show as
        # a `chat_changed` first try that a fresh look then repairs, so the end verdict alone
        # (the test above) cannot tell.
        from test_sender_contents import BubbleWa
        for kw in (dict(), dict(open=False, url_opens=False, opens_at=("press", 0)),
                   dict(open=False, url_opens=False, opens_at=("select", 3)),
                   dict(open=False, url_opens=False, opens_at=("selected_children", None))):
            with self.subTest(kw=kw):
                res = run(BubbleWa(**kw), job=dict(ph.job(), dry=True),
                          rcpt=ph.rcpt(name_unique=False))
                self.assertEqual(step(res, "contents")["tries"], ["match"])


if __name__ == "__main__":
    unittest.main()
