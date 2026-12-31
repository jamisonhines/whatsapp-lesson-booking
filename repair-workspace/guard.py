"""The repair thread's lock-down. Runs before every tool call the repair thread makes.

The Lessons plugin renders this file for one repair (src/repair-folder.ts), with ROOT
(the repair's copy of the plugin, resolved) and KIND filled in, and writes it into the
plugin's own data folder, outside the copy, so nothing the thread does can change it.

Allows only:
  - Read, Glob, Grep inside the copy.
  - Edit, Write, MultiEdit of a file the gate would let the branch change
    (src/repair-gate.ts pathProblem; the lists below equal the gate's, a test keeps them so).
  - Bash: one plain command, no shell symbols outside single quotes:
    git status|diff|log|show with in-copy arguments, git add <paths>, git commit -m '<message>',
    and for the plugin kind the repair's own bb lessons commands.
    No test command: the gate's sandboxed run is the only test run (bb lessons repair test).
Everything else is refused. Refusals never wait for a person.
"""
import json
import os
import re
import shlex
import sys

ROOT = "{{ROOT}}"
KIND = "{{KIND}}"

# The same values as src/repair-gate.ts (a test keeps every list equal).
PROTECTED = (
    "sender-app/sender/job.py",
    "sender-app/sender/agent.py",
    "sender-app/sender/vguard.py",
    "sender-app/sender/fence.py",
    "sender-app/sender/idle.py",
    "sender-app/sender/contents.py",
    "sender-app/sender/create_job.py",
    "sender-app/sender/group_create.py",
    "sender-app/sender/group_walk.py",
    "sender-app/sender/common.py",
    "sender-app/sender/__init__.py",
    "sender-app/sender/__main__.py",
    "sender-app/install.py",
    "sender-app/launcher/",
    "src/repair",
    "repair-workspace/",
    "host.ts",
    "src/sends.ts",
    "src/send-contract.ts",
    "src/job-files.ts",
    "src/health.ts",
    "src/draft.ts",
    "src/threads.ts",
)
REFUSED = (".claude/", "repair-workspace/", "dispatch-workspace/", "node_modules/", ".git/", "package.json", "package-lock.json", "tsconfig.json", "vitest.config.ts", ".gitignore", "REPAIR_READY.md", "REPAIR_GIVE_UP.md", "CLAUDE.local.md")
INSTRUCTION_FILES = ("CLAUDE.md", "AGENTS.md", ".gitattributes", ".gitmodules")
ALLOWED = {
    "plugin": ("sender-app/sender/", "sender-app/board/", "sender-app/tests/", "sender-app/README.md", "src/", "ui/", "components/", "lib/", "hooks/", "app.tsx", "server.ts", "test/", "README.md", "PLUGIN_OVERVIEW.md"),
    "watchdog": ("src/", "ui/", "components/", "lib/", "hooks/", "app.tsx", "server.ts", "test/"),
}
CORE_FILE = "sender-app/sender/sender.py"
SENDER_DIR = "sender-app/sender/"
MODULE_EXTENSIONS = (".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".json")
VITEST_SETUP_FILES = ("test/helpers/clear-storage.ts",)
TEST_SETUP_NAMES = ("package.json", "package-lock.json", ".npmrc", ".nvmrc", "conftest.py")
TEST_SETUP_FILES = ("sender-app/setup.cfg", "sender-app/pyproject.toml")
TEST_SETUP_PATTERNS = (r"^(vitest|vite)\.config\.[^/]+$", r"^vitest\.workspace\.[^/]+$", r"^tsconfig[^/]*\.json$")
# The disk folds more than letter case (U+017F is s, U+FB01 is fi), so a changed file's name is plain ASCII.
PLAIN_PATH = r"^[A-Za-z0-9._/-]+$"

# The watchdog's repair finishes with a file at the top of its copy (the plugin is down, so no bb command).
FINISH_FILES = ("REPAIR_READY.md", "REPAIR_GIVE_UP.md")

REAL_ROOT = os.path.realpath(ROOT)

PROTECTED_STEMS = tuple(re.sub(r"\.(ts|py)\Z", "", e.lower()) for e in PROTECTED if not e.endswith("/") and e != "src/repair")
SENDER_STEMS = tuple(s[len(SENDER_DIR):] for s in PROTECTED_STEMS if s.startswith(SENDER_DIR)) + ("sender",)

NO_COMMAND = "no such command for the repair."


def decide(decision, reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": decision,
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def deny(why):
    decide("deny", "The repair cannot do that: " + why + " See the commands in your brief.")


# The gate's path rules (src/repair-gate.ts), on a path relative to the copy.

def matches(path, entry):
    return path.startswith(entry) if entry.endswith("/") or entry == "src/repair" else path == entry


def is_protected(path):
    p = path.lower()
    if any(matches(p, e.lower()) for e in PROTECTED):
        return True
    return p == CORE_FILE.lower() and path != CORE_FILE


def is_refused(path):
    parts = path.lower().split("/")
    last = parts[-1]
    for e in REFUSED:
        entry = e.lower()
        if (entry[:-1] in parts) if entry.endswith("/") else last == entry:
            return True
    return any(last == f.lower() for f in INSTRUCTION_FILES)


def shadows(path, added):
    p = path.lower()
    if p.startswith(SENDER_DIR):
        rest = path[len(SENDER_DIR):]
        if "/" in rest or not rest.endswith(".py"):
            return True
        stem = rest.lower().split(".")[0]
        if added and (stem == "" or stem in SENDER_STEMS):
            return True
    index = re.fullmatch(r"(.*)/index\.[^/]+", p)
    ext = next((e for e in MODULE_EXTENSIONS if p.endswith(e)), None)
    base = index.group(1) if index else (p[:-len(ext)] if ext else p)
    return base in PROTECTED_STEMS


def is_test_setup(path):
    p = path.lower()
    if any(f.lower() == p for f in VITEST_SETUP_FILES):
        return True
    last = p.split("/")[-1]
    if any(re.search(r, last) for r in TEST_SETUP_PATTERNS):
        return True
    if last in TEST_SETUP_NAMES:
        return True
    if p in TEST_SETUP_FILES:
        return True
    return p.startswith("sender-app/tests/") and last == "__init__.py"


def is_allowed(path):
    return any(matches(path, e) for e in ALLOWED.get(KIND, ()))


def change_ok(rel, added, finish):
    """True when the gate would let the branch add (added) or change this path; finish: the watchdog may
    also write its finish files (never staged: the gate refuses them in the branch)."""
    if not re.fullmatch(PLAIN_PATH, rel):
        return False
    if finish and KIND == "watchdog" and rel in FINISH_FILES:
        return True
    if KIND == "watchdog" and rel.lower().startswith("sender-app/"):
        return False
    return not (is_refused(rel) or is_protected(rel) or is_test_setup(rel) or not is_allowed(rel) or shadows(rel, added))


# Paths.

def bad_text(s):
    return not isinstance(s, str) or s == "" or any(ord(ch) < 32 or ord(ch) == 127 for ch in s)


def inside(real):
    return real == REAL_ROOT or real.startswith(REAL_ROOT + os.sep)


def rel_of(real):
    return "." if real == REAL_ROOT else real[len(REAL_ROOT) + 1:]


def absolute(path):
    return path if os.path.isabs(path) else os.path.join(REAL_ROOT, path)


def real_inside(path):
    """The path resolved (symlinks too), or None when it is outside the copy."""
    if bad_text(path) or path.startswith("~"):
        return None
    real = os.path.realpath(absolute(path))
    return real if inside(real) else None


def file_rels(path):
    """The file as named (its folder resolved) and as resolved (a symlink followed), each relative to the copy
    with whether it is new; None when either is outside the copy or the name is not a file name."""
    if bad_text(path) or path.startswith("~"):
        return None
    full = absolute(path)
    name = os.path.basename(full)
    if name in ("", ".", ".."):
        return None
    named = os.path.join(os.path.realpath(os.path.dirname(full)), name)
    real = os.path.realpath(full)
    if not inside(named) or not inside(real) or named == REAL_ROOT or real == REAL_ROOT:
        return None
    return [(rel_of(named), not os.path.lexists(named)), (rel_of(real), not os.path.exists(real))]


def edit_ok(path, finish):
    got = file_rels(path)
    if got is None:
        return None
    for rel, added in got:
        if not change_ok(rel, added, finish):
            return rel
    return ""


# Bash.

def plain(cmd):
    """None if the command is one plain command (anything goes inside single quotes), else why not."""
    quote = None
    prev = ""
    for ch in cmd:
        if quote == "'":
            if ch == "'":
                quote = None
            prev = ch
            continue
        if quote == '"':
            if ch in "$`\\!":
                return "no $, backtick, backslash or ! inside double quotes; use single quotes."
            if ch == '"':
                quote = None
            prev = ch
            continue
        if ch in "'\"":
            quote = ch
        elif ch == "~":
            # HEAD~1 is plain; a ~ that starts a word (or follows : or =) is the home folder.
            if not (prev.isalnum() or prev == "_"):
                return "one plain command only, no shell symbols outside single quotes."
        elif ch in ";&|<>()`$\\\n\r{}*?[]#!":
            return "one plain command only, no shell symbols outside single quotes."
        prev = ch
    if quote is not None:
        return "a quote is not closed."
    return None


BASE_REV = r"(main|HEAD|HEAD~[0-9]{1,4}|[0-9a-f]{7,40})"
GIT_FLAGS = ("--stat", "--name-only", "--name-status", "--oneline", "-p", "--cached")


def in_root_rel(arg):
    """A relative path inside the copy: no / at the start, no .., nothing outside when resolved."""
    if bad_text(arg) or arg.startswith(("/", "-", ":", "~")):
        return False
    if ".." in arg.split("/") or ".." in arg:
        return False
    return real_inside(arg) is not None


def git_read_args(args):
    """None when every argument of git status|diff|log|show is a known flag, a revision or a path in the copy."""
    i = 0
    paths_only = False
    while i < len(args):
        a = args[i]
        if paths_only:
            if not in_root_rel(a):
                return "git may only read paths inside the copy."
            i += 1
            continue
        if a == "--":
            paths_only = True
        elif a in GIT_FLAGS or re.fullmatch(r"-U[0-9]{1,4}", a) or re.fullmatch(r"-[0-9]{1,4}", a):
            pass
        elif a == "-n":
            if i + 1 >= len(args) or not re.fullmatch(r"[0-9]{1,4}", args[i + 1]):
                return NO_COMMAND
            i += 1
        elif a.startswith("--format="):
            pass
        elif a.startswith("-"):
            return NO_COMMAND
        elif re.fullmatch(BASE_REV, a) or re.fullmatch(BASE_REV + r"\.\." + BASE_REV, a):
            pass
        elif re.fullmatch(BASE_REV + r":.+", a, re.S):
            if not in_root_rel(a.split(":", 1)[1]):
                return "git may only read paths inside the copy."
        elif not in_root_rel(a):
            return "git may only read paths inside the copy."
        i += 1
    return None


def git_ok(words):
    if len(words) < 2:
        return NO_COMMAND
    sub, args = words[1], words[2:]
    if sub in ("status", "diff", "log", "show"):
        return git_read_args(args)
    if sub == "add":
        if not args:
            return NO_COMMAND
        for a in args:
            if a.startswith("-") or a.startswith(":") or any(ch in a for ch in "*?[") or not in_root_rel(a):
                return NO_COMMAND
            if os.path.isdir(os.path.realpath(absolute(a))):
                return NO_COMMAND
            bad = edit_ok(a, False)
            if bad is None:
                return NO_COMMAND
            if bad:
                return bad + " is not a file the repair may change."
        return None
    if sub == "commit":
        if len(args) == 2 and args[0] == "-m" and args[1].strip() != "":
            return None
        return NO_COMMAND
    return NO_COMMAND


MAC = r"[a-z][a-z0-9-]{0,31}"
RUN_ID = r"[tx][a-z2-7]{12}"
TRY_FLAGS = ("--no-search", "--no-scroll", "--close-window", "--hard-recovery")


def bb_ok(words):
    if KIND != "plugin":
        return NO_COMMAND
    if words in (["bb", "lessons", "health"], ["bb", "lessons", "health", "--json"], ["bb", "lessons", "--json", "health"], ["bb", "lessons", "repair"]):
        return None
    if words[:3] != ["bb", "lessons", "repair"] or len(words) < 4:
        return NO_COMMAND
    word, rest = words[3], words[4:]
    if word == "look" and len(rest) == 1 and re.fullmatch(MAC, rest[0]):
        return None
    if word == "try" and len(rest) >= 1 and re.fullmatch(MAC, rest[0]):
        flags = rest[1:]
        if all(f in TRY_FLAGS for f in flags) and len(set(flags)) == len(flags):
            return None
        return NO_COMMAND
    if word == "result" and len(rest) == 1 and re.fullmatch(RUN_ID, rest[0]):
        return None
    if word == "test" and all(re.fullmatch(r"(test|src)/[A-Za-z0-9_./-]+", p) and ".." not in p for p in rest):
        return None
    if word in ("ready", "give-up") and len(rest) == 1 and rest[0].strip() != "":
        return None
    return NO_COMMAND


def bash_ok(args):
    unsandboxed = args.get("dangerouslyDisableSandbox")
    # By identity: 0 == False in Python.
    if not (unsandboxed is None or unsandboxed is False):
        return "no running outside the sandbox."
    cmd = args.get("command")
    if not isinstance(cmd, str) or cmd.strip() == "":
        return NO_COMMAND
    s = cmd.strip()
    why = plain(s)
    if why:
        return why
    try:
        words = shlex.split(s)
    except ValueError:
        return NO_COMMAND
    if not words:
        return NO_COMMAND
    if words[0] == "git":
        return git_ok(words)
    if words[0] == "bb":
        return bb_ok(words)
    return NO_COMMAND


# Reading.

def pattern_ok(p):
    return p is None or (isinstance(p, str) and not bad_text(p) and not p.startswith(("/", "~")) and ".." not in p)


def read_ok(tool, args):
    if tool == "Read":
        return real_inside(args.get("file_path")) is not None
    path = args.get("path")
    if path is not None and real_inside(path) is None:
        return False
    if tool == "Glob":
        return pattern_ok(args.get("pattern"))
    return pattern_ok(args.get("glob"))


def main():
    try:
        data = json.load(sys.stdin)
        tool = data.get("tool_name", "")
        args = data.get("tool_input") or {}
        if not isinstance(args, dict):
            raise ValueError("tool_input")
    except Exception:
        deny("the request could not be read.")
    if tool in ("Read", "Glob", "Grep"):
        if read_ok(tool, args):
            decide("allow", "The repair: reading its copy.")
        deny("that path is outside the copy.")
    if tool in ("Edit", "Write", "MultiEdit"):
        bad = edit_ok(args.get("file_path"), True)
        if bad is None:
            deny("that path is outside the copy.")
        if bad:
            deny(bad + " is not a file the repair may change.")
        decide("allow", "The repair: a file it may change.")
    if tool == "Bash":
        why = bash_ok(args)
        if why:
            deny(why)
        decide("allow", "The repair: one of its commands.")
    deny("the " + str(tool) + " tool is not one of the repair's tools.")


if __name__ == "__main__":
    main()
