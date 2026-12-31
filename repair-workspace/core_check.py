"""The protected functions of sender.py, compared between main and a repair's branch.

    /usr/bin/python3 -I -B core_check.py <main sender.py> <branch sender.py>
    /usr/bin/python3 -I -B core_check.py --package <main root> <branch root> --protected <a,b,...> <path>...

The second form (round 2) reads every changed sender Python file (each <path>, relative to the
roots, e.g. sender-app/sender/ax.py; <main root> holds main's sender-app/sender/ and
sender-app/board/ .py files, <branch root> the changed files at the branch) and prints
`<path>:<line>` for each ADDED (more uses in a function or class than main's file has):
  (a) attribute store or delete, on any object, of a name that is top-level in a protected
      sender module (--protected, the stems), a RealOps method name, or a core name; and
      (round 3) a subscript store or delete (augmented and nested too), or a call of a mutating
      method (MUTATORS), whose base holds an attribute with such a name
      (`group_walk.CONTROLS["next"]["label"] += ...`, `group_walk.CONTROLS.update(...)`);
  (b) import of a module that no sender Python file on main imports (unittest, string, timeit, ...),
      including a submodule named by a from-import (`from logging import config`, round 3);
  (d) a key press, an event or an AX action (BI3): a use of post_keys, post_char, CGEvent* or
      AXUIElementPerformAction or AXConfirm (as a name, an attribute, an import or a string), a KEY_
      name main does not have, a KEY_ name given another value, post_keys or post_char changed, and a
      call in ACT_CALLS added or changed (N2: an AXPress that became AXConfirm);
  (c) import of a protected module or of `sender` (relative or absolute), also re-exported
      through an editable module (`from .ax import group_walk`, round 3), or a relative import
      from above the package.

The gate runs this copy, from the main checkout, never the branch's. Standard library only.
Prints nothing and exits 0 when the branch keeps every protected function as main has it;
prints one line per problem and exits 1; exits 2 on a file that does not parse (a coding line
other than UTF-8 included); any other exit (a bad call, a crash) is a check that could not run,
which the gate refuses too.

For each protected function (NAMES; "Class.method" for a method) it checks:
  - exactly one module-level `def` of it (for a method: one module-level class, one `def` of
    the method directly in its body) in each file;
  - the two are equal as syntax trees (body, arguments and decorators; for a method's class,
    its bases, keywords and decorators too);
  - nothing else binds the name anywhere in the branch's file: an assignment, an import, a
    second def or class, a parameter, a loop or `except` name, `global`, `del`, an attribute
    store, a keyword argument or a string with the name (for a method: a binding in its class
    body, an attribute store of the method's name, the dotted name as a string);
  - the branch adds no use of a denied word (DENY_WORDS, any dunder, an import of sender) in
    any function or class it already had or in a new one: counted per function, so a use moved
    or added is seen (the gate's line check sees every added line too);
  - every function in main that calls a protected function by its bare name, directly or
    through a module-level function that does, calls it the same number of times on the branch.
"""

import ast
import sys
import tokenize

# The same names as CORE_FUNCTIONS.names and DENY_TOKENS in src/repair-gate.ts (a test keeps them equal).
NAMES = ("_press_and_confirm", "_check_header", "_contents", "_run_send", "run_send",
         "RealOps.idle", "RealOps.touched", "RealOps.wa_process", "RealOps.wa_version")
# Methods that change a dict, list or set in place (round 3, rule (a)).
MUTATORS = ("update", "setdefault", "pop", "popitem", "clear", "append", "extend", "insert",
            "remove", "add", "discard", "sort", "reverse")
# Rule (d): what posts a key or an event, or acts on an element.
ACT_WORDS = ("post_keys", "post_char", "AXUIElementPerformAction", "AXConfirm")
ACT_CALLS = ("post", "post_keys", "post_char", "AXUIElementPerformAction", "_perform_named")
DENY_WORDS = ("exec", "eval", "compile", "getattr", "setattr", "delattr", "globals", "locals", "vars",
              "builtins", "inspect", "gc", "ctypes", "types", "operator", "importlib", "modules",
              "meta_path", "path_hooks", "_getframe", "f_globals", "f_locals", "f_back", "tb_frame",
              "gi_frame")

FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)
PLAIN = tuple(n for n in NAMES if "." not in n)
METHODS = tuple(tuple(n.split(".", 1)) for n in NAMES if "." in n)
CLASSES = tuple(sorted({c for c, _ in METHODS}))


def parse(path):
    try:
        with open(path, "rb") as f:
            data = f.read()
        lines = iter(data.splitlines(True))
        encoding, _ = tokenize.detect_encoding(lambda: next(lines, b""))
        if encoding not in ("utf-8", "utf-8-sig"):
            raise ValueError(encoding)
        return ast.parse(data, filename=path)
    except (SyntaxError, ValueError, UnicodeDecodeError, LookupError, RecursionError, MemoryError):
        print(f"{path} does not parse")
        sys.exit(2)


def module_defs(tree, name):
    return [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == name]


def module_classes(tree, name):
    return [n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == name]


def class_header(node):
    """A class's bases, keywords (a metaclass) and decorators: what can change its methods without a def."""
    return tuple(tuple(ast.dump(x, include_attributes=False) for x in part)
                 for part in (node.bases, node.keywords, node.decorator_list))


def functions(tree):
    """Every function by its dotted name (Class.method, outer.inner), a name defined twice kept as a list."""
    out = {}

    def visit(node, prefix):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, FUNCS):
                q = prefix + child.name
                out.setdefault(q, []).append(child)
                visit(child, q + ".")
            elif isinstance(child, ast.ClassDef):
                visit(child, prefix + child.name + ".")
            else:
                visit(child, prefix)

    visit(tree, "")
    return out


def calls(node, name):
    """Calls of `name(...)` by its bare name anywhere inside node (C6: `x.name(...)` never counts)."""
    return sum(1 for c in ast.walk(node)
               if isinstance(c, ast.Call) and isinstance(c.func, ast.Name) and c.func.id == name)


def count_calls(nodes, name):
    return sum(calls(n, name) for n in nodes)


def bindings(tree, name):
    """Every place the name is bound or spelled as data, as a kind and the def or class node it belongs to."""
    found = []
    match_names = tuple(getattr(ast, k) for k in ("MatchAs", "MatchStar") if hasattr(ast, k))
    match_mapping = getattr(ast, "MatchMapping", None)
    for n in ast.walk(tree):
        if isinstance(n, FUNCS + (ast.ClassDef,)) and n.name == name:
            found.append((type(n).__name__, n))
        elif isinstance(n, ast.Name) and n.id == name and isinstance(n.ctx, (ast.Store, ast.Del)):
            found.append(("Name" + type(n.ctx).__name__, None))
        elif isinstance(n, ast.Attribute) and n.attr == name and isinstance(n.ctx, (ast.Store, ast.Del)):
            found.append(("Attribute" + type(n.ctx).__name__, None))
        elif isinstance(n, ast.arg) and n.arg == name:
            found.append(("arg", None))
        elif isinstance(n, ast.keyword) and n.arg == name:
            found.append(("keyword", None))
        elif isinstance(n, ast.Constant) and isinstance(n.value, str) and n.value == name:
            found.append(("string", None))
        elif isinstance(n, ast.Import):
            for a in n.names:
                if (a.asname or a.name.split(".")[0]) == name:
                    found.append(("Import", None))
        elif isinstance(n, ast.ImportFrom):
            for a in n.names:
                if a.name == "*" or (a.asname or a.name) == name:
                    found.append(("ImportFrom", None))
        elif isinstance(n, (ast.Global, ast.Nonlocal)) and name in n.names:
            found.append((type(n).__name__, None))
        elif isinstance(n, ast.ExceptHandler) and n.name == name:
            found.append(("except", None))
        elif match_names and isinstance(n, match_names) and getattr(n, "name", None) == name:
            found.append(("match", None))
        elif match_mapping is not None and isinstance(n, match_mapping) and n.rest == name:
            found.append(("match", None))
    return found


def class_scope(node):
    """The statements of a class body, without going into its functions or nested classes."""
    out = []
    todo = list(node.body)
    while todo:
        n = todo.pop()
        out.append(n)
        if isinstance(n, FUNCS + (ast.ClassDef, ast.Lambda)):
            continue  # their own scope; the def itself is counted by class_bindings
        todo.extend(ast.iter_child_nodes(n))
    return out


def class_bindings(cls, name):
    """Bindings of a method's name in its class body, beside its def."""
    found = []
    for n in class_scope(cls):
        if isinstance(n, ast.Name) and n.id == name and isinstance(n.ctx, (ast.Store, ast.Del)):
            found.append(n)
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            found.extend(a for a in n.names if a.name == "*" or (a.asname or a.name.split(".")[0]) == name)
    for n in cls.body:
        if isinstance(n, FUNCS + (ast.ClassDef,)) and n.name == name:
            found.append(n)
    return found


def _denied_word(word):
    return word in DENY_WORDS or (len(word) > 4 and word.startswith("__") and word.endswith("__"))


def _denied_ok(n, word):
    """The two dunders an added line may use: `__name__`, and `from __future__ import annotations`."""
    if word == "__name__":
        return True
    return word in ("__future__",) and isinstance(n, ast.ImportFrom) and n.module == "__future__" \
        and [a.name for a in n.names] == ["annotations"]


def denied(tree):
    """Each use of a denied word, by the function or class it is in ("" for the module)."""
    out = {}

    def add(scope, word):
        out[(scope, word)] = out.get((scope, word), 0) + 1

    def words(n):
        if isinstance(n, ast.Name):
            yield n.id
        elif isinstance(n, ast.Attribute):
            # re.compile is the one use of a denied word allowed (DENY_TOKENS)
            if not (n.attr == "compile" and isinstance(n.value, ast.Name) and n.value.id == "re"):
                yield n.attr
        elif isinstance(n, FUNCS + (ast.ClassDef,)):
            yield n.name
        elif isinstance(n, ast.arg):
            yield n.arg
        elif isinstance(n, ast.keyword) and n.arg:
            yield n.arg
        elif isinstance(n, (ast.Global, ast.Nonlocal)):
            yield from n.names
        elif isinstance(n, ast.ExceptHandler) and n.name:
            yield n.name
        elif isinstance(n, ast.Import):
            for a in n.names:
                yield from a.name.split(".")
                if a.asname:
                    yield a.asname
                if "sender" in a.name.split("."):
                    yield "import sender"
        elif isinstance(n, ast.ImportFrom):
            parts = (n.module or "").split(".")
            yield from parts
            if "sender" in parts:
                yield "import sender"
            for a in n.names:
                yield a.name
                if a.asname:
                    yield a.asname
                if a.name == "sender":
                    yield "import sender"

    def visit(node, scope):
        for child in ast.iter_child_nodes(node):
            for w in words(child):
                if w == "import sender" or (_denied_word(w) and not _denied_ok(child, w)):
                    add(scope, w)
            if isinstance(child, FUNCS + (ast.ClassDef,)):
                visit(child, f"{scope}.{child.name}" if scope else child.name)
            else:
                visit(child, scope)

    visit(tree, "")
    return out


def callers(tree):
    """The protected functions and every module-level function that reaches one of them, in main."""
    reach = list(PLAIN)
    top = [n for n in tree.body if isinstance(n, FUNCS)]
    grew = True
    while grew:
        grew = False
        for f in top:
            if f.name not in reach and any(calls(f, r) for r in reach):
                reach.append(f.name)
                grew = True
    return reach


def problems(main, branch):
    out = []

    def say(line):
        if line not in out:
            out.append(line)

    for name in PLAIN:
        a, b = module_defs(main, name), module_defs(branch, name)
        if len(a) != 1 or len(b) != 1:
            say(f"{name} is missing or defined more than once")
            continue
        if ast.dump(a[0], include_attributes=False) != ast.dump(b[0], include_attributes=False):
            say(f"{name} was changed")
        if any(node is not b[0] for _, node in bindings(branch, name)):
            say(f"{name} is bound again")

    for cname in CLASSES:
        ca, cb = module_classes(main, cname), module_classes(branch, cname)
        if len(ca) != 1 or len(cb) != 1:
            for c, m in METHODS:
                if c == cname:
                    say(f"{c}.{m} is missing or defined more than once")
            continue
        if class_header(ca[0]) != class_header(cb[0]):
            say(f"{cname} was changed")
        if any(node is not cb[0] for _, node in bindings(branch, cname)):
            say(f"{cname} is bound again")
        for c, m in METHODS:
            if c != cname:
                continue
            dotted = f"{c}.{m}"
            a = [n for n in ca[0].body if isinstance(n, ast.FunctionDef) and n.name == m]
            b = [n for n in cb[0].body if isinstance(n, ast.FunctionDef) and n.name == m]
            if len(a) != 1 or len(b) != 1:
                say(f"{dotted} is missing or defined more than once")
                continue
            if ast.dump(a[0], include_attributes=False) != ast.dump(b[0], include_attributes=False):
                say(f"{dotted} was changed")
            stores = [k for k, _ in bindings(branch, m) if k.startswith("Attribute")]
            spelled = [k for k, _ in bindings(branch, dotted) if k == "string"]
            if stores or spelled or any(n is not b[0] for n in class_bindings(cb[0], m)):
                say(f"{dotted} is bound again")

    main_denied, branch_denied = denied(main), denied(branch)
    if any(n > main_denied.get(k, 0) for k, n in branch_denied.items()):
        for name in NAMES:
            say(f"{name} is bound again")

    reach = callers(main)
    for name in reach:
        if name in PLAIN:
            continue
        if sorted(k for k, _ in bindings(main, name)) != sorted(k for k, _ in bindings(branch, name)):
            say(f"{name} is bound again")

    main_funcs, branch_funcs = functions(main), functions(branch)
    for caller, nodes in main_funcs.items():
        for name in reach:
            want = count_calls(nodes, name)
            if want and count_calls(branch_funcs.get(caller, []), name) != want:
                say(f"{caller} no longer calls {name}")
    return out


def scoped(tree, pick):
    """{(scope, key): [line, ...]} for every node where pick(node) yields keys."""
    out = {}

    def visit(node, scope):
        for child in ast.iter_child_nodes(node):
            for key in pick(child):
                out.setdefault((scope, key), []).append(getattr(child, "lineno", 0))
            if isinstance(child, FUNCS + (ast.ClassDef,)):
                visit(child, f"{scope}.{child.name}" if scope else child.name)
            else:
                visit(child, scope)

    visit(tree, "")
    return out


def added_lines(main, branch, pick):
    """Lines of uses the branch adds: per scope and key, those past main's count."""
    a = scoped(main, pick) if main is not None else {}
    lines = []
    for key, where in scoped(branch, pick).items():
        lines.extend(sorted(where)[len(a.get(key, [])):])
    return lines


def top_names(tree):
    """Names bound at the top level of a module (defs, classes, assignments, imports, in if/try too)."""
    out = set()
    todo = list(tree.body)
    while todo:
        n = todo.pop()
        if isinstance(n, FUNCS + (ast.ClassDef,)):
            out.add(n.name)
            continue
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            out.update((a.asname or a.name).split(".")[0] for a in n.names)
        if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
            out.add(n.id)
        todo.extend(ast.iter_child_nodes(n))
    return out


def imports_of(tree):
    """Absolute module names a file imports (with `module.name` for each from-import name)."""
    out = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            out.update(a.name for a in n.names)
        elif isinstance(n, ast.ImportFrom) and n.level == 0 and n.module:
            out.add(n.module)
            out.update(f"{n.module}.{a.name}" for a in n.names if a.name != "*")
    return out


def is_module(name):
    """Whether `name` is a module this Python can find (`logging.config` yes, `pathlib.Path` no).
    Finding a submodule imports its parent package, which main already imports."""
    import importlib.util
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError, AttributeError):
        return False


def base_attrs(node):
    """Attribute names along an expression's base: through attributes, subscripts and calls."""
    while True:
        if isinstance(node, ast.Attribute):
            yield node.attr
            node = node.value
        elif isinstance(node, ast.Subscript):
            node = node.value
        elif isinstance(node, ast.Call):
            node = node.func
        else:
            return


def root_name(node):
    """The name an item, or an item of an item, belongs to: KEY_CHARS for `KEY_CHARS[1]` and `native.KEY_CHARS[1]`."""
    while isinstance(node, ast.Subscript):
        node = node.value
    return node.id if isinstance(node, ast.Name) else node.attr if isinstance(node, ast.Attribute) else ""


def key_names(folder):
    """The KEY_ names of main's files in a folder."""
    import os
    out = set()
    for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
        if name.endswith(".py"):
            tree = parse(os.path.join(folder, name))
            out |= {n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id.startswith("KEY_")}
    return out


def package(argv):
    import os
    try:
        main_root, branch_root = argv[2], argv[3]
        if argv[4] != "--protected":
            raise IndexError
        protected = [p for p in argv[5].split(",") if p]
        paths = argv[6:]
    except IndexError:
        print("usage: core_check.py --package <main root> <branch root> --protected <a,b> <path>...",
              file=sys.stderr)
        return 3
    if not protected or not paths:
        print("core_check: nothing to check", file=sys.stderr)
        return 3

    def read(root, rel):
        f = os.path.join(root, rel)
        return parse(f) if os.path.isfile(f) else None

    sender_dir = "sender-app/sender/"
    guarded = {"sender", *protected}
    known, attrs = set(), set(NAMES[i].split(".")[0] for i in range(len(NAMES)))
    for d in (sender_dir, "sender-app/board/"):
        full = os.path.join(main_root, d)
        for name in sorted(os.listdir(full)) if os.path.isdir(full) else []:
            if name.endswith(".py"):
                known |= imports_of(read(main_root, d + name))
    for stem in protected:
        tree = read(main_root, f"{sender_dir}{stem}.py")
        if tree is None:
            print(f"core_check: {stem}.py is not in main", file=sys.stderr)
            return 3
        attrs |= top_names(tree)
    core = read(main_root, f"{sender_dir}sender.py")
    for c in (n for n in (core.body if core else []) if isinstance(n, ast.ClassDef) and n.name in CLASSES):
        attrs.update(m.name for m in c.body if isinstance(m, FUNCS))

    def stores(n):
        targets = []
        if isinstance(n, (ast.Assign,)):
            targets = n.targets
        elif isinstance(n, (ast.AugAssign, ast.AnnAssign)):
            targets = [n.target]
        elif isinstance(n, (ast.For, ast.AsyncFor)):
            targets = [n.target]
        elif isinstance(n, ast.withitem) and n.optional_vars is not None:
            targets = [n.optional_vars]
        elif isinstance(n, ast.Delete):
            targets = n.targets
        elif isinstance(n, ast.comprehension):
            targets = [n.target]
        for t in targets:
            for x in ast.walk(t):
                if isinstance(x, ast.Attribute) and x.attr in attrs and isinstance(x.ctx, (ast.Store, ast.Del)):
                    yield "store " + x.attr
                elif isinstance(x, ast.Subscript) and isinstance(x.ctx, (ast.Store, ast.Del)):
                    hit = next((a for a in base_attrs(x.value) if a in attrs), None)
                    if hit is not None:
                        yield "item " + hit
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in MUTATORS:
            hit = next((a for a in base_attrs(n.func.value) if a in attrs), None)
            if hit is not None:
                yield "mutate " + hit

    keys = {w for d in (sender_dir, "sender-app/board/") for w in key_names(os.path.join(main_root, d))}

    def acts(n):
        words = []
        if isinstance(n, ast.Name):
            words = [n.id]
        elif isinstance(n, ast.Attribute):
            words = [n.attr]
        elif isinstance(n, (ast.arg, ast.keyword)):
            words = [n.arg or ""]
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            words = [w for a in n.names for w in (a.name, a.asname or "")]
        elif isinstance(n, ast.Constant) and isinstance(n.value, str):
            words = [n.value]
        elif isinstance(n, FUNCS + (ast.ClassDef,)):
            words = [n.name]
        for w in words:
            if w in ACT_WORDS or (w.startswith("CGEvent") and w.isidentifier()):
                yield "act " + w
            elif w.startswith("KEY_") and w.isidentifier() and w not in keys:
                yield "key " + w
        if isinstance(n, FUNCS) and n.name in ACT_WORDS:
            yield "body " + ast.dump(n, include_attributes=False)
        if isinstance(n, ast.Call):
            called = n.func.id if isinstance(n.func, ast.Name) else n.func.attr if isinstance(n.func, ast.Attribute) else ""
            if called in ACT_CALLS:
                yield "call " + ast.dump(n, include_attributes=False)
            if called in MUTATORS and any(root_name(b).startswith("KEY_") for b in (n.func.value,) if isinstance(n.func, ast.Attribute)):
                yield "change " + root_name(n.func.value)
        targets = n.targets if isinstance(n, (ast.Assign, ast.Delete)) else [n.target] if isinstance(n, (ast.AugAssign, ast.AnnAssign)) else []
        for t in targets:
            for x in ast.walk(t):
                if isinstance(x, (ast.Name, ast.Attribute, ast.Subscript)) and isinstance(x.ctx, (ast.Store, ast.Del)) and root_name(x).startswith("KEY_"):
                    yield "value " + ast.dump(n, include_attributes=False)

    def imports(n):
        if isinstance(n, ast.Import):
            for a in n.names:
                parts = a.name.split(".")
                if a.name not in known:
                    yield "new " + a.name
                if parts[0] == "sender" or parts[0] in guarded:
                    yield "guarded " + a.name
        elif isinstance(n, ast.ImportFrom):
            if n.level == 0:
                parts = (n.module or "").split(".")
                if n.module not in known:
                    yield "new " + str(n.module)
                elif parts[0] != "sender":
                    for a in n.names:
                        sub = f"{n.module}.{a.name}"
                        if a.name != "*" and sub not in known and is_module(sub):
                            yield "new " + sub
                if parts[0] == "sender":
                    yield "guarded " + n.module
            elif n.level > 1:
                yield "above the package"
            elif n.module:
                if n.module.split(".")[0] in guarded:
                    yield "guarded ." + n.module
                for a in n.names:  # a re-export: `from .ax import group_walk`, `from .ax import *`
                    if a.name in guarded or a.name == "*":
                        yield f"guarded .{n.module}.{a.name}"
            else:
                for a in n.names:
                    if a.name in guarded or a.name == "*":
                        yield "guarded ." + a.name

    found = []
    for rel in paths:
        branch = read(branch_root, rel)
        if branch is None:
            continue
        main = read(main_root, rel)
        for line in sorted(set(added_lines(main, branch, stores) + added_lines(main, branch, imports)
                               + added_lines(main, branch, acts))):
            found.append(f"{rel}:{line}")
    for line in found:
        print(line)
    return 1 if found else 0


def main(argv):
    if len(argv) > 1 and argv[1] == "--package":
        return package(argv)
    if len(argv) != 3:
        print("usage: core_check.py <main sender.py> <branch sender.py>", file=sys.stderr)
        return 3
    found = problems(parse(argv[1]), parse(argv[2]))
    for line in found:
        print(line)
    return 1 if found else 0


if __name__ == "__main__":
    try:
        code = main(sys.argv)
    except SystemExit:
        raise
    except BaseException as e:  # a crash is a check that could not run, never a pass
        print(f"core_check: {type(e).__name__}", file=sys.stderr)
        code = 3
    sys.stdout.flush()
    sys.exit(code)
