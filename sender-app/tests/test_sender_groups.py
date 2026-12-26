"""Group send, sender side (D-2026-10-23-18 "Prove groups"). The sender has its own switch,
matching the board's `send.groups`: its config may say `"groups": true` (a strict boolean; absent
is off), and a group job is taken only then and only for a group JID that `allow_jids` lists.
With the switch off a group job is refused at parse exactly as before (`not_one_to_one`).

Everything else is the one-to-one flow with a group recipient from WhatsApp's DB: the header is
the group's subject, the chat is opened from the chat list (never a URL), and the contents check
is mandatory, with no name fallback for a group at all. Fake AX layer and fixture DBs only."""
from __future__ import annotations

import json
import unittest

import sender_helpers as ph
from sender import agent, common, job, status
from test_sender_agent import AgentCase, AgentOps

G = "120363000000000001@g.us"
G_OLD = "999599123456-1514391234@g.us"  # an older group: the creator's number, a dash, a time
WRONG = ("true", 1, 0, None, [], {}, "false")


def parse_code(body, **kw):
    try:
        job.parse(json.dumps(body).encode(), "41", **kw)
    except job.JobError as e:
        return e.code
    return "accepted"


class SenderGroupConfigTest(unittest.TestCase):
    def test_absent_is_off_and_the_old_shape_is_unchanged(self):
        self.assertEqual(common.validate_config({"allow_jids": None}), {"allow_jids": None})
        self.assertIsNot(common.validate_config({"allow_jids": None}).get("groups"), True)

    def test_on_with_group_jids_listed(self):
        cfg = {"allow_jids": [G, G_OLD, ph.JID], "groups": True}
        self.assertEqual(common.validate_config(cfg), cfg)
        self.assertEqual(common.validate_config({"allow_jids": [G], "groups": False}),
                         {"allow_jids": [G], "groups": False})

    def test_a_wrong_typed_switch_is_a_config_error(self):
        for bad in WRONG:
            with self.assertRaises(common.ConfigError, msg=repr(bad)):
                common.validate_config({"allow_jids": [G], "groups": bad})

    def test_a_malformed_group_jid_is_a_config_error(self):
        for bad in ("120363@g.us", "abc@g.us", "@g.us", G + "\n", " " + G, "0" + G, G.upper(),
                    "999599123456-@g.us", "-1514391234@g.us", "120363000000000001@broadcast"):
            with self.assertRaises(common.ConfigError, msg=repr(bad)):
                common.validate_config({"allow_jids": [bad], "groups": True})

    def test_no_other_key(self):
        with self.assertRaises(common.ConfigError):
            common.validate_config({"allow_jids": None, "groups": True, "extra": 1})

    def test_a_wrong_typed_switch_stops_the_sender(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            home = Path(d)
            common.app_support(home).mkdir(parents=True)
            common.config_path(home).write_text(json.dumps({"allow_jids": [G], "groups": "true"}))
            with self.assertLogs("lessons-sender", "ERROR"):
                self.assertEqual(agent.main(home=home, loops=0), 2)


class SenderGroupJobTest(unittest.TestCase):
    def test_off_a_group_job_is_not_one_to_one_as_before(self):
        for kw in ({}, {"groups": False}) + tuple({"groups": bad} for bad in WRONG):
            self.assertEqual(parse_code(ph.job(jid=G), **kw), "not_one_to_one", kw)

    def test_on_a_group_job_is_accepted(self):
        for jid in (G, G_OLD):
            self.assertEqual(parse_code(ph.job(jid=jid), groups=True), "accepted", jid)
            self.assertEqual(job.parse(json.dumps(ph.job(jid=jid)).encode(), "41", groups=True)["chat_jid"], jid)

    def test_on_a_malformed_group_jid_is_still_refused(self):
        for jid in ("120363@g.us", "abc@g.us", "@g.us", G + "\n", "0" + G, "999599123456-@g.us"):
            self.assertIn(parse_code(ph.job(jid=jid), groups=True), ("bad_jid", "not_one_to_one"), jid)
            self.assertNotEqual(parse_code(ph.job(jid=jid), groups=True), "accepted", jid)

    def test_on_broadcasts_and_newsletters_stay_refused(self):
        for jid in ("status@broadcast", "120363000000000001@newsletter"):
            self.assertEqual(parse_code(ph.job(jid=jid), groups=True), "not_one_to_one", jid)

    def test_on_one_to_one_jobs_are_unchanged(self):
        self.assertEqual(parse_code(ph.job(), groups=True), "accepted")
        self.assertEqual(parse_code(ph.job(jid="77770001@lid"), groups=True), "accepted")
        self.assertEqual(parse_code(ph.job(jid="99955500077"), groups=True), "bad_jid")


class SenderGroupGateTest(AgentCase):
    """The agent's gate: switch on and the group JID listed, else nothing is looked up."""

    def go(self, cfg, sid="41"):
        self.cfg = cfg
        ops = AgentOps(chat_error=status.ChatError("chat_not_found"))  # stops right after the lookup
        return self.handle(self.put(ph.job(jid=G, send_id=sid)), ops), ops

    def test_switch_on_and_listed_reaches_the_recipient_lookup(self):
        res, ops = self.go({"allow_jids": [G], "groups": True})
        self.assertEqual(ops.calls, [("lookup_chat", G)])
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_found"))

    def test_switch_on_with_no_allowlist_allows_no_group(self):
        res, ops = self.go({"allow_jids": None, "groups": True})
        self.assertEqual(("no allowlist", res["code"], res["pressed"], len(ops.calls)),
                         ("no allowlist", "not_allowed", False, 0))

    def test_switch_on_but_not_listed_is_refused(self):
        for i, allow in enumerate(([], [ph.JID], [G_OLD])):
            res, ops = self.go({"allow_jids": allow, "groups": True}, sid=f"n{i}")
            self.assertEqual((res["state"], res["code"], res["pressed"], ops.calls),
                             ("failed", "not_allowed", False, []), allow)

    def test_switch_off_with_the_group_listed_is_refused_as_before(self):
        for i, cfg in enumerate([{"allow_jids": [G]}, {"allow_jids": [G], "groups": False}]
                                + [{"allow_jids": [G], "groups": bad} for bad in WRONG]):
            res, ops = self.go(cfg, sid=f"o{i}")
            self.assertEqual((res["code"], res.get("job_error"), res["pressed"], ops.calls),
                             ("bad_job", "not_one_to_one", False, []), cfg)

    def test_switch_on_one_to_one_jobs_keep_their_allowlist_rule(self):
        self.cfg = {"allow_jids": None, "groups": True}
        self.assertEqual(self.handle(self.put(), AgentOps())["state"], "sent")
        self.cfg = {"allow_jids": [G], "groups": True}
        self.assertEqual(self.handle(self.put(ph.job(send_id="42")), AgentOps())["code"], "not_allowed")


SUBJECT = "თოვლი სკი 🎿 14.01"  # Georgian and an emoji, as real group subjects are
G_PK = 5


class GroupRecipientTest(unittest.TestCase):
    """status.lookup_chat for a group JID: the header is the group's subject, whole, from its
    own chat row; no digits, never a URL; `group` True; a same-named chat makes it not unique."""

    def setUp(self):
        import tempfile
        self._tmp = tempfile.TemporaryDirectory()
        self.n = 0

    def tearDown(self):
        self._tmp.cleanup()

    def lookup(self, chats, jid=G, **kw):
        from pathlib import Path
        self.n += 1
        home = Path(self._tmp.name) / f"h{self.n}"
        db = ph.make_db(home, [], chats=chats, **kw)
        return status.lookup_chat(db, jid)

    def code(self, chats, jid=G):
        try:
            self.lookup(chats, jid)
        except status.ChatError as e:
            return e.code
        return "found"

    def test_the_header_is_the_subject_whole(self):
        r = self.lookup({G_PK: (G, SUBJECT, 1)})
        self.assertEqual(r, {"chat_pk": G_PK, "header_name": SUBJECT, "digits": None, "url": False,
                             "name_unique": True, "group": True})

    def test_a_long_subject_is_not_cut(self):
        long = "Kestrel " + "ს" * 110  # longer than the board's 100-character display cut
        self.assertEqual(self.lookup({G_PK: (G, long, 1)})["header_name"], long)

    def test_the_subject_is_cleaned_as_the_board_cleans_names(self):
        self.assertEqual(self.lookup({G_PK: (G, " Ski\n\u200eGroup ", 1)})["header_name"], "Ski Group")

    def test_a_group_without_a_subject_is_refused(self):
        for empty in ("", "  ", "\u200e", None):
            self.assertEqual(self.code({G_PK: (G, empty, 1)}), "header_unknown", repr(empty))

    def test_a_group_jid_on_a_row_that_is_not_a_group_is_refused(self):
        self.assertEqual(self.code({G_PK: (G, SUBJECT, 0)}), "chat_not_found")

    def test_a_one_to_one_recipient_says_it_is_not_a_group(self):
        self.assertNotIn("group", self.lookup({}, jid=ph.JID))  # 1:1 lookups keep their shape

    def test_another_group_with_the_same_subject_is_a_clash(self):
        r = self.lookup({G_PK: (G, SUBJECT, 1), 6: (G_OLD, SUBJECT, 1)})
        self.assertEqual((r["name_unique"], r["group"]), (False, True))

    def test_a_person_named_like_the_subject_is_a_clash(self):
        r = self.lookup({G_PK: (G, "Ski Group", 1), 6: ("99955500088@s.whatsapp.net", "ski  group", 0)})
        self.assertIs(r["name_unique"], False)

    def test_an_unrelated_chat_is_no_clash(self):
        r = self.lookup({G_PK: (G, SUBJECT, 1), 6: (G_OLD, "Another group", 1)})
        self.assertIs(r["name_unique"], True)

    def test_a_one_to_one_recipient_named_like_a_group_is_not_unique(self):
        r = self.lookup({G_PK: (G, ph.HEADER, 1)}, jid=ph.JID)
        self.assertEqual((r["name_unique"], r.get("group")), (False, None))


# ---- the send flow for a group: a fake WhatsApp with a group open or only in the chat list ----

from contents_helpers import bubbles, msgs  # noqa: E402
from sender import sender as sender_mod  # noqa: E402
from sender_helpers import el  # noqa: E402
from test_sender_contents import BubbleWa  # noqa: E402
from test_sender_flow import assert_no_press, keys, names, step, steps, wa_tree  # noqa: E402

# Three members and the instructor's own number, oldest first: (from_me, text), each incoming with its sender.
GM = msgs((False, "Is the 10:00 lesson on?"), (True, "Yes, at the lift"), (False, "Can I bring my son?"),
          (False, "We are four, ok?"), (True, "Yes, see you all"))
SENDERS = {0: "Nika", 2: "~ Levan 🏂", 3: "+999 555 12 34 56"}  # by index in GM: the line on top
OTHER_GM = msgs((False, "Bus at 8?"), (True, "Yes"), (False, "Thanks"), (False, "ok"), (True, "Bring passes"))


def group_bubbles(messages, senders, fmt="24", gap=30):
    """bubbles() with each bubble named in `senders` carrying its sender's name in its
    description's prefix, as measured in the Kestrel session (turn 3, D-2026-10-27-02: a group's
    incoming prefix is longer than an outgoing one); turn 2's guess drew it as a line on top."""
    prefixes = {i: "q" * 8 + " " + name + ", " for i, name in senders.items()
                if i < len(messages)}
    return bubbles(messages, fmt, gap=gap, prefixes=prefixes)


def group_rcpt(subject=SUBJECT, name_unique=True, chat_pk=ph.CHAT_PK):
    return {"header_name": subject, "digits": None, "chat_pk": chat_pk, "url": False,
            "name_unique": name_unique, "group": True}


class GroupWa(BubbleWa):
    """BubbleWa for a group: the open chat's header is `subject` with the members line under it,
    incoming bubbles carry their sender line (`senders`), and while the group is not open it is
    only a row in the chat list (`open=False`, the default: a group is never opened by URL).
    `shown` is what the open chat's bubbles are (default `screen`), `top` its header."""

    def __init__(self, subject=SUBJECT, senders=None, open=False, top=None, extra=(), **kw):
        super().__init__(open=open, **kw)
        self.subject, self.top = subject, top or subject
        self.senders = SENDERS if senders is None else senders
        self.extra = list(extra)

    def ax_snapshot(self):
        self.calls.append("ax_snapshot")
        self.snaps += 1
        fn = self.hooks.get("snap", {}).get(self.snaps)
        if fn:
            fn(self)
        if not self.open:
            els = [el("AXWindow", 0, 0, 1200, 800, title="WhatsApp", path=[0]),
                   el("AXStaticText", 20, 100, 260, 20, value=self.subject, path=[0, 0, 1]),
                   el("AXStaticText", 20, 300, 260, 20, value="Other Chat", path=[0, 0, 9]),
                   el("AXStaticText", 340, 20, 300, 30, value="Other Chat", path=[0, 1, 0]),
                   el("AXTable", 0, 60, 300, 700, path=[0, 0]),  # the chat list
                   el("AXTextArea", 330, 720, 760, 40, value="", path=[0, 1, 5])]
            return {"ok": True, "frontmost": False, "truncated": False, "windows": 1, "elements": els}
        t = wa_tree(self.value, bool(self.model), header=self.top, send_label=self.send_label)
        t["elements"] = [e for e in t["elements"] if not (e.get("path") == [0, 0, 1])]
        t["elements"].append(el("AXStaticText", 20, 100, 260, 20, value=self.subject, path=[0, 0, 1]))
        t["elements"].append(el("AXStaticText", 340, 52, 400, 14, value="Nika, Levan, You", path=[0, 1, 1]))
        t["elements"] += group_bubbles(self.screen, self.senders, self.fmt, self.gap) + self.extra
        return t


def gsend(ops, rcpt=None, dry=False):
    return sender_mod.run_send(dict(ph.job(jid=G), dry=dry), rcpt or group_rcpt(), ops)


class GroupNoNameFallbackTest(unittest.TestCase):
    """Brief 4: for a group, a contents check that cannot be made refuses, even with a name no
    other chat shares (subjects repeat across seasons): no name fallback for groups at all."""

    def test_a_media_tail_in_a_group_refuses_even_with_a_unique_subject(self):
        ops = GroupWa(screen=GM, db=GM)
        ops.kinds = {0: "image"}
        res = gsend(ops, group_rcpt(name_unique=True))
        assert_no_press(self, ops, res, "contents_unavailable")
        s = step(res, "contents")
        self.assertEqual((s["code"], s["reason"], s["names_only"]), ("unavailable", "non_text_tail", False))
        self.assertNotIn("set_text", names(ops))

    def test_a_new_group_with_fewer_messages_than_n_refuses(self):
        ops = GroupWa(screen=GM[:2], db=GM[:2])
        res = gsend(ops, group_rcpt(name_unique=True))
        assert_no_press(self, ops, res, "contents_unavailable")
        self.assertEqual(step(res, "contents")["reason"], "few_expected")

    def test_the_same_shape_one_to_one_still_falls_back(self):
        ops = BubbleWa(screen=GM[:2], db=GM[:2])
        res = sender_mod.run_send(ph.job(), ph.rcpt(name_unique=True), ops)
        self.assertEqual((res["code"], step(res, "contents")["names_only"]), ("ok", True))


class GroupBubblesTest(unittest.TestCase):
    """Brief 4: an incoming group bubble carries its sender's name. Turn 3: the name sits in
    the description's prefix, which the reader finds rather than cuts (test_turn3_reader's
    HoldsTest); the comparison stays text, side and minute, as for 1:1 chats. Who sent each
    message is never compared: it would bring back the name sources the contents check exists
    to avoid."""


    def test_the_whole_flow_sends_on_three_matching_looks(self):
        ops = GroupWa(screen=GM, db=GM)
        res = gsend(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True), res)
        for name in ("contents", "contents_filled", "contents_press"):
            s = step(res, name)
            self.assertEqual((s["ok"], s["code"], s["matched"], s["names_only"]), (True, "match", 4, False), name)


class SameSubjectGroupsTest(unittest.TestCase):
    """Brief 3: two groups with one subject. The header cannot tell them apart, so the contents
    decide (name_unique False, no name fallback): the other group open refuses before typing,
    the right one sends."""

    def test_the_other_group_open_is_a_mismatch_and_nothing_is_typed(self):
        ops = GroupWa(screen=OTHER_GM, db=GM)
        res = gsend(ops, group_rcpt(name_unique=False))
        assert_no_press(self, ops, res, "contents_mismatch")
        self.assertNotIn("set_text", names(ops))

    def test_the_right_group_open_sends(self):
        ops = GroupWa(screen=GM, db=GM)
        res = gsend(ops, group_rcpt(name_unique=False))
        self.assertEqual((res["state"], res["code"]), ("sent", "ok"))


class RealDbGroupWa(GroupWa):
    """GroupWa whose recipient and tail come from the REAL status reads over a fixture DB."""

    def __init__(self, home, **kw):
        super().__init__(**kw)
        self.real = sender_mod.RealOps(home)

    def lookup_chat(self, jid):
        self.calls.append(("lookup_chat", jid))
        return self.real.lookup_chat(jid)

    def recent_tail(self, chat_pk, n):
        self.calls.append(("recent_tail", chat_pk, n))
        return self.real.recent_tail(chat_pk, n)


class GroupEndToEndTest(AgentCase):
    """The agent, the real DB lookup and tail, and a fake WhatsApp with the group only in the chat
    list: the group is opened from its row by its subject, its header checked, its contents
    matched, then pressed (or, dry, stopped before the press)."""

    def setUp(self):
        super().setUp()
        self.cfg = {"allow_jids": [G], "groups": True}
        rows = [(10 + i, ph.CHAT_PK, me, ts, text) for i, (me, ts, text) in enumerate(GM)]
        ph.make_db(self.home, rows, chats={ph.CHAT_PK: (G, SUBJECT, 1)})
        self.clock = [ph.created_ts(ph.job(jid=G))]

    def go(self, ops, dry=False, sid="41"):
        return self.handle(self.put(dict(ph.job(jid=G, send_id=sid), dry=dry)), ops)

    def test_a_group_is_opened_from_the_chat_list_by_its_subject_and_sent(self):
        from test_sender_flow import FLOW
        ops = RealDbGroupWa(self.home, screen=GM)
        res = self.go(ops)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("sent", "ok", True), res)
        self.assertEqual(steps(res), ["version", "idle"] + FLOW + ["restore_front"])  # round 3: the restore step ends the list; the agent's version read leads (vguard), its idle wait follows (round 2a)
        o = step(res, "open_chat")
        self.assertEqual((o["how"], o["row"], o["row_open"], o["row_how"], o["row_level"]),
                         ("press", "ok", "ok", "press", 0))
        self.assertEqual((ops.urls, "open_url" in names(ops)), ([], False))
        self.assertIn(("row_act", (0, 0, 1), "press", 0), ops.calls)
        self.assertEqual([r["rung"] for r in o["routes"]], ["already_open", "frontmost", "press"])
        self.assertEqual(step(res, "header_check")["code"], "ok")

    def test_a_dry_run_records_the_same_codes_and_counts_as_a_one_to_one_dry_run(self):
        from test_sender_dry import DRY_STEPS
        from test_sender_contents import BubbleWa as OneToOne
        res = self.go(RealDbGroupWa(self.home, screen=GM), dry=True)
        self.assertEqual((res["state"], res["code"], res["pressed"]), ("dry", "dry_stop", False))
        self.assertEqual(steps(res), ["version", "idle"] + DRY_STEPS + ["restore_front"])  # round 3: the restore step ends the list; the agent's version read leads (vguard), its idle wait follows (round 2a)
        one = sender_mod.run_send(dict(ph.job(), dry=True), ph.rcpt(name_unique=False), OneToOne(screen=GM, db=GM))
        self.assertEqual(steps(one), DRY_STEPS)
        fields = ("step", "ok", "code", "reason", "expected", "observed", "matched", "need", "names_only")
        pick = lambda r: [tuple(x.get(f) for f in fields) for x in r["steps"] if x["step"].startswith("contents")]
        self.assertEqual(pick(res), pick(one))
        self.assertEqual(self.sends(), [])  # a dry run never counts

    def test_a_cut_or_longer_top_label_is_not_the_group(self):
        for top in (SUBJECT[:-2], SUBJECT + " 2", "თოვლი"):
            ops = RealDbGroupWa(self.home, screen=GM, top=top, open=True)
            res = self.go(ops, sid=f"t{len(top)}")
            self.assertEqual((res["state"], res["code"], res["pressed"]), ("failed", "chat_not_open", False), top)
            self.assertNotIn("set_text", names(ops), top)

    def test_the_subject_lower_in_the_pane_is_not_the_header(self):
        lower = el("AXStaticText", 340, 70, 300, 20, value=SUBJECT, path=[0, 1, 70])
        ops = RealDbGroupWa(self.home, screen=GM, top="Other Chat", open=True, extra=[lower])
        res = self.go(ops)
        self.assertEqual((res["code"], res["pressed"]), ("chat_not_open", False))
        self.assertNotIn("set_text", names(ops))

    def test_a_group_missing_from_the_chat_list_is_never_opened_by_url(self):
        ops = RealDbGroupWa(self.home, screen=GM, subject="Another group")
        res = self.go(ops)
        self.assertEqual((res["code"], step(res, "open_chat")["row"], ops.urls), ("chat_not_open", "row_not_found", []))

    def test_no_text_subject_names_or_numbers_in_the_result_or_the_log(self):
        with self.assertLogs("lessons-sender", "INFO") as logs:
            res = self.go(RealDbGroupWa(self.home, screen=GM))
            self.go(RealDbGroupWa(self.home, screen=OTHER_GM), sid="42")
            self.go(RealDbGroupWa(self.home, screen=GM), dry=True, sid="43")
        blob = json.dumps([res, self.result(), self.result("42"), self.result("43"), logs.output],
                          ensure_ascii=False)
        self.assertEqual(self.result("42")["code"], "contents_mismatch")
        for secret in [SUBJECT, "თოვლი", "Nika", "Levan", "999 555", G.split("@")[0], ph.TEXT,
                       "Gamarjoba"] + [t for _, _, t in GM + OTHER_GM if len(t) >= 8]:
            self.assertNotIn(secret, blob, secret)


# ---- D-2026-11-09-06: `allow_groups`, groups allowed while one-to-one chats stay open ----------
# allow_jids null (any one-to-one chat) plus groups true plus allow_groups ("all" or a list of
# group JIDs) lets named groups through. Synthetic JIDs only.

AG_BAD = (("ALL", "ALL"), ("yes", "yes"), ("all with a space", "all "), ("empty string", ""),
          ("number", 1), ("zero", 0), ("true", True), ("false", False), ("object", {"all": 1}),
          ("one-to-one JID", [ph.JID]), ("lid JID", ["77770001@lid"]),
          ("one-to-one next to a group", [G, ph.JID]), ("malformed group JID", ["120363@g.us"]),
          ("group JID with a newline", [G + "\n"]), ("non-string entry", [123]),
          ("null entry", [None]), ("the word all in a list", ["all"]))


class AllowGroupsConfigTest(unittest.TestCase):
    def test_allow_groups_absent_null_list_and_all_load(self):
        base = {"allow_jids": None, "groups": True}
        self.assertEqual(common.validate_config(base), base)
        self.assertNotIn("allow_groups", common.validate_config(base))
        for ag in (None, [G], [G, G_OLD], "all"):
            cfg = dict(base, allow_groups=ag)
            self.assertEqual(common.validate_config(cfg), cfg, repr(ag))
        self.assertEqual(common.validate_config({"allow_jids": None, "allow_groups": None}),
                         {"allow_jids": None, "allow_groups": None})

    def test_allow_groups_empty_list_allows_no_group(self):
        cfg = {"allow_jids": None, "groups": True, "allow_groups": []}
        self.assertEqual(common.validate_config(cfg), cfg)

    def test_allow_groups_bad_values_are_config_errors(self):
        for label, bad in AG_BAD:
            with self.subTest(label):
                with self.assertRaises(common.ConfigError) as cm:
                    common.validate_config({"allow_jids": None, "groups": True, "allow_groups": bad})
                self.assertIn("allow_groups", str(cm.exception))

    def test_allow_groups_bad_value_stops_the_sender(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            home = Path(d)
            common.app_support(home).mkdir(parents=True)
            common.config_path(home).write_text(json.dumps(
                {"allow_jids": None, "groups": True, "allow_groups": "ALL"}))
            with self.assertLogs("lessons-sender", "ERROR"):
                self.assertEqual(agent.main(home=home, loops=0), 2)

    def test_allow_groups_needs_groups_on(self):
        for label, off in (("absent", {}), ("false", {"groups": False})):
            for ag in ("all", [G], []):
                with self.subTest(label, allow_groups=ag):
                    with self.assertRaises(common.ConfigError) as cm:
                        common.validate_config(dict({"allow_jids": None, "allow_groups": ag}, **off))
                    self.assertIn("allow_groups", str(cm.exception))
        self.assertEqual(common.validate_config({"allow_jids": None, "groups": False, "allow_groups": None}),
                         {"allow_jids": None, "groups": False, "allow_groups": None})

    def test_allow_groups_with_an_allow_jids_list_is_a_config_error(self):
        for allow in ([], [G], [ph.JID]):
            for ag in ("all", [G], []):
                with self.subTest(allow_jids=allow, allow_groups=ag):
                    with self.assertRaises(common.ConfigError) as cm:
                        common.validate_config({"allow_jids": allow, "groups": True, "allow_groups": ag})
                    self.assertIn("allow_groups", str(cm.exception))
        cfg = {"allow_jids": [G], "groups": True, "allow_groups": None}
        self.assertEqual(common.validate_config(cfg), cfg)

    def test_an_unknown_key_beside_allow_groups_is_still_a_config_error(self):
        with self.assertRaises(common.ConfigError):
            common.validate_config({"allow_jids": None, "groups": True, "allow_group": "all"})


class AllowGroupsGateTest(AgentCase):
    """agent._gated for a group JID with allow_jids null: allow_groups decides, else not_allowed."""

    def go(self, cfg, jid=G, sid="41", dry=False):
        self.cfg = cfg
        ops = AgentOps(chat_error=status.ChatError("chat_not_found"))  # stops right after the lookup
        return self.handle(self.put(dict(ph.job(jid=jid, send_id=sid), dry=dry)), ops), ops

    def test_allow_groups_all_reaches_the_recipient_lookup(self):
        for i, jid in enumerate((G, G_OLD)):
            res, ops = self.go({"allow_jids": None, "groups": True, "allow_groups": "all"}, jid, f"a{i}")
            self.assertEqual(ops.calls, [("lookup_chat", jid)], jid)
            self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_found"), jid)

    def test_allow_groups_listed_reaches_the_recipient_lookup(self):
        res, ops = self.go({"allow_jids": None, "groups": True, "allow_groups": [G_OLD, G]})
        self.assertEqual(ops.calls, [("lookup_chat", G)])
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_found"))

    def test_allow_groups_not_listed_is_not_allowed(self):
        for i, ag in enumerate(([G_OLD], [], None, "ALL", True)):
            res, ops = self.go({"allow_jids": None, "groups": True, "allow_groups": ag}, sid=f"n{i}")
            self.assertEqual((res["state"], res["code"], res["pressed"], ops.calls),
                             ("failed", "not_allowed", False, []), repr(ag))
        res, ops = self.go({"allow_jids": None, "groups": True}, sid="absent")
        self.assertEqual((res["code"], ops.calls), ("not_allowed", []))
        self.assertEqual([(x["step"], x["code"]) for x in self.result("n0")["steps"]][-1],
                         ("allow", "not_allowed"))

    def test_allow_groups_list_does_not_restrict_one_to_one(self):
        for i, ag in enumerate(([G], [])):
            res, ops = self.go({"allow_jids": None, "groups": True, "allow_groups": ag},
                               jid=ph.JID, sid=f"o{i}")
            self.assertEqual(ops.calls, [("lookup_chat", ph.JID)], repr(ag))
            self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_found"), repr(ag))
        self.cfg = {"allow_jids": None, "groups": True, "allow_groups": [G]}
        self.assertEqual(self.handle(self.put(ph.job(send_id="sent")), AgentOps())["state"], "sent")

    def test_allow_groups_never_lets_a_group_job_parse_with_groups_off(self):
        for ag in ("all", [G]):
            for kw in ({}, {"groups": False}):
                self.assertEqual(parse_code(ph.job(jid=G), **kw), "not_one_to_one", kw)
            res, ops = self.go({"allow_jids": None, "groups": False, "allow_groups": ag},
                               sid=f"p{len(str(ag))}")
            self.assertEqual((res["code"], res.get("job_error"), res["pressed"], ops.calls),
                             ("bad_job", "not_one_to_one", False, []), repr(ag))
            res, ops = self.go({"allow_jids": None, "allow_groups": ag}, sid=f"q{len(str(ag))}")
            self.assertEqual((res["code"], res.get("job_error"), ops.calls),
                             ("bad_job", "not_one_to_one", []), repr(ag))

    def test_a_dry_group_job_takes_the_allow_groups_gate(self):
        cfg = {"allow_jids": None, "groups": True, "allow_groups": [G_OLD]}
        res, ops = self.go(cfg, jid=G, sid="d1", dry=True)
        self.assertEqual((res["state"], res["code"], res["pressed"], ops.calls),
                         ("failed", "not_allowed", False, []))
        cfg = {"allow_jids": None, "groups": True, "allow_groups": [G]}
        res, ops = self.go(cfg, jid=G, sid="d2", dry=True)
        self.assertEqual(ops.calls, [("lookup_chat", G)])
        self.assertEqual((res["state"], res["code"]), ("failed", "chat_not_found"))
        res, ops = self.go({"allow_jids": None, "groups": True}, jid=G, sid="d3", dry=True)
        self.assertEqual((res["code"], ops.calls), ("not_allowed", []))


class AllowGroupsContentsOnlyTest(AgentCase):
    """With allow_groups "all" a group is still never sent to on names alone (sender.py is not
    edited): the media tail and the short chat refuse, through the agent and the real DB reads."""

    def setUp(self):
        super().setUp()
        self.cfg = {"allow_jids": None, "groups": True, "allow_groups": "all"}
        self.clock = [ph.created_ts(ph.job(jid=G))]

    def seed(self, name, messages, newest_kind=0):
        """A fixture WhatsApp DB under its own fake HOME (one DB per home); returns that home."""
        from pathlib import Path
        home = Path(self._tmp.name) / name
        rows = [(10 + i, ph.CHAT_PK, me, ts, text) for i, (me, ts, text) in enumerate(messages)]
        rows[-1] += (newest_kind,)  # ZMESSAGETYPE: 0 text, 1 image
        ph.make_db(home, rows, chats={ph.CHAT_PK: (G, SUBJECT, 1)})
        return home

    def test_allow_groups_all_keeps_the_contents_only_rule(self):
        ops = RealDbGroupWa(self.seed("wa-media", GM, newest_kind=1), screen=GM, open=True)
        res = self.handle(self.put(ph.job(jid=G, send_id="m1")), ops)
        assert_no_press(self, ops, res, "contents_unavailable")
        s = step(res, "contents")
        self.assertEqual((s["code"], s["reason"], s["names_only"]), ("unavailable", "non_text_tail", False))
        self.assertNotIn("set_text", names(ops))

        ops = RealDbGroupWa(self.seed("wa-short", GM[:2]), screen=GM[:2], open=True)
        res = self.handle(self.put(ph.job(jid=G, send_id="m2")), ops)
        assert_no_press(self, ops, res, "contents_unavailable")
        self.assertEqual(step(res, "contents")["reason"], "few_expected")
        self.assertNotIn("set_text", names(ops))


if __name__ == "__main__":
    unittest.main()
