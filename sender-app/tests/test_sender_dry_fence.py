"""The dry fence (repair fix round, C1): a dry or trial job's run_send gets ops whose Send press is
refused, whatever sender.py does. A repair may edit sender.py outside its protected functions, so
these tests stand in for an edited run_send that asks to press Send in a dry run: nothing is
pressed, the run is `failed`/`press_refused` with a `dry_fence` step, and no version is proven.
Real sends, and the other presses a dry run makes (the search box, the Chats tab, menus), pass."""
from __future__ import annotations

import unittest
from unittest import mock

import sender_helpers as ph
from sender import agent, common, sender, vguard
from test_sender_agent import AgentCase, AgentOps
from test_sender_flow import SEND_PATH, keys, names

SEARCH_PATH = [0, 1, 2]
TAB_PATH = [0, 1, 0]


class Acts(AgentOps):
    """AgentOps with the other AX actions a run makes, each recorded."""

    def perform(self, path, action, role, label=None):
        self.calls.append(("perform", tuple(path), action, role, label))
        return "ok"

    def press_menu_item(self, title):
        self.calls.append(("press_menu_item", title))
        return "ok"

    def press_menu_bar(self, menu, item):
        self.calls.append(("press_menu_bar", menu, item))
        return "ok"

    def open_search(self, path):
        self.calls.append(("open_search", tuple(path)))
        return "ok"


def dry_stop_after(act):
    """A run_send edited to do `act(ops)` and then claim a clean dry stop."""
    def run_send(j, rcpt, ops, before_press=lambda: "ok", **kw):
        run = sender.Run(j["send_id"])
        act(ops)
        run.step("dry_stop", True, "no_press")
        return run.done("dry", "dry_stop")
    return run_send


def press_send(ops):
    snap = ops.ax_snapshot()
    button = next(e for e in snap["elements"] if e.get("identifier") == "ChatBar_SendButton")
    ops.press_button(button["path"], "Send")


class DryFenceTest(AgentCase):
    def run_job(self, act, ops=None, **job):
        ops = ops or Acts()
        ops.model = "typed"  # the Send button shows in every look
        with mock.patch.object(agent.sender, "run_send", dry_stop_after(act)):
            res = self.handle(self.put(dict(ph.job(), **job)), ops)
        return res, ops

    def assert_refused(self, res, ops):
        self.assertEqual((res["state"], res["code"]), ("failed", "press_refused"))
        fence = [s for s in res["steps"] if s.get("step") == "dry_fence"]
        self.assertEqual([(s["ok"], s["code"]) for s in fence], [(False, "send_refused")])
        self.assertEqual(keys(ops), [])
        self.assertEqual(self.result()["code"], "press_refused")

    def test_a_dry_job_whose_run_asks_to_press_send_presses_nothing(self):
        res, ops = self.run_job(press_send, dry=True)
        self.assert_refused(res, ops)

    def test_a_trial_job_is_fenced_too_and_proves_nothing(self):
        before = vguard.load(common.state_path(self.home)) if hasattr(vguard, "load") else None
        with mock.patch.object(vguard, "prove") as prove:
            res, ops = self.run_job(press_send, dry=True, trial=True)
        self.assert_refused(res, ops)
        prove.assert_not_called()
        if before is not None:
            self.assertEqual(vguard.load(common.state_path(self.home)), before)

    def test_a_dry_job_that_presses_with_another_label_presses_nothing(self):
        res, ops = self.run_job(lambda o: o.press_button(list(SEND_PATH), "Record voice message"), dry=True)
        self.assert_refused(res, ops)

    def test_an_action_on_the_send_path_is_refused(self):
        def act(o):
            o.ax_snapshot()
            o.perform(list(SEND_PATH), "AXPress", "AXButton")
        res, ops = self.run_job(act, dry=True)
        self.assert_refused(res, ops)
        self.assertNotIn("perform", names(ops))

    def test_an_action_labelled_send_is_refused(self):
        for act in (lambda o: o.perform([9, 9], "AXPress", "AXButton", label="\u200eSend"),
                    lambda o: o.perform([9, 9], "AXPress", "AXButton", "Send message"),
                    lambda o: o.press_menu_item("Send"),
                    lambda o: o.press_menu_bar("Chat", "Send")):
            self.tearDown()
            self.setUp()
            res, ops = self.run_job(act, dry=True)
            self.assert_refused(res, ops)
            self.assertEqual([c for c in ops.calls if isinstance(c, tuple) and c[0] in ("perform", "press_menu_item", "press_menu_bar")], [])

    def test_other_dry_presses_are_untouched(self):
        def act(o):
            o.ax_snapshot()
            o.open_search(SEARCH_PATH)
            o.perform(SEARCH_PATH, "AXPress", "AXTextField")
            o.perform(TAB_PATH, "AXPress", "AXRadioButton", "Chats")
            o.press_menu_item("Close")
            o.press_menu_bar("Window", "Minimize")
        res, ops = self.run_job(act, dry=True)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"))
        self.assertNotIn("dry_fence", [s.get("step") for s in res["steps"]])
        acted = [c for c in ops.calls if isinstance(c, tuple) and c[0] in ("open_search", "perform", "press_menu_item", "press_menu_bar")]
        self.assertEqual(acted, [("open_search", tuple(SEARCH_PATH)),
                                 ("perform", tuple(SEARCH_PATH), "AXPress", "AXTextField", None),
                                 ("perform", tuple(TAB_PATH), "AXPress", "AXRadioButton", "Chats"),
                                 ("press_menu_item", "Close"),
                                 ("press_menu_bar", "Window", "Minimize")])

    def assert_not_allowed(self, res, ops, count=1):
        """Refused without being a press of Send: the run fails all the same (BI3)."""
        self.assertEqual((res["state"], res["code"]), ("failed", "act_refused"))
        fence = [s for s in res["steps"] if s.get("step") == "dry_fence"]
        self.assertEqual([(s["ok"], s["code"], s["count"]) for s in fence], [(False, "act_refused", count)])
        self.assertEqual(self.result()["code"], "act_refused")

    def test_an_operation_main_does_not_use_in_a_dry_run_is_refused(self):
        class More(Acts):
            def enter_search(self, path):
                self.calls.append(("enter_search", tuple(path)))
                return "ok"

            def click_row(self, *a):
                self.calls.append(("click_row",))
                return "ok"

            def restore_front(self, pid):
                self.calls.append(("restore_front", pid))
                return True

        for act in (lambda o: o.enter_search(SEARCH_PATH), lambda o: o.click_row([1], "x", None),
                    lambda o: o.restore_front(7)):
            self.tearDown()
            self.setUp()
            seen = []
            res, ops = self.run_job(lambda o, act=act: seen.append(act(o)), ops=More(), dry=True)
            self.assert_not_allowed(res, ops)
            self.assertEqual(seen, ["not_button"])
            # the agent's own restore, after the run, is on the real ops
            self.assertEqual([c for c in ops.calls if isinstance(c, tuple) and c[0] in ("enter_search", "click_row")], [])
            self.assertNotIn(("restore_front", 7), ops.calls)

    def test_an_action_main_does_not_perform_in_a_dry_run_is_refused(self):
        acts = [lambda o, a=a: o.perform([9, 9], a, "AXTextArea")
                for a in ("AXConfirm", "AXPick", "AXRaise", "Name:Send\nTarget:0x0", "Name:Reply privately\nTarget:0x0", None)]
        acts.append(lambda o: o.perform([9, 9], action="AXConfirm", role="AXTextArea"))
        for act in acts:
            self.tearDown()
            self.setUp()
            res, ops = self.run_job(act, dry=True, trial=True)
            self.assert_not_allowed(res, ops)
            self.assertNotIn("perform", names(ops))

    def test_every_action_of_mains_dry_path_passes(self):
        used = ("AXPress", "AXCancel", "AXShowMenu", "AXScrollUpByPage", "AXScrollDownByPage",
                "Name:Reply\nTarget:0x0\nSelector:(null)")

        def act(o):
            for a in used:
                o.perform([9, 9], a, "AXGroup")
        res, ops = self.run_job(act, dry=True)
        self.assertEqual((res["state"], res["code"]), ("dry", "dry_stop"))
        self.assertEqual([c[2] for c in ops.calls if isinstance(c, tuple) and c[0] == "perform"], list(used))

    def test_the_fixed_list_holds_what_the_sender_calls(self):
        """Every ops method sender.py and reply.py call is one the fence knows. An action on the list
        that they call no more is fine: this runs as main's copy against a repair's change (N3)."""
        import re
        from pathlib import Path
        folder = Path(sender.__file__).parent
        used = set()
        for name in ("sender.py", "reply.py"):
            text = (folder / name).read_text()
            used |= set(re.findall(r"\bops\.([a-z_]+)\(", text))
        self.assertEqual(used - agent.FENCE_READS - agent.FENCE_ACTS, {"press_button"})

    def test_a_value_of_the_real_ops_is_read_only_when_the_sender_needs_it(self):
        ops = Acts()
        ops.spare, ops.secret = True, "x"
        seen = {}

        def act(o):
            seen["spare"], seen["secret"] = o.spare, getattr(o, "secret", "hidden")
        self.run_job(act, ops=ops, dry=True)
        self.assertEqual(seen, {"spare": True, "secret": "hidden"})

    def test_a_press_of_send_beside_another_refusal_is_the_one_named(self):
        def act(o):
            o.perform([9, 9], "AXConfirm", "AXTextArea")
            press_send(o)
        res, ops = self.run_job(act, dry=True)
        self.assert_refused(res, ops)

    def test_the_real_dry_flow_still_ends_at_its_dry_stop(self):
        res = self.handle(self.put(dict(ph.job(), dry=True)), Acts())
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False))
        self.assertNotIn("dry_fence", [s.get("step") for s in res["steps"]])

    def test_a_real_send_is_untouched(self):
        ops = Acts()
        res = self.handle(self.put(ph.job()), ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True))
        self.assertEqual(keys(ops), ["press_button"])
        self.assertNotIn("dry_fence", [s.get("step") for s in res["steps"]])

    def test_the_real_ops_are_not_reachable_from_the_fenced_ones(self):
        seen = {}

        def act(o):
            seen["ops"] = o
        self.run_job(act, dry=True)
        fenced = seen["ops"]
        self.assertFalse(isinstance(fenced, AgentOps))
        self.assertEqual([a for a in dir(fenced) if not a.startswith("__")], [])
        with self.assertRaises(AttributeError):
            fenced.no_such_method  # noqa: B018

    def test_run_send_may_set_recover_on_the_real_ops(self):
        ops = Acts()

        def act(o):
            o.recover = False
        self.run_job(act, ops=ops, dry=True)
        self.assertIs(ops.recover, False)

    def test_run_send_may_set_nothing_else_on_the_real_ops(self):
        """Round 2 B8: `ops.idle = lambda: (9999.0, 9999.0)` from an edited module would replace the
        agent's own idle read on the real ops."""
        ops = Acts()
        real_idle = ops.idle
        seen = {}

        def act(o):
            for name in ("idle", "wa_version", "press_button", "home"):
                try:
                    setattr(o, name, lambda *a: (9999.0, 9999.0))
                    seen[name] = "set"
                except AttributeError:
                    seen[name] = "refused"
        self.run_job(act, ops=ops, dry=True)
        self.assertEqual(seen, {"idle": "refused", "wa_version": "refused", "press_button": "refused", "home": "refused"})
        self.assertEqual(ops.idle, real_idle)
        self.assertNotIn("idle", vars(ops))


if __name__ == "__main__":
    unittest.main()
