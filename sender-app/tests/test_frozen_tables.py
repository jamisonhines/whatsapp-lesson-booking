"""The protected modules' data tables are read-only (repair fix round 3, I-new-1): an editable
module that imports group_walk or vguard cannot change the press allowlist, the control labels,
the deny places or the ps environment in place. Reads behave as before."""
from __future__ import annotations

import helpers  # noqa: F401  sets the fake HOME before anything else runs
import subprocess
import unittest

from sender import group_walk, vguard


def _changes(table):
    """Every in-place change a dict allows, each as a callable."""
    key = next(iter(table))
    return [
        lambda: table.__setitem__(key, None),
        lambda: table.__delitem__(key),
        lambda: table.update({key: None}),
        lambda: table.setdefault("new", None),
        lambda: table.pop(key),
        lambda: table.popitem(),
        lambda: table.clear(),
    ]


class FrozenTablesTest(unittest.TestCase):
    TABLES = {"group_walk.STEP_PRESS": group_walk.STEP_PRESS,
              "group_walk.BACKOUT_PRESS": group_walk.BACKOUT_PRESS,
              "group_walk.CONTROLS": group_walk.CONTROLS,
              "group_walk.PLACES": group_walk.PLACES,
              "vguard.PS_ENV": vguard.PS_ENV}

    def test_no_table_can_be_changed_in_place(self):
        for name, table in self.TABLES.items():
            for i, change in enumerate(_changes(table)):
                with self.subTest(table=name, change=i):
                    with self.assertRaises((TypeError, AttributeError)):
                        change()

    def test_each_control_rule_is_read_only_too(self):
        for rule, c in group_walk.CONTROLS.items():
            with self.subTest(rule=rule):
                with self.assertRaises(TypeError):
                    c["label"] = r".+"
                with self.assertRaises((TypeError, AttributeError)):
                    c.update(roles=("AXButton",))
                self.assertIsInstance(c["roles"], tuple)
                self.assertIsInstance(c["label"], str)

    def test_every_press_list_is_a_tuple(self):
        for step, rules in group_walk.STEP_PRESS.items():
            self.assertIsInstance(rules, tuple, step)

    def test_the_tables_read_as_before(self):
        self.assertEqual(group_walk.BACKOUT_PRESS,
                         {"name": "name_back", "picker": "picker_back", "new_chat": "sheet_close"})
        self.assertEqual(group_walk.PLACES, {"label": "name", "title": "title", "description": "desc",
                                             "identifier": "identifier", "help": "help"})
        self.assertEqual(dict(vguard.PS_ENV), {"LC_ALL": "C", "PATH": "/usr/bin:/bin"})
        self.assertEqual(group_walk.CONTROLS["next"]["roles"], ("AXButton",))
        self.assertEqual(group_walk.find([{"role": "AXButton", "name": "Next"}], "next")[1], "ok")

    def test_ps_still_gets_the_fixed_environment(self):
        seen = {}

        def run(cmd, **kw):
            seen.update(kw["env"])
            return subprocess.CompletedProcess(cmd, 1, "", "")
        self.assertIsNone(vguard.process_start(41, run=run))
        self.assertEqual(seen, {"LC_ALL": "C", "PATH": "/usr/bin:/bin"})

    def test_the_real_ps_takes_the_read_only_environment(self):
        r = subprocess.run(["/usr/bin/env"], capture_output=True, text=True, env=vguard.PS_ENV)
        self.assertEqual(r.returncode, 0)
        self.assertEqual(sorted(r.stdout.split()), ["LC_ALL=C", "PATH=/usr/bin:/bin"])


if __name__ == "__main__":
    unittest.main()
