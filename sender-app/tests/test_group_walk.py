"""The New group walk (make-groups Task 2), on the scripted screens of picker_fake. Ported from
the Kestrel board (whatsapp-board efb0885: tests/test_measure_picker.py, test_measure_picker_row.py
and test_create_test_group.py, less the test gate, the plan file, the command line and the
capture modes), plus the Lessons changes: 1 to 9 members, the dry stop, nothing pressed after
Create, number_not_found. No test touches AX, keys or WhatsApp."""
import helpers  # noqa: F401  sets the fake HOME before anything else runs
import json
import re
import unittest
from pathlib import Path

from sender import group_create as ct
from sender import group_walk as tool
from picker_fake import (CreateFake, FIELD, Fake, NUMBER, OTHER, ROW, S, SECRET, SUBJECT, chip,
                         el, presses, rows, run, screens)



class PickerRoundTest(unittest.TestCase):
    def test_raise_uses_only_the_frontmost_rung_before_step_1(self):
        n = Fake()
        out = run(n)
        self.assertEqual(n.calls[1], ("make_frontmost",),
                         "picker round: the raise is not the first call after the pid check")
        self.assertEqual(out["steps"][0]["used"], "frontmost")
        src = Path(tool.__file__).read_text()
        for word in ("subprocess", "NSWorkspace", "LaunchServices", "os.system", "\"open\"",
                     "'open'", "/usr/bin/open", "reopen"):
            self.assertNotIn(word, src, f"picker round: tool B source mentions {word}")

        class Ax:
            calls = []

            def whatsapp_pid(self):
                return 7

            def make_frontmost(self, pid):
                self.calls.append(("make_frontmost", pid))
                return "ok", "frontmost", True

            def __getattr__(self, name):
                raise AssertionError(f"picker round: the raise touched axnative.{name}")
        rn = tool.RealNative.__new__(tool.RealNative)
        rn.ax = Ax()
        self.assertEqual(rn.make_frontmost(), ("ok", "frontmost", True))
        self.assertEqual(Ax.calls, [("make_frontmost", 7)],
                         "picker round: the raise did not go through axnative.make_frontmost")

    def test_sheets_with_flow_features_are_not_alerts(self):
        _w, _c, sc = screens()
        self.assertEqual(tool.flow_sheet(sc["newchat"])[0], "new_chat",
                         "picker round: the New chat sheet read as an alert")
        self.assertEqual(tool.flow_sheet(sc["picker"])[0], "picker",
                         "picker round: the picker sheet read as an alert")
        self.assertEqual(tool.flow_sheet(sc["main"])[0], "none")
        alert = [el("AXSheet", [0, 20], [600, 300, 300, 200]),
                 el("AXButton", [0, 20, 0], [610, 450, 80, 30], desc="Cancel"),
                 el("AXButton", [0, 20, 1], [700, 450, 80, 30], desc="Discard")]
        self.assertEqual(tool.flow_sheet(sc["main"] + alert)[0], "alert")
        self.assertEqual(tool.flow_sheet(sc["picker"] + alert)[0], "alert",
                         "picker round: a second sheet over the picker was not an alert")
        no_next = [x for x in sc["picker"] if x.get("desc") != "‎Next"]
        self.assertEqual(tool.flow_sheet(no_next)[0], "alert",
                         "picker round: a sheet without Next read as the picker")

    def test_backout_order_picker_back_then_close_then_no_sheet(self):
        n = Fake()
        out = run(n)
        back = [(c[1], c[2]) for c in presses(n)][4:]
        self.assertEqual(back, [(tuple(S + [0, 0, 0]), "name_back"),
                                (tuple(S + [0, 0, 0]), "picker_back"),
                                (tuple(S + [0, 0, 1]), "sheet_close")],
                         "picker round: the back out order is not name back, New chat back, "
                         "then close")
        self.assertEqual(out["result"], "ok", json.dumps(out["steps"])[:500])
        self.assertEqual((n.screen, out["backout"], out["flow_open"]), ("main", "ok", False))
        self.assertTrue(out["steps"][-1]["main_window"])

    def test_backout_alert_presses_nothing_in_it(self):
        n = Fake()
        alert = [el("AXSheet", [0, 20], [600, 300, 300, 200]),
                 el("AXButton", [0, 20, 0], [610, 450, 80, 30], desc="Cancel")]
        n.screens["newchat"] = n.screens["newchat"] + alert
        n.GO = {**Fake.GO, ("found", tuple(S + [0, 0, 0])): "newchat"}
        n.screens["found"] = n.screens["found"]
        out = run(n)
        self.assertFalse([c for c in presses(n) if c[1][:2] == (0, 20)],
                         "picker round: pressed inside an alert")
        self.assertEqual(out["result"], "screen_not_reached")
        self.assertEqual((out["stopped_at"], out["backout"]), (2, "backout_alert"),
                         "picker round: an alert did not stop the back out")

    def test_only_the_one_result_row_is_pressed(self):
        n = Fake()
        out = run(n)
        self.assertTrue(out["rows_readable"], json.dumps(out.get("rows_by_read")))
        rules = [c[2] for c in presses(n)]
        self.assertEqual(rules, ["new_chat", "new_group", "picker_text", "next", "name_back",
                                 "picker_back", "sheet_close"],
                         "select round: a press beyond the allowed controls")
        row_paths = {tuple(x["path"]) for x in n.screens["found"] if x["role"] == "AXGroup"
                     and x["path"][:len(ROW) - 1] == list(ROW[:-1])}
        in_rows = [c[1] for c in presses(n) if any(c[1][:len(r)] == r for r in row_paths)]
        self.assertEqual(in_rows, [ROW + (0,)],
                         "select round: pressed in the rows other than the one result row's "
                         "own text, or twice")
        self.assertEqual(tool.STEP_PRESS, {2: ("new_chat",), 3: ("new_group",),
                                           5: ("picker_text",), 6: ("next",),
                                           7: ("name_back", "picker_back", "picker_cancel",
                                               "discard", "sheet_close")})

    def test_reads_count_rows_label_free(self):
        n = Fake()
        out = run(n)
        m = [s for s in out["steps"] if s["step"] == 4][0]
        self.assertTrue(m["search_changed"])
        r = m["reads"]
        self.assertEqual((r["snapshot"]["rowlike"], r["deep"]["rowlike"], r["hit"]["rowlike"]),
                         (1, 1, 1), "picker round: a read missed the one row")
        self.assertEqual({a["attr"] for a in r["attrs"]}, set(tool.LIST_ATTRS))
        self.assertNotIn("wake", m, "picker round: woke although the search changed the sheet")
        blob = json.dumps(out, ensure_ascii=False)
        for s in ("Zurabsecret", "Kvaratsecret", "555711", "Not selected", "Frequently"):
            self.assertNotIn(s, blob, f"picker round: label text {s!r} in the output")

    def test_hit_testing_never_clicks(self):
        n = Fake()
        run(n)
        i = n.calls.index(("hit_test", 75))
        self.assertEqual([c[1:] for c in n.calls[i:] if c[0] == "press"][:1],
                         [(ROW + (0,), "picker_text")],
                         "picker round: a press came from the hit test")
        src = Path(tool.__file__).read_text()
        body = src[src.index("    def hit_test"):src.index("    def focused_is")]
        for word in ("PerformAction", "CGEvent", "post_click", "SetAttributeValue", "post_keys"):
            self.assertNotIn(word, body, f"picker round: hit_test calls {word}")

    def test_wake_goes_only_to_a_proven_search_field(self):
        field = tuple(S + [0, 0, 3])
        n = Fake(focused=False, search_works=False)
        out = run(n)
        m = [s for s in out["steps"] if s["step"] == 4][0]
        self.assertFalse(m["search_changed"])
        self.assertEqual(m["wake"], "skipped_not_focused")
        self.assertNotIn("wake_search", {c[0] for c in n.calls},
                         "picker round: woke a field not proven focused")
        n = Fake(focused=True, search_works=False)
        out = run(n)
        m = [s for s in out["steps"] if s["step"] == 4][0]
        self.assertEqual([c for c in n.calls if c[0] in ("focused_is", "wake_search")],
                         [("focused_is", field), ("wake_search", field)],
                         "picker round: the wake did not follow the focus proof on the field")
        self.assertTrue(m["changed_after_wake"])
        self.assertEqual(m["reads_after_wake"]["snapshot"]["rowlike"], 1)

    def test_real_wake_never_presses_an_unfocused_field(self):
        posted, pressed = [], []

        class Ax:
            def whatsapp_pid(self):
                return 7

            def attr(self, e, name):
                return {"AXRole": "AXTextField", "AXFocused": False}[name]

            def read_text_box(self, e):
                return {"value": NUMBER}

            def wake_element(self, el, check, role, read, focused, press, post, sleep):
                from sender import axnative
                return axnative.wake_element(el, check, role, read, focused,
                                             lambda e: pressed.append(e) or press(e), post, sleep)

            def post_keys(self, pid, keys):
                posted.append(keys)
                return True

            def at_path(self, pid, path, fn):
                return fn(object())
        rn = tool.RealNative.__new__(tool.RealNative)
        rn.ax = Ax()
        self.assertEqual(rn.wake_search([0, 1], NUMBER), "focus_failed")
        self.assertEqual(posted, [], "picker round: keys went to a field that was not focused")


class KeptChecksTest(unittest.TestCase):
    def test_refuses_when_whatsapp_not_running(self):
        n = Fake(pid=None)
        self.assertEqual(run(n)["result"], "whatsapp_not_running")
        self.assertEqual(n.calls, [("pid",)])

    def test_group_count_rise_is_a_failure(self):
        self.assertEqual(run(Fake(), ids=({1, 2}, {2, 3}))["result"], "FAILURE_group_count_rose")

    def test_native_calls_stay_in_the_allowed_set(self):
        n = Fake(focused=True, search_works=False)
        run(n)
        self.assertLessEqual({c[0] for c in n.calls}, {
            "pid", "make_frontmost", "snapshot", "press", "set_value", "sleep", "deep_snapshot",
            "attr_lists", "hit_test", "focused_is", "wake_search"})
        src = Path(tool.__file__).read_text()
        self.assertEqual(src.count("post_keys"), 1, "picker round: keys posted outside the wake")
        for word in ("CGEvent", "post_click", "Return", "Escape"):
            self.assertNotIn(word, src, f"picker round: tool B source mentions {word}")


def real_rows():
    """The picker's band as the kept outline has it (step 3, i 19 to 33): a plain AXGroup, two
    section headings each holding an inner heading, and rows between and after them, each an
    AXGroup 448 x 44 holding one AXStaticText of the same frame, no table or list anywhere."""
    g = S + [0, 1]
    out = [el("AXGroup", g, [516, 269, 480, 581])]
    for k, (hy, ys) in enumerate(((270, (302, 346, 390)), (450, (482, 526, 570)))):
        h = g + [4 * k]
        out += [el("AXHeading", h, [532, hy, 448, 32], desc="Section"),
                el("AXHeading", h + [0], [552, hy + 8, 408, 16], desc="Section")]
        for j, y in enumerate(ys):
            r = g + [4 * k + 1 + j]
            out += [el("AXGroup", r, [532, y, 448, 44], value="Not selected", desc=SECRET,
                       help="Double tap to select"),
                    el("AXStaticText", r + [0], [532, y, 448, 44], value="Not selected",
                       desc=SECRET, help="Double tap to select")]
    return out


class PortedChecksTest(unittest.TestCase):
    def test_window_close_button_is_never_the_back_out(self):
        n = Fake()
        n.close_win = el("AXButton", [0, 4], [18, 51, 16, 16], subrole="AXCloseButton",
                         desc="close")
        out = run(n)
        self.assertEqual((out["result"], out["backout"]), ("ok", "ok"),
                         "picker round: a labelled window close button broke the back out")
        self.assertNotIn((0, 4), {c[1] for c in presses(n)})
        n.calls = []
        w = tool.Walk(n)
        self.assertEqual(w.press(7, "sheet_close", n.close_win, [n.close_win]), "press_denied")
        self.assertEqual(presses(n), [],
                         "picker round: the back out pressed the window's close button")

    def test_step_2_screen_ignored_stops_at_step_2(self):
        for name, lands in (("wrong sheet", "picker"), ("no sheet", "main")):
            with self.subTest(case=name):
                n = Fake()
                n.GO = {**Fake.GO, ("main", (0, 1)): lands}
                out = run(n)
                self.assertEqual((out["stopped_at"], out["result"]), (2, "screen_not_reached"),
                                 "picker round: step 2 went on without the New chat sheet")
                self.assertNotIn("set_value", {c[0] for c in n.calls})
                self.assertEqual([c[2] for c in presses(n)][:1], ["new_chat"])

    def test_step_3_screen_ignored_stops_at_step_3(self):
        n = Fake()
        n.GO = {k: v for k, v in Fake.GO.items() if v != "picker"}
        out = run(n)
        self.assertEqual((out["stopped_at"], out["result"]), (3, "screen_not_reached"),
                         "picker round: step 3 went on without the picker sheet")
        self.assertNotIn("set_value", {c[0] for c in n.calls},
                         "picker round: searched on a screen that is not the picker")
        self.assertEqual(out["backout"], "ok")

    def test_unknown_label_on_a_main_window_button_is_shape_only(self):
        n = Fake()
        n.screens["main"] = n.screens["main"] + [
            el("AXButton", [0, 3], [620, 40, 200, 28], desc=SECRET, title=SECRET)]
        out = run(n)
        one = [s for s in out["steps"] if s["step"] == 1][0]["outline"]
        btn = [r for r in one if r["frame"] == [620, 40, 200, 28]][0]
        self.assertNotIn("labels", btn, "picker round: an unknown label on a main window "
                                        "button was kept")
        self.assertEqual(btn["shape"]["fields"], ["title", "desc"])
        self.assertIn("labels", [r for r in one if r["frame"] == [500, 40, 28, 28]][0])
        blob = json.dumps(out, ensure_ascii=False)
        for s in ("Zurabsecret", "Kvaratsecret"):
            self.assertNotIn(s, blob, f"picker round: label text {s!r} in the output")


IME = [el("AXWindow", [5], [427, 814, 84, 77]),
       el("AXButton", [5, 0], [456, 841, 27, 23], desc="com.apple.keylayout.US",
          identifier="InputSource")]


class InputSourceWindowTest(unittest.TestCase):
    """Make-groups first real tap (Air): macOS's input source bubble, a small window holding
    one button with identifier InputSource, shows as WhatsApp's own window; it is not an
    alert."""

    def test_bubble_alone_is_ignored(self):
        _w, _c, sc = screens(v27=True)
        self.assertEqual(tool.flow_sheet(sc["main"] + IME)[0], "none")
        self.assertEqual(tool.flow_sheet(sc["picker"] + IME)[0], "picker")

    def test_bubble_with_anything_else_is_still_an_alert(self):
        _w, _c, sc = screens(v27=True)
        more = IME + [el("AXButton", [5, 1], [470, 841, 27, 23], desc="OK")]
        self.assertEqual(tool.flow_sheet(sc["main"] + more)[0], "alert")
        other = [dict(IME[0]), dict(IME[1], identifier="Other")]
        self.assertEqual(tool.flow_sheet(sc["main"] + other)[0], "alert")

    def test_walk_runs_with_the_bubble_up(self):
        f = CreateFake(v27=True)
        f.screens = {k: v + IME for k, v in f.screens.items()}
        _, out = go(f, dry=True)
        self.assertEqual(out["result"], "ok", out)
        self.assertEqual(f.create_calls, 0)


class OutlineWordsTest(unittest.TestCase):
    def test_headings_and_buttons_keep_only_known_words(self):
        """27.1.19 run 5: a button and a heading under the one result row could not be told
        apart from contacts. Headings and buttons now keep their known UI words (identifier
        split into words); a name's words become lengths."""
        els = [el("AXWindow", [0], [0, 33, 1512, 949], title="WhatsApp"),
               el("AXHeading", [0, 1], [10, 10, 100, 20], desc="\u200eMore"),
               el("AXButton", [0, 2], [10, 40, 400, 40], desc="\u200eAdd contact",
                  identifier="WAContactPickerAddContactCell-42"),
               el("AXButton", [0, 3], [10, 90, 400, 40], desc=SECRET)]
        o = tool.outline({"elements": els})["outline"]
        self.assertEqual(o[1]["words"], {"desc": ["more"]})
        self.assertEqual(o[2]["words"], {"desc": ["add", "contact"],
                                         "identifier": [9, "picker", "add",
                                                        "contact", "cell", 2]})
        self.assertEqual(o[3]["words"], {"desc": [len("zurabsecret"), len("kvaratsecret")]})
        blob = json.dumps(o, ensure_ascii=False)
        for w in ("Zurabsecret", "Kvaratsecret", "zurabsecret"):
            self.assertNotIn(w, blob)


class RowShapeTest(unittest.TestCase):
    def test_reads_count_the_real_row_shape(self):
        _w, _c, sc = screens()
        els = [x for x in sc["picker"] if x["role"] != "AXHeading" or x["path"] != S + [0, 0, 1]]
        els += real_rows()
        sheet, field = els[0], [x for x in els if x["role"] == "AXTextField"][0]
        self.assertEqual(tool.flow_sheet(els)[0], "picker")
        groups = [x for x in els if x["role"] == "AXGroup" and x["size"] == [448, 44]]
        self.assertEqual(len(groups), 6)
        self.assertFalse([x for x in groups if tool.in_list(x, els)],
                         "picker round: a fixture row sits inside a table or list")
        b = tool.band(els, sheet, field)
        got = tool.summary(tool.inside(els, sheet), b)
        self.assertEqual(got["rowlike_roles"], ["AXGroup", "AXStaticText"],
                         "picker round: the AXGroup + AXStaticText row shape is not counted")
        self.assertEqual(got["rowlike"], 6,
                         "picker round: the reads did not count the six real rows")
        self.assertEqual(got["rowlike_frames"], sorted(tool.frame(x) for x in groups))


class LiveRecheckTest(unittest.TestCase):
    def test_live_press_rechecks_role_and_label(self):
        class FakeAx:
            AX_OK = 0

            def __init__(self, rec):
                self.rec, self.performed = rec, []

            def _libs(self):
                lib = type("L", (), {})()
                lib.AXUIElementPerformAction = lambda e, a: self.performed.append(a) or 0
                return None, lib

            def _element(self, e, path):
                return dict(self.rec, path=path)

            def action_names(self, e):
                return ["AXPress"]

            def cfstr(self, s):
                return s

            def whatsapp_pid(self):
                return 1

            def at_path(self, pid, path, fn):
                return fn(object())
        cases = (({"role": "AXStaticText", "desc": "New group"}, "AXButton", "role_changed"),
                 ({"role": "AXButton", "desc": SECRET}, "AXButton", "control_changed"),
                 ({"role": "AXButton", "desc": "‎New group"}, "AXButton", "ok"))
        for rec, role, want in cases:
            with self.subTest(want=want):
                rn = tool.RealNative.__new__(tool.RealNative)
                rn.ax = FakeAx(rec)
                rn._children = lambda x, held: []
                rn._release = lambda held: None
                self.assertEqual(rn.press([0, 1], role, "new_group"), want,
                                 f"picker round: the live re-check missed {want}")
                self.assertEqual(rn.ax.performed, ["AXPress"] if want == "ok" else [])


# ---- live picker run 2 (2026-10-31), from test_measure_picker_row.py ----
UNSEL, SEL = "State: not selected", "State: selected"  # 19 characters unselected, as run 2
HELP = "Contacts on Whatsapp"  # 20 characters, as run 2


def run2_list(n_rows, heading=True, state=UNSEL, top=270):
    out = []
    if heading:
        out += [el("AXHeading", S + [0, 1, 0, 0, 0], [532, top, 448, 32], desc=HELP),
                el("AXHeading", S + [0, 1, 0, 0, 0, 0], [552, top + 8, 408, 16], desc=HELP)]
    for i in range(n_rows):
        y = top + 32 + 43 * i
        out += [el("AXGroup", S + [0, 1, 0, 0, 1 + i], [532, y, 448, 43], value=state,
                   desc="Abc", help=HELP),
                el("AXStaticText", S + [0, 1, 0, 0, 1 + i, 0], [532, y, 448, 43], value=state,
                   desc="Abc", help=HELP)]
    return out


CLEAR = el("AXButton", S + [0, 0, 4], [956, 230, 16, 16], desc="Clear text")


class Run2Fake(Fake):
    """The picker as run 2 read it: the typed field keeps only its value, the clear button
    shows, the count reads 0/1,023."""

    def __init__(self, rows=1, heading=True, **kw):
        super().__init__(**kw)
        head = [x for x in self.screens["picker"] if tuple(x["path"]) != FIELD
                and x["path"][:len(S) + 2] != S + [0, 1]]  # the base list (was S + [1]: kept
        # its heading at y 270 above the chip, closing the strip; the fake was wrong)
        head = [dict(x, desc="Add members 0/1,023") if x["role"] == "AXHeading" else x
                for x in head]
        sel = [dict(x, desc="Add members 1/1,023") if x["role"] == "AXHeading" else x
               for x in head]
        field = next(x for x in self.screens["picker"] if tuple(x["path"]) == FIELD)
        self.screens["picker"] = head + [field]
        self.screens["found"] = head + [field, CLEAR] + run2_list(rows, heading)
        self.screens["selected"] = sel + [field, CLEAR, chip("Abc")] + run2_list(
            rows, heading, SEL, top=365)

    def snapshot(self):
        s = super().snapshot()
        if self.field_value is not None and self.screen in self.PICKERS:
            # Only a field holding text loses its description (run 2).
            s["elements"] = [{k: v for k, v in x.items() if k != "desc"}
                             if tuple(x["path"]) == FIELD else x for x in s["elements"]]
        return s


def step(out, n):
    """The first record of step n, or an empty one (the walk stopped earlier)."""
    return next((s for s in out.get("steps", []) if s["step"] == n), {"code": None})


class Run2RowTest(unittest.TestCase):
    def test_run2_typed_field_is_the_search_field_only_by_the_typed_value(self):
        f = el("AXTextField", list(FIELD), [528, 220, 456, 36], value=NUMBER)
        self.assertEqual(tool.search_field([f], typed=NUMBER)[1], "ok",
                         "run 2: the typed field is not taken as the search field")
        self.assertEqual(tool.search_field([f])[1], "control_not_found",
                         "run 2: a field with a value and no description taken untyped")
        other = dict(f, value=NUMBER + "9")
        self.assertEqual(tool.search_field([other], typed=NUMBER)[1], "control_not_found",
                         "run 2: a field holding other text taken as the search field")

    def test_run2_one_row_is_selected_and_the_walk_reaches_next(self):
        n = Run2Fake()
        out = run(n)
        self.assertEqual(step(out, 4)["code"], "ok",
                         "run 2: the typed picker is not recognised at step 4")
        s5 = step(out, 5)
        self.assertEqual((s5["code"], s5.get("rows_found"), s5.get("count_before"),
                          s5.get("count_after"), s5.get("chip_reads_row")),
                         ("ok", 1, 0, 1, True), "run 2: the one row is not selected")
        self.assertEqual(step(out, 6)["code"], "ok", "run 2: Next or the name step missed")
        self.assertEqual([c[2] for c in presses(n)],
                         ["new_chat", "new_group", "picker_text", "next", "name_back",
                          "picker_back", "sheet_close"], "run 2: presses differ")
        self.assertEqual([c[1] for c in presses(n) if c[2] == "picker_text"], [ROW + (0,)],
                         "run 2: the press did not land on the row's own text child")
        self.assertEqual((out["backout"], out["flow_open"]), ("ok", False),
                         "run 2: the back out did not reach the main window")

    def _nothing_selected(self, n, code):
        out = run(n)
        self.assertEqual(step(out, 4)["code"], "ok", f"{code}: step 4 not recognised")
        self.assertEqual(step(out, 5)["code"], code, f"{code}: wrong step 5 outcome")
        self.assertNotIn("picker_text", [c[2] for c in presses(n)],
                         f"{code}: a row was pressed")
        self.assertEqual((out["backout"], out["flow_open"]), ("ok", False),
                         f"{code}: the back out did not reach the main window")

    def test_run2_two_rows_select_nothing(self):
        self._nothing_selected(Run2Fake(rows=2), "several_result_rows")

    def test_run2_heading_only_selects_nothing(self):
        self._nothing_selected(Run2Fake(rows=0), "number_not_found")

    def test_run2_clear_button_only_selects_nothing(self):
        self._nothing_selected(Run2Fake(rows=0, heading=False), "number_not_found")


class V27PickerTest(unittest.TestCase):
    """WhatsApp 27.1.19 (the Air, make-groups live run 4): the picker's header has Cancel at the
    left instead of a back described New chat, a new heading and new search words."""

    def test_v27_picker_reads_as_picker(self):
        _w, _c, sc = screens(v27=True)
        self.assertEqual(tool.flow_sheet(sc["picker"])[0], "picker",
                         "27.1.19: the add members sheet did not read as the picker")
        found = [dict(x, value=NUMBER) if tuple(x["path"]) == FIELD else x for x in sc["found"]]
        self.assertEqual(tool.flow_sheet(found, NUMBER)[0], "picker")
        self.assertEqual(tool.flow_sheet(sc["selected"])[0], "picker")
        self.assertEqual(tool.flow_sheet(sc["newchat"])[0], "new_chat")

    def test_v27_search_field_found_by_its_words(self):
        _w, _c, sc = screens(v27=True)
        sheet = sc["picker"][0]
        f, code = tool.search_field(tool.inside(sc["picker"], sheet))
        self.assertEqual((code, tuple(f["path"])), ("ok", FIELD))

    def test_v27_count_reads_the_first_number(self):
        _w, _c, sc = screens(v27=True)
        self.assertEqual(tool.selected_count(sc["picker"], sc["picker"][0])[0], 0)
        self.assertEqual(tool.selected_count(sc["selected"], sc["selected"][0])[0], 1)

    def test_v27_cancel_on_the_right_or_without_next_is_not_the_picker(self):
        _w, _c, sc = screens(v27=True)
        right = [dict(x, pos=[880, 174]) if x.get("desc") == "\u200eCancel" else x
                 for x in sc["picker"]]
        right = [dict(x, pos=[700, 120]) if x.get("desc") == "\u200eNext" else x for x in right]
        self.assertEqual(tool.flow_sheet(right)[0], "alert",
                         "27.1.19: a Cancel on the header's right read as the picker's exit")
        no_next = [x for x in sc["picker"] if x.get("desc") != "\u200eNext"]
        self.assertEqual(tool.flow_sheet(no_next)[0], "alert")
        both = sc["picker"] + [el("AXButton", S + [0, 0, 4], [600, 174, 38, 36],
                                  desc="\u200eNew chat")]
        self.assertEqual(tool.control(both, both[0], "picker_back")[1], "ok",
                         "26.x back still comes first when both are there")

    def test_v27_walk_reaches_the_name_step_and_backs_out_with_cancel(self):
        for to, tail in (("main", ["picker_cancel"]), ("newchat", ["picker_cancel", "sheet_close"])):
            n = Fake(v27=True, cancel_to=to)
            out = run(n)
            self.assertEqual(out["result"], "ok", json.dumps(out["steps"])[-600:])
            self.assertEqual([c[2] for c in presses(n)],
                             ["new_chat", "new_group", "picker_text", "next", "name_back"] + tail)
            self.assertEqual((n.screen, out["backout"], out["flow_open"]), ("main", "ok", False))
            self.assertEqual(out["select"]["count_after"], 1)

    def test_v27_new_contact_button_is_not_a_row_and_never_pressed(self):
        _w, _c, sc = screens(v27=True)
        found = sc["found"]
        rows_, code = tool.result_rows(found, found[0])
        self.assertEqual((code, len(rows_)), ("ok", 1))
        other = [dict(x, desc="\u200eNew contacts list") if x.get("desc") == "\u200eNew contact"
                 else x for x in found]
        self.assertEqual(tool.result_rows(other, other[0])[1], "row_shape_unknown",
                         "only WhatsApp's exact New contact words are skipped")
        n = Fake(v27=True, cancel_to="newchat")
        run(n)
        self.assertNotIn(tuple(S + [0, 1, 0, 0, 21]), [c[1] for c in presses(n)])

    def test_v27_two_members_back_out_through_discard_once(self):
        from picker_fake import DISCARD_BTN
        for to in ("main", "newchat"):
            f, out = go(CreateFake(v27=True, cancel_to=to), dry=True)
            self.assertEqual(out["result"], "ok", out)
            self.assertEqual(f.screen, "main")
            rules = [c[2] for c in presses(f)]
            self.assertEqual(rules.count("discard"), 1)
            self.assertEqual(rules[rules.index("discard") - 1], "picker_cancel")
            self.assertIn(DISCARD_BTN, [c[1] for c in presses(f)])

    def test_discard_alert_not_pressed_unless_the_walk_just_pressed_cancel(self):
        f = CreateFake(v27=True)
        f.screen = "discard"
        w = tool.Walk(f)
        self.assertEqual(w.back_out(), "backout_alert")
        self.assertEqual(presses(f), [])

    def test_discard_alert_of_another_shape_is_not_pressed(self):
        from picker_fake import DISCARD_BTN
        for extra in ([el("AXButton", S + [5, 5], [600, 480, 122, 40], title="Invite")],
                      [el("AXButton", S + [0, 0, 7], [600, 200, 122, 40], desc="Something")],
                      [el("AXSheet", [0, 30], [100, 100, 50, 50])], "moved"):
            f = CreateFake(v27=True)
            if extra == "moved":
                f.screens["discard"] = [dict(f.screens["discard"][0], pos=[500, 164])] + \
                    f.screens["discard"][1:]
            else:
                f.screens["discard"] = f.screens["discard"] + extra
            f2, out = go(f, dry=True)
            self.assertEqual(out["backout"], "backout_alert", out)
            self.assertNotIn(DISCARD_BTN, [c[1] for c in presses(f2)])
        f = CreateFake(v27=True)
        f.screens["discard"] = [dict(x, title="\u200eDelete") if x.get("title") == "\u200eDiscard"
                                else x for x in f.screens["discard"]]
        _, out = go(f, dry=True)
        self.assertEqual(out["backout"], "backout_alert")

    def test_discard_pressed_at_most_once(self):
        f = CreateFake(v27=True)
        f.GO = {**f.GO, ("discard", tuple(S + [5, 4])): "discard"}
        _, out = go(f, dry=True)
        self.assertEqual(out["backout"], "backout_alert")
        self.assertEqual([c[2] for c in presses(f)].count("discard"), 1)

    def test_v27_create_dry_and_made(self):
        f, out = go(CreateFake(v27=True), dry=True)
        self.assertEqual(out["result"], "ok", out)
        self.assertEqual(f.create_calls, 0)
        self.assertEqual(f.screen, "main")
        f, out = go(CreateFake(v27=True))
        self.assertEqual(out["result"], "ok", out)
        self.assertEqual(f.create_calls, 1)
        self.assertEqual(out["backout"], "not_run_after_create")


# ---- the Create round, from test_create_test_group.py ----
START = 1_800_000_000
US, GE, TK = "+15550104434", "+999555010559", "+999555440205"
NAME = "Anna, Zermatt lessons"
PLAN = ct.Plan(NAME, (US, GE))


def group(pk, name, members=("a@lid", "b@s.whatsapp.net"), created=START, me="me@s"):
    phones = {"a@lid": ["+15550104434"], "b@s.whatsapp.net": ["+999555010559"],
              "x@lid": ["+15550001111"], me: ["+10000000000"]}
    ms = list(members) + [me]
    return {"pk": pk, "jid": "120363%012d@g.us" % pk, "name": name, "created": created,
            "creator": me, "owner": None, "creator_phones": ["+10000000000"],
            "members": ms, "active": {m: 1 for m in ms}, "phones": {m: phones[m] for m in ms}}


# Live run 1's shape (2026-11-01 08:17, pk 1695), invented JIDs, same forms and flags: the
# creator's own row in @lid form (active, admin), the two allowed members in @lid form, and the
# account itself again as an inactive phone JID that phones_of does not resolve.
SELF_LID, SELF_NUM = "111114485@lid", "+999500005006"
SELF_PJID = "999500005006@s.whatsapp.net"
M_GE, M_US = "222221216@lid", "333337058@lid"


def live1(pk=99, extra=(), creator=SELF_LID):
    rows = [(SELF_LID, 1, [SELF_NUM]), (M_GE, 1, ["+999555010559"]),
            (M_US, 1, ["+15550104434"]), (SELF_PJID, 0, [])] + list(extra)
    return {"pk": pk, "jid": "120363%012d@g.us" % pk, "name": NAME, "created": START,
            "creator": creator, "owner": None,
            "creator_phones": [SELF_NUM] if creator == SELF_LID else [],
            "members": [r[0] for r in rows], "active": {r[0]: r[1] for r in rows},
            "phones": {r[0]: r[2] for r in rows}}


OLD = group(7, "TEST group - Alex testing, ignore", created=START - 10 ** 6)


def reader(f, new=None, base=(OLD,)):
    new = new if new is not None else group(99, NAME)
    return lambda: {"groups": list(base) + ([new] if f.group_made else [])}


def go(f=None, new=None, read=None, plan=PLAN, dry=False, own_jid=SELF_PJID):
    """own_jid: config own_jid, the account's phone JID (live run 1's SELF_PJID; group()'s
    account row is self as the creator)."""
    f = f or CreateFake()
    return f, ct.create(f, read or reader(f, new), lambda: START, plan, dry, own_jid)


class CreateHappyTest(unittest.TestCase):
    def test_happy_path_one_create_and_db_proof(self):
        f, out = go()
        self.assertEqual(out["result"], "ok", out)
        self.assertEqual(f.create_calls, 1)
        self.assertEqual(out["db"]["pk"], 99)
        self.assertEqual(out["db"]["group_jid"], "120363000000000099@g.us")
        self.assertEqual(out["backout"], "not_run_after_create")
        self.assertIs(out["left_open"], False)
        self.assertEqual(set(out), KEYS)
        self.assertEqual([c for c in f.calls if c[0] == "press" and c[1] == ("main",)], [])
        self.assertIn(("set_value", SUBJECT), f.calls)
        self.assertIn(("wake_search", SUBJECT), f.calls)

    def test_source_has_no_sender_subprocess_or_open(self):
        src = Path(ct.__file__).read_text()
        self.assertNotRegex(src, r"(?m)^\s*(from|import)\s+sender")
        self.assertNotIn("subprocess", src)
        self.assertNotIn("/usr/bin/open", src)
        self.assertIsNone(re.search(r"(?<![.\w])open\(", src))

    def test_second_create_refused(self):
        w = ct.CreateWalk(CreateFake(), PLAN)
        self.assertEqual(w.walk_to_name(PLAN), {"stopped_at": None, "code": "ok"})
        self.assertEqual(w.press_create()["code"], "ok")
        self.assertEqual(w.press_create()["code"], "create_already_pressed")
        self.assertEqual(w.n.create_calls, 1)


class PressCreateGateTest(unittest.TestCase):
    E = {"path": [0], "role": "AXButton", "pos": [0, 0], "size": [1, 1]}

    def test_create_refused_unless_all_three_proven(self):
        for proven in (set(), {"member_1", "member_2"}, {"member_1", "name"},
                       {"member_2", "name"}):
            with self.subTest(proven=sorted(proven)):
                w = ct.CreateWalk(CreateFake(), PLAN)
                w.proven = set(proven)
                self.assertEqual(w.press_create()["code"], "create_not_proven")
                self.assertEqual(w.n.create_calls, 0)
                self.assertEqual(w.create_presses, 0)


class RefusalTest(unittest.TestCase):
    def assertRefused(self, out, f, code):
        self.assertEqual(out["result"], code)
        self.assertEqual(f.create_calls, 0)
        self.assertEqual([c for c in f.calls if c[0] in ("press", "set_value")], [])

    def test_not_frontmost(self):
        f = CreateFake()
        f.snapshot = lambda: {"frontmost": False, "elements": []}
        _, out = go(f)
        self.assertRefused(out, f, "not_frontmost")

    def test_name_already_used(self):
        f = CreateFake()
        _, out = go(f, read=lambda: {"groups": [OLD, group(5, NAME)]})
        self.assertRefused(out, f, "name_already_used")

    def test_old_test_group_does_not_trigger_refusal(self):
        self.assertIsNone(ct.refusal({"frontmost": True}, {"groups": [OLD]}, PLAN, SELF_PJID))

    def test_db_unreadable(self):
        f = CreateFake()
        _, out = go(f, read=lambda: None)
        self.assertRefused(out, f, "db_unreadable")


class StopTest(unittest.TestCase):
    def assertStop(self, out, f, code):
        self.assertEqual(out["result"], code, out)
        self.assertEqual(f.create_calls, 0)

    def test_member_2_count_stuck(self):
        f, out = go(CreateFake(stuck2=True))
        self.assertStop(out, f, "member_2_not_proven")

    def test_member_2_wrong_chip(self):
        f, out = go(CreateFake(chip2_value="Somebody Else"))
        self.assertStop(out, f, "member_2_not_proven")

    def test_member_2_two_new_chips(self):
        f, out = go(CreateFake(extra_chip=True))
        self.assertStop(out, f, "member_2_not_proven")

    def test_member_2_two_new_chips_same_count(self):
        f, out = go(CreateFake(stale_chip1=True))
        self.assertStop(out, f, "member_2_not_proven")
        st = [x for x in out["steps"] if x.get("code") == "member_2_not_proven"]
        self.assertEqual(len(st), 1, out)
        self.assertEqual((st[0]["count_after"], st[0]["chips"], st[0]["new_chips"]), (2, 2, 2))

    def test_readback_differs(self):
        f, out = go(CreateFake(readback="anna, zermatt lessons"))
        self.assertStop(out, f, "name_readback_mismatch")

    def test_wake_skipped_when_not_focused(self):
        f, out = go(CreateFake(focused=False, search_works=True))
        self.assertStop(out, f, "name_field_not_focused")
        self.assertNotIn(("wake_search", SUBJECT), f.calls)

    def test_create_with_no_new_group(self):
        f = CreateFake(creates_group=False)
        f, out = go(f)
        self.assertEqual(out["result"], "create_db_no_new_session")
        self.assertEqual(f.create_calls, 1)

    def test_db_name_mismatch(self):
        f, out = go(new=group(99, "Anna, Zermatt"))
        self.assertEqual(out["result"], "create_db_name_mismatch")

    def test_db_extra_member(self):
        f, out = go(new=group(99, NAME, members=("a@lid", "b@s.whatsapp.net", "x@lid")))
        self.assertEqual(out["result"], "create_db_members_mismatch")

    def test_db_missing_member(self):
        f, out = go(new=group(99, NAME, members=("a@lid",)))
        self.assertEqual(out["result"], "create_db_members_mismatch")

    def test_db_wrong_member_number(self):
        f, out = go(new=group(99, NAME, members=("a@lid", "x@lid")))
        self.assertEqual(out["result"], "create_db_members_mismatch")
        self.assertIs(out["db"]["members_equal"], False)

    def test_db_one_member_resolves_to_both_numbers(self):
        new = group(99, NAME, members=("a@lid", "b@s.whatsapp.net"))
        new["phones"]["a@lid"] = ["+15550104434", "+999555010559"]
        new["phones"]["b@s.whatsapp.net"] = []
        f, out = go(new=new)
        self.assertEqual(out["result"], "create_db_members_mismatch")
        self.assertIs(out["db"]["members_equal"], False)

    def test_db_not_fresh(self):
        f, out = go(new=group(99, NAME, created=START - 3600))
        self.assertEqual(out["result"], "create_db_not_fresh")

    def test_db_count_not_plus_one(self):
        f = CreateFake()
        state = {"n": 0}

        def read():
            state["n"] += 1
            extra = [group(99, NAME), group(98, "Other")] if f.group_made else []
            return {"groups": [OLD] + extra}
        _, out = go(f, read=read)
        self.assertEqual(out["result"], "create_db_count_not_plus_one")


class SelfAnyFormTest(unittest.TestCase):
    """Review M-3 as it happened in live run 1: the account itself in phone-JID form is self,
    never a third member; nobody else gets looser."""

    def proof(self, new):
        f, out = go(new=new)
        return out

    def test_live_run_1_shape_passes(self):
        out = self.proof(live1())
        self.assertEqual(out["result"], "ok", "live run 1 shape: %s" % out.get("db"))
        self.assertIs(out["db"]["members_equal"], True)
        self.assertEqual(out["db"]["self_rows"], 2)
        self.assertEqual(out["db"]["inactive_rows"], 0)  # the inactive row is self

    def test_inactive_phone_jid_not_creator_digits_stops(self):
        out = self.proof(live1(extra=[("999500009999@s.whatsapp.net", 0, [])]))
        self.assertEqual(out["result"], "create_db_members_mismatch",
                         "inactive stranger phone JID: %s" % out.get("db"))

    def test_inactive_phone_jid_creator_tail_only_stops(self):
        # same last 4 as the account, different number: digits must match whole
        out = self.proof(live1(extra=[("999511115006@s.whatsapp.net", 0, [])]))
        self.assertEqual(out["result"], "create_db_members_mismatch",
                         "same tail stranger: %s" % out.get("db"))

    def test_active_third_member_stops(self):
        out = self.proof(live1(extra=[("444440001@lid", 1, ["+15550001111"])]))
        self.assertEqual(out["result"], "create_db_members_mismatch",
                         "active third member: %s" % out.get("db"))

    def test_self_lid_and_phone_forms_pass_with_phone_creator(self):
        # creator recorded in phone-JID form: the @lid self row is self through phones_of,
        # the phone self row through JID equality
        g = live1(creator=SELF_PJID)
        g["active"][SELF_PJID] = 1
        out = self.proof(g)
        self.assertEqual(out["result"], "ok", "lid plus phone self forms: %s" % out.get("db"))
        self.assertEqual(out["db"]["self_rows"], 2)

    def test_self_by_phones_of_only(self):
        # creator JID is not a member row at all; the account's @lid row is self because its
        # numbers include the creator's resolved number
        g = live1()
        g["creator"] = "555550000@lid"
        g["creator_phones"] = [SELF_NUM]
        g["members"].remove(SELF_PJID)
        out = self.proof(g)
        self.assertEqual(out["result"], "ok", "self by phones_of: %s" % out.get("db"))
        self.assertEqual(out["db"]["self_rows"], 1)

    def test_self_by_jid_equality_only(self):
        # the creator's @lid row resolves to nothing and there is no phone form: self only
        # because its JID is the creator JID
        g = live1()
        g["creator_phones"], g["phones"][SELF_LID] = [], []
        g["members"].remove(SELF_PJID)
        out = self.proof(g)
        self.assertEqual(out["result"], "ok", "self by JID equality: %s" % out.get("db"))
        self.assertEqual(out["db"]["self_rows"], 1)

    def test_inactive_allowed_member_stops(self):
        g = live1()
        g["active"][M_GE] = 0
        out = self.proof(g)
        self.assertEqual(out["result"], "create_db_members_mismatch",
                         "inactive allowed member: %s" % out.get("db"))
        self.assertEqual(out["db"]["inactive_rows"], 1)

    def test_self_number_equal_to_an_allowed_member_stops(self):
        # config own_jid names an allowed member's number (create() refuses it before any
        # press, member_is_own_number); the proof alone still stops on the overlap
        g = live1()
        g["phones"][SELF_LID] = ["+999555010559"]
        g["members"].remove(SELF_PJID)
        p = ct.db_proof({"groups": [OLD]}, lambda: {"groups": [OLD, g]}, lambda s: None,
                        START, PLAN, "999555010559@s.whatsapp.net")
        self.assertEqual((p["ok"], p["code"]), (False, "create_db_members_mismatch"),
                         "self resolves to an allowed number: %s" % p)

    def test_no_creator_no_owner_self_known_from_own_jid(self):
        # make-groups Task 3: the account is known from config own_jid, not from the creator,
        # so a group with no creator or owner recorded still sets the account aside; without
        # own_jid it counts as a member and stops
        g = live1(creator=None)
        out = self.proof(g)
        self.assertEqual(out["result"], "ok", "no creator: %s" % out.get("db"))
        p = ct.db_proof({"groups": [OLD]}, lambda: {"groups": [OLD, g]}, lambda s: None, START,
                        PLAN, None)
        self.assertEqual((p["ok"], p["code"]), (False, "create_db_members_mismatch"), p)


class MemberDupesTest(unittest.TestCase):
    """Live send run 1 (2026-11-01 09:19, pk 1695): phones_of returned each non-self member's
    allowed number twice (two rows). The proof counts distinct numbers per member; two
    different numbers, none, or both members on one number still stop (brief 2026-11-01
    member dupes)."""

    def dupes(self, ge=("+999555010559", "+999555010559"), us=("+15550104434", "+15550104434")):
        g = live1()
        g["phones"][M_GE], g["phones"][M_US] = list(ge), list(us)
        g["phones"][SELF_LID] = [SELF_NUM, SELF_NUM]
        g["creator_phones"] = [SELF_NUM, SELF_NUM]
        return g

    def test_send_run_1_shape_with_duplicates_is_equal(self):
        g = self.dupes()
        equal, info, n = ct.members_proof(g, PLAN, SELF_PJID)
        self.assertIs(equal, True, "duplicate resolutions of one number: %s" % info)
        self.assertEqual((info["self_rows"], info["inactive_rows"], n), (2, 0, 2))

    def test_send_run_1_shape_with_duplicates_passes_db_proof(self):
        f, out = go(new=self.dupes())
        self.assertEqual(out["result"], "ok", "dupes db proof: %s" % out.get("db"))
        self.assertIs(out["db"]["members_equal"], True)

    def test_duplicates_do_not_change_self_numbers_or_is_self(self):
        g = self.dupes()
        mine = {ct.own_number(SELF_PJID)}
        self.assertEqual(mine, {SELF_NUM}, "own number from own_jid")
        self.assertEqual([m for m in g["members"] if ct.is_self(g, m, mine)],
                         [SELF_LID, SELF_PJID], "self rows with dupes")

    def test_member_with_two_different_numbers_stops(self):
        g = self.dupes(ge=("+999555010559", "+15550001111"))
        self.assertIs(ct.members_proof(g, PLAN, SELF_PJID)[0], False, "two different numbers on one member")
        g = self.dupes(ge=("+999555010559", "+999555010559", "+15550001111"))
        self.assertIs(ct.members_proof(g, PLAN, SELF_PJID)[0], False, "two different numbers, one repeated")

    def test_member_resolving_to_none_stops(self):
        g = self.dupes(ge=())
        self.assertIs(ct.members_proof(g, PLAN, SELF_PJID)[0], False, "member resolving to none")

    def test_both_members_on_the_same_allowed_number_stops(self):
        g = self.dupes(ge=("+15550104434", "+15550104434"))
        self.assertIs(ct.members_proof(g, PLAN, SELF_PJID)[0], False, "both members on one allowed number")
        f, out = go(new=g)
        self.assertEqual(out["result"], "create_db_members_mismatch",
                         "both on one number: %s" % out.get("db"))

class FakeLib:
    def __init__(self, rc=0):
        self.rc, self.performed = rc, []

    def AXUIElementPerformAction(self, el, action):
        self.performed.append((el, action))
        return self.rc


class FakeAx:
    AX_OK = 0

    def __init__(self, actions=("AXPress",), pid=4242, rc=0):
        self.lib, self.actions, self.pid, self.at = FakeLib(rc), list(actions), pid, []

    def _libs(self):
        return None, self.lib

    def cfstr(self, s):
        return "cf:" + s

    def action_names(self, el):
        return list(self.actions)

    def whatsapp_pid(self):
        return self.pid

    def at_path(self, pid, path, act):
        self.at.append((pid, tuple(path)))
        return act("EL")


CREATE_BTN = {"path": [0, 1, 2], "role": "AXButton", "desc": "‎Create", "title": None,
              "name": None, "value": None, "help": None, "pos": [500, 600], "size": [80, 30]}


class FakeReal:
    def __init__(self, live=None, **kw):
        self.ax, self.live = FakeAx(**kw), dict(CREATE_BTN if live is None else live)

    def live_els(self, el, path):
        return [dict(self.live)]


class NativePressCreateTest(unittest.TestCase):
    """Review I-1: the live re-check on the one Create press, and bind()'s own counter."""

    def press(self, real, expect="snap"):
        e = ct.expect_of(CREATE_BTN) if expect == "snap" else expect
        return ct.native_press_create(real, CREATE_BTN["path"], e)

    def test_create_button_pressed_once(self):
        r = FakeReal()
        self.assertEqual(self.press(r), "ok")
        self.assertEqual(r.ax.lib.performed, [("EL", "cf:AXPress")])
        self.assertEqual(r.ax.at, [(4242, (0, 1, 2))])

    def test_create_community_refused(self):
        for label in ("Create community", "Create call", "Create channel"):
            with self.subTest(label=label):
                r = FakeReal(live=dict(CREATE_BTN, desc=label))
                self.assertEqual(self.press(r, expect=None), "control_changed")
                self.assertEqual(r.ax.lib.performed, [])

    def test_wrong_role_refused(self):
        r = FakeReal(live=dict(CREATE_BTN, role="AXMenuItem"))
        self.assertEqual(self.press(r), "role_changed")
        self.assertEqual(r.ax.lib.performed, [])

    def test_moved_control_refused(self):
        r = FakeReal(live=dict(CREATE_BTN, pos=[500, 640]))
        self.assertEqual(self.press(r), "control_moved")
        self.assertEqual(r.ax.lib.performed, [])

    def test_missing_axpress_refused(self):
        r = FakeReal(actions=("AXShowMenu",))
        self.assertEqual(self.press(r), "no_action")
        self.assertEqual(r.ax.lib.performed, [])

    def test_no_process(self):
        r = FakeReal(pid=None)
        self.assertEqual(self.press(r), "no_process")
        self.assertEqual(r.ax.lib.performed, [])

    def test_press_failed(self):
        r = FakeReal(rc=-25200)
        self.assertEqual(self.press(r), "press_failed")

    def test_bind_second_press_refused(self):
        r = FakeReal()
        ct.bind(r)
        e = ct.expect_of(CREATE_BTN)
        self.assertEqual(r.press_create(CREATE_BTN["path"], e), "ok")
        self.assertEqual(r.press_create(CREATE_BTN["path"], e), "create_already_pressed")
        self.assertEqual(len(r.ax.lib.performed), 1, "bind counter: AXPress count")

    def test_bind_counts_a_failed_press(self):
        r = FakeReal(live=dict(CREATE_BTN, role="AXMenuItem"))
        ct.bind(r)
        self.assertEqual(r.press_create(CREATE_BTN["path"], None), "role_changed")
        r.live = dict(CREATE_BTN)
        self.assertEqual(r.press_create(CREATE_BTN["path"], None), "create_already_pressed")
        self.assertEqual(r.ax.lib.performed, [])


CD_FRESH, CD_OLD, LM_NULLCD = 815_000_000.0, 700_000_000.0, 810_000_000.0


def fake_db(folder):
    """WhatsApp's three tables, the columns db_state reads: one old group, one fresh group in
    live run 1's member shape, a group with NULL ZCREATIONDATE, and a one-to-one chat."""
    import sqlite3
    db = Path(folder) / "ChatStorage.sqlite"
    con = sqlite3.connect(db)
    con.executescript("""
        CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT,
            ZPARTNERNAME TEXT, ZLASTMESSAGEDATE REAL, ZGROUPINFO INTEGER);
        CREATE TABLE ZWAGROUPINFO (Z_PK INTEGER PRIMARY KEY, ZCREATIONDATE REAL,
            ZCREATORJID TEXT, ZOWNERJID TEXT);
        CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER,
            ZMEMBERJID TEXT, ZISACTIVE INTEGER, ZISADMIN INTEGER);
    """)
    con.executemany("INSERT INTO ZWAGROUPINFO VALUES (?,?,?,?)", [
        (31, CD_OLD, "999990000@lid", None),
        (32, CD_FRESH, SELF_LID, None),
        (33, None, None, "888880000@lid")])
    con.executemany("INSERT INTO ZWACHATSESSION VALUES (?,?,?,?,?)", [
        (7, "120363000000007@g.us", "TEST group - Alex testing, ignore", CD_OLD + 5, 31),
        (1695, "120363000001695@g.us", NAME, CD_FRESH + 1, 32),
        (8, "120363000000008@g.us", "No date", LM_NULLCD, 33),
        (9, "999555010559@s.whatsapp.net", "Not a group", CD_FRESH, None)])
    con.executemany("INSERT INTO ZWAGROUPMEMBER VALUES (?,?,?,?,?)", [
        (1, 7, "999990000@lid", 1, 1),
        (2, 1695, SELF_LID, 1, 1), (3, 1695, M_GE, 1, 0), (4, 1695, M_US, 1, 0),
        (5, 1695, SELF_PJID, 0, 0),
        (6, 9, "ignored@lid", 1, 0)])
    con.commit()
    con.close()
    return db


PHONES = {SELF_LID: [SELF_NUM], M_GE: ["+999555010559"], M_US: ["+15550104434"],
          "999990000@lid": ["+15550002222"]}


def phones_of(jid):
    return list(PHONES.get(jid, ()))


class DbStateTest(unittest.TestCase):
    """Review I-2: the SQL, the Core Data date conversion, the NULL fallback and the member
    grouping, on a fake SQLite file in a temp folder."""

    def setUp(self):
        import tempfile
        self.dir = tempfile.mkdtemp(prefix="kestrel-test-dbstate-")
        self.db = fake_db(self.dir)

    def state(self):
        st = ct.db_state(self.db, phones_of)
        self.assertIsNotNone(st)
        return {g["pk"]: g for g in st["groups"]}

    def test_groups_only_and_their_pks(self):
        self.assertEqual(sorted(self.state()), [7, 8, 1695],
                         "only LIKE '%@g.us' sessions; LIKE '%' adds the one-to-one pk 9")

    def test_names_and_jids(self):
        g = self.state()[1695]
        self.assertEqual((g["name"], g["jid"]), (NAME, "120363000001695@g.us"))

    def test_core_data_date_is_unix_seconds(self):
        st = self.state()
        self.assertEqual(st[1695]["created"], CD_FRESH + 978307200,
                         "join on gi.Z_PK = s.ZGROUPINFO (s.Z_PK differs in this fixture)")
        self.assertEqual(st[7]["created"], CD_OLD + 978307200)

    def test_null_creation_falls_back_to_last_message(self):
        self.assertEqual(self.state()[8]["created"], LM_NULLCD + 978307200)

    def test_creator_owner_and_creator_phones(self):
        st = self.state()
        self.assertEqual((st[1695]["creator"], st[1695]["owner"]), (SELF_LID, None))
        self.assertEqual(st[1695]["creator_phones"], [SELF_NUM])
        self.assertEqual((st[8]["creator"], st[8]["owner"]), (None, "888880000@lid"))

    def test_members_grouped_with_active_flag_and_phones(self):
        g = self.state()[1695]
        self.assertEqual(sorted(g["members"]), sorted([SELF_LID, M_GE, M_US, SELF_PJID]))
        self.assertEqual(g["active"], {SELF_LID: 1, M_GE: 1, M_US: 1, SELF_PJID: 0},
                         "ZISACTIVE read (ZISADMIN differs in this fixture)")
        self.assertEqual(g["phones"], {SELF_LID: [SELF_NUM], M_GE: ["+999555010559"],
                                       M_US: ["+15550104434"], SELF_PJID: []})
        self.assertEqual(self.state()[7]["members"], ["999990000@lid"])

    def test_db_proof_on_the_real_read_passes(self):
        before = {"groups": [g for g in ct.db_state(self.db, phones_of)["groups"]
                             if g["pk"] != 1695]}
        p = ct.db_proof(before, lambda: ct.db_state(self.db, phones_of),
                        lambda s: None, CD_FRESH + 978307200, PLAN, SELF_PJID)
        code, info = p["code"], p["info"]
        self.assertEqual(code, "ok", info)
        self.assertEqual(info["pk"], 1695)
        self.assertEqual(p["group_jid"], "120363000001695@g.us")
        self.assertEqual((info["self_rows"], info["inactive_rows"]), (2, 0))

    def test_unreadable_db_is_none(self):
        self.assertIsNone(ct.db_state(Path(self.dir) / "missing.sqlite", phones_of))


# Slice 2 (brief 2026-11-01 create plan): a Plan of N members through the same create path.
M_TK = "444441111@lid"
NAME3 = "TEST group 3 - Alex testing, ignore"


def plan3(members=(US, GE, TK), name=NAME3):
    return ct.Plan(name, tuple(members))


def live3(extra=(), tk=(TK,)):
    g = live1(extra=[(M_TK, 1, list(tk))] + list(extra))
    g["name"] = NAME3
    return g


class PlanMembersProofTest(unittest.TestCase):
    def test_three_member_plan_proves_with_all_three(self):
        equal, info, n = ct.members_proof(live3(), plan3(), SELF_PJID)
        self.assertIs(equal, True, "3-member plan, all 3 numbers: %s" % info)
        p = ct.db_proof({"groups": [OLD]}, lambda: {"groups": [OLD, live3()]},
                        lambda s: None, START, plan3(), SELF_PJID)
        code, info = p["code"], p["info"]
        self.assertEqual(code, "ok", "3-member db proof: %s" % info)

    def test_three_member_plan_drop_one_refuses(self):
        g = live3()
        g["members"].remove(M_TK)
        self.assertIs(ct.members_proof(g, plan3(), SELF_PJID)[0], False, "drop one of 3")
        code = ct.db_proof({"groups": [OLD]}, lambda: {"groups": [OLD, g]},
                           lambda s: None, START, plan3(), SELF_PJID)["code"]
        self.assertEqual(code, "create_db_members_mismatch", "drop one of 3, db proof")

    def test_three_member_plan_fourth_refuses(self):
        g = live3(extra=[("555552222@lid", 1, ["+15550001111"])])
        self.assertIs(ct.members_proof(g, plan3(), SELF_PJID)[0], False, "fourth member on a 3 plan")

    def test_three_member_plan_repeated_number_refuses(self):
        g = live3(tk=(GE,))
        self.assertIs(ct.members_proof(g, plan3(), SELF_PJID)[0], False, "one number on two rows")

    def test_db_proof_name_is_the_plans(self):
        g = live3()
        g["name"] = NAME
        code = ct.db_proof({"groups": [OLD]}, lambda: {"groups": [OLD, g]},
                           lambda s: None, START, plan3(), SELF_PJID)["code"]
        self.assertEqual(code, "create_db_name_mismatch", "db_proof compares to plan.name")


class PlanPressCreateTest(unittest.TestCase):
    E = {"path": [0], "role": "AXButton", "pos": [0, 0], "size": [1, 1]}

    def test_press_create_refuses_with_n_minus_1_members(self):
        w = ct.CreateWalk(CreateFake(), plan3())
        w.proven = {"member_1", "member_2", "name"}
        self.assertEqual(w.press_create()["code"], "create_not_proven", "N-1 members proven")
        self.assertEqual(w.n.create_calls, 0)


class PlanSelectLoopTest(unittest.TestCase):
    def test_select_walks_every_member_in_order(self):
        seen = []

        class W(ct.CreateWalk):
            def select_member(self, n, s, els):
                seen.append(("select", n))
                return None, "ok", s, els

            def measure(self, number, sheet, els):
                seen.append(("search", number))
                return None, "ok", {}, els

            def name_step(self, s, els, sheet):
                seen.append(("name",))
                return None, "ok"
        w = W(CreateFake(), plan3())
        w.press = lambda *a, **k: "ok"
        w.settle = lambda pred: ({}, [], "name", None, 1)
        from unittest import mock
        with mock.patch.object(ct, "control", lambda *a: ({"path": [0]}, "ok")), \
                mock.patch.object(ct, "flow_sheet", lambda *a: ("picker", None)):
            self.assertEqual(w.select({}, []), (None, "ok"))
        self.assertEqual(seen, [("select", 1), ("search", GE), ("select", 2), ("search", TK),
                                ("select", 3), ("name",)], "select loops over N members")


class PlanSanityTest(unittest.TestCase):
    def nums(self, k):
        return tuple("+1555000%04d" % i for i in range(k))

    def test_nine_members_ok_ten_refused(self):
        self.assertEqual((ct.MIN_MEMBERS, ct.MAX_MEMBERS, ct.NAME_MAX), (1, 9, 100))
        self.assertEqual(ct.plan_sanity(plan3(self.nums(10))), "too_many_members", "10")
        self.assertIsNone(ct.plan_sanity(plan3(self.nums(9))), "9 pass the sanity check")
        self.assertEqual(ct.refusal({"frontmost": True}, {"groups": []}, plan3(self.nums(10))),
                         "too_many_members", "refusal runs the sanity check")
        f, out = go(plan=plan3(self.nums(10)))
        self.assertEqual((out["result"], out["create_presses"], presses(f)),
                         ("too_many_members", 0, []))

    def test_none_refused_one_passes(self):
        self.assertEqual(ct.plan_sanity(plan3(())), "too_few_members")
        self.assertIsNone(ct.plan_sanity(plan3((US,))))

    def test_duplicate_number_refused(self):
        self.assertEqual(ct.plan_sanity(plan3((US, GE, US))), "duplicate_member")

    def test_name_empty_or_over_100_refused(self):
        self.assertEqual(ct.plan_sanity(plan3(name="")), "name_empty")
        self.assertEqual(ct.plan_sanity(plan3(name="   ")), "name_empty")
        self.assertEqual(ct.plan_sanity(plan3(name="TEST " + "x" * 96)), "name_too_long")
        self.assertIsNone(ct.plan_sanity(plan3(name="TEST " + "x" * 95)), "100 chars pass")


class PlanRefusalTest(unittest.TestCase):
    def test_name_already_present_uses_plan_name(self):
        snap = {"frontmost": True}
        self.assertEqual(ct.refusal(snap, {"groups": [OLD, group(5, NAME3)]}, plan3(),
                                    SELF_PJID), "name_already_used", "plan.name already a group")
        self.assertIsNone(ct.refusal(snap, {"groups": [OLD, group(5, NAME)]}, plan3(),
                                     SELF_PJID))


class PlanCreateOtherTest(unittest.TestCase):
    """Review I2: a whole create() on CreateFake with a plan unlike the module constants: the
    walk's first search is plan.members[0] and the name typed and read back is plan.name."""

    def test_two_member_plan_first_member_and_name_are_the_plans(self):
        texts = []

        class Rec(CreateFake):
            def set_value(self, path, text):
                texts.append((self.screen, text))
                return super().set_value(path, text)

        f = Rec()
        made = {}

        def read():
            # the fake DB's new group carries the name WhatsApp was actually given
            if not f.group_made:
                return {"groups": [OLD]}
            made.setdefault("g", group(99, f.subject))
            return {"groups": [OLD, made["g"]]}
        plan = ct.Plan("Other name", (GE, US))
        out = ct.create(f, read, lambda: START, plan, False, SELF_PJID)
        searches = [t for scr, t in texts if scr != "name"]
        self.assertEqual(searches[:1], ["+999555010559"], "first search typed the SNOWBOX number")
        self.assertEqual(searches, [GE, US], "members searched in plan order")
        self.assertEqual([t for scr, t in texts if scr == "name"], ["Other name"],
                         "the name typed is plan.name")
        name_step = [s for s in out["steps"] if s.get("step") == 8]
        self.assertEqual([(s.get("code"), s.get("read_back_equal")) for s in name_step],
                         [("ok", True)], "the name read back equal")
        self.assertEqual(f.subject, "Other name", "the field held plan.name at Create")
        self.assertEqual(out["result"], "ok", out)
        self.assertEqual(f.create_calls, 1)
        self.assertIs(out["db"]["name_equal"], True, "DB proof: name equal to plan.name")
        self.assertIs(out["db"]["members_equal"], True)


# ---- make-groups Task 2: 1 to 9 members, the dry stop, nothing pressed after Create ----
KEYS = {"result", "create_presses", "stopped_at", "walk", "backout", "steps", "left_open", "db"}


def after_create(f):
    """Every native call after the Create press."""
    i = [c[0] for c in f.calls].index("press_create")
    return f.calls[i + 1:]


class LessonsCreateTest(unittest.TestCase):
    def assertBackedOutBeforeNext(self, f, out, code):
        self.assertEqual((out["result"], out["stopped_at"], out["create_presses"]),
                         (code, 5, 0), out)
        self.assertNotIn("next", [c[2] for c in presses(f)], "Next pressed")
        self.assertEqual([c[2] for c in presses(f)].count("picker_text"), 1,
                         "a row pressed beyond member 1's")
        self.assertEqual((out["backout"], out["left_open"], f.screen), ("ok", False, "main"))
        self.assertEqual(f.create_calls, 0)

    def test_one_member_walks_to_name(self):
        f, out = go(plan=ct.Plan(NAME, (US,)), new=group(99, NAME, members=("a@lid",)))
        self.assertEqual(out["result"], "ok", out)
        self.assertEqual([c[2] for c in presses(f)],
                         ["new_chat", "new_group", "picker_text", "next"])
        self.assertEqual([s.get("member") for s in out["steps"] if s["step"] == 5], [1])
        self.assertIn(("set_value", SUBJECT), f.calls)
        self.assertEqual(f.create_calls, 1)
        self.assertIs(out["db"]["members_equal"], True)

    def test_dry_stops_after_name_readback_and_backs_out(self):
        f, out = go(dry=True)
        self.assertEqual(set(out), KEYS)
        self.assertEqual((out["result"], out["create_presses"], out["backout"],
                          out["left_open"], out["db"]), ("ok", 0, "ok", False, None), out)
        self.assertEqual(f.create_calls, 0)
        self.assertNotIn("press_create", [c[0] for c in f.calls])
        self.assertEqual([(s.get("code"), s.get("read_back_equal")) for s in out["steps"]
                          if s["step"] == 8], [("ok", True)], "name not read back")
        self.assertEqual(f.screen, "main", "the last screen is not the main window")
        self.assertIs(out["steps"][-1]["main_window"], True)
        self.assertEqual([c[2] for c in presses(f)][-3:],
                         ["name_back", "picker_back", "sheet_close"])

    def test_gate_refusing_at_the_press_backs_out_with_nothing_pressed(self):
        """Final review fix: the job-age gate runs right before Create is counted; a refusal is
        a clean back out (failed), never a press and never Maybe made."""
        f = CreateFake()
        asked = []

        def gate():
            asked.append(f.screen)
            return "stale"
        out = ct.create(f, reader(f), lambda: START, PLAN, False, SELF_PJID, may_press=gate)
        self.assertEqual(asked, ["name"])
        self.assertEqual((out["result"], out["create_presses"], out["backout"], out["left_open"],
                          out["db"]), ("stale", 0, "ok", False, None), out)
        self.assertEqual(f.create_calls, 0)
        self.assertEqual(f.screen, "main")

    def test_gate_that_allows_lets_the_one_press_through(self):
        f = CreateFake()
        out = ct.create(f, reader(f), lambda: START, PLAN, False, SELF_PJID, may_press=lambda: None)
        self.assertEqual((out["result"], out["create_presses"], f.create_calls), ("ok", 1, 1), out)

    def test_no_backout_after_create(self):
        f, out = go(CreateFake(after_create="name", creates_group=False))
        self.assertEqual(out["create_presses"], 1)
        self.assertEqual([c for c in after_create(f) if c[0] in ("press", "press_create",
                                                                 "set_value", "wake_search")],
                         [], "something pressed or typed after Create")
        self.assertEqual(f.screen, "name")
        self.assertIs(out["left_open"], True)
        self.assertEqual(out["backout"], "not_run_after_create")
        self.assertNotEqual(out["result"], "ok")

    def test_alert_after_create_pressed_nothing(self):
        f, out = go(CreateFake(after_create="alert"))
        self.assertEqual(out["create_presses"], 1)
        self.assertEqual([c for c in after_create(f) if c[0] in ("press", "press_create",
                                                                 "set_value", "wake_search")],
                         [], "something pressed in the alert")
        self.assertIs(out["left_open"], True)
        self.assertEqual(out["backout"], "not_run_after_create")
        self.assertEqual(out["result"], "create_left_open", "made with an alert up is not made")
        self.assertEqual(out["db"]["pk"], 99)

    def test_number_with_two_rows_stops_before_next(self):
        f, out = go(CreateFake(found2_rows=2))
        self.assertBackedOutBeforeNext(f, out, "several_result_rows")

    def test_number_with_zero_rows_stops_before_next(self):
        f, out = go(CreateFake(found2_rows=0))
        self.assertBackedOutBeforeNext(f, out, "number_not_found")

    def test_two_members_same_row_refused(self):
        f, out = go(CreateFake(same_row=True))
        self.assertBackedOutBeforeNext(f, out, "member_already_ticked")

    def test_name_step_changed_before_create_presses_nothing(self):
        f = CreateFake()
        w = ct.CreateWalk(f, PLAN)
        self.assertEqual(w.walk_to_name(PLAN)["code"], "ok")
        f.readback = "Someone else's group"
        self.assertEqual(w.press_create(), {"stopped_at": 9, "code": "create_screen_changed"})
        self.assertEqual((f.create_calls, w.create_presses), (0, 0))

    def test_exception_in_create_press_presses_nothing_after(self):
        class Boom(CreateFake):
            def press_create(self, path, expect=None):
                super().press_create(path, expect)
                raise RuntimeError("after the press")
        f, out = go(Boom(after_create="name"))
        self.assertEqual((out["walk"], out["create_presses"], out["backout"], out["left_open"]),
                         ("exception", 1, "not_run_after_create", True), out)
        self.assertEqual([c for c in after_create(f) if c[0] in ("press", "press_create")], [])
        self.assertEqual(out["result"], "exception")

    def test_refusal_has_every_key(self):
        f, out = go(read=lambda: None)
        self.assertEqual(set(out), KEYS)
        self.assertEqual((out["result"], out["create_presses"], out["left_open"]),
                         ("db_unreadable", 0, False))

    def test_output_holds_no_name_or_number(self):
        for dry in (False, True):
            with self.subTest(dry=dry):
                f, out = go(dry=dry)
                blob = json.dumps(out, ensure_ascii=False)
                for s in (NAME, "Anna", "Zermatt", OTHER, "Secondo", SECRET, "Zurabsecret",
                          US[1:], GE[1:], US[-6:], GE[-6:]):
                    self.assertNotIn(s, blob, "%r in the output" % s)


if __name__ == "__main__":
    unittest.main()
