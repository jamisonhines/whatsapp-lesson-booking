"""The open-chat ladder's native rungs (sender/axnative.py) and their ax.py wrappers, on an
in-memory AX tree (ladder_fakes.Tree). No test touches AX, an event or WhatsApp: `_libs` and the
Python helpers on top of it are faked, as in test_sender_ax NativeRowTest."""
from __future__ import annotations

import ast
import ctypes
import os
import unittest
from pathlib import Path
from unittest import mock

import sender_helpers as ph  # noqa: F401  sets the fake HOME
from ladder_fakes import ROW, Tree, chat_list, is_target, node
from sender import ax, axnative


class NativeFrontmostTest(unittest.TestCase):
    """REQ 2: AXFrontmost on the application element, else AXRaise on its main or focused
    window; which one was used and whether the app reads back frontmost."""

    def go(self, tree):
        with tree.patched():
            return axnative.make_frontmost(1)

    def test_settable_frontmost_is_set_on_the_app_element(self):
        t = Tree(chat_list())
        self.assertEqual(self.go(t), ("ok", "frontmost", True))
        self.assertEqual(t.performed(), [("set", "app", "AXFrontmost", "true")])

    def test_not_settable_raises_the_main_window(self):
        t = Tree(chat_list(), app_settable=())
        self.assertEqual(self.go(t), ("ok", "raise", False))
        self.assertEqual(t.performed(), [("perform", (0,), "AXRaise")])

    def test_a_failed_set_falls_back_to_raise(self):
        t = Tree(chat_list(), errors={("app", "AXFrontmost"): -25204})
        self.assertEqual(self.go(t), ("ok", "raise", False))
        self.assertEqual(t.performed(), [("set", "app", "AXFrontmost", "true"),
                                         ("perform", (0,), "AXRaise")])

    def test_no_main_window_raises_the_focused_one(self):
        nodes = chat_list()
        nodes[(1,)] = node("AXWindow", (0, 0, 10, 10), actions=("AXRaise",))
        t = Tree(nodes, app_settable=(), main_window=None, focused_window=(1,))
        self.assertEqual(self.go(t), ("ok", "raise", False))
        self.assertEqual(t.performed(), [("perform", (1,), "AXRaise")])

    def test_a_failed_raise_is_reported(self):
        t = Tree(chat_list(), app_settable=(), errors={((0,), "AXRaise"): -25204})
        self.assertEqual(self.go(t), ("raise_failed", "raise", False))

    def test_no_window_means_nothing_is_done(self):
        t = Tree(chat_list(), app_settable=(), main_window=None, focused_window=None)
        self.assertEqual(self.go(t), ("no_window", None, False))
        self.assertEqual(t.performed(), [])

    def test_frontmost_is_read_back_not_assumed(self):
        t = Tree(chat_list())
        t.front_on_set = False
        self.assertEqual(self.go(t), ("ok", "frontmost", False))

    def test_no_grant_no_call(self):
        t = Tree(chat_list(), trusted=False)
        self.assertEqual(self.go(t), ("no_accessibility", None, False))
        self.assertEqual(t.performed(), [])

    def test_the_wrapper_keeps_only_known_codes(self):
        class Native:
            def __init__(self, out):
                self.out = out

            def whatsapp_pid(self):
                return 7

            def make_frontmost(self, pid):
                if isinstance(self.out, Exception):
                    raise self.out
                return self.out
        self.assertEqual(ax.make_frontmost(native=Native(("ok", "raise", True))),
                         ("ok", "raise", True))
        self.assertEqual(ax.make_frontmost(native=Native(("Nika Client", "x", 1))),
                         ("front_failed", None, False))
        self.assertEqual(ax.make_frontmost(native=Native(RuntimeError("x"))),
                         ("front_failed", None, False))


class NativeBringFrontTest(unittest.TestCase):
    """Round 3, clause 2: the restore is the same `AXFrontmost` = true set that make_frontmost
    makes, on the app element of the pid it is given, and nothing else (no raise, no action)."""

    def go(self, tree, pid=5151):
        with tree.patched():
            return axnative.bring_front(pid)

    def test_a_call_that_returns_ok_sets_frontmost_true_on_the_app_element_only(self):
        t = Tree(chat_list())
        self.assertIs(self.go(t), True)
        self.assertEqual(t.performed(), [("set", "app", "AXFrontmost", "true")])

    def test_a_call_that_does_not_return_ok_is_false_and_does_not_fall_back_to_a_raise(self):
        t = Tree(chat_list(), errors={("app", "AXFrontmost"): -25204})
        self.assertIs(self.go(t), False)
        self.assertEqual(t.performed(), [("set", "app", "AXFrontmost", "true")])

    def test_no_grant_no_call(self):
        t = Tree(chat_list(), trusted=False)
        self.assertIs(self.go(t), False)
        self.assertEqual(t.performed(), [])

    def test_it_does_not_read_the_frontmost_back(self):
        t = Tree(chat_list())
        t.front_on_set = False  # make_frontmost would report this; the restore answers by the set
        self.assertIs(self.go(t), True)

    def test_it_asks_for_the_pid_it_is_given(self):
        asked = []
        t = Tree(chat_list())
        t.AXUIElementCreateApplication = lambda pid: (asked.append(pid), "app")[1]
        self.go(t, pid=6262)
        self.assertEqual(asked, [6262])


class CoreGraphicsFake:
    """The one CoreGraphics call front_pid makes (the window-list warm-up). It records the call
    in the owner's log, with the two arguments it was given, and returns a token for the CFArray.
    The owner's CF fake has only CFRelease, so any read of the token (a count, a key) would raise.
    Nothing here loads or reaches the real CoreGraphics."""

    def __init__(self, owner, window, exc):
        self.owner, self.window, self.exc = owner, window, exc
        self.args = []

    def CGWindowListCopyWindowInfo(self, options, window_id):
        self.owner.log.append("warmup")
        self.args.append((options, window_id))
        if self.exc is not None:
            raise self.exc
        return self.window


class FrontPidFake:
    """The system-wide element and the CF release, as `axnative.front_pid` calls them. A fake of
    the native layer: nothing here reaches the real accessibility API."""

    def __init__(self, system="sys", ref="ref", pid=5151, pid_err=0, copy_err=0, copy_errs=(),
                 window="win", window_exc=None):
        """copy_err answers every read; copy_errs answers the first reads one by one, then copy_err.
        window is what the window-list warm-up returns (None is a NULL result); window_exc is
        raised by that call instead."""
        self.system, self.ref, self.pid, self.pid_err, self.copy_err = system, ref, pid, pid_err, copy_err
        self.copy_errs = list(copy_errs)
        self.log, self.released, self.sleeps = [], [], []
        self.cg = CoreGraphicsFake(self, window, window_exc)

    def AXUIElementCreateSystemWide(self):
        self.log.append("system")
        return self.system

    def AXUIElementSetMessagingTimeout(self, el, t):
        self.log.append(("timeout", el, t))
        return 0

    def AXUIElementGetPid(self, ref, out):
        self.log.append(("getpid", ref))
        out._obj.value = self.pid
        return self.pid_err

    def CFRelease(self, ref):
        self.released.append(ref)

    def copy_attr(self, el, name):
        self.log.append(("copy_attr", el, name))
        err = self.copy_errs.pop(0) if self.copy_errs else self.copy_err
        return (0, self.ref) if err == 0 else (err, None)


def _scope_nodes(scope):
    """The nodes of one scope (a module or a function), not those of a function nested in it."""
    stack = list(ast.iter_child_nodes(scope))
    while stack:
        n = stack.pop()
        yield n
        if not isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            stack.extend(ast.iter_child_nodes(n))


def _calls(n, name):
    return isinstance(n, ast.Call) and (
        (isinstance(n.func, ast.Attribute) and n.func.attr == name)
        or (isinstance(n.func, ast.Name) and n.func.id == name))


def _stored(targets):
    """The text of every name or attribute stored by these assignment targets."""
    return {ast.unparse(s) for t in targets for s in ast.walk(t)
            if isinstance(s, (ast.Name, ast.Attribute)) and isinstance(s.ctx, ast.Store)}


def messaging_timeout_calls(src, label):
    """Round 4 pins A (re-check m-1, M2 and M3): every AXUIElementSetMessagingTimeout call in `src`
    as (label:line, allowed). Allowed only when its first argument is a name (or attribute) that
    this same function assigns from AXUIElementCreateApplication(...) and assigns from nothing
    else: an allowlist of per-app elements, not a blocklist of system-wide names."""
    tree = ast.parse(src)
    out = []
    for scope in [tree] + [n for n in ast.walk(tree)
                           if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]:
        made, other = set(), set()
        for n in _scope_nodes(scope):
            if isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign, ast.For, ast.With)):
                targets = (n.targets if isinstance(n, ast.Assign) else
                           [n.target] if isinstance(n, (ast.AnnAssign, ast.AugAssign, ast.For)) else
                           [i.optional_vars for i in n.items if i.optional_vars is not None])
                names = _stored(targets)
                if isinstance(n, ast.Assign) and _calls(n.value, "AXUIElementCreateApplication"):
                    made |= names
                else:
                    other |= names
        for n in _scope_nodes(scope):
            if _calls(n, "AXUIElementSetMessagingTimeout"):
                first = ast.unparse(n.args[0]) if n.args else None
                out.append(("%s:%d" % (label, n.lineno), first in made and first not in other))
    return out


class NativeFrontPidTest(unittest.TestCase):
    """Round 3, clause 1: the pid of AXFocusedApplication on the system-wide element; None on
    anything else; only the pid is read, and what was created is released."""

    def go(self, fake, trusted=True, loader=None):
        """front_pid with the fake's sleep list as its sleep: no test sleeps for real. The
        CoreGraphics loader is replaced too (by `loader`, else the fake's own CoreGraphics), so
        the real library is never loaded."""
        with mock.patch.object(axnative, "_libs", lambda: (fake, fake)), \
                mock.patch.object(axnative, "_coregraphics", loader or (lambda: fake.cg)), \
                mock.patch.object(axnative, "trusted", lambda: trusted), \
                mock.patch.object(axnative, "copy_attr", fake.copy_attr):
            return axnative.front_pid(sleep=fake.sleeps.append)

    def test_it_reads_the_focused_application_of_the_system_wide_element(self):
        """Pin a (warm-up clause 1) and pin d (clause 2, the arguments by value): one window-list
        call first, then the read as before; the warm-up result is released, the rest as before."""
        f = FrontPidFake(pid=5151)
        self.assertEqual(self.go(f), 5151)
        self.assertEqual(f.log, ["warmup", "system", ("copy_attr", "sys", "AXFocusedApplication"),
                                 ("getpid", "ref")])
        self.assertEqual(f.cg.args, [(17, 0)], "pin d: on-screen only | no desktop (1 | 16), the null window id")
        self.assertEqual(f.released, ["win", "ref", "sys"],
                         "the warm-up result, the application ref, then the system element")
        self.assertEqual(f.sleeps, [], "pin d: the happy path does not sleep")

    def test_every_call_warms_up_once_before_its_first_read(self):
        """Pin b (clause 1): two calls make two warm-ups (no module flag)."""
        f = FrontPidFake(pid=5151)
        self.assertEqual(self.go(f), 5151)
        self.assertEqual(self.go(f), 5151)
        warmups = [i for i, e in enumerate(f.log) if e == "warmup"]
        self.assertEqual(len(warmups), 2)
        self.assertEqual(f.log[:4], ["warmup", "system", ("copy_attr", "sys", "AXFocusedApplication"),
                                     ("getpid", "ref")])
        self.assertEqual(f.log[4:], f.log[:4], "the second call is the same as the first, warm-up first")
        self.assertEqual(f.cg.args, [(17, 0), (17, 0)])

    def test_a_failed_warm_up_changes_nothing(self):
        """Pin e (clause 3): CoreGraphics not loadable (the loader gives None), the function
        missing (AttributeError), the call raising OSError, or a NULL result: front_pid goes on
        exactly as without the warm-up (same pid, same reads, same sleeps), and releases nothing
        for the warm-up (a NULL is never released)."""
        class NoFunction:
            """A CoreGraphics without the call: attribute access raises, as a missing symbol does."""
        cases = (
            ("not loadable", dict(loader=lambda: None), {}, []),
            ("function missing", dict(loader=lambda: NoFunction()), {}, []),
            ("call raises OSError", {}, dict(window_exc=OSError("boom")), ["warmup"]),
            ("NULL result", {}, dict(window=None), ["warmup"]),
            ("zero result", {}, dict(window=0), ["warmup"]),
        )
        for label, go_kw, fake_kw, warm in cases:
            with self.subTest(case=label):
                f = FrontPidFake(pid=5151, **fake_kw)
                self.assertEqual(self.go(f, **go_kw), 5151)
                self.assertEqual(f.log, warm + ["system", ("copy_attr", "sys", "AXFocusedApplication"),
                                                ("getpid", "ref")])
                self.assertEqual(f.released, ["ref", "sys"], "nothing released for the warm-up")
                self.assertEqual(f.sleeps, [])
                # and the retry still works after a failed warm-up
                g = FrontPidFake(pid=6262, copy_errs=[-25204], **fake_kw)
                self.assertEqual(self.go(g, **go_kw), 6262)
                self.assertEqual((len(self.copy_reads(g)), g.sleeps, g.released),
                                 (2, [0.1], ["sys", "ref", "sys"]))
                h = FrontPidFake(copy_err=-25204, **fake_kw)
                self.assertIsNone(self.go(h, **go_kw))
                self.assertEqual((len(self.copy_reads(h)), h.sleeps, h.released),
                                 (5, [0.1] * 4, ["sys"] * 5))

    def test_the_warm_up_reads_nothing_from_its_result(self):
        """Clause 5: front_pid's body names no CF array, dictionary or number read and no CG
        window key; the only thing done with the result is a release."""
        import ast
        src = Path(axnative.__file__).read_text()
        fn = next(n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name == "front_pid")
        text = ast.get_source_segment(src, fn)
        for name in ("CFArray", "CFDictionary", "CFNumber", "CFString", "kCGWindow"):
            self.assertNotIn(name, text)
        self.assertEqual(text.count("CGWindowListCopyWindowInfo"), 1)

    def test_no_sender_file_uses_a_capture_api_or_names_the_warm_up_outside_axnative(self):
        """Pin g (clause 5): over every .py file under sender/, none names a window-name key or
        a screen-capture API, and CGWindowListCopyWindowInfo appears in axnative.py only."""
        sender_dir = Path(axnative.__file__).resolve().parent
        files = sorted(sender_dir.rglob("*.py"))
        self.assertGreater(len(files), 10, "every file under sender/, not a named few")
        banned = ("kCGWindowName", "CGWindowListCreateImage", "CGPreflightScreenCaptureAccess",
                  "CGRequestScreenCaptureAccess", "SCShareableContent", "ScreenCaptureKit")
        for p in files:
            text = p.read_text()
            for name in banned:
                self.assertNotIn(name, text, "%s names %s" % (p.name, name))
        naming = [p.name for p in files if "CGWindowListCopyWindowInfo" in p.read_text()]
        self.assertEqual(naming, ["axnative.py"])


    # The CoreGraphics loader (warm-up clause 6): CoreGraphics is found with ctypes.util.find_library,
    # loaded lazily and once, and the one call is declared (restype c_void_p, argtypes [c_uint32,
    # c_uint32]). The library itself is a fake here: find_library and CDLL are replaced, the real
    # CoreGraphics is never loaded.

    class Lib:
        """A CDLL stand-in: an attribute is created on first use, like a ctypes function pointer."""

        def __init__(self):
            self.CGWindowListCopyWindowInfo = mock.Mock()

    def load(self, find=lambda name: "CoreGraphics", cdll=None):
        """The loader with a fresh cache, find_library and CDLL faked; returns (result, finds, cdlls)."""
        finds, cdlls = [], []

        def fake_find(name):
            finds.append(name)
            return find(name)

        def fake_cdll(path):
            cdlls.append(path)
            return cdll(path) if cdll else lib

        lib = self.Lib()
        with mock.patch.dict(axnative._cg_lib, clear=True), \
                mock.patch("ctypes.util.find_library", fake_find), \
                mock.patch("ctypes.CDLL", fake_cdll):
            first = axnative._coregraphics()
            second = axnative._coregraphics()
        return first, second, finds, cdlls, lib

    def test_it_finds_coregraphics_by_name_declares_the_call_and_loads_once(self):
        """Pin h: restype c_void_p and argtypes [c_uint32, c_uint32] on the call; find_library asked
        for "CoreGraphics"; one lookup and one load for two uses."""
        first, second, finds, cdlls, lib = self.load()
        self.assertIs(first, lib)
        self.assertIs(second, lib)
        self.assertEqual((finds, cdlls), (["CoreGraphics"], ["CoreGraphics"]))
        call = lib.CGWindowListCopyWindowInfo
        self.assertIs(call.restype, ctypes.c_void_p)
        self.assertEqual(call.argtypes, [ctypes.c_uint32, ctypes.c_uint32])

    def test_a_library_that_is_not_found_is_none_and_nothing_is_loaded(self):
        """find_library gives None for a missing library; CDLL(None) would load this very program,
        so the loader must not call it."""
        first, second, finds, cdlls, _ = self.load(find=lambda name: None)
        self.assertEqual((first, second, cdlls), (None, None, []))
        self.assertEqual(finds, ["CoreGraphics"], "a failed lookup is remembered too")

    def test_a_library_that_does_not_load_is_none(self):
        def broken(path):
            raise OSError("no such image")
        first, second, finds, cdlls, _ = self.load(cdll=broken)
        self.assertEqual((first, second), (None, None))
        self.assertEqual((finds, cdlls), (["CoreGraphics"], ["CoreGraphics"]), "tried once")

    def test_a_library_without_the_call_is_none(self):
        class Bare:
            """No CGWindowListCopyWindowInfo: setting restype on a missing symbol raises."""
            def __getattr__(self, name):
                raise AttributeError(name)
        first, second, _, _, _ = self.load(cdll=lambda path: Bare())
        self.assertEqual((first, second), (None, None))

    def test_front_pid_sets_no_messaging_timeout_on_any_element(self):
        """Round 3 I-1: a timeout on the system-wide element is process-wide, so front_pid sets none."""
        for kw in ({}, {"copy_err": -25204}, {"ref": None}, {"pid_err": -25202}, {"pid": 0},
                   {"copy_errs": [-25204]}, {"copy_errs": [-25204] * 4}):
            with self.subTest(**kw):
                f = FrontPidFake(**kw)
                self.go(f)
                self.assertEqual([e for e in f.log if isinstance(e, tuple) and e[0] == "timeout"], [],
                                 "no AXUIElementSetMessagingTimeout call for any element")

    def test_the_source_sets_a_messaging_timeout_only_on_per_app_elements(self):
        """Rule: sender/axnative.py calls AXUIElementSetMessagingTimeout only on a per-app element,
        never with the system-wide element (Apple: that timeout is global for the process)."""
        import ast
        src = Path(axnative.__file__).read_text()
        tree = ast.parse(src)

        def is_system_call(n):
            return (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                    and n.func.attr == "AXUIElementCreateSystemWide")

        system_names = {t.id for n in ast.walk(tree) if isinstance(n, ast.Assign) and is_system_call(n.value)
                        for t in n.targets if isinstance(t, ast.Name)}
        self.assertTrue(system_names, "the source still names the system-wide element in a variable")
        calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                 and n.func.attr == "AXUIElementSetMessagingTimeout"]
        self.assertTrue(calls, "the per-app timeout in App.__init__ is still found")
        for c in calls:
            first = c.args[0]
            self.assertFalse(is_system_call(first), "line %d passes the system-wide element" % c.lineno)
            self.assertFalse(isinstance(first, ast.Name) and first.id in system_names,
                             "line %d passes the system-wide element (%s)" % (c.lineno, ast.unparse(first)))

    def test_every_sender_file_sets_a_messaging_timeout_only_on_an_element_made_for_an_app(self):
        """Round 4 pins A (re-check m-1, mutations M2 and M3). The rule above, widened: every .py
        file under sender/ (not only axnative.py), and an allowlist: the first argument must be a
        name this same function assigns from AXUIElementCreateApplication(...) and from nothing
        else. The one real call is App.__init__'s `self.el`, the assignment target (an attribute)
        two lines above it. The checker itself is tried on the shapes it must refuse."""
        refused = {
            "M2 a parameter in a helper": "def copy_attr(el, name):\n"
                                          "    ax.AXUIElementSetMessagingTimeout(el, 2.0)\n",
            "M3 the system-wide call inline": "def front_app():\n"
                                              "    _a = native._libs()[1]\n"
                                              "    _a.AXUIElementSetMessagingTimeout("
                                              "_a.AXUIElementCreateSystemWide(), 2.0)\n",
            "a system-wide name": "def f():\n    s = ax.AXUIElementCreateSystemWide()\n"
                                  "    ax.AXUIElementSetMessagingTimeout(s, 2.0)\n",
            "a name made for an app in another function": "def g(pid):\n    el = ax.AXUIElementCreateApplication(pid)\n"
                                                         "def f():\n    ax.AXUIElementSetMessagingTimeout(el, 2.0)\n",
            "a name made for an app and then made system-wide":
                "def f(pid):\n    el = ax.AXUIElementCreateApplication(pid)\n"
                "    el = ax.AXUIElementCreateSystemWide()\n    ax.AXUIElementSetMessagingTimeout(el, 2.0)\n",
            "a call at module level": "ax.AXUIElementSetMessagingTimeout(ax.AXUIElementCreateApplication(1), 2.0)\n",
            "a bare function name": "def f(el):\n    AXUIElementSetMessagingTimeout(el, 2.0)\n",
            "no argument": "def f():\n    ax.AXUIElementSetMessagingTimeout()\n",
        }
        for label, src in refused.items():
            with self.subTest(refused=label):
                got = messaging_timeout_calls(src, "snippet")
                self.assertEqual([ok for _, ok in got], [False], got)
        allowed = ("class App:\n    def __init__(self, pid):\n"
                   "        self.el = ax.AXUIElementCreateApplication(pid)\n"
                   "        ax.AXUIElementSetMessagingTimeout(self.el, 10.0)\n")
        self.assertEqual([ok for _, ok in messaging_timeout_calls(allowed, "snippet")], [True])

        sender_dir = Path(axnative.__file__).resolve().parent
        files = sorted(sender_dir.rglob("*.py"))
        self.assertIn("axnative.py", [p.name for p in files])
        self.assertIn("ax.py", [p.name for p in files])
        self.assertGreater(len(files), 10, "every file under sender/, not a named few")
        found = [c for p in files for c in messaging_timeout_calls(
            p.read_text(), str(p.relative_to(sender_dir.parent)))]
        self.assertEqual([lbl for lbl, ok in found if not ok], [],
                         "AXUIElementSetMessagingTimeout on an element not made for an app")
        self.assertEqual(len(found), 1, found)
        self.assertTrue(found[0][0].startswith("sender/axnative.py:"), found)

    def test_it_reads_a_different_pid_when_the_app_in_front_is_a_different_one(self):
        self.assertEqual(self.go(FrontPidFake(pid=6262)), 6262)

    def test_no_grant_makes_no_call(self):
        f = FrontPidFake()
        self.assertIsNone(self.go(f, trusted=False))
        self.assertEqual((f.log, f.released, f.sleeps), ([], [], []),
                         "pin e (retry) and pin f (warm-up): nothing created, no warm-up, no sleep")
        self.assertEqual(f.cg.args, [], "pin f: no window-list call")

    def test_no_system_element_is_none(self):
        f = FrontPidFake(system=0)
        self.assertIsNone(self.go(f))
        self.assertEqual(f.log, ["warmup", "system"])
        self.assertEqual(f.released, ["win"])
        self.assertEqual(f.sleeps, [])

    def test_a_copy_error_is_none_and_the_system_element_is_released(self):
        f = FrontPidFake(copy_err=-25202)  # not retried; -25204 is retried, see the retry pins below
        self.assertIsNone(self.go(f))
        self.assertEqual(f.released, ["win", "sys"])

    def test_an_ok_copy_with_no_ref_is_none(self):
        f = FrontPidFake(ref=None)
        self.assertIsNone(self.go(f))
        self.assertEqual(f.released, ["win", "sys"])

    def test_a_pid_error_is_none_and_both_refs_are_released(self):
        f = FrontPidFake(pid_err=-25202, pid=5151)
        self.assertIsNone(self.go(f))
        self.assertEqual(f.released, ["win", "ref", "sys"])

    def test_a_non_positive_pid_is_none(self):
        for pid in (0, -1):
            with self.subTest(pid=pid):
                f = FrontPidFake(pid=pid)
                self.assertIsNone(self.go(f))
                self.assertEqual(f.released, ["win", "ref", "sys"])

    # Front app read retry: a "cannot complete" reply (-25204) is retried, nothing else is.

    def copy_reads(self, f):
        return [e for e in f.log if isinstance(e, tuple) and e[0] == "copy_attr"]

    def test_one_cannot_complete_then_ok_reads_the_pid_on_a_fresh_system_element(self):
        """Pin a: -25204 once, then ok: the pid, two system elements, two reads, one sleep of 0.1."""
        f = FrontPidFake(pid=5151, copy_errs=[-25204])
        self.assertEqual(self.go(f), 5151)
        read = ("copy_attr", "sys", "AXFocusedApplication")
        self.assertEqual(f.log, ["warmup", "system", read, "system", read, ("getpid", "ref")])
        self.assertEqual(f.sleeps, [0.1])
        self.assertEqual(f.released, ["win", "sys", "ref", "sys"],
                         "the warm-up result, then the failed try's element before the next")

    def test_the_fifth_try_can_still_succeed(self):
        f = FrontPidFake(pid=6262, copy_errs=[-25204] * 4)
        self.assertEqual(self.go(f), 6262)
        self.assertEqual((len(self.copy_reads(f)), f.sleeps), (5, [0.1] * 4))
        self.assertEqual(f.released, ["win"] + ["sys"] * 4 + ["ref", "sys"])
        self.assertEqual(f.cg.args, [(17, 0)], "one warm-up for the five tries")

    def test_cannot_complete_on_every_try_is_none_after_five_reads_and_four_sleeps(self):
        """Pin b (retry) and pin c (warm-up, clause 1): exactly one warm-up, 5 reads, 4 sleeps of
        0.1 each, every created element released, no sleep after the last."""
        f = FrontPidFake(copy_err=-25204)
        self.assertIsNone(self.go(f))
        self.assertEqual(f.log.count("warmup"), 1, "the warm-up is not inside the retry loop")
        self.assertEqual(f.log[0], "warmup")
        self.assertEqual(len(self.copy_reads(f)), 5)
        self.assertEqual(f.log.count("system"), 5)
        self.assertEqual(f.sleeps, [0.1] * 4)
        self.assertEqual(f.released, ["win"] + ["sys"] * 5)
        self.assertEqual([e for e in f.log if isinstance(e, tuple) and e[0] == "getpid"], [])

    def test_the_whole_retry_asks_for_no_more_than_four_tenths_of_a_second(self):
        """Pin f: the total requested sleep on the all-fail path is at most 0.4 s."""
        f = FrontPidFake(copy_err=-25204)
        self.assertIsNone(self.go(f))
        self.assertGreater(sum(f.sleeps), 0, "the fixture does ask for a sleep")
        self.assertLessEqual(sum(f.sleeps), 0.4 + 1e-9)

    def test_no_other_failure_is_retried(self):
        """Pin c: another copy error code (known or unknown), a null ref, a pid error or a pid of
        0 or less is None after one try, one read, no sleep."""
        cases = ({"copy_err": -25202}, {"copy_err": -25205}, {"copy_err": -25211},
                 {"copy_err": -25212}, {"copy_err": -25999}, {"ref": None},
                 {"pid_err": -25204}, {"pid_err": -25202}, {"pid": 0}, {"pid": -1})
        for kw in cases:
            with self.subTest(**kw):
                f = FrontPidFake(**kw)
                self.assertIsNone(self.go(f))
                self.assertEqual(len(self.copy_reads(f)), 1)
                self.assertEqual(f.log.count("system"), 1)
                self.assertEqual(f.sleeps, [])

    def test_a_retried_try_that_then_hits_another_error_stops_there(self):
        f = FrontPidFake(copy_errs=[-25204, -25202])
        self.assertIsNone(self.go(f))
        self.assertEqual((len(self.copy_reads(f)), f.sleeps), (2, [0.1]))
        self.assertEqual(f.released, ["win", "sys", "sys"])

    def test_the_default_sleep_is_the_module_s_time_sleep(self):
        """Pin f: with no sleep given, the wait goes through axnative.time.sleep (patched here)."""
        f = FrontPidFake(copy_errs=[-25204])
        asked = []
        with mock.patch.object(axnative, "_libs", lambda: (f, f)), \
                mock.patch.object(axnative, "_coregraphics", lambda: f.cg), \
                mock.patch.object(axnative, "trusted", lambda: True), \
                mock.patch.object(axnative, "copy_attr", f.copy_attr), \
                mock.patch.object(axnative.time, "sleep", asked.append):
            self.assertEqual(axnative.front_pid(), 5151)
        self.assertEqual(asked, [0.1])


class PidRunsTest(unittest.TestCase):
    """Round 3, clause 2 (`app_gone`): signal 0 with an injected `kill`, nothing is sent."""

    def test_a_pid_that_answers_signal_zero_runs(self):
        calls = []
        self.assertIs(axnative.pid_runs(5151, kill=lambda pid, sig: calls.append((pid, sig))), True)
        self.assertEqual(calls, [(5151, 0)], "signal 0 only")

    def test_no_such_process_does_not_run(self):
        def kill(pid, sig):
            raise ProcessLookupError()
        self.assertIs(axnative.pid_runs(5151, kill=kill), False)

    def test_a_pid_we_may_not_signal_still_runs(self):
        def kill(pid, sig):
            raise PermissionError()
        self.assertIs(axnative.pid_runs(5151, kill=kill), True)

    def test_a_pid_that_is_not_a_process_id_never_reaches_kill(self):
        calls = []
        for bad in (0, 1, -4, None, True, "5151", 5151.0):
            with self.subTest(pid=bad):
                self.assertIs(axnative.pid_runs(bad, kill=lambda *a: calls.append(a)), False)
        self.assertEqual(calls, [])

    def test_the_default_kill_is_os_kill(self):
        self.assertIs(axnative.pid_runs.__defaults__[0], os.kill)


class FrontWrappersTest(unittest.TestCase):
    """Round 3: the ax.py wrappers never raise and keep only what the agent can use."""

    class Native:
        def __init__(self, out):
            self.out, self.asked = out, []

        def _give(self):
            if isinstance(self.out, Exception):
                raise self.out
            return self.out

        def front_pid(self):
            return self._give()

        def pid_runs(self, pid):
            self.asked.append(("pid_runs", pid))
            return self._give()

        def bring_front(self, pid):
            self.asked.append(("bring_front", pid))
            return self._give()

    def test_front_app_keeps_a_positive_int_pid_only(self):
        self.assertEqual(ax.front_app(native=self.Native(5151)), 5151)
        for bad in (None, True, False, 0, -7, "5151", 5151.0, RuntimeError("x")):
            with self.subTest(out=bad):
                self.assertIsNone(ax.front_app(native=self.Native(bad)))

    def test_app_runs_is_false_only_when_the_native_says_so(self):
        n = self.Native(False)
        self.assertIs(ax.app_runs(5151, native=n), False)
        self.assertEqual(n.asked, [("pid_runs", 5151)])
        for out in (True, None, RuntimeError("x")):
            with self.subTest(out=out):
                self.assertIs(ax.app_runs(5151, native=self.Native(out)), True)

    def test_restore_front_is_true_only_when_the_native_says_true(self):
        n = self.Native(True)
        self.assertIs(ax.restore_front(5151, native=n), True)
        self.assertEqual(n.asked, [("bring_front", 5151)])
        for out in (False, None, 1, "ok", RuntimeError("x")):
            with self.subTest(out=out):
                self.assertIs(ax.restore_front(5151, native=self.Native(out)), False)

    def test_the_default_native_is_axnative(self):
        with mock.patch.object(axnative, "front_pid", return_value=77), \
                mock.patch.object(axnative, "pid_runs", return_value=False) as runs, \
                mock.patch.object(axnative, "bring_front", return_value=True) as bring:
            self.assertEqual(ax.front_app(), 77)
            self.assertIs(ax.app_runs(5151), False)
            self.assertIs(ax.restore_front(5151), True)
        runs.assert_called_once_with(5151)
        bring.assert_called_once_with(5151)


class NativeRowActTest(unittest.TestCase):
    """REQ 3: one level, one action. The row at the path must still carry the header rule, the
    element `level` up must be row-like and its subtree must still carry it, then act."""

    def go(self, tree, how, level, path=ROW, target=is_target):
        with tree.patched():
            return axnative.row_act(1, path, target, how, level)

    def test_a_level_offering_press_is_pressed(self):
        t = Tree(chat_list())
        self.assertEqual(self.go(t, "press", 1), "ok")
        self.assertEqual(t.performed(), [("perform", (0, 0, 0, 0), "AXPress")])

    def test_a_level_without_press_is_not_acted_on(self):
        t = Tree(chat_list())
        self.assertEqual(self.go(t, "press", 0), "no_action")
        self.assertEqual(t.performed(), [])

    def test_select_sets_axselected_where_settable(self):
        t = Tree(chat_list())
        self.assertEqual(self.go(t, "select", 1), "ok")
        self.assertEqual(t.performed(), [("set", (0, 0, 0, 0), "AXSelected", "true")])
        t = Tree(chat_list(cell_settable=()))
        self.assertEqual(self.go(t, "select", 1), "not_settable")
        self.assertEqual(t.performed(), [])

    def test_non_row_roles_are_never_acted_on(self):
        nodes = chat_list()
        nodes[(0, 0, 0)]["actions"] = ["AXPress"]
        nodes[(0, 0, 0)]["settable"].add("AXSelected")
        t = Tree(nodes)
        for how in ("press", "select"):
            for level in (2, 3):
                self.assertEqual(self.go(t, how, level), "not_row_role", (how, level))
        self.assertEqual(t.performed(), [])

    def test_the_row_must_still_be_the_recipient(self):
        nodes = chat_list()
        nodes[(0, 0, 0, 0, 0)]["labels"]["value"] = "Somebody Else"
        t = Tree(nodes)
        for how in ("press", "select"):
            self.assertEqual(self.go(t, how, 1), "row_changed")
        self.assertEqual(t.performed(), [])

    def test_the_acting_level_must_still_carry_the_header_in_its_subtree(self):
        # The row re-reads as the recipient, but the subtree walk of the level acted on
        # cannot reach it (past SUBTREE_LIMIT elements): never act on it.
        nodes = chat_list(row_role="AXGroup")
        for i in range(axnative.SUBTREE_LIMIT + 5):
            nodes[(0, 0, 0, 0, i)] = node("AXStaticText", (20, 100, 260, 17), value=f"x{i}")
        last = axnative.SUBTREE_LIMIT + 5
        nodes[(0, 0, 0, 0, last)] = node("AXStaticText", (20, 100, 260, 17), value="Nika Client")
        t = Tree(nodes)
        self.assertEqual(self.go(t, "press", 1, path=[0, 0, 0, 0, last]), "row_changed")
        self.assertEqual(t.performed(), [])
        self.assertEqual(self.go(t, "press", 0, path=[0, 0, 0, 0, last]), "no_action")

    def test_the_subtree_walk_finds_a_deep_header_and_stops_at_its_bounds(self):
        nodes = {(0,): node("AXWindow"), (0, 0): node("AXGroup")}
        p = (0, 0)
        for _ in range(axnative.SUBTREE_DEPTH):
            p = p + (0,)
            nodes[p] = node("AXGroup")
        nodes[p]["labels"]["value"] = "Nika Client"
        t = Tree(nodes)
        with t.patched():
            self.assertTrue(axnative._subtree_has((0, 0), is_target))
            self.assertFalse(axnative._subtree_has((0,), is_target))

    def test_levels_outside_the_ladder_or_above_the_window_do_nothing(self):
        t = Tree(chat_list())
        self.assertEqual(self.go(t, "press", 4), "no_level")
        self.assertEqual(self.go(t, "press", -1), "no_level")
        self.assertEqual(self.go(t, "press", 1, path=[0, 0]), "no_level")
        self.assertEqual(self.go(t, "type", 1), "bad_how")
        self.assertEqual(self.go(t, "press", 1, path=[0, 0, 0, 0, 9]), "path_gone")
        self.assertEqual(t.performed(), [])

    def test_a_failed_action_is_reported_as_such(self):
        t = Tree(chat_list(), errors={((0, 0, 0, 0), "AXPress"): -25204,
                                      ((0, 0, 0, 0), "AXSelected"): -25204})
        self.assertEqual(self.go(t, "press", 1), "press_failed")
        self.assertEqual(self.go(t, "select", 1), "select_failed")

    def test_the_wrapper_holds_the_header_rule_and_known_codes(self):
        seen = []

        class Native:
            out = "ok"

            def whatsapp_pid(self):
                return 7

            def row_act(self, pid, path, target, how, level):
                seen.append((path, how, level, target({"value": "Nika Client"}),
                             target({"value": "Nika"})))
                return self.out
        n = Native()
        self.assertEqual(ax.row_act([0, 1], "Nika Client", None, "press", 2, native=n), "ok")
        self.assertEqual(seen, [([0, 1], "press", 2, True, False)])
        n.out = "+999 555 Nika"
        self.assertEqual(ax.row_act([0, 1], "Nika Client", None, "press", 2, native=n),
                         "press_failed")
        self.assertIn("no_switch", ax.ROW_CODES)


class NativeSelectChildTest(unittest.TestCase):
    """REQ 4: the nearest ancestor (1 to 6 up) with a settable AXSelectedChildren or
    AXSelectedRows gets the one row element (its own child on the row path)."""

    def go(self, tree, path=ROW):
        with tree.patched():
            return axnative.select_child(1, path, is_target)

    def test_the_list_selects_the_recipients_row(self):
        t = Tree(chat_list())
        self.assertEqual(self.go(t), ("ok", "AXSelectedChildren", 2))
        self.assertEqual(t.performed(), [("set", (0, 0, 0), "AXSelectedChildren",
                                          ("array", ((0, 0, 0, 0),)))])

    def test_selected_rows_when_that_is_the_settable_one(self):
        t = Tree(chat_list(list_settable=("AXSelectedRows",), list_lists=("AXSelectedRows",)))
        self.assertEqual(self.go(t), ("ok", "AXSelectedRows", 2))
        self.assertEqual(t.performed()[0][2], "AXSelectedRows")

    def test_the_nearest_ancestor_wins(self):
        nodes = chat_list()
        nodes[(0, 0, 0, 0)]["settable"].add("AXSelectedRows")
        t = Tree(nodes)
        self.assertEqual(self.go(t), ("ok", "AXSelectedRows", 1))
        self.assertEqual(t.performed(), [("set", (0, 0, 0, 0), "AXSelectedRows",
                                          ("array", ((0, 0, 0, 0, 0),)))])

    def test_present_but_not_settable_is_passed_over_and_windows_are_not_lists(self):
        nodes = chat_list(list_settable=())
        nodes[(0,)]["settable"].add("AXSelectedChildren")
        t = Tree(nodes)
        self.assertEqual(self.go(t), ("no_container", None, None))
        self.assertEqual(t.performed(), [])

    def test_the_row_must_still_be_the_recipient(self):
        nodes = chat_list()
        nodes[(0, 0, 0, 0, 0)]["labels"]["value"] = "Other"
        t = Tree(nodes)
        self.assertEqual(self.go(t), ("row_changed", None, None))
        self.assertEqual(t.performed(), [])

    def test_a_failed_set_is_reported(self):
        t = Tree(chat_list(), errors={((0, 0, 0), "AXSelectedChildren"): -25205})
        self.assertEqual(self.go(t), ("set_failed", "AXSelectedChildren", 2))

    def test_the_wrapper_keeps_only_known_values(self):
        class Native:
            out = ("ok", "AXSelectedRows", 3)

            def whatsapp_pid(self):
                return 7

            def select_child(self, pid, path, target):
                return self.out
        n = Native()
        self.assertEqual(ax.select_child([0, 1], "Nika", None, native=n), ("ok", "AXSelectedRows", 3))
        n.out = ("ok", "Nika Client", 3)
        self.assertEqual(ax.select_child([0, 1], "Nika", None, native=n), ("select_failed", None, None))


class NativeClickTest(unittest.TestCase):
    """REQ 5: one mouse-down and mouse-up pair to WhatsApp's pid only, at the centre of the
    row's live frame, after every guard holds; a guard that fails posts nothing."""

    def go(self, tree, path=ROW):
        with tree.patched():
            return axnative.click_row(1, path, is_target)

    def posts(self, t):
        return [a for a in t.acted if a[0] == "post"]

    def test_a_small_label_climbs_to_its_cell_and_one_pair_is_posted(self):
        t = Tree(chat_list())
        self.assertEqual(self.go(t), ("ok", 1))
        self.assertEqual(self.posts(t), [("post", 1, ("ev", axnative.MOUSE_DOWN, 150.0, 122.0, 0)),
                                         ("post", 1, ("ev", axnative.MOUSE_UP, 150.0, 122.0, 0))])
        fields = [a for a in t.acted if a[0] == "field"]
        self.assertEqual(fields, [("field", axnative.MOUSE_DOWN, axnative.CLICK_STATE, 1),
                                  ("field", axnative.MOUSE_UP, axnative.CLICK_STATE, 1)])
        self.assertEqual([a for a in t.acted if a[0] in ("perform", "set")], [])

    def test_a_label_big_enough_is_clicked_itself(self):
        t = Tree(chat_list(label_frame=(20, 100, 260, 24)))
        self.assertEqual(self.go(t), ("ok", 0))
        self.assertEqual(self.posts(t)[0][2][2:4], (150.0, 112.0))

    def test_the_row_must_still_be_the_recipient(self):
        nodes = chat_list()
        nodes[(0, 0, 0, 0, 0)]["labels"]["value"] = "Somebody Else"
        t = Tree(nodes)
        self.assertEqual(self.go(t), ("row_changed", None))
        self.assertEqual(self.posts(t), [])

    def test_the_centre_must_lie_inside_the_window(self):
        t = Tree(chat_list(win=(0, 0, 100, 100)))
        self.assertEqual(self.go(t), ("outside_window", 1))
        self.assertEqual(self.posts(t), [])

    def test_no_window_frame_no_click(self):
        t = Tree(chat_list(win=None))
        self.assertEqual(self.go(t), ("no_window_frame", None))
        self.assertEqual(self.posts(t), [])

    def test_a_row_without_a_frame_is_not_clicked(self):
        t = Tree(chat_list(label_frame=None))
        self.assertEqual(self.go(t), ("no_frame", None))
        t = Tree(chat_list(label_frame=(20, 100, float("nan"), 17)))
        self.assertEqual(self.go(t), ("no_frame", None))
        self.assertEqual(self.posts(t), [])

    def test_below_40_by_20_with_no_fitting_row_like_ancestor_is_too_small(self):
        for kw in (dict(cell_frame=(0, 90, 39, 64)), dict(cell_frame=(0, 90, 300, 19)),
                   dict(cell_frame=(0, 90, 300, 500)),  # a list, not a row
                   dict(cell_frame=(400, 90, 300, 64)),  # does not hold the row
                   dict(row_role="AXSplitGroup")):
            t = Tree(chat_list(**kw))
            self.assertEqual(self.go(t), ("too_small", None), kw)
            self.assertEqual(self.posts(t), [], kw)

    def test_a_row_that_moved_since_it_was_chosen_is_not_clicked(self):
        class Moving(Tree):
            reads = 0

            def attr(self, el, name):
                if el == (0, 0, 0, 0) and name == "AXPosition":
                    self.reads += 1
                    if self.reads > 1:
                        return [0, 400]
                return super().attr(el, name)
        t = Moving(chat_list())
        self.assertEqual(self.go(t), ("row_moved", 1))
        self.assertEqual(self.posts(t), [])

    def test_no_path_no_click(self):
        t = Tree(chat_list())
        for path in (None, [], [0]):
            self.assertEqual(self.go(t, path=path), ("no_path", None))
        self.assertEqual(self.go(t, path=[0, 0, 0, 0, 7]), ("path_gone", None))
        self.assertEqual(self.posts(t), [])

    def test_an_event_that_cannot_be_made_posts_nothing_at_all(self):
        t = Tree(chat_list(), errors={("event", axnative.MOUSE_UP): True})
        self.assertEqual(self.go(t), ("event_failed", 1))
        self.assertEqual(self.posts(t), [])

    def test_the_wrapper_keeps_only_known_values(self):
        class Native:
            out = ("ok", 1)

            def whatsapp_pid(self):
                return 7

            def click_row(self, pid, path, target):
                return self.out
        n = Native()
        self.assertEqual(ax.click_row([0, 1], "Nika", None, native=n), ("ok", 1))
        n.out = ("Nika Client", 1)
        self.assertEqual(ax.click_row([0, 1], "Nika", None, native=n), ("click_failed", None))


GEORGIAN = "\u10dc\u10d8\u10dc\u10dd \u10d7\u10dd\u10d5\u10da\u10d8"  # a Georgian name
PHONE_LABEL = "+999 555 12 34 56"
MESSAGE = "Gamarjoba, the lesson moves to 11:00"


class ShapeTest(unittest.TestCase):
    """REQ 6: the AX shape around the row, label-free: roles and action names (validated),
    flags, rounded frames and counts. Never a title, value, description, identifier or help."""

    def test_native_chain_reads_levels_0_to_6_without_labels(self):
        t = Tree(chat_list(), hidden=True)
        with t.patched():
            out = axnative.chain_shape(1, ROW)
        self.assertEqual([lv["level"] for lv in out["levels"]], [0, 1, 2, 3, 4])
        self.assertEqual([lv["role"] for lv in out["levels"]],
                         ["AXStaticText", "AXCell", "AXTable", "AXSplitGroup", "AXWindow"])
        cell, table = out["levels"][1], out["levels"][2]
        self.assertEqual((cell["actions"], cell["selected_settable"]), (["AXPress"], True))
        self.assertEqual(table["lists"], {"AXSelectedChildren": {"present": True, "settable": True},
                                          "AXSelectedRows": {"present": False, "settable": False},
                                          "AXRows": {"present": True, "settable": False}})
        self.assertEqual(cell["frame"], [0.0, 90.0, 300.0, 64.0])
        self.assertIs(out["hidden"], True)
        self.assertEqual(t.performed(), [])  # reading only

    def test_native_chain_stops_at_seven_levels_and_marks_a_gone_level(self):
        nodes = {(0,) + (0,) * i: node("AXGroup", (0, 0, 50, 50)) for i in range(9)}
        t = Tree(nodes)
        with t.patched():
            out = axnative.chain_shape(1, [0] * 9)
            self.assertEqual([lv["level"] for lv in out["levels"]], list(range(7)))
            gone = axnative.chain_shape(1, [0, 0, 5])
        self.assertEqual(gone["levels"][0], {"level": 0, "gone": True})

    def raw_native(self):
        class Native:
            def whatsapp_pid(self):
                return 7

            def chain_shape(self, pid, path):
                return {"levels": [
                    {"level": 0, "role": GEORGIAN, "title": MESSAGE,
                     "actions": ["AXPress", PHONE_LABEL, "AXRaise\n", "AX\u10dc\u10d8", "AXShowMenu"],
                     "selected_settable": "yes", "frame": [1.4, 2.6, 300.2, float("nan")],
                     "lists": {"AXSelectedChildren": {"present": True, "settable": 1},
                               "AXSelectedRows": {"present": False, "settable": False},
                               "AXRows": {"present": True, "settable": False}, GEORGIAN: {}}},
                    {"level": 1, "role": "AXCell", "actions": [], "selected_settable": True,
                     "frame": [0.4, 89.6, 300.0, 64.49], "lists": {}},
                    {"level": 2, "gone": True, "desc": PHONE_LABEL}],
                    "hidden": False, "help": MESSAGE}
        return Native()

    def snap(self):
        return {"ok": True, "frontmost": False, "windows": 1, "elements": [
            {"role": "AXWindow", "title": GEORGIAN, "pos": [0, 0], "size": [1200, 800]},
            {"role": "AXStaticText", "value": PHONE_LABEL, "pos": [20, 100], "size": [260, 17]},
            {"role": "AXTextArea", "value": MESSAGE, "pos": [330.4, 720.6], "size": [760, 40],
             "focused": True},
            {"role": "AXTextField", "value": "", "pos": [10, 10], "size": [200, 20]},
            {"role": "AXTextField", "value": None, "pos": None, "size": None}]}

    def test_the_recorded_block_is_label_free(self):
        out = ax.shape(self.snap(), ROW, native=self.raw_native())
        self.assertEqual(out["levels"][0], {
            "level": 0, "role": "other", "actions": ["AXPress", "AXShowMenu"],
            "selected_settable": False, "frame": None,
            "selected_children": {"present": True, "settable": False},
            "selected_rows": {"present": False, "settable": False},
            "rows": {"present": True, "settable": False}})
        self.assertEqual(out["levels"][1]["frame"], [0, 90, 300, 64])
        self.assertEqual(out["levels"][2], {"level": 2, "gone": True})
        self.assertEqual((out["elements"], out["windows"], out["frontmost"], out["hidden"]),
                         (5, 1, False, False))
        self.assertEqual(out["text_boxes"], {"count": 3, "boxes": [
            {"role": "AXTextArea", "frame": [330, 721, 760, 40], "focused": True, "has_value": True},
            {"role": "AXTextField", "frame": [10, 10, 200, 20], "focused": False, "has_value": False},
            {"role": "AXTextField", "frame": None, "focused": False, "has_value": False}]})
        import json
        blob = json.dumps(out, ensure_ascii=False)
        for secret in (GEORGIAN, PHONE_LABEL, MESSAGE, "\u10dc\u10d8", "999"):
            self.assertNotIn(secret, blob)

    def test_it_survives_no_path_and_a_failing_native_side(self):
        out = ax.shape(self.snap(), None, native=self.raw_native())
        self.assertEqual((out["levels"], out["hidden"], out["text_boxes"]["count"]), ([], None, 3))

        class Broken:
            def whatsapp_pid(self):
                raise RuntimeError(PHONE_LABEL)
        out = ax.shape(self.snap(), ROW, native=Broken())
        self.assertEqual((out["levels"], out["hidden"], out["elements"]), ([], None, 5))
        out = ax.shape({"ok": False, "error": "no_accessibility"}, ROW, native=self.raw_native())
        self.assertEqual((out["elements"], out["windows"], out["text_boxes"]),
                         (0, 0, {"count": 0, "boxes": []}))


if __name__ == "__main__":
    unittest.main()
