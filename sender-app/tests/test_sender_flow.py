"""Sender: one send from a job, ported from the probe's flow suites (test_probe_bgsend,
test_probe_wake, test_probe_fill_empty, test_probe_send SendOrderTest, the digit-match send in
test_probe_diag). A stateful fake stands in for WhatsApp: which chat is open, what the box
shows, WhatsApp's own draft behind it, and a Send button that shows while that draft has text.
No test touches AX, open or WhatsApp. The text comes from the job, the recipient from rcpt
(what status.lookup_chat derives from the DB)."""
from __future__ import annotations

import json
import unittest

import sender_helpers as ph
from sender_helpers import el
from sender import ax, common, sender

LRM = "‎"
ROW_PATH = [0, 0, 1]
BOX_PATH = [0, 1, 5]
SEND_PATH = [0, 1, 6]
MIC_PATH = [0, 1, 8]
OLD = "an older draft WhatsApp still holds"
NO_VALUE = -25212
# stray: the stray screen fix right before the open-chat ladder (sender._stray, Task 6)
FLOW = ["app_running", "db_baseline", "stray", "open_chat", "contents", "fill", "wake",
        "header_check", "contents_filled", "contents_press", "pre_press", "send", "db_confirm"]


def list_only_tree(rows=1):
    """Another chat is open: the recipient appears only as a chat-list row (left)."""
    els = [el("AXWindow", 0, 0, 1200, 800, title="WhatsApp", path=[0])]
    for i in range(rows):
        els.append(el("AXStaticText", 20, 100 + 40 * i, 260, 20, value=ph.HEADER,
                      path=[0, 0, 1 + i]))
    els += [el("AXStaticText", 20, 300, 260, 20, value="Other Chat", path=[0, 0, 9]),
            el("AXStaticText", 340, 20, 300, 30, value="Other Chat", path=[0, 1, 0]),
            # the chat list holding the rows (ax.ROW_LIST_ROLES); last but one so no index moves
            el("AXTable", 0, 60, 300, 700, path=[0, 0]),
            el("AXTextArea", 330, 720, 760, 40, value="", path=BOX_PATH)]
    return {"ok": True, "frontmost": False, "truncated": False, "windows": 1, "elements": els}


def wa_tree(value, show_send, header=ph.HEADER, send_label=LRM + "Send"):
    """WhatsApp-shaped open chat: labels carry U+200E; the mic shows while the app's own draft
    is empty, Send (with its identifier) while it is not. Attach sits left of the box."""
    t = ph.good_tree(text=value, header=header)
    t["frontmost"] = False
    t["elements"] = [e for e in t["elements"] if e.get("role") != "AXButton"]
    t["elements"].append(el("AXButton", 300, 725, 24, 30, desc=LRM + "Attach", path=[0, 1, 4]))
    if show_send:
        t["elements"].append(el("AXButton", 1110, 725, 30, 30, desc=send_label, path=SEND_PATH,
                                identifier=ph.SEND_ID))
    else:
        t["elements"].append(el("AXButton", 1110, 725, 30, 30, desc=LRM + "Record voice message",
                                path=MIC_PATH))
    return t


class Wa(ph.FakeOps):
    """WhatsApp in a switched-out session. `value` is what the box shows, `model` the app's own
    draft, which only its change handler writes: an AX write changes the box only (unless
    handler), a wake runs the handler. Send shows while the model is not empty and pressing it
    sends the MODEL. Knobs: open (chat open at start), url_opens (False: macOS defers the URL),
    opens_at (the ladder rung that opens the chat: ("press", 0) by default, ("frontmost",
    None), ("select", 2), ("selected_children", None); None: no rung opens it), row (the AX code that
    rung gives), rows, wrong_chat (the rung acts and the chat stays as it was, the S6 run s3),
    codes (set_text result per
    how), ignored (hows that report ok but change nothing), mangle (the app stores something
    else), wake_code, wake_registers, wake_mangle, send_label."""

    def __init__(self, open=True, url_opens=True, row="ok", value="", codes=None, ignored=(),
                 mangle=None, rows=1, wrong_chat=False, handler=False, wake_code="ok",
                 wake_registers=True, wake_mangle=None, send_label=LRM + "Send", model=None,
                 confirm_after=0, opens_at=("press", 0), **kw):
        super().__init__(**kw)
        self.open, self.url_opens, self.row, self.value = open, url_opens, row, value
        self.opens_at = opens_at
        self.codes, self.ignored, self.mangle, self.rows = codes or {}, ignored, mangle, rows
        self.wrong_chat, self.handler, self.wake_code = wrong_chat, handler, wake_code
        self.wake_registers, self.wake_mangle, self.send_label = wake_registers, wake_mangle, send_label
        self.model = self.value if model is None else model
        self.sent_text, self.wakes, self.confirm_after, self.sleeps = None, [], confirm_after, []

    def ax_snapshot(self):
        self.calls.append("ax_snapshot")
        if not self.open:
            return list_only_tree(self.rows)
        return wa_tree(self.value, bool(self.model), send_label=self.send_label)

    def open_url(self, url):
        self.calls.append("open_url")
        self.urls.append(url)
        if self.url_opens:
            self.open = True
        return self.opened

    def _rung(self, at):
        """The opening rung's AX code; True when it is this one."""
        if at != self.opens_at:
            return False
        if self.row == "ok" and not self.wrong_chat:
            self.open = True
        return True

    def make_frontmost(self):
        self.calls.append("make_frontmost")
        return (self.row if self._rung(("frontmost", None)) else "ok"), "frontmost", True

    def row_act(self, path, header_name, digits, how, level):
        self.calls.append(("row_act", tuple(path), how, level))
        return self.row if self._rung((how, level)) else "no_action"

    def select_child(self, path, header_name, digits):
        self.calls.append(("select_child", tuple(path)))
        if self._rung(("selected_children", None)):
            return self.row, "AXSelectedChildren", 2
        return "no_container", None, None

    def click_row(self, path, header_name, digits):
        self.calls.append(("click_row", tuple(path)))
        return (self.row, 1) if self._rung(("click", None)) else ("too_small", None)

    def set_text(self, path, text, before, how):
        self.calls.append(("set_text", tuple(path), text, how))
        if not before({"role": "AXTextArea", "value": self.value}):
            return "box_changed"
        code = self.codes.get(how, "ok")
        if code == "ok" and how not in self.ignored:
            self.value = self.mangle(text) if (self.mangle and text) else text
            if self.handler:
                self.model = self.value
        return code

    def wake(self, path, text):
        self.calls.append(("wake", tuple(path), text))
        self.wakes.append(text)
        if self.wake_code == "ok":
            if self.wake_mangle and self.value:
                self.value = self.wake_mangle(self.value)
            if self.wake_registers:
                self.model = self.value
        return self.wake_code, "focused" if self.wake_code == "ok" else None

    def press_button(self, path, label):
        self.calls.append(("press_button", tuple(path), label))
        if self.press == "ok" and tuple(path) == tuple(SEND_PATH):
            self.sent_text, self.model, self.value = self.model, "", ""
        return self.press

    def find_sent(self, after_pk, text, chat_pk):
        self.calls.append(("find_sent", after_pk, text, chat_pk))
        if self.confirm_after > 0:
            self.confirm_after -= 1
            return False, None, False
        ok = self.sent_text == text and chat_pk == ph.CHAT_PK
        return ok, (77 if ok else None), False

    def sleep(self, s):
        self.sleeps.append(s)
        self.t += s


class CatalystWa(Wa):
    """Wa whose empty box has WhatsApp's real shape: no string, error -25212, count 0."""

    def __init__(self, nchars_when_empty=0, value_err=NO_VALUE, **kw):
        super().__init__(**kw)
        self.nchars_when_empty, self.value_err = nchars_when_empty, value_err

    def _shape(self, e):
        if not self.value:
            e.update(value=None, value_kind="none", value_err=self.value_err,
                     nchars=self.nchars_when_empty, placeholder="Type a message")
        else:
            e.update(value_kind="str", value_err=None, nchars=len(self.value), placeholder=None)
        return e

    def ax_snapshot(self):
        snap = super().ax_snapshot()
        for e in snap["elements"]:
            if e.get("role") in ax.TEXT_ROLES:
                self._shape(e)
        return snap

    def set_text(self, path, text, before, how):
        self.calls.append(("set_text", tuple(path), text, how))
        if not before(self._shape({"role": "AXTextArea", "value": self.value or None})):
            return "box_changed"
        code = self.codes.get(how, "ok")
        if code == "ok" and how not in self.ignored:
            self.value = text
            if self.handler:
                self.model = self.value
        return code


def names(ops):
    return [c if isinstance(c, str) else c[0] for c in ops.calls]


def steps(res):
    return [s["step"] for s in res["steps"]]


def step(res, name):
    return next(s for s in res["steps"] if s["step"] == name)


def keys(ops):
    return [c for c in names(ops) if c == "press_button"]


def run(ops, job=None, rcpt=None, before_press=lambda: "ok"):
    return sender.run_send(job or ph.job(), rcpt or ph.rcpt(), ops, before_press=before_press)


def assert_no_press(t, ops, res, code):
    t.assertEqual(keys(ops), [])
    t.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", code, False))
    t.assertNotIn("find_sent", names(ops))


class BackgroundSendTest(unittest.TestCase):
    def test_happy_path_order(self):
        ops = Wa()
        res = run(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"], res["wa_pk"]),
                         ("sent", "ok", True, 77), res)
        self.assertEqual(steps(res), FLOW)
        self.assertEqual(step(res, "open_chat")["how"], "already_open")
        # Wa's open chat reads WhatsApp behind, so already_open raises it and looks again
        # before anything is read or typed (AO1, ruling B of D-2026-11-10-06)
        self.assertEqual(names(ops), ["app_running", "db_baseline", "ax_snapshot",
                                      "make_frontmost", "ax_snapshot", "recent_tail",
                                      "set_text", "ax_snapshot", "wake", "ax_snapshot",
                                      "ax_snapshot", "recent_tail", "ax_snapshot", "recent_tail",
                                      "press_button", "find_sent"])
        self.assertIn(("set_text", tuple(BOX_PATH), ph.TEXT, "value"), ops.calls)
        self.assertIn(("press_button", tuple(SEND_PATH), "Send"), ops.calls)
        self.assertEqual(ops.calls[-1], ("find_sent", 10, ph.TEXT, ph.CHAT_PK))
        self.assertEqual(ops.urls, [])
        self.assertEqual(res["send_id"], "41")

    def test_chat_opened_by_a_url_without_text(self):
        ops = Wa(open=False)
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertEqual(ops.urls, ["whatsapp://send?phone=99955500077"])
        self.assertEqual(step(res, "open_chat")["how"], "url")
        self.assertNotIn("open_row", names(ops))

    def test_deferred_url_falls_back_to_the_chat_list_row(self):
        ops = Wa(open=False, url_opens=False)
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertIn(("row_act", tuple(ROW_PATH), "press", 0), ops.calls)
        st = step(res, "open_chat")
        self.assertEqual((st["how"], st["row"], st["row_open"], st["row_how"], st["row_level"],
                          st["url_opened"]), ("press", "ok", "ok", "press", 0, True))
        # the first look, the URL's three, the frontmost rung's one, the press rung's one
        self.assertEqual(st["tries"], ["chat_not_open"] * (1 + sender.OPEN_TRIES + 1) + ["ok"])

    def test_chat_not_opened_means_no_fill_and_no_send(self):
        cases = [
            (dict(open=False, url_opens=False, rows=2), "chat_not_open", "row_ambiguous"),
            (dict(open=False, url_opens=False, rows=0), "chat_not_open", "row_not_found"),
            (dict(open=False, url_opens=False, row="row_changed"), "chat_not_open", "ok"),
            (dict(open=False, url_opens=False, wrong_chat=True), "chat_not_open", "ok"),
        ]
        for kw, code, row in cases:
            with self.subTest(kw=kw):
                ops = Wa(**kw)
                res = run(ops)
                self.assertEqual(steps(res)[-1], "open_chat")
                self.assertEqual((step(res, "open_chat")["code"], step(res, "open_chat")["row"]),
                                 (code, row))
                self.assertNotIn("set_text", names(ops))
                assert_no_press(self, ops, res, "chat_not_open")

    def test_a_draft_is_never_overwritten(self):
        ops = Wa(value="my own draft")
        res = run(ops)
        last = res["steps"][-1]
        self.assertEqual((last["step"], last["ok"], last["code"]), ("fill", False, "box_not_empty"))
        self.assertNotIn("set_text", names(ops))
        self.assertEqual(ops.value, "my own draft")
        assert_no_press(self, ops, res, "box_not_empty")

    def test_the_probes_old_test_text_is_a_draft_too(self):
        ops = Wa(value="TEST from Alex, ignore 2026-10-23 15:06:12")
        res = run(ops)
        self.assertEqual(step(res, "fill")["code"], "box_not_empty")
        self.assertNotIn("set_text", names(ops))

    def test_value_ignored_falls_back_to_selected_text(self):
        ops = Wa(ignored=("value",))
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertEqual(step(res, "fill")["tries"], ["value:ok", "selected:ok"])

    def test_value_not_settable_falls_back_to_selected_text(self):
        ops = Wa(codes={"value": "set_failed"})
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertEqual(step(res, "fill")["tries"], ["value:set_failed", "selected:ok"])

    def test_fill_that_never_lands_fails_safe(self):
        for kw in (dict(ignored=("value", "selected")),
                   dict(codes={"value": "set_failed", "selected": "set_failed"})):
            with self.subTest(kw=kw):
                ops = Wa(**kw)
                res = run(ops)
                self.assertEqual(step(res, "fill")["code"], "fill_failed")
                assert_no_press(self, ops, res, "fill_failed")

    def test_box_must_equal_the_text_exactly_before_the_press(self):
        ops = Wa(mangle=lambda t: t + " x")
        res = run(ops)
        self.assertEqual(step(res, "fill")["code"], "fill_failed")
        self.assertEqual(step(res, "fill")["tries"], ["value:ok"])
        assert_no_press(self, ops, res, "fill_failed")

    def test_header_check_gates_the_press_after_a_fill(self):
        class WrongHeader(Wa):
            def ax_snapshot(self):
                t = super().ax_snapshot()
                # Snapshots 1 to 3 (open_chat, the fill's read-back, the wake's read-back)
                # show the right chat; from the header check on, the pane header is someone else.
                if names(self).count("ax_snapshot") >= 4:
                    t["elements"][3] = dict(t["elements"][3], value="Wrong Person")
                return t
        ops = WrongHeader()
        res = run(ops)
        self.assertTrue(step(res, "fill")["ok"])
        self.assertEqual((step(res, "header_check")["ok"], step(res, "header_check")["code"]),
                         (False, "header_not_found"))
        assert_no_press(self, ops, res, "header_mismatch")

    def test_header_check_retries_then_gives_up(self):
        class Mangled(Wa):
            def ax_snapshot(self):
                t = super().ax_snapshot()
                if names(self).count("ax_snapshot") >= 4:
                    for e in t["elements"]:
                        if e.get("role") == "AXTextArea":
                            e["value"] = "an old draft"
                return t
        ops = Mangled()
        res = run(ops)
        self.assertEqual(step(res, "header_check")["tries"], ["box_mismatch"] * sender.HEADER_TRIES)
        assert_no_press(self, ops, res, "header_mismatch")

    def test_press_refused_by_the_live_recheck_is_failed_and_cleared(self):
        for code in sender.NOT_PRESSED:
            with self.subTest(code=code):
                ops = Wa(press=code)
                res = run(ops)
                self.assertEqual((res["state"], res["code"], res["pressed"]),
                                 ("failed", "press_refused", False))
                self.assertEqual(steps(res)[-2:], ["send", "clear"])
                self.assertEqual(ops.value, "")
                self.assertNotIn("find_sent", names(ops))

    def test_a_press_error_after_acting_is_unknown_never_failed(self):
        ops = Wa(press="press_failed")
        res = run(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "press_uncertain", True))
        self.assertEqual(steps(res)[-2:], ["send", "clear"])
        self.assertEqual(ops.value, "")

    def test_clear_touches_only_this_jobs_text(self):
        ops = Wa(value="someone typed this")
        r = sender.Run("41")
        sender._clear(r, ops, ph.TEXT, ph.HEADER, ph.DIGITS)
        self.assertEqual(r.result["steps"][-1]["code"], "nothing_to_clear")
        self.assertEqual(ops.value, "someone typed this")
        self.assertNotIn("set_text", names(ops))

    def test_text_comes_from_the_job_and_recipient_from_rcpt_only(self):
        ops = Wa(open=False)
        res = run(ops, job=ph.job(text="Another reply\nline two"),
                  rcpt=ph.rcpt(digits="15550001111", chat_pk=1))
        self.assertEqual(ops.urls, ["whatsapp://send?phone=15550001111"])
        texts = {c[2] for c in ops.calls if c[0] == "set_text" and c[2]}
        self.assertEqual(texts, {"Another reply\nline two"})
        self.assertEqual(ops.calls[-1], ("find_sent", 10, "Another reply\nline two", 1))
        self.assertEqual(res["state"], "sent", res)
        with self.assertRaises(common.ConfigError):
            sender.chat_url("99955500077&text=x")

    def test_header_comes_from_rcpt(self):
        ops = Wa()
        res = run(ops, rcpt=ph.rcpt(header="Somebody Else"))
        self.assertEqual(step(res, "open_chat")["code"], "chat_not_open")
        assert_no_press(self, ops, res, "chat_not_open")

    def test_confirm_must_be_in_the_derived_chat(self):
        ops = Wa()
        res = run(ops, rcpt=ph.rcpt(chat_pk=2))
        self.assertEqual((res["state"], res["code"], res["wa_pk"]), ("unknown", "not_in_db", None))

    def test_same_text_in_another_chat_is_reported(self):
        class Elsewhere(Wa):
            def find_sent(self, after_pk, text, chat_pk):
                self.calls.append(("find_sent", after_pk, text, chat_pk))
                return False, None, True
        res = run(Elsewhere())
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "sent_to_other_chat", True))

    def test_confirm_waits_up_to_30_seconds_then_unknown(self):
        ops = Wa(confirm_after=5)
        self.assertEqual(run(ops)["state"], "sent")
        ops = Wa(confirm_after=10_000)
        res = run(ops)
        self.assertEqual((res["state"], res["code"]), ("unknown", "not_in_db"))
        self.assertEqual(names(ops).count("find_sent"), sender.CONFIRM_SECONDS + 1)
        self.assertEqual(sender.CONFIRM_SECONDS, 30)

    def test_db_error_in_the_confirm_is_unknown(self):
        class Broken(Wa):
            def find_sent(self, *a):
                raise OSError("x")
        res = run(Broken())
        self.assertEqual((res["state"], res["code"], res["pressed"]),
                         ("unknown", "confirm_unreadable", True))

    def test_every_failed_check_before_the_press_means_no_press(self):
        cases = [(dict(running=False), "app_running", "app_not_running", "app_not_running"),
                 (dict(baseline_error=OSError("x")), "db_baseline", "OSError", "db_unreadable")]
        for kw, st, code, rcode in cases:
            with self.subTest(kw=kw):
                ops = Wa(**kw)
                res = run(ops)
                self.assertEqual((res["steps"][-1]["step"], res["steps"][-1]["code"]), (st, code))
                assert_no_press(self, ops, res, rcode)
                self.assertNotIn("set_text", names(ops))
        ops = Wa(tree=None)
        ops.ax_snapshot = lambda: {"ok": False, "error": "no_accessibility"}
        res = run(ops)
        self.assertEqual(step(res, "open_chat")["code"], "no_accessibility")
        assert_no_press(self, ops, res, "chat_not_open")

    def test_result_holds_no_text_names_or_numbers(self):
        kws = ({}, dict(open=False, url_opens=False), dict(value="my own draft"),
               dict(mangle=lambda t: t + " x"), dict(press="press_failed"),
               dict(wake_registers=False))
        for kw in kws:
            out = json.dumps(run(Wa(**kw)))
            for secret in (ph.DIGITS, ph.HEADER, ph.TEXT, "Gamarjoba", "Other Chat",
                           "my own draft"):
                self.assertNotIn(secret, out, kw)


class PrePressGateTest(unittest.TestCase):
    def test_gate_runs_after_every_check_and_right_before_the_press(self):
        seen = []

        class Watch(Wa):
            pass
        ops = Watch()

        def gate():
            seen.append(list(names(ops)))
            return "ok"
        res = run(ops, before_press=gate)
        self.assertEqual(res["state"], "sent")
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0][-2:], ["ax_snapshot", "recent_tail"])  # the last contents look
        self.assertNotIn("press_button", seen[0])
        self.assertEqual(names(ops)[len(seen[0])], "press_button")

    def test_gate_refusal_stops_before_the_press_and_clears(self):
        ops = Wa()
        res = run(ops, before_press=lambda: "rate_hour")
        self.assertEqual(step(res, "pre_press")["code"], "rate_hour")
        self.assertEqual(steps(res)[-1], "clear")
        self.assertEqual(ops.value, "")
        assert_no_press(self, ops, res, "rate_hour")

    def test_gate_not_reached_when_a_check_fails(self):
        seen = []
        run(Wa(value="draft"), before_press=lambda: seen.append(1) or "ok")
        run(Wa(wake_registers=False), before_press=lambda: seen.append(1) or "ok")
        self.assertEqual(seen, [])


class WakeFlowTest(unittest.TestCase):
    def test_no_send_button_after_fill_wakes_then_presses(self):
        ops = Wa()
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertIn(("wake", tuple(BOX_PATH), ph.TEXT), ops.calls)
        w = step(res, "wake")
        self.assertEqual((w["code"], w["how"], w["send_button"]), ("ok", "focused", True))
        self.assertIn("before", w)
        self.assertEqual(w.get("before", {}).get("buttons_on_row", [{}])[-1].get("label"),
                         "Record voice message")
        n = names(ops)
        self.assertLess(n.index("wake"), n.index("press_button"))

    def test_wake_runs_even_when_send_already_shows(self):
        ops = Wa(handler=True)
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertEqual(ops.wakes, [ph.TEXT])
        self.assertTrue(step(res, "wake")["before"]["send_found"])

    def test_old_draft_behind_an_empty_box_is_replaced_before_the_press(self):
        # The --stale bench case, as it can still happen: the box reads empty (an AX clear that
        # never ran the handler) but WhatsApp's draft holds older text and keeps Send live.
        # Without the wake the press sends the OLD text.
        ops = Wa(value="", model=OLD)
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertEqual(ops.sent_text, ph.TEXT)
        self.assertEqual(step(res, "db_confirm")["code"], "ok")

    def test_clear_wakes_so_no_draft_stays_behind_an_empty_box(self):
        ops = Wa(handler=True)
        res = run(ops, before_press=lambda: "stop")
        self.assertEqual(step(res, "clear")["code"], "ok")
        self.assertEqual(ops.wakes, [ph.TEXT, ""])
        self.assertEqual((ops.value, ops.model), ("", ""))

    def test_clear_whose_wake_fails_is_reported(self):
        class ClearWakeFails(Wa):
            def wake(self, path, text):
                if text == "":
                    self.calls.append(("wake", tuple(path), text))
                    return "box_not_focused", None
                return super().wake(path, text)
        ops = ClearWakeFails()
        res = run(ops, before_press=lambda: "stop")
        self.assertEqual((step(res, "clear")["ok"], step(res, "clear")["code"]),
                         (False, "wake_box_not_focused"))
        self.assertEqual(keys(ops), [])

    def test_wake_refused_stops_before_any_press_and_clears(self):
        # handler=True: Send already shows, so only the wake's own refusal can stop the press.
        for code in ("box_not_focused", "box_changed", "no_process", "keys_failed"):
            with self.subTest(code=code):
                ops = Wa(wake_code=code, handler=True)
                res = run(ops)
                self.assertEqual(step(res, "wake")["code"], code)
                self.assertEqual(steps(res)[-1], "clear")
                self.assertEqual(ops.value, "")
                assert_no_press(self, ops, res, "wake_failed")

    def test_wake_that_does_not_bring_send_fails_safe(self):
        ops = Wa(wake_registers=False)
        res = run(ops)
        self.assertFalse(step(res, "wake")["send_button"])
        self.assertEqual(step(res, "send")["code"], "send_button_not_found")
        self.assertEqual(ops.value, "")
        assert_no_press(self, ops, res, "send_button_not_found")

    def test_box_changed_by_the_keys_is_caught_by_the_header_check(self):
        ops = Wa(wake_mangle=lambda v: v + "x")
        res = run(ops)
        self.assertEqual(step(res, "header_check")["code"], "box_mismatch")
        assert_no_press(self, ops, res, "header_mismatch")

    def test_wake_step_holds_no_text(self):
        res = run(Wa())
        blob = json.dumps(step(res, "wake"))
        for secret in (ph.TEXT, ph.HEADER, ph.DIGITS, "Gamarjoba"):
            self.assertNotIn(secret, blob)


class FillCatalystBoxTest(unittest.TestCase):
    def test_empty_whatsapp_box_is_filled_and_sent(self):
        ops = CatalystWa(value="")
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        self.assertIn(("set_text", tuple(BOX_PATH), ph.TEXT, "value"), ops.calls)
        self.assertEqual(keys(ops), ["press_button"])

    def test_unreadable_count_is_a_draft_and_never_touched(self):
        ops = CatalystWa(value="", nchars_when_empty=3)
        res = run(ops)
        self.assertEqual((step(res, "fill")["ok"], step(res, "fill")["code"]),
                         (False, "box_not_empty"))
        self.assertNotIn("set_text", names(ops))

    def test_no_proof_of_emptiness_is_refused_with_its_own_code(self):
        ops = CatalystWa(value="", value_err=-25204)
        res = run(ops)
        self.assertEqual((step(res, "fill")["ok"], step(res, "fill")["code"]),
                         (False, "box_unreadable"))
        self.assertNotIn("set_text", names(ops))
        assert_no_press(self, ops, res, "box_not_empty")

    def test_a_dry_run_says_that_the_box_could_not_be_read(self):
        # The daily check sorts by the run's code: a draft is a person's to clear, this is not.
        for kw, code in ((dict(value_err=-25204), "box_unreadable"), (dict(nchars_when_empty=3), "box_not_empty")):
            with self.subTest(code=code):
                ops = CatalystWa(value="", **kw)
                res = run(ops, job=dict(ph.job(), dry=True))
                assert_no_press(self, ops, res, code)

    def test_fill_rechecks_emptiness_on_the_live_box(self):
        class Race(CatalystWa):
            def set_text(self, path, text, before, how):
                self.value = "typed just now"
                return super().set_text(path, text, before, how)
        ops = Race(value="")
        res = run(ops)
        self.assertEqual(step(res, "fill")["tries"], ["value:box_changed"])
        self.assertEqual(ops.value, "typed just now")
        assert_no_press(self, ops, res, "fill_failed")

    def test_fill_step_carries_compose_flags(self):
        ops = CatalystWa(value="", nchars_when_empty=3)
        res = run(ops)
        c = step(res, "fill")["compose"]
        b = c["boxes"][0]
        self.assertEqual((c["text_boxes"], c["chosen"], b["state"], b["value_is_text"],
                          b["value_kind"], b["value_err"], b["nchars"], b["placeholder_seen"],
                          b["empty"], b["length"]),
                         (1, 0, "draft", False, "none", NO_VALUE, 3, True, True, 0))


class SleepsInCalls(Wa):
    """Wa whose waits are also in the call list, so a test reads the order of write, wait, look."""

    def sleep(self, s):
        super().sleep(s)
        self.calls.append(("sleep", s))


class FillSettleWaitTest(unittest.TestCase):
    """Reviews m-4 (E6 in the proof round, m4-1 in the closing gate): the fill waits 1 s after an
    ok write and 1 s after an ok wake before it looks again. The order comes from the fake's own
    call list, so the wait removed, moved after the look, or set to another value turns it red."""

    SETTLE_THEN_LOOK = [("sleep", 1), "ax_snapshot"]

    def test_fill_waits_to_settle_after_the_write(self):
        # The second fixture's first write reports ok and changes nothing, so the fill writes
        # again: every ok write is followed by the wait, then the look.
        for name, ops, writes in (("one write", SleepsInCalls(), 1),
                                  ("first write ignored", SleepsInCalls(ignored=("value",)), 2)):
            with self.subTest(name):
                res = run(ops)
                self.assertEqual(res["state"], "sent", res)
                at = [i for i, c in enumerate(ops.calls)
                      if isinstance(c, tuple) and c[0] == "set_text" and c[2] == ph.TEXT]
                self.assertEqual(len(at), writes)
                for i in at:
                    self.assertEqual(ops.calls[i + 1:i + 3], self.SETTLE_THEN_LOOK)

    def test_fill_waits_to_settle_after_the_wake(self):
        ops = SleepsInCalls()
        res = run(ops)
        self.assertEqual(res["state"], "sent", res)
        i = ops.calls.index(("wake", tuple(BOX_PATH), ph.TEXT))
        self.assertEqual(ops.calls[i + 1:i + 3], self.SETTLE_THEN_LOOK)
        # a refused wake takes no settle wait: the next call is the clear's first look
        ops = SleepsInCalls(wake_code="keys_failed", handler=True)
        res = run(ops)
        self.assertEqual(step(res, "wake")["code"], "keys_failed")
        i = ops.calls.index(("wake", tuple(BOX_PATH), ph.TEXT))
        self.assertEqual(ops.calls[i + 1], "ax_snapshot")


class DigitHeaderTest(unittest.TestCase):
    def test_a_chat_without_a_saved_name_is_sent_on_the_digit_match(self):
        class Phone(Wa):
            def ax_snapshot(self):
                t = super().ax_snapshot()
                t["elements"][3] = dict(t["elements"][3], value="⁨+999 555 00077⁩")
                t["elements"][1] = dict(t["elements"][1], value="⁨+999 555 00077⁩")
                return t
        ops = Phone()
        res = run(ops, rcpt=ph.rcpt(header="+" + ph.DIGITS))
        self.assertEqual(res["state"], "sent", res)

    def test_a_named_chat_never_matches_on_digits_alone(self):
        class Phone(Wa):
            def ax_snapshot(self):
                t = super().ax_snapshot()
                t["elements"][3] = dict(t["elements"][3], value="+999 555 00077")
                return t
        ops = Phone()
        res = run(ops)
        assert_no_press(self, ops, res, "chat_not_open")


def blind_tree(snap):
    """A snapshot that read yet measured nothing (ax.is_blind): the sender marks it `blind`."""
    return {"ok": True, "frontmost": False, "truncated": False, "windows": 0, "elements": [],
            "blind": True}


def blind_holding_view(snap):
    """A snapshot that is blind and still holds the chat view (review m-1): the element cap was
    reached (`truncated`), so ax.is_blind is True although the AXWindow, the header and the
    compose box are all in it. The sender marks it `blind`."""
    return dict(snap, truncated=True, blind=True)


def wrong_header(snap):
    snap["elements"][3] = dict(snap["elements"][3], value="Wrong Person")
    return snap


def not_ok(snap):
    return {"ok": False, "error": "no_process", "elements": []}


def unreadable_box(snap):
    """The compose box with no value and no character count (clear check m-2): AX says nothing
    either way, so ax.box_state is `unreadable`; the rest of the chat view is untouched."""
    for e in snap["elements"]:
        if e.get("role") in ax.TEXT_ROLES:
            e.update(value=None, value_kind="none", value_err=None, nchars=None, placeholder=None)
    return snap


def draft_box(snap):
    """The compose box holding visible text the clear did not write (ax.box_state: `draft`)."""
    for e in snap["elements"]:
        if e.get("role") in ax.TEXT_ROLES:
            e.update(value="a draft someone typed", nchars=len("a draft someone typed"))
    return snap


class ScriptedWa(Wa):
    """Wa whose n-th snapshot (1-based, counted from the fake's first) goes through
    script[n](snapshot): the fixture for a read-back that differs from the look before it."""

    def __init__(self, script=None, **kw):
        super().__init__(**kw)
        self.script, self.snaps = script or {}, 0

    def ax_snapshot(self):
        self.snaps += 1
        snap = super().ax_snapshot()
        fn = self.script.get(self.snaps)
        return fn(snap) if fn else snap


def clear_once(ops, text=ph.TEXT):
    """sender._clear on its own, as the eight call sites run it: the step it records."""
    r = sender.Run("41")
    sender._clear(r, ops, text, ph.HEADER, ph.DIGITS)
    return r.result["steps"]


class ClearReadBackTest(unittest.TestCase):
    """Review I-2 (design 2026-11-03 section 2, round 1): after its wake the clear takes one
    fresh snapshot and is ok only when the box reads empty and Send has gone."""

    def test_clear_ok_only_when_box_empty_and_no_send(self):
        for name, cls in (("plain", Wa), ("catalyst", CatalystWa)):
            with self.subTest(name):
                ops = cls(value=ph.TEXT, model=ph.TEXT)
                got = clear_once(ops)
                self.assertEqual(got, [{"step": "clear", "ok": True, "code": "ok",
                                        "send_button": False}])
                self.assertEqual((ops.value, ops.model), ("", ""))

    def test_clear_send_still_live_fails(self):
        # the defect: the AX write emptied the view, the wake did not reach WhatsApp's own
        # draft (wake_registers False), so Send stays live behind an empty box
        ops = Wa(value=ph.TEXT, model=ph.TEXT, wake_registers=False)
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_send_live",
                                "send_button": True}])
        self.assertEqual(ops.value, "", "the box itself reads empty")
        self.assertEqual(ops.model, ph.TEXT, "WhatsApp's own draft still holds the text")

    def test_clear_box_not_empty_fails(self):
        # the AX write reports ok yet the box still holds the text (ignored), with Send live
        # (the wake registers the text) and with no Send (it does not): the box decides
        for name, kw, send in (("send live", {}, True),
                               ("no send", {"wake_registers": False, "model": ""}, False)):
            with self.subTest(name):
                ops = Wa(value=ph.TEXT, ignored=("value",), **dict({"model": ph.TEXT}, **kw))
                got = clear_once(ops)
                self.assertEqual(got, [{"step": "clear", "ok": False,
                                        "code": "clear_box_not_empty", "send_button": send}])
                self.assertEqual(ops.value, ph.TEXT)

    # Review m-2 (brief 2026-11-04 clear check m-2): a box ax.box_state calls unreadable (no value,
    # no character count) is no proof of text, so the read-back is unverified, not "not empty".
    # send_button is recorded: the chat view was read. Both modes of the Send read.
    def test_read_back_unreadable_box_is_unverified(self):
        for name, kw, send in (("no send", {}, False),
                               ("send showing", {"wake_registers": False}, True)):
            with self.subTest(name):
                tree = unreadable_box(wa_tree("", send))
                ok, _, box = ax.chat_view(tree, ph.HEADER, ph.DIGITS)
                self.assertTrue(ok, "the read-back still holds the chat view")
                self.assertEqual(ax.box_state(box), "unreadable")
                self.assertIs(ax.send_showing(tree), send)
                ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={2: unreadable_box}, **kw)
                got = clear_once(ops)
                self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_unverified",
                                        "send_button": send}])
                self.assertEqual(ops.value, "", "the clear itself ran")

    def test_read_back_draft_box_is_still_box_not_empty(self):
        tree = draft_box(wa_tree("", True))
        ok, _, box = ax.chat_view(tree, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok, "the read-back still holds the chat view")
        self.assertEqual(ax.box_state(box), "draft")
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, wake_registers=False,
                         script={2: draft_box})
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_box_not_empty",
                                "send_button": True}])

    # Proof survivor X8 (m-2 proof): the unreadable outcome records send_button from
    # ax.send_showing (strict), not from the press reader. The tree below is the I-1 two-Send tree
    # with an unreadable box: find_send_button is unsure of it, so a read-back that took
    # send_button from the press reader would record False here.
    def test_read_back_unreadable_box_records_send_from_the_strict_reader(self):
        two_sends = [
            el("AXButton", 1110, 725, 30, 30, desc=LRM + "Send", path=SEND_PATH,
               identifier=ph.SEND_ID),
            el("AXButton", 1150, 725, 30, 30, desc=LRM + "Send", path=[0, 1, 7],
               identifier=ph.SEND_ID)]

        def swap(snap):
            snap["elements"] = [e for e in snap["elements"] if e.get("role") != "AXButton"]
            snap["elements"] += two_sends
            return unreadable_box(snap)
        tree = swap(wa_tree("", False))
        ok, _, box = ax.chat_view(tree, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok, "the read-back still holds the chat view")
        self.assertEqual(ax.box_state(box), "unreadable")
        self.assertEqual(ax.find_send_button(tree, box), (None, None),
                         "the press reader is unsure of this tree")
        self.assertTrue(ax.send_showing(tree))
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={2: swap})
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_unverified",
                                "send_button": True}])
        self.assertEqual(ops.value, "", "the clear itself ran")

    # Review m2-1: ax.box_state calls a box unreadable in two cases. The first (no value, no
    # count) is test_read_back_unreadable_box_is_unverified; the second is a string with no
    # visible character whose count is larger than its length: AX counts text it will not show.
    def test_read_back_hidden_count_box_is_unverified(self):
        for name, value in (("empty string", ""), ("invisible characters only", LRM)):
            with self.subTest(name):
                def hidden(snap, value=value):
                    for e in snap["elements"]:
                        if e.get("role") in ax.TEXT_ROLES:
                            e.update(value=value, nchars=7)
                    return snap
                tree = hidden(wa_tree("", False))
                ok, _, box = ax.chat_view(tree, ph.HEADER, ph.DIGITS)
                self.assertTrue(ok, "the read-back still holds the chat view")
                self.assertEqual(box["nchars"], 7)
                self.assertGreater(box["nchars"], len(box["value"]))
                self.assertEqual(ax.box_state(box), "unreadable")
                self.assertIs(ax.send_showing(tree), False)
                ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={2: hidden})
                got = clear_once(ops)
                self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_unverified",
                                        "send_button": False}])
                self.assertEqual(ops.value, "", "the clear itself ran")

    # Review m2-3: the read-back judges chat_view's box. An empty AXTextField (a sidebar search
    # field, left of the pane so chat_view still picks the compose box) listed AHEAD of a compose
    # box that holds a draft: a read-back that took the first text element would read it empty.
    def test_read_back_judges_the_compose_box_not_the_first_text_field(self):
        def search_first_with_draft(snap):
            search = el("AXTextField", 20, 60, 260, 24, value="", path=[0, 0, 3])
            snap["elements"].insert(1, search)
            for e in snap["elements"]:
                if e.get("path") == BOX_PATH:
                    e.update(value="a draft someone typed", nchars=len("a draft someone typed"))
            return snap
        tree = search_first_with_draft(wa_tree("", False))
        texts = [e for e in tree["elements"] if e.get("role") in ax.TEXT_ROLES]
        self.assertEqual(texts[0]["role"], "AXTextField", "the search field comes first")
        self.assertEqual(ax.box_state(texts[0]), "empty", "and reads empty")
        ok, _, box = ax.chat_view(tree, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok, "chat_view still finds the chat")
        self.assertEqual(box["path"], BOX_PATH, "and its box is the compose box")
        self.assertEqual(ax.box_state(box), "draft")
        self.assertIs(ax.send_showing(tree), False)
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={2: search_first_with_draft})
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_box_not_empty",
                                "send_button": False}])
        self.assertEqual(ops.value, "", "the clear itself ran")

    # Pins 2 proof survivor Q4: the same field, listed AFTER the compose box instead of ahead of
    # it. A read-back that took the LAST text element would read it empty and end ok. Mutation
    # that must turn it red: `state` read from the last ax.TEXT_ROLES element of the snapshot
    # instead of chat_view's box (the first-element mutation is the pin above's).
    def test_read_back_judges_the_compose_box_when_an_empty_text_field_comes_after_it(self):
        def search_last_with_draft(snap):
            search = el("AXTextField", 20, 60, 260, 24, value="", path=[0, 0, 3])
            snap["elements"].append(search)
            for e in snap["elements"]:
                if e.get("path") == BOX_PATH:
                    e.update(value="a draft someone typed", nchars=len("a draft someone typed"))
            return snap
        tree = search_last_with_draft(wa_tree("", False))
        texts = [e for e in tree["elements"] if e.get("role") in ax.TEXT_ROLES]
        self.assertEqual(texts[-1]["role"], "AXTextField", "the search field comes last")
        self.assertEqual(ax.box_state(texts[-1]), "empty", "and reads empty")
        self.assertEqual(texts[0]["path"], BOX_PATH, "the compose box comes first")
        ok, _, box = ax.chat_view(tree, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok, "chat_view still finds the chat")
        self.assertEqual(box["path"], BOX_PATH, "and its box is the compose box")
        self.assertEqual(ax.box_state(box), "draft")
        self.assertIs(ax.send_showing(tree), False)
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={2: search_last_with_draft})
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_box_not_empty",
                                "send_button": False}])
        self.assertEqual(ops.value, "", "the clear itself ran")

    # Review I-1 (brief 2026-11-04 clear check I-1): the read-back asks ax.send_showing, which is
    # True for ANY Send-labelled AXButton in the snapshot. The press reader (find_send_button)
    # answers "none" whenever it is unsure, so each tree below is also shown to read "none" there
    # (the old read-back would have passed it as `clear` ok).
    def readback_case(self, replace):
        """The read-back snapshot after an emptied box and a registered wake (no Send, the
        voice button) with its buttons replaced by `replace`; the box element is returned too."""
        def swap(snap):
            snap["elements"] = [e for e in snap["elements"] if e.get("role") != "AXButton"]
            snap["elements"] += replace
            return snap
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={2: swap})
        tree = swap(wa_tree("", False))
        box = next(e for e in tree["elements"] if e["role"] == "AXTextArea")
        return clear_once(ops), ax.find_send_button(tree, box), ops

    def assert_send_live(self, replace):
        got, press_reader, ops = self.readback_case(replace)
        self.assertEqual(press_reader, (None, None), "the press reader is unsure of this tree")
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_send_live",
                                "send_button": True}])
        self.assertEqual(ops.value, "", "the box itself reads empty")

    def test_read_back_two_send_buttons_is_send_live(self):
        self.assert_send_live([
            el("AXButton", 1110, 725, 30, 30, desc=LRM + "Send", path=SEND_PATH,
               identifier=ph.SEND_ID),
            el("AXButton", 1150, 725, 30, 30, desc=LRM + "Send", path=[0, 1, 7],
               identifier=ph.SEND_ID)])

    def test_read_back_send_without_identifier_is_send_live(self):
        self.assert_send_live([
            el("AXButton", 1110, 725, 30, 30, desc=LRM + "Send", path=SEND_PATH)])

    def test_read_back_send_outside_the_row_is_send_live(self):
        # far above the compose row (find_send_button's window is the box's row plus 60 px)
        self.assert_send_live([
            el("AXButton", 1110, 100, 30, 30, desc=LRM + "Send", path=SEND_PATH,
               identifier=ph.SEND_ID)])

    # Review I-1 re-check m-2, m-3 (reader scope): the read-back asks the whole snapshot, whatever
    # the element order, depth or parent. Each tree below is one a narrower reader would read as
    # "no Send": the last AXButton only (H1), the first 12 elements only (H5), only buttons under
    # the box's own parent (H3).
    def readback_tree(self, replace):
        """The read-back snapshot of readback_case, and its box, without running the clear."""
        tree = wa_tree("", False)
        tree["elements"] = [e for e in tree["elements"] if e.get("role") != "AXButton"]
        tree["elements"] += replace
        return tree, next(e for e in tree["elements"] if e["role"] == "AXTextArea")

    def assert_read_back_send_live(self, replace):
        got, _, ops = self.readback_case(replace)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_send_live",
                                "send_button": True}])
        self.assertEqual(ops.value, "", "the box itself reads empty")

    def test_read_back_send_before_other_buttons_is_send_live(self):
        # H1: the live outline of send 34 lists the window's own buttons after the compose row, so
        # the Send is not the last AXButton. Close, minimise and full-screen carry no Send label.
        replace = [
            el("AXButton", 1110, 725, 30, 30, desc=LRM + "Send", path=SEND_PATH,
               identifier=ph.SEND_ID),
            el("AXButton", 12, 12, 14, 14, desc="close button", path=[0, 3, 0]),
            el("AXButton", 32, 12, 14, 14, desc="minimize button", path=[0, 3, 1]),
            el("AXButton", 52, 12, 14, 14, desc="full screen button", path=[0, 3, 2])]
        tree, _ = self.readback_tree(replace)
        buttons = [e for e in tree["elements"] if e.get("role") == "AXButton"]
        self.assertIn(ax._norm(buttons[0].get("desc") or ""), ax.SEND_LABELS)
        self.assertGreaterEqual(len(buttons) - 1, 2, "at least two buttons follow the Send")
        for later in buttons[1:]:
            self.assertNotIn(ax._norm(later.get("desc") or ""), ax.SEND_LABELS)
        self.assert_read_back_send_live(replace)

    def test_read_back_send_deep_in_a_large_tree_is_send_live(self):
        # H5: the Send sits past element 40 of a tree that is not blind (no `truncated`, far
        # below the cap) and still holds the chat view. Filler texts carry no label of interest.
        filler = [el("AXStaticText", 340, 100 + i, 200, 14, value="filler %d" % i,
                     path=[0, 1, 20 + i]) for i in range(60)]
        send = el("AXButton", 1110, 725, 30, 30, desc=LRM + "Send", path=SEND_PATH,
                  identifier=ph.SEND_ID)
        tree, box = self.readback_tree(filler + [send])
        self.assertGreater(tree["elements"].index(send), 40, "the Send sits past element 40")
        self.assertIs(tree.get("truncated"), False)
        self.assertLess(len(tree["elements"]), ax.MAX_ELEMENTS)
        self.assertIs(ax.is_blind(tree), False)
        ok, _, _ = ax.chat_view(tree, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok, "the snapshot still holds the chat view")
        self.assertTrue(ax.is_empty_box(box), "and an empty box")
        self.assert_read_back_send_live(filler + [send])

    def test_read_back_send_under_another_parent_is_send_live(self):
        # H3: the Send-labelled button hangs under a different parent from the compose box
        send_path = [0, 2, 3]
        send = el("AXButton", 1110, 725, 30, 30, desc=LRM + "Send", path=send_path,
                  identifier=ph.SEND_ID)
        _, box = self.readback_tree([send])
        self.assertNotEqual(send["path"][:-1], box["path"][:-1],
                            "the Send's parent differs from the box's parent")
        self.assert_read_back_send_live([send])

    def test_read_back_voice_button_only_is_ok(self):
        # The compose bar with an emptied draft: Attach left, the emoji button inside the box, a
        # button right of it. The live outlines of sends 34 to 36 hold a 36 by 36 button right of
        # the box with a 13-character description and no identifier or label text; the labels used
        # here are the app's string table ("Record voice message") and two stand-ins. "Send voice
        # message" is a voice label that is no Send label (exact match after ax._norm).
        for voice in (LRM + "Record voice message", "Voice message", "Send voice message"):
            with self.subTest(voice):
                got, _, _ = self.readback_case([
                    el("AXButton", 300, 725, 24, 30, desc=LRM + "Attach", path=[0, 1, 4]),
                    el("AXButton", 1060, 728, 24, 24, desc=LRM + "Emoji picker", path=[0, 1, 7]),
                    el("AXButton", 1110, 725, 36, 36, desc=voice, path=MIC_PATH)])
                self.assertEqual(got, [{"step": "clear", "ok": True, "code": "ok",
                                        "send_button": False}])

    # Proof survivor X1 (I-1 proof): ax.send_showing reads the title as well as the description
    # (_button_label). A Send label carried only in the title is a showing Send.
    def test_read_back_send_label_in_title_is_send_live(self):
        for name, desc in (("description absent", None), ("description empty", "")):
            with self.subTest(name):
                got, _, ops = self.readback_case([
                    el("AXButton", 1110, 725, 30, 30, desc=desc, title=LRM + "Send",
                       path=SEND_PATH, identifier=ph.SEND_ID)])
                # only the title can say Send on this button: the description alone does not
                self.assertNotIn(ax._norm(desc or ""), ax.SEND_LABELS)
                self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_send_live",
                                        "send_button": True}])
                self.assertEqual(ops.value, "", "the box itself reads empty")

    # Proof survivor M9 (I-1 proof): both outputs of the read-back come from ax.send_showing, the
    # clear_box_not_empty branch's send_button included. The tree below is one the press reader
    # (find_send_button) is unsure of (two Send buttons), so a read-back that took send_button from
    # the press reader would record False here.
    def test_read_back_box_not_empty_records_send_from_the_strict_reader(self):
        replace = [
            el("AXButton", 1110, 725, 30, 30, desc=LRM + "Send", path=SEND_PATH,
               identifier=ph.SEND_ID),
            el("AXButton", 1150, 725, 30, 30, desc=LRM + "Send", path=[0, 1, 7],
               identifier=ph.SEND_ID)]

        def swap(snap):
            snap["elements"] = [e for e in snap["elements"] if e.get("role") != "AXButton"]
            snap["elements"] += replace
            return snap
        tree = swap(wa_tree(ph.TEXT, False))
        box = next(e for e in tree["elements"] if e["role"] == "AXTextArea")
        self.assertFalse(ax.is_empty_box(box), "the box still holds the text")
        self.assertEqual(ax.find_send_button(tree, box), (None, None),
                         "the press reader is unsure of this tree")
        self.assertTrue(ax.send_showing(tree))
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, ignored=("value",), script={2: swap})
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_box_not_empty",
                                "send_button": True}])
        self.assertEqual(ops.value, ph.TEXT, "the AX write was ignored: the box still holds it")

    def test_clear_blind_read_back_is_unverified(self):
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={2: blind_tree})
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_unverified"}])
        self.assertNotIn("send_button", got[0])
        self.assertEqual(ops.value, "", "the clear itself ran")

    # Review m-1: blind_tree has no element, so ax.chat_view fails on its own and the pin above
    # would stay green with the blind check deleted. These two read-backs hold the chat view, an
    # empty box and (second test) a showing Send; only the blind marks separate them from the
    # same tree read as `ok` or `clear_send_live`. Blind wins over every other read.
    def assert_blind_wins(self, tree, unmarked_expected, **ops_kw):
        marked = blind_holding_view(tree)
        # the fixture clears every other check: the view, an empty box (the Send read is the
        # caller's), and only the marks make the snapshot blind
        ok, _, box = ax.chat_view(marked, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok, "the blind snapshot still holds the chat view")
        self.assertTrue(ax.is_empty_box(box), "and an empty box")
        self.assertIs(ax.is_blind(marked), True)
        self.assertIs(ax.is_blind(tree), False)
        ops = ScriptedWa(value=ph.TEXT, script={2: blind_holding_view}, **ops_kw)
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_unverified"}])
        self.assertNotIn("send_button", got[0])
        self.assertEqual(ops.value, "", "the box itself reads empty: the clear ran")
        # the same tree without the blind marks, through the same helper
        ops = ScriptedWa(value=ph.TEXT, **ops_kw)
        self.assertEqual(clear_once(ops), [unmarked_expected])

    def test_clear_blind_read_back_holding_the_view_is_unverified(self):
        # no Send mode: the emptied box with the voice button, as test_read_back_voice_button_only_is_ok
        tree = wa_tree("", False)
        self.assertFalse(ax.send_showing(tree))
        self.assert_blind_wins(tree, {"step": "clear", "ok": True, "code": "ok",
                                      "send_button": False}, model=ph.TEXT)

    def test_clear_blind_read_back_with_send_showing_is_unverified(self):
        # Send showing mode: the wake does not register, so a Send-labelled button still shows
        # behind the emptied box
        tree = wa_tree("", True)
        self.assertTrue(ax.send_showing(tree))
        self.assert_blind_wins(tree, {"step": "clear", "ok": False, "code": "clear_send_live",
                                      "send_button": True}, model=ph.TEXT, wake_registers=False)

    # Proof survivor B6 (m-1 proof): blind wins over the box read too. The blind read-back holds
    # the chat view and a box that still holds the text; only the blind marks separate it from
    # the same tree read as clear_box_not_empty.
    def test_clear_blind_read_back_box_not_empty_is_unverified(self):
        tree = wa_tree(ph.TEXT, True)
        marked = blind_holding_view(tree)
        ok, _, box = ax.chat_view(marked, ph.HEADER, ph.DIGITS)
        self.assertTrue(ok, "the blind snapshot still holds the chat view")
        self.assertFalse(ax.is_empty_box(box), "and a box that is not empty")
        self.assertIs(ax.is_blind(marked), True)
        self.assertIs(ax.is_blind(tree), False)
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, ignored=("value",),
                         script={2: blind_holding_view})
        got = clear_once(ops)
        self.assertEqual(got, [{"step": "clear", "ok": False, "code": "clear_unverified"}])
        self.assertNotIn("send_button", got[0])
        self.assertEqual(ops.value, ph.TEXT, "the AX write was ignored: the box still holds it")
        # the same tree without the blind marks, through the same helper
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, ignored=("value",))
        self.assertEqual(clear_once(ops), [{"step": "clear", "ok": False,
                                            "code": "clear_box_not_empty", "send_button": True}])

    def test_clear_no_chat_view_read_back_is_unverified(self):
        cases = (("fallback path, read-back also without the view",
                  {1: wrong_header, 2: wrong_header}),
                 ("chat view gone on the read-back", {2: lambda snap: list_only_tree()}),
                 ("read-back snapshot failed", {2: not_ok}))
        for name, script in cases:
            with self.subTest(name):
                ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script=script)
                got = clear_once(ops)
                self.assertEqual(got, [{"step": "clear", "ok": False,
                                        "code": "clear_unverified"}])
                self.assertEqual(ops.value, "", "the clear itself ran")

    def test_clear_read_back_takes_one_snapshot_and_writes_nothing(self):
        ops = Wa(value=ph.TEXT, model=ph.TEXT)
        clear_once(ops)
        self.assertEqual(ops.calls, ["ax_snapshot", ("set_text", tuple(BOX_PATH), "", "value"),
                                     ("wake", tuple(BOX_PATH), ""), "ax_snapshot"])
        self.assertEqual(ops.sleeps, [0.5, sender.CLEAR_SETTLE],
                         "the 0.5 s before the wake, then the one settle wait; the read-back adds none")
        # a read-back that fails writes nothing more either
        ops = Wa(value=ph.TEXT, model=ph.TEXT, wake_registers=False)
        clear_once(ops)
        self.assertEqual(names(ops), ["ax_snapshot", "set_text", "wake", "ax_snapshot"])
        # Review m2-2: the same on every other outcome the read-back reaches, the unreadable
        # (Send gone and Send showing) and the draft (Send gone and Send showing) branches
        # included: one read-back snapshot, nothing written, keyed or pressed, no wait of its own.
        cases = (("unreadable, no send", unreadable_box, {}),
                 ("unreadable, send showing", unreadable_box, {"wake_registers": False}),
                 ("draft, no send", draft_box, {}),
                 ("draft, send showing", draft_box, {"wake_registers": False}))
        for name, script, kw in cases:
            with self.subTest(name):
                ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={2: script}, **kw)
                got = clear_once(ops)
                self.assertNotEqual(got[0]["code"], "ok")
                self.assertIn(got[0]["code"], ("clear_unverified", "clear_box_not_empty"))
                self.assertEqual(ops.calls, ["ax_snapshot",
                                             ("set_text", tuple(BOX_PATH), "", "value"),
                                             ("wake", tuple(BOX_PATH), ""), "ax_snapshot"])
                self.assertEqual(ops.snaps, 2, "the read-back took exactly one snapshot")
                self.assertEqual(ops.sleeps, [0.5, sender.CLEAR_SETTLE],
                                 "one settle wait before the read-back, none inside it")

    def test_clear_read_back_waits_to_settle_after_the_wake(self):
        # Review m-4: the wake ends ~0.15 s after the delete key; a slow change handler would
        # still show Send. Order from the fake's own call list: wake, sleep(1), the one snapshot.
        class OrderedWa(Wa):
            def sleep(self, s):
                super().sleep(s)
                self.calls.append(("sleep", s))

        self.assertEqual(sender.CLEAR_SETTLE, 1)
        ops = OrderedWa(value=ph.TEXT, model=ph.TEXT)
        self.assertEqual(clear_once(ops), [{"step": "clear", "ok": True, "code": "ok",
                                            "send_button": False}])
        self.assertEqual(ops.calls, ["ax_snapshot", ("set_text", tuple(BOX_PATH), "", "value"),
                                     ("sleep", 0.5), ("wake", tuple(BOX_PATH), ""),
                                     ("sleep", 1), "ax_snapshot"])
        self.assertEqual(ops.sleeps, [0.5, 1])
        # a wait that is only a poll would be a second look: the read-back stays at one snapshot
        ops = ScriptedWa(value=ph.TEXT, model=ph.TEXT, wake_registers=False)
        clear_once(ops)
        self.assertEqual(ops.snaps, 2, "the first look and the one read-back")
        self.assertEqual(ops.sleeps, [0.5, 1], "the failing read-back waited once, not again")

    def test_clear_without_an_ok_wake_takes_no_settle_wait(self):
        cases = (
            ("wake fails", Wa(value=ph.TEXT, model=ph.TEXT, wake_code="keys_failed"),
             "wake_keys_failed", [0.5]),
            ("set_text fails", Wa(value=ph.TEXT, model=ph.TEXT, codes={"value": "set_failed"}),
             "set_failed", []),
            ("ax_blind", ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={1: blind_tree}),
             "ax_blind", []),
            ("nothing_to_clear", Wa(value="someone typed this"), "nothing_to_clear", []))
        for name, ops, code, sleeps in cases:
            with self.subTest(name):
                self.assertEqual(clear_once(ops)[-1]["code"], code)
                self.assertNotIn(sender.CLEAR_SETTLE, ops.sleeps, "no settle wait")
                self.assertEqual(ops.sleeps, sleeps, "only the 0.5 s before a wake, if it ran")

    def test_clear_paths_before_the_read_back_unchanged(self):
        cases = (
            ("ax_blind", ScriptedWa(value=ph.TEXT, model=ph.TEXT, script={1: blind_tree}),
             {"step": "clear", "ok": False, "code": "ax_blind"}, ["ax_snapshot"]),
            ("nothing_to_clear", Wa(value="someone typed this"),
             {"step": "clear", "ok": True, "code": "nothing_to_clear"}, ["ax_snapshot"]),
            ("set_text fails", Wa(value=ph.TEXT, model=ph.TEXT, codes={"value": "set_failed"}),
             {"step": "clear", "ok": False, "code": "set_failed"}, ["ax_snapshot", "set_text"]),
            ("wake fails", Wa(value=ph.TEXT, model=ph.TEXT, wake_code="keys_failed"),
             {"step": "clear", "ok": False, "code": "wake_keys_failed"},
             ["ax_snapshot", "set_text", "wake"]))
        for name, ops, expected, calls in cases:
            with self.subTest(name):
                self.assertEqual(clear_once(ops), [expected])
                self.assertEqual(names(ops), calls, "no read-back snapshot")


if __name__ == "__main__":
    unittest.main()
