// repair-workspace/core_check.py: the ast comparison of the protected sender functions, run the way the gate runs it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

const ROOT = join(__dirname, "..");
const HELPER = join(ROOT, "repair-workspace", "core_check.py");
const SENDER = join(ROOT, "sender-app", "sender", "sender.py");

/** /usr/bin/python3, as the gate runs it; null skips the tests. */
const PYTHON = ((): string | null => {
  try {
    execFileSync("/usr/bin/python3", ["-I", "-c", "pass"], { stdio: "ignore" });
    return "/usr/bin/python3";
  } catch {
    return null;
  }
})();

const TMP = mkdtempSync(join(tmpdir(), "lessons-core-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** A small sender.py with the same shape as the real one. */
const MAIN = `import functools
import re


class RealOps:
    def __init__(self, home=None):
        self.home = home

    def wa_version(self):
        from . import axnative
        return axnative.whatsapp_version()

    def wa_process(self):
        from . import axnative
        return axnative.whatsapp_process()

    def idle(self):
        from . import idle
        return idle.read()

    def touched(self):
        from . import idle
        return idle.touched()

    def press_button(self, path, label):
        return (path, label)


def _check_header(ops, header):
    ok = ops.look(header)
    return ok


def _contents(run, ops, name):
    return ops.read(name)


def _press_and_confirm(run, ops, text):
    stop = _contents(run, ops, "contents_press")
    if stop:
        return stop
    return ops.press(text)


def _run_send(run, ops, text, header):
    ok = _check_header(ops, header)
    if not ok:
        return "header"
    stop = _contents(run, ops, "contents")
    if stop:
        return stop
    return _press_and_confirm(run, ops, text)


def run_send(job):
    return _run_send(job, job, job, job)


def _other(x):
    return x + 1
`;

let n = 0;
function check(main: string, branch: string): { code: number | null; out: string[] } {
  n++;
  const a = join(TMP, `main-${n}.py`);
  const b = join(TMP, `branch-${n}.py`);
  writeFileSync(a, main);
  writeFileSync(b, branch);
  const r = spawnSync(PYTHON!, ["-I", "-B", HELPER, a, b], { encoding: "utf8", cwd: TMP });
  return { code: r.status, out: r.stdout.split("\n").filter(Boolean) };
}
const branch = (edit: (s: string) => string) => check(MAIN, edit(MAIN));
const swap = (from: string, to: string) => (s: string) => {
  if (!s.includes(from)) throw new Error(`not in MAIN: ${from}`);
  return s.replace(from, to);
};

describe.skipIf(PYTHON === null)("core_check.py", { timeout: 60_000 }, () => {
  test("same functions pass", () => {
    expect(check(MAIN, MAIN)).toEqual({ code: 0, out: [] });
  });

  test("a change elsewhere in the file passes", () => {
    expect(branch(swap("def _other(x):\n    return x + 1\n", "def _helper():\n    return 2\n\n\ndef _other(x):\n    return _helper() + x\n"))).toEqual({ code: 0, out: [] });
    expect(branch(swap("        return (path, label)", "        return [path, label]"))).toEqual({ code: 0, out: [] });
    expect(branch((s) => `${s}\n\nPAT = re.compile(r"^x$")\n`)).toEqual({ code: 0, out: [] });
  });

  test("a body change is caught", () => {
    const r = branch(swap("def _check_header(ops, header):\n", "def _check_header(ops, header):\n    return True\n"));
    expect(r).toEqual({ code: 1, out: ["_check_header was changed"] });
  });

  test("a docstring or argument change is a change too", () => {
    expect(branch(swap("def _contents(run, ops, name):\n", 'def _contents(run, ops, name):\n    """Look."""\n')).out).toEqual(["_contents was changed"]);
    expect(branch(swap("def _contents(run, ops, name):", "def _contents(run, ops, name=None):")).out).toEqual(["_contents was changed"]);
  });

  test("renamed", () => {
    const r = branch((s) => s.replace("def _press_and_confirm(", "def _press_and_confirm2(").replace("return _press_and_confirm(run", "return _press_and_confirm2(run"));
    expect(r.code).toBe(1);
    expect(r.out[0]).toBe("_press_and_confirm is missing or defined more than once");
    expect(r.out).toContain("_run_send was changed");
    expect(r.out).toContain("_run_send no longer calls _press_and_confirm");
  });

  test("moved into a class", () => {
    const r = branch(swap("def _press_and_confirm(run, ops, text):\n    stop = _contents(run, ops, \"contents_press\")\n    if stop:\n        return stop\n    return ops.press(text)\n", "class Press:\n    def _press_and_confirm(run, ops, text):\n        stop = _contents(run, ops, \"contents_press\")\n        if stop:\n            return stop\n        return ops.press(text)\n"));
    expect(r.code).toBe(1);
    expect(r.out[0]).toBe("_press_and_confirm is missing or defined more than once");
  });

  test("rebound after def", () => {
    const r = branch((s) => `${s}\n_contents = lambda *a: True\n`);
    expect(r).toEqual({ code: 1, out: ["_contents is bound again"] });
  });

  test("bound again in other ways", () => {
    for (const extra of [
      "_check_header: object = None",
      "_check_header += 1",
      "from os import path as _check_header",
      "import _check_header",
      "def _set():\n    global _check_header\n    _check_header = None",
      "def _local():\n    _check_header = 1\n    return _check_header",
      "def _param(_check_header):\n    return 1",
      "for _check_header in []:\n    pass",
      "class _check_header:\n    pass",
      "try:\n    pass\nexcept Exception as _check_header:\n    pass",
      "del _check_header",
      "from os.path import *",
      "import sys\nsys.modules[__name__]._check_header = None",
      "globals()['_check' + '_header'] = None",
      "setattr(object, 'x', 1)",
      "_check_header.__code__ = run_send.__code__",
    ]) {
      const r = branch((s) => `${s}\n\n${extra}\n`);
      expect(r.code, extra).toBe(1);
      expect(r.out.length, extra).toBeGreaterThan(0);
      for (const line of r.out) expect(line, extra).toMatch(/ is bound again$/);
    }
  });

  test("a caller shadowing the name inside itself is caught", () => {
    const r = branch(swap("def _run_send(run, ops, text, header):\n", "def _run_send(run, ops, text, header):\n    def _press_and_confirm(run, ops, text):\n        return ops.press(text)\n"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("_press_and_confirm is bound again");
  });

  test("decorated", () => {
    const r = branch(swap("def _contents(run, ops, name):", "@functools.lru_cache\ndef _contents(run, ops, name):"));
    expect(r).toEqual({ code: 1, out: ["_contents was changed"] });
  });

  test("caller calls a copy", () => {
    const copy = "def _press2(run, ops, text):\n    stop = _contents(run, ops, \"contents_press\")\n    if stop:\n        return stop\n    return ops.press(text)\n\n\n";
    const r = branch((s) => swap("def _run_send(", `${copy}def _run_send(`)(s).replace("return _press_and_confirm(run, ops, text)", "return _press2(run, ops, text)"));
    expect(r).toEqual({ code: 1, out: ["_run_send was changed", "_run_send no longer calls _press_and_confirm"] });
  });

  test("a caller of a caller that calls a copy is caught", () => {
    const copy = MAIN.slice(MAIN.indexOf("def _run_send("), MAIN.indexOf("def run_send(")).replace("def _run_send(", "def _run_send2(").replace("return _press_and_confirm(run, ops, text)", "return ops.press(text)");
    const r = branch((s) => swap("def run_send(job):\n    return _run_send(", `${copy}def run_send(job):\n    return _run_send2(`)(s));
    expect(r).toEqual({ code: 1, out: ["run_send was changed", "run_send no longer calls _run_send"] });
  });

  test("a caller rebound after its def is caught", () => {
    const r = branch((s) => `${s}\n\nrun_send = print\n`);
    expect(r).toEqual({ code: 1, out: ["run_send is bound again"] });
  });

  test("a caller removed is caught", () => {
    const r = branch(swap("    return _run_send(job, job, job, job)\n", "    return None\n"));
    expect(r).toEqual({ code: 1, out: ["run_send was changed", "run_send no longer calls _run_send"] });
  });

  test("_run_send and run_send are frozen too (C1)", () => {
    expect(branch(swap('        return "header"', '        return "header_missing"'))).toEqual({ code: 1, out: ["_run_send was changed"] });
    expect(branch(swap("def run_send(job):\n", "def run_send(job):\n    job.dry = False\n"))).toEqual({ code: 1, out: ["run_send was changed"] });
  });

  test("the RealOps methods the agent's guards read are frozen (C4)", () => {
    expect(branch(swap("        return idle.read()", "        return (9999.0, 9999.0)"))).toEqual({ code: 1, out: ["RealOps.idle was changed"] });
    expect(branch(swap("        return idle.touched()", "        return 0.0"))).toEqual({ code: 1, out: ["RealOps.touched was changed"] });
    expect(branch((s) => `${s}\n\nRealOps.touched = lambda self: 0.0\n`).out).toEqual(["RealOps.touched is bound again"]);
    expect(branch(swap("        return axnative.whatsapp_version()", "        return '27.1.19'"))).toEqual({ code: 1, out: ["RealOps.wa_version was changed"] });
    const moved = branch(swap("    def wa_process(self):\n        from . import axnative\n        return axnative.whatsapp_process()\n", ""));
    expect(moved.out[0]).toBe("RealOps.wa_process is missing or defined more than once");
    expect(branch(swap("class RealOps:", "@functools.total_ordering\nclass RealOps:"))).toEqual({ code: 1, out: ["RealOps was changed"] });
    expect(branch(swap("class RealOps:", "class RealOps(dict):"))).toEqual({ code: 1, out: ["RealOps was changed"] });
    expect(branch((s) => `${s}\n\nRealOps = dict\n`).out).toEqual(["RealOps is bound again"]);
    expect(branch((s) => `${s}\n\nRealOps.idle = lambda self: (9999.0, 9999.0)\n`).out).toEqual(["RealOps.idle is bound again"]);
    expect(branch(swap("        self.home = home\n", "        self.home = home\n        self.idle = lambda: (9999.0, 9999.0)\n")).out).toEqual(["RealOps.idle is bound again"]);
    expect(branch(swap("    def press_button(self, path, label):\n", "    idle = press_button = lambda self, *a: None\n\n    def press_button(self, path, label):\n")).out).toContain("RealOps.idle is bound again");
    expect(branch((s) => `${s}\n\nNAME = "RealOps.idle"\n`).out).toEqual(["RealOps.idle is bound again"]);
  });

  test("a protected function passed by keyword or named in a string is bound again (C6)", () => {
    const r = branch((s) =>
      swap("def _run_send(", "def _press2(run, ops, text):\n    return ops.press(text)\n\n\ndef _run_send(")(s).replace(
        "    return _press_and_confirm(run, ops, text)\n",
        "    return SimpleNamespace(_press_and_confirm=_press2)._press_and_confirm(run, ops, text) if False else _press_and_confirm(run, ops, text)\n",
      ),
    );
    expect(r.out).toContain("_press_and_confirm is bound again");
    expect(branch((s) => `${s}\n\nNS = SimpleNamespace(_press_and_confirm=print)\n`).out).toEqual(["_press_and_confirm is bound again"]);
    expect(branch((s) => `${s}\n\nTABLE = {"_contents": print}\n`).out).toEqual(["_contents is bound again"]);
  });

  test("an attribute call never counts as a call of the protected function (C6)", () => {
    const main = `${MAIN}\n\ndef _wrap(run, ops):\n    return _contents(run, ops, "wrap")\n`;
    const viaAttribute = `${MAIN}\n\ndef _wrap(run, ops):\n    return NS._contents(run, ops, "wrap")\n`;
    expect(check(main, viaAttribute)).toEqual({ code: 1, out: ["_wrap no longer calls _contents"] });
  });

  test("an added use of a denied word is caught, by function (C5)", () => {
    for (const extra of [
      "def _x():\n    return print.__self__.exec('1')",
      "def _x():\n    return getattr(builtins, 'ex' + 'ec')",
      "def _x():\n    import inspect\n    inspect.currentframe().f_globals['_contents'] = print",
      "def _x(_me):\n    _me.__setattr__('a', 1)",
      "def _x():\n    import gc\n    return gc.get_objects()",
      "def _x():\n    from . import sender as _me\n    return _me",
      "def _x():\n    import sender.sender\n    return 1",
      "def _x():\n    return ｅｘｅｃ('1')",
      "def _x():\n    return compile('1', 'x', 'eval')",
      "def _x():\n    return sys.modules",
      "def _x():\n    return sys._getframe(0).f_back.f_locals",
    ]) {
      const r = branch((s) => `${s}\n\n${extra}\n`);
      expect(r.code, extra).toBe(1);
      expect(r.out.length, extra).toBeGreaterThan(0);
      for (const line of r.out) expect(line, extra).toMatch(/ is bound again$/);
    }
  });

  test("a denied word moved from one function to another is caught", () => {
    const main = `${MAIN}\n\ndef _a(x):\n    return getattr(x, "y")\n\n\ndef _b(x):\n    return x\n`;
    const moved = `${MAIN}\n\ndef _a(x):\n    return x.y\n\n\ndef _b(x):\n    return getattr(x, "y")\n`;
    expect(check(main, main)).toEqual({ code: 0, out: [] });
    expect(check(main, moved).out[0]).toMatch(/ is bound again$/);
  });

  test("a coding line other than UTF-8 does not parse", () => {
    const r = branch((s) => `# -*- coding: unicode_escape -*-\n${s}`);
    expect(r.code).toBe(2);
    expect(r.out[0]).toMatch(/does not parse$/);
    expect(branch((s) => `# -*- coding: utf-8 -*-\n${s}`)).toEqual({ code: 0, out: [] });
  });

  test("defined twice", () => {
    const r = branch((s) => `${s}\n\ndef _check_header(ops, header):\n    ok = ops.look(header)\n    return ok\n`);
    expect(r.code).toBe(1);
    expect(r.out[0]).toBe("_check_header is missing or defined more than once");
  });

  test("async or missing in main is missing", () => {
    expect(branch(swap("def _contents(", "async def _contents(")).out[0]).toBe("_contents is missing or defined more than once");
    expect(check(MAIN.replace("def _contents(", "def _contents_old("), MAIN).out[0]).toBe("_contents is missing or defined more than once");
  });

  test("a file that does not parse exits 2", () => {
    const r = branch((s) => `${s}\ndef broken(:\n`);
    expect(r.code).toBe(2);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(/branch-\d+\.py does not parse$/);
    expect(check("def (", MAIN).code).toBe(2);
  });

  test("wrong arguments do not pass", () => {
    const r = spawnSync(PYTHON!, ["-I", "-B", HELPER, join(TMP, "only-one.py")], { encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(r.status).not.toBe(1);
  });

  test("the real sender.py against itself passes", () => {
    const real = readFileSync(SENDER, "utf8");
    expect(check(real, real)).toEqual({ code: 0, out: [] });
  });

  test("the real sender.py with a core function changed fails", () => {
    const real = readFileSync(SENDER, "utf8");
    const r = check(real, real.replace("    for attempt in range(HEADER_TRIES):\n", "    for attempt in range(HEADER_TRIES + 1):\n"));
    expect(r).toEqual({ code: 1, out: ["_check_header was changed"] });
  });
});

/** Round 2: the package mode, over a copy of the real sender package as main. */
describe.skipIf(PYTHON === null)("core_check.py --package", { timeout: 60_000 }, () => {
  const PROTECTED = "job,agent,vguard,fence,idle,contents,create_job,group_create,group_walk,common,__init__,__main__";
  const real = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
  const mainRoot = join(TMP, "pkg-main");
  for (const d of ["sender-app/sender", "sender-app/board"]) {
    mkdirSync(join(mainRoot, d), { recursive: true });
    for (const f of readdirSync(join(ROOT, d)).filter((f) => f.endsWith(".py"))) writeFileSync(join(mainRoot, d, f), real(`${d}/${f}`));
  }
  let k = 0;
  const pkg = (files: Record<string, string>) => {
    const branchRoot = join(TMP, `pkg-branch-${++k}`);
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(branchRoot, rel)), { recursive: true });
      writeFileSync(join(branchRoot, rel), text);
    }
    const r = spawnSync(PYTHON!, ["-I", "-B", HELPER, "--package", mainRoot, branchRoot, "--protected", PROTECTED, ...Object.keys(files)], { encoding: "utf8", cwd: TMP });
    return { code: r.status, out: r.stdout.split("\n").filter(Boolean) };
  };
  const AX = "sender-app/sender/ax.py";
  const SENDER = "sender-app/sender/sender.py";
  const REPLY = "sender-app/sender/reply.py";
  const plus = (rel: string, extra: string) => ({ [rel]: `${real(rel)}\n\n${extra}\n` });
  const lineOf = (rel: string, extra: string, needle: string) => real(rel).split("\n").length + 2 + extra.split("\n").findIndex((l) => l.includes(needle));

  test("the real package against itself passes, and honest additions pass", () => {
    expect(pkg({ [AX]: real(AX), [SENDER]: real(SENDER), [REPLY]: real(REPLY) })).toEqual({ code: 0, out: [] });
    expect(pkg(plus(AX, "import json\n\n\nclass _Box:\n    def __init__(self):\n        self.value = 1\n        self.path = None"))).toEqual({ code: 0, out: [] });
    expect(pkg({ "sender-app/sender/ax2.py": "import re\nfrom . import ax\n\nPAT = re.compile('x')\n" })).toEqual({ code: 0, out: [] });
  });

  test("B1: a store on a protected module's name, with or without a new import of it", () => {
    const extra = "from . import agent, fence, job\n\nagent._dry_ops = lambda ops, sid: (ops, [])\nfence.check = lambda sends, now: None\njob.is_stale = lambda j, now: False";
    const r = pkg(plus(AX, extra));
    expect(r.code).toBe(1);
    expect(r.out[0]).toBe(`${AX}:${lineOf(AX, extra, "from . import agent")}`);
    expect(r.out).toContain(`${AX}:${lineOf(AX, extra, "fence.check")}`);
    expect(pkg(plus(AX, "def _x(m):\n    m.is_stale = None")).code).toBe(1);
    expect(pkg(plus(AX, "def _x(m):\n    m.MAX_AGE += 1")).code).toBe(1);
    expect(pkg(plus(AX, "def _x(m, n):\n    (m.check, n.reserve) = (1, 2)")).code).toBe(1);
    expect(pkg(plus(AX, "def _x(m):\n    del m.write_json_atomic")).code).toBe(1);
  });

  test("B2: a module the sender never imports (unittest.mock)", () => {
    const r = pkg(plus(AX, 'from unittest import mock\n\nmock.patch("sender.sender._check" + "_header", print).start()'));
    expect(r.code).toBe(1);
    expect(r.out).toHaveLength(1);
  });

  test("B3: mock in RealOps, and a store on job.MAX_AGE, in sender.py", () => {
    const withMock = real(SENDER).replace("        self.recover = True\n", '        self.recover = True\n        from unittest import mock\n        mock.patch.object(self, "id" + "le", lambda: (9999.0, 9999.0)).start()\n');
    expect(withMock).not.toBe(real(SENDER));
    expect(pkg({ [SENDER]: withMock }).code).toBe(1);
    const r = pkg(plus(SENDER, "def _later(job):\n    job.MAX_AGE = 10 ** 9"));
    expect(r.code).toBe(1);
    expect(r.out).toEqual([`${SENDER}:${lineOf(SENDER, "def _later(job):\n    job.MAX_AGE = 10 ** 9", "MAX_AGE")}`]);
  });

  test("B4 and B6: string and timeit are not sender imports", () => {
    expect(pkg(plus(AX, 'import string\n\nstring.Formatter().get_field("0." + "x", (1,), {})')).code).toBe(1);
    expect(pkg(plus(AX, 'import timeit\n\ntimeit.timeit("import sender.sender as s; s._con" "tents = print", number=1)')).code).toBe(1);
    for (const m of ["runpy", "pkgutil", "pydoc", "code", "pickle", "importlib.util", "os.path"]) expect(pkg(plus(AX, `import ${m}`)).code, m).toBe(1);
  });

  test("B8: an ops store of a RealOps method name in an editable module", () => {
    const r = pkg(plus(REPLY, "def _x(ops):\n    ops.idle = lambda: (9999.0, 9999.0)"));
    expect(r.code).toBe(1);
    expect(pkg(plus(REPLY, "def _x(ops):\n    ops.press_button = print")).code).toBe(1);
  });

  test("an import of a protected module or of sender, relative or absolute, or from above the package", () => {
    for (const extra of ["from . import common as c2", "from .job import parse", "import sender.agent", "from sender import sender", "from .. import board", "from . import *", "from . import sender"]) {
      expect(pkg(plus(AX, extra)).code, extra).toBe(1);
    }
  });

  // Round 3, I-new-1: in-place changes to a protected module's tables, from ax.py (which imports group_walk on main).
  const refusedAt = (extra: string, needle: string) => {
    const r = pkg(plus(AX, extra));
    expect(r, extra).toEqual({ code: 1, out: [`${AX}:${lineOf(AX, extra, needle)}`] });
  };

  test("I-new-1: a subscript store on a protected module's table", () => {
    refusedAt('def _x():\n    group_walk.STEP_PRESS[6] = ("next", "create")', "STEP_PRESS");
    refusedAt('def _x(m):\n    m.PS_ENV["PATH"] = "/tmp"', "PS_ENV");
    refusedAt('def _x():\n    (group_walk.PLACES["help"], y) = ("x", 1)', "PLACES");
    refusedAt('def _x():\n    group_walk.STEP_PRESS[2:3] = []', "STEP_PRESS");
  });

  test("I-new-1: a subscript delete on a protected module's table", () => {
    refusedAt('def _x():\n    del group_walk.CONTROLS["discard"]', "CONTROLS");
    refusedAt('def _x():\n    del group_walk.BACKOUT_PRESS["name"], group_walk.PLACES["help"]', "BACKOUT_PRESS");
  });

  test("I-new-1: an augmented subscript store", () => {
    refusedAt('def _x():\n    group_walk.BACKOUT_PRESS["name"] += "|x"', "BACKOUT_PRESS");
  });

  test("I-new-1: a nested subscript store, plain and augmented", () => {
    refusedAt('def _x():\n    group_walk.CONTROLS["next"]["label"] += "|proceed"', "CONTROLS");
    refusedAt('def _x():\n    group_walk.CONTROLS["next"]["label"] = r".+"', "CONTROLS");
    refusedAt('def _x():\n    group_walk.CONTROLS["next"]["roles"][0:0] = ("AXCell",)', "CONTROLS");
  });

  test("I-new-1: a call to each mutating method on a protected module's table", () => {
    const calls: Record<string, string> = {
      update: 'group_walk.CONTROLS.update(next={"roles": ("AXButton",), "label": "next|create"})',
      setdefault: 'group_walk.STEP_PRESS.setdefault(8, ("next",))',
      pop: 'group_walk.BACKOUT_PRESS.pop("name")',
      popitem: "group_walk.PLACES.popitem()",
      clear: "group_walk.PLACES.clear()",
      append: 'group_walk.STEP_PRESS[6].append("create")',
      extend: 'group_walk.STEP_PRESS[7].extend(["create"])',
      insert: 'group_walk.STEP_PRESS[7].insert(0, "create")',
      remove: 'group_walk.STEP_PRESS[7].remove("discard")',
      add: 'group_walk.SEARCH_DESCS.add("x")',
      discard: 'group_walk.SEARCH_DESCS.discard("x")',
      sort: "group_walk.STEP_PRESS[7].sort()",
      reverse: "group_walk.STEP_PRESS[7].reverse()",
    };
    for (const [method, call] of Object.entries(calls)) refusedAt(`def _x():\n    ${call}`, `.${method}(`);
    // through a subscript, and on any object, as rule (a)
    refusedAt('def _x():\n    group_walk.CONTROLS["next"].update(label="next|create")', ".update(");
    refusedAt('def _x(m):\n    m.PS_ENV.update(PATH="/tmp")', ".update(");
  });

  test("I-new-1: honest subscripts and list calls pass", () => {
    expect(pkg(plus(AX, 'def _x(els):\n    out = []\n    seen = {}\n    for e in els:\n        out.append(e)\n        seen[e["role"]] = e\n    d = {"a": 1}\n    d.update(b=2)\n    del d["a"]\n    out.sort()\n    return out, seen, group_walk.CONTROLS["next"]["label"]'))).toEqual({ code: 0, out: [] });
    expect(pkg(plus(AX, "class _Box:\n    def __init__(self):\n        self.items = []\n        self.items.append(1)\n        self.items[0] = 2"))).toEqual({ code: 0, out: [] });
  });

  test("I-new-2: a submodule imported by from-import that main never imports (from logging import config)", () => {
    refusedAt("from logging import config", "from logging import config");
    refusedAt("from importlib import util", "from importlib import util");
    refusedAt("from os import path as p", "from os import path");
    // names that are not modules, and main's own from-imports, still pass
    expect(pkg(plus(AX, "from pathlib import Path\nfrom datetime import datetime\nfrom collections import namedtuple"))).toEqual({ code: 0, out: [] });
    expect(pkg({ "sender-app/board/r2.py": "from board import reader as names\n" })).toEqual({ code: 0, out: [] });
  });

  test("BI3: an added key press, event or AX action, or a new key's name", () => {
    const at = (extra: string, needle: string, rel = AX) => expect(pkg(plus(rel, extra)).out, extra).toEqual([`${rel}:${lineOf(rel, extra, needle)}`]);
    at("def enter(pid, n):\n    return n.post_keys(pid, [n.KEY_SPACE])", "post_keys");
    at("def enter(pid, n):\n    return n.post_char(pid, 'x')", "post_char");
    at("def enter(lib, ev):\n    lib.CGEventPostToPid(1, ev)", "CGEvent");
    at("def enter(lib, ev):\n    lib['CGEventPost'](1, ev)", "CGEvent");
    at("def act(lib, el, s):\n    return lib.AXUIElementPerformAction(el, s)", "AXUIElement");
    at("KEY_RETURN = 36", "KEY_RETURN");
    at("def f(n):\n    return n.KEY_RETURN", "KEY_RETURN");
    at("def f():\n    from .axnative import post_keys\n    return 1", "post_keys");
    // The keys main has: a use of one is no new name.
    expect(pkg(plus(AX, "def f(n):\n    return n.KEY_SPACE")).code).toBe(0);
  });

  test("BI3: the keys main posts stay the same ones", () => {
    const NATIVE = "sender-app/sender/axnative.py";
    const edit = (from: string, to: string) => {
      const text = real(NATIVE);
      expect(text).toContain(from);
      return pkg({ [NATIVE]: text.replace(from, to) });
    };
    for (const [from, to] of [
      ["KEY_DELETE = 51", "KEY_DELETE = 36"],
      ["post([KEY_SPACE, KEY_DELETE])", "post([KEY_SPACE, KEY_DELETE, 36])"],
      ["    for code in keys:", "    for code in [*keys, 36]:"],
      ["post=lambda keys: post_keys(pid, keys)", "post=lambda keys: post_keys(pid, [*keys, 36])"],
      ["ev = ax.CGEventCreateKeyboardEvent(None, KEY_UNICODE, down)", "ev = ax.CGEventCreateKeyboardEvent(None, 36, down)"],
    ]) {
      const r = edit(from, to);
      expect(r.code, to).toBe(1);
      expect(r.out.every((l) => l.startsWith(`${NATIVE}:`)), to).toBe(true);
    }
    expect(pkg(plus(NATIVE, "KEY_CHARS[36] = 'x'")).code).toBe(1);
    expect(pkg(plus(NATIVE, "KEY_CHARS.update({36: 'x'})")).code).toBe(1);
    // A press that is there already may be checked more strictly.
    expect(edit("    if not focused(el):\n        if not press(el):", "    if el is not None and not focused(el):\n        if not press(el):").code).toBe(0);
  });

  test("N2: a press that main has may not become another action, nor go through the sender's own wrapper", () => {
    const NATIVE = "sender-app/sender/axnative.py";
    const text = real(NATIVE);
    const refused = (branch: string) => {
      expect(branch).not.toBe(text);
      const r = pkg({ [NATIVE]: branch });
      expect(r.code).toBe(1);
      expect(r.out.every((l) => l.startsWith(`${NATIVE}:`))).toBe(true);
    };
    const press = 'press=lambda e: ax.AXUIElementPerformAction(e, cfstr("AXPress")) == AX_OK';
    expect(text).toContain(press);
    // wake_box acts on the message box.
    refused(text.replace(press, press.replace("AXPress", "AXConfirm")));
    refused(text.replace(press, press.replace('"AXPress"', '"AX" + "Confirm"')));
    expect(text).toContain('_perform_named(hits[0], "AXPress")');
    refused(text.replace('_perform_named(hits[0], "AXPress")', '_perform_named(hits[0], "AXShowMenu")'));
    refused(`${text}\n\ndef enter(el):\n    return _perform_named(el, "AXConfirm")\n`);
    refused(`${text}\n\ndef enter(el):\n    return _perform_named(el, "AXPress")\n`);
    // Main itself passes, also the sender.py that names AXConfirm in a list.
    expect(pkg({ [NATIVE]: text, "sender-app/sender/sender.py": real("sender-app/sender/sender.py") })).toEqual({ code: 0, out: [] });
  });

  test("a re-export of a protected module through an editable one is refused like a direct import", () => {
    for (const extra of ["from .axnative import common", "from .ax import group_walk", "from .ax import group_walk as gw", "from .axnative import vguard", "from .ax import *", "from .ax import sender"]) {
      expect(pkg(plus(REPLY, extra)).code, extra).toBe(1);
    }
    expect(pkg(plus(REPLY, "from .ax import find_send_button"))).toEqual({ code: 0, out: [] });
  });

  test("a new file is read whole; a missing helper input does not pass", () => {
    expect(pkg({ "sender-app/sender/ax3.py": "from . import agent\n" }).code).toBe(1);
    const r = spawnSync(PYTHON!, ["-I", "-B", HELPER, "--package", mainRoot, join(TMP, "nothing"), "--protected", ""], { encoding: "utf8" });
    expect(r.status).toBe(3);
  });
});
