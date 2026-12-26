"""The search-field round, turn 1 (measurement only): the AX shape grows what is needed to tell
a search field from a compose box positively, label-free: each window's own frame, and for each
text box its ancestor role chain up to the window. It is also recorded when `already_open`
wins, the one state where a compose box certainly exists. Nothing the ladder does changes: no
test here asserts a new action. Nothing touches AX, an event or WhatsApp."""
from __future__ import annotations

import json
import unittest
from unittest import mock

import sender_helpers as ph
from sender import ax
from test_sender_flow import Wa, run, step

GEORGIAN = "გამარჯობა"
PHONE_LABEL = "+999 555 12 34 56"
MESSAGE = "Gamarjoba, the lesson moves to 11:00"


def box_tree():
    """One window holding a sidebar search field (window > split group > group > text field)
    and a compose box one level deeper on the other side (window > split group > group >
    scroll area > text area), every label a planted secret."""
    e = ph.el
    return {"ok": True, "frontmost": False, "truncated": False, "windows": 1, "elements": [
        e("AXWindow", 0.4, 24.6, 1200.2, 800.49, title=GEORGIAN, path=[0]),
        e("AXSplitGroup", 0, 24, 1200, 800, desc=PHONE_LABEL, path=[0, 0]),
        e("AXGroup", 0, 24, 440, 800, title=MESSAGE, path=[0, 0, 0]),
        e("AXTextField", 48, 227, 440, 36, value=PHONE_LABEL, path=[0, 0, 0, 0]),
        e("AXGroup", 440, 24, 760, 800, path=[0, 0, 1]),
        e("AXScrollArea", 440, 700, 760, 60, path=[0, 0, 1, 0]),
        e("AXTextArea", 460, 720, 740, 40, value=MESSAGE, path=[0, 0, 1, 0, 0]),
    ]}


class AncestryTest(unittest.TestCase):
    """REQ 1: window frames and per-box ancestor role chains, roles only, validated, capped."""

    def test_window_frames_and_each_boxs_chain_up_to_the_window(self):
        out = ax.shape(box_tree(), None)
        self.assertEqual(out["window_frames"], [[0, 25, 1200, 800]])
        self.assertEqual(out["box_ancestry"], [
            {"window": 0, "depth": 3, "chain": ["AXGroup", "AXSplitGroup", "AXWindow"],
             "window_frame": [0, 25, 1200, 800]},
            {"window": 0, "depth": 4,
             "chain": ["AXScrollArea", "AXGroup", "AXSplitGroup", "AXWindow"],
             "window_frame": [0, 25, 1200, 800]}])

    def test_every_existing_key_keeps_its_value(self):
        out = ax.shape(box_tree(), None)
        self.assertEqual(set(out) - {"window_frames", "box_ancestry", "roles"},  # roles: round 2
                         {"levels", "hidden", "elements", "windows", "frontmost", "text_boxes"})
        self.assertEqual(out["text_boxes"], {"count": 2, "boxes": [
            {"role": "AXTextField", "frame": [48, 227, 440, 36], "focused": False,
             "has_value": True},
            {"role": "AXTextArea", "frame": [460, 720, 740, 40], "focused": False,
             "has_value": True}]})
        self.assertEqual((out["elements"], out["windows"], out["frontmost"]), (7, 1, False))

    def test_label_free_with_hostile_roles_and_frames(self):
        t = box_tree()
        t["elements"][1]["role"] = GEORGIAN          # a label where a role should be
        t["elements"][2]["role"] = "AXGroup\n" + PHONE_LABEL
        t["elements"][4]["role"] = "AXNika"  # AX-shaped, but no role (REQ 7)
        t["elements"][0]["size"] = [float("nan"), 800]
        out = ax.shape(t, None)
        self.assertEqual(out["box_ancestry"][0]["chain"], ["other", "other", "AXWindow"])
        self.assertEqual(out["box_ancestry"][1]["chain"],
                         ["AXScrollArea", "other", "other", "AXWindow"])
        self.assertEqual(out["window_frames"], [None])
        blob = json.dumps(out, ensure_ascii=False)
        for secret in (GEORGIAN, PHONE_LABEL, MESSAGE, "999", "Gamarjoba", "AXNika"):
            self.assertNotIn(secret, blob)

    def test_a_missing_ancestor_reads_other_and_a_bad_path_gives_no_chain(self):
        t = box_tree()
        del t["elements"][2]  # [0, 0, 0] not in the snapshot
        t["elements"][-1]["path"] = PHONE_LABEL
        out = ax.shape(t, None)
        self.assertEqual(out["box_ancestry"], [
            {"window": 0, "depth": 3, "chain": ["other", "AXSplitGroup", "AXWindow"],
             "window_frame": [0, 25, 1200, 800]},
            {"window": None, "depth": 0, "chain": [], "window_frame": None}])

    def test_bool_and_negative_indices_are_not_a_path(self):
        for bad in ([True, 0], [0, -1], [], [0, 1.5], None):
            with self.subTest(bad=bad):
                t = box_tree()
                t["elements"][3]["path"] = bad
                self.assertEqual(ax.shape(t, None)["box_ancestry"][0],
                                 {"window": None, "depth": 0, "chain": [], "window_frame": None})

    def test_caps_on_ancestors_boxes_and_windows(self):
        deep = [0] + [0] * 60
        els = [ph.el("AXGroup", 0, 0, 10, 10, path=deep[:i]) for i in range(1, len(deep))]
        els.append(ph.el("AXTextField", 0, 0, 10, 10, path=deep))
        els += [ph.el("AXTextArea", 0, 0, 10, 10, path=[1, i]) for i in range(12)]
        els += [ph.el("AXWindow", 0, 0, 10, 10, path=[w]) for w in range(1, 9)]
        out = ax.shape({"ok": True, "windows": 9, "elements": els}, None)
        first = out["box_ancestry"][0]
        self.assertEqual(first["depth"], 60)
        self.assertEqual(len(first["chain"]), ax.SHAPE_CHAIN)
        self.assertEqual(ax.SHAPE_CHAIN, 40)
        self.assertEqual(len(out["box_ancestry"]), ax.SHAPE_BOXES)
        self.assertEqual(len(out["window_frames"]), ax.SHAPE_WINDOWS)
        self.assertEqual(ax.SHAPE_WINDOWS, 4)

    def test_a_failed_snapshot_gives_empty_lists(self):
        out = ax.shape({"ok": False, "error": "no_accessibility"}, None)
        self.assertEqual((out["window_frames"], out["box_ancestry"]), ([], []))

    def test_a_malformed_element_never_raises(self):
        t = box_tree()
        t["elements"].insert(1, "not a dict")
        t["elements"].insert(1, {"path": [0, 0, 0, 0, 0, 0], "role": "AXTextField", "pos": 5})
        out = ax.ancestry_shape(t)
        self.assertEqual(out["box_ancestry"][0]["chain"][-1], "AXWindow")
        self.assertEqual(ax.ancestry_shape({"ok": True, "elements": "x"}),
                         {"window_frames": [], "box_ancestry": []})
        self.assertEqual(ax.ancestry_shape(None), {"window_frames": [], "box_ancestry": []})


class OneRoleNotionTest(unittest.TestCase):
    """Fourth pass REQ 10: every site that writes a role or subrole uses the fixed sets
    (AX_ROLES, AX_SUBROLES). An unrecognised one arrives as "other", never as a value the board's
    fence would drop, so "a role we have no name for" never reads like "no role here"."""

    UNKNOWN = ("AXNika", "AXEL", "AXA", "AXFancyNewRole")

    def native(self, role):
        class Native:
            def whatsapp_pid(self):
                return 7

            def chain_shape(self, pid, path):
                return {"levels": [{"level": 0, "role": role, "actions": [], "lists": {}}],
                        "hidden": False}
        return Native()

    def test_a_level_role_outside_the_set_reads_other(self):
        for role in self.UNKNOWN:
            with self.subTest(role=role):
                out = ax.shape(box_tree(), [0, 0, 0, 0], native=self.native(role))
                self.assertEqual(out["levels"][0]["role"], "other")
        out = ax.shape(box_tree(), [0, 0, 0, 0], native=self.native("AXCell"))
        self.assertEqual(out["levels"][0]["role"], "AXCell")

    def test_a_box_role_outside_the_set_reads_other(self):
        # a box is found by TEXT_ROLES first, so only a known role is ever a box; the census
        # still maps through the set, so the rule is one rule
        self.assertEqual(ax._ax_role("AXNika"), "other")
        out = ax.shape(box_tree(), None)
        self.assertEqual([b["role"] for b in out["text_boxes"]["boxes"]],
                         ["AXTextField", "AXTextArea"])

    def button_row(self, sub):
        t = box_tree()
        t["elements"].append({"path": [0, 0, 1, 1], "role": "AXButton", "subrole": sub,
                              "pos": [1170, 725], "size": [30, 30]})
        d = ax.send_button_diag(t, t["elements"][6])
        return d["row_buttons"][0]

    def test_a_button_subrole_outside_the_set_reads_other(self):
        for sub in self.UNKNOWN:
            with self.subTest(sub=sub):
                self.assertEqual(self.button_row(sub)["subrole"], "other")
        self.assertEqual(self.button_row("AXToggle")["subrole"], "AXToggle")
        self.assertIsNone(self.button_row(None)["subrole"])  # no subrole stays no subrole
        self.assertEqual(self.button_row(GEORGIAN)["subrole"], "other")

    def test_the_loose_pattern_names_no_role_or_subrole_anywhere(self):
        import inspect
        src = inspect.getsource(ax)
        self.assertNotIn('_ax_name(raw.get("role"))', src)
        self.assertNotIn('_ax_name(b.get("role"))', src)
        self.assertNotIn("_ROLE.match(sub)", src)


class InFrontWa(Wa):
    """Wa with WhatsApp already in front, so already_open has nothing to raise (ruling B of
    D-2026-11-10-06): "asks WhatsApp for nothing more" stays true of the open chat itself."""

    def ax_snapshot(self):
        t = super().ax_snapshot()
        t["frontmost"] = True
        return t


class AlreadyOpenShapeTest(unittest.TestCase):
    """REQ 2 and 3: the shape is also recorded when already_open wins, label-free, and the
    ladder does exactly what it did before."""

    def test_already_open_records_the_shape(self):
        ops = Wa()
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        st = step(res, "open_chat")
        self.assertEqual(st["how"], "already_open")
        self.assertEqual(st["shape"]["text_boxes"]["count"], 1)
        self.assertEqual(st["shape"]["window_frames"], [[0, 0, 1200, 800]])
        self.assertEqual(st["shape"]["box_ancestry"],
                         [{"window": 0, "depth": 2, "chain": ["AXGroup", "AXWindow"],  # ph.good_tree's pane (scroll fix)
                           "window_frame": [0, 0, 1200, 800]}])
        self.assertEqual((st["shape"]["levels"], st["shape"]["hidden"]), ([], None))
        blob = json.dumps(st["shape"], ensure_ascii=False)
        for secret in (ph.HEADER, ph.DIGITS, "WhatsApp"):
            self.assertNotIn(secret, blob)

    def test_already_open_asks_whatsapp_for_nothing_more(self):
        # read from the snapshot already taken: no extra snapshot, no native shape call, no act
        seen = []
        real = ax.shape

        def spy(snap, path, native=None):
            seen.append(path)
            return real(snap, path, native=native)
        ops = InFrontWa()
        with mock.patch.object(ax, "shape", spy):
            run(ops)
        self.assertEqual(seen, [None])
        names = [c if isinstance(c, str) else c[0] for c in ops.calls]
        self.assertEqual(names[:4], ["app_running", "db_baseline", "ax_snapshot", "recent_tail"])
        for act in ("ax_shape", "open_url", "make_frontmost", "row_act", "select_child",
                    "click_row"):
            self.assertNotIn(act, names)

    def test_a_failing_shape_does_not_change_the_outcome(self):
        ops = Wa()
        with mock.patch.object(ax, "shape", side_effect=RuntimeError(PHONE_LABEL)):
            res = run(ops)
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"), res)
        st = step(res, "open_chat")
        self.assertEqual(st["shape"], {})
        self.assertNotIn(PHONE_LABEL, json.dumps(res, ensure_ascii=False))

    def test_the_url_rung_winning_still_records_no_shape(self):
        st = step(run(Wa(open=False)), "open_chat")
        self.assertEqual(st["how"], "url")
        self.assertNotIn("shape", st)


if __name__ == "__main__":
    unittest.main()
