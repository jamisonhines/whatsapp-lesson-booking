"""The Agent's lock-down. Runs before every tool call in an Agent thread.

The Lessons plugin made this file from its template, with ROOM set to your
lessons folder. Allows only:
  - Bash: one plain `bb lessons ...` command (not migrate), no shell operators,
    no expansions (anything is fine inside single quotes).
  - Read: the lessons folder's CONTEXT.md, days-off.md, settings.md and dispatch/*.md.
Everything else is refused. Refusals never wait for a person.
"""
import json
import os
import shlex
import sys

# The bb lessons subcommands the Agent may run, checked after the shell's quote
# removal. A new subcommand (a future "send") is refused until it is listed here.
SUBCOMMANDS = {"list", "show", "add", "set", "lesson", "guest", "chat", "note", "free", "off", "link", "calendar", "health", "instructor", "repair", "help"}

ROOM = "{{ROOM}}"
# Compared after symlinks are resolved, the same as the path asked for.
REAL_ROOM = os.path.realpath(ROOM)
READABLE = {os.path.join(REAL_ROOM, name) for name in ("CONTEXT.md", "days-off.md", "settings.md")}
DISPATCH_DIR = os.path.join(REAL_ROOM, "dispatch")


def decide(decision, reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": decision,
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def deny(reason):
    decide("deny", "The Agent cannot do that: " + reason
           + " The Agent may only run one bb lessons command at a time"
           + " and read CONTEXT.md, days-off.md, settings.md and dispatch/*.md.")


def bash_ok(cmd):
    """None if the command is one plain bb lessons command, else why not."""
    if not isinstance(cmd, str):
        return "no command."
    s = cmd.strip()
    if not s.startswith("bb lessons"):
        return "only bb lessons commands are allowed."
    rest = s[len("bb lessons"):]
    if rest and not rest[0].isspace():
        return "only bb lessons commands are allowed."
    quote = None
    for ch in s:
        if quote == "'":
            if ch == "'":
                quote = None
            continue
        if quote == '"':
            if ch in "$`\\":
                return "no $, backtick or backslash inside double quotes; use single quotes."
            if ch == '"':
                quote = None
            continue
        if ch in "'\"":
            quote = ch
            continue
        if ch in ";&|<>()`$\\\n\r{}*?[]~#!":
            return "one plain command only (no ; & | < > $ ` or other shell symbols outside single quotes)."
    if quote is not None:
        return "a quote is not closed."
    # The words bb will see, after quote removal; the plugin skips --json when it picks the subcommand.
    try:
        words = shlex.split(s)
    except ValueError:
        return "the command can't be read."
    if words[:2] != ["bb", "lessons"]:
        return "only bb lessons commands are allowed."
    sub = next((w for w in words[2:] if w != "--json"), None)
    if sub == "migrate":
        return "bb lessons migrate is not the Agent's job."
    if sub is not None and sub not in SUBCOMMANDS:
        return "bb lessons " + sub + " is not one of the Agent's commands."
    if sub == "calendar":
        rest = [w for w in words[2:] if w != "--json"][1:]
        if rest not in (["status"], ["sync", "--dry-run"]):
            return "bb lessons calendar may only be status or sync --dry-run for the Agent."
    if sub == "health" and [w for w in words[2:] if w != "--json"][1:]:
        return "bb lessons health run is not the Agent's job."
    if sub == "repair":
        rest = [w for w in words[2:] if w != "--json"][1:]
        if rest and not (len(rest) == 2 and rest[0] == "log"):
            return "bb lessons repair may only be read by the Agent (bb lessons repair, or bb lessons repair log <id>)."
    return None


def read_ok(path):
    if not isinstance(path, str) or not path:
        return False
    real = os.path.realpath(os.path.expanduser(path))
    if real in READABLE:
        return True
    return os.path.dirname(real) == DISPATCH_DIR and real.endswith(".md")


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        deny("the request could not be read.")
    tool = data.get("tool_name", "")
    args = data.get("tool_input") or {}
    if tool == "Bash":
        why = bash_ok(args.get("command"))
        if why:
            deny(why)
        decide("allow", "The Agent: bb lessons command.")
    if tool == "Read":
        if read_ok(args.get("file_path")):
            decide("allow", "The Agent: lessons folder file.")
        deny("that file is outside the lessons folder files the Agent may read.")
    deny("the " + str(tool) + " tool is not one of the Agent's tools.")


main()
