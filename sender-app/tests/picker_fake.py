"""The New group walk's scripted WhatsApp screens, ported from the Kestrel board (whatsapp-board
efb0885, tests/test_measure_picker.py and tests/test_create_test_group.py): Fake, a screen
machine shaped like the real outline (D-2026-10-29-08) whose presses move between scripted
screens, and CreateFake, extended past member 1 to member 2's search, the name and a Create that
adds a group to the fake DB. Every name and number here is invented or a test number."""
import helpers  # noqa: F401  sets the fake HOME before anything else runs

from sender import group_walk as tool

SECRET = "Zurabsecret Kvaratsecret"
NUMBER = "+999555711122"
S = [0, 9]  # the sheet's path in the main window, as in the real outline



def el(role, path, frame, **kw):
    return {"role": role, "path": path, "pos": frame[:2], "size": frame[2:], **kw}


def rows(n, readable=True, state="Not selected", top=270):
    """Contact rows as the real picker has them: AXGroup + AXStaticText, 448 x 44, each with
    the selection state as its value and the select hint as its help (D-2026-10-29-10)."""
    out = [el("AXHeading", S + [0, 1, 0, 0, 0], [532, top, 448, 32], desc="Frequently contacted")]
    for i in range(n):
        y = top + 32 + 44 * i
        out += [el("AXGroup", S + [0, 1, 0, 0, 1 + i], [532, y, 448, 44], desc=SECRET,
                   value=state, help="Double tap to select"),
                el("AXStaticText", S + [0, 1, 0, 0, 1 + i, 0], [532, y, 448, 44],
                   value=state, desc=SECRET, help="Double tap to select")] if readable else []
    return out


ROW = tuple(S + [0, 1, 0, 0, 1])  # the one result row's AXGroup


def chip(name, top=274):
    """Live run 5: after the tick the ticked contact shows as one chip (AXButton 58 x 77) in a
    strip between the search field and the list, which moves down under it."""
    return el("AXButton", S + [0, 1, 0, 9, 0], [543, top, 58, 77], value=name, desc="Abcdefgh")
FIELD = tuple(S + [0, 0, 3])


# WhatsApp 27.1.19 (the Air, live run 4 of make-groups and a read-only look, 2026-12-22): the
# picker's header has Cancel at the left where 26.x had a back button described New chat, the
# heading reads "Add members, 0 selected out of maximum of 1,499", the search field is described
# "Name, number, @username or group", and each row's value is "Checkbox, Unchecked".
V27_STATE = ("\u200eCheckbox, Unchecked", "\u200eCheckbox, Checked")


def more(top):
    """27.1.19 run 6: under the result rows a "More" section holding WhatsApp's own New contact
    button (identifier GroupParticipantPickerViewNewContactCell), 448 x 40."""
    return [el("AXHeading", S + [0, 1, 0, 0, 20], [532, top, 448, 32], desc="\u200eMore"),
            el("AXButton", S + [0, 1, 0, 0, 21], [532, top + 32, 448, 40],
               desc="\u200eNew contact", identifier="GroupParticipantPickerViewNewContactCell")]


def screens(v27=False):
    w = el("AXWindow", [0], [0, 33, 1512, 949], title="WhatsApp")
    close_win = el("AXButton", [0, 4], [18, 51, 16, 16], subrole="AXCloseButton")
    sheet = el("AXSheet", S, [516, 164, 480, 686])
    field = el("AXTextField", S + [0, 0, 3], [528, 220, 456, 36], desc="Name, number, @username")
    newchat = [sheet, el("AXHeading", S + [0, 0, 0], [726, 184, 60, 16], desc="New chat"),
               el("AXButton", S + [0, 0, 1], [954, 178, 28, 28], desc="close"), field,
               el("AXButton", S + [0, 1, 0], [532, 269, 448, 43], desc="‎New group"),
               el("AXButton", S + [0, 1, 1], [532, 312, 448, 43], desc=SECRET)]
    def picker(count):
        if v27:
            return [sheet, el("AXButton", S + [0, 0, 0], [528, 174, 53, 38], desc="\u200eCancel"),
                    el("AXHeading", S + [0, 0, 1], [707, 178, 90, 29],
                       desc=f"\u200eAdd members, \u200e{count} selected out of maximum of 1,499"),
                    el("AXButton", S + [0, 0, 2], [947, 174, 38, 38], desc="\u200eNext"),
                    dict(field, desc="\u200eName, number, @username or group")]
        return [sheet, el("AXButton", S + [0, 0, 0], [526, 174, 38, 36], desc="‎New chat"),
                el("AXHeading", S + [0, 0, 1], [707, 178, 90, 29],
                   desc=f"Add members {count}/1024"),
                el("AXButton", S + [0, 0, 2], [936, 178, 46, 28], desc="‎Next"), field]
    name = [sheet, el("AXButton", S + [0, 0, 0], [526, 174, 38, 36], desc="‎Back"),
            el("AXHeading", S + [0, 0, 1], [707, 178, 90, 29], desc="New group"),
            el("AXButton", S + [0, 0, 2], [920, 178, 60, 28], desc="Create"),
            el("AXTextField", S + [0, 1, 0], [528, 300, 456, 36], desc="Group subject (optional)")]
    main = [el("AXButton", [0, 1], [500, 40, 28, 28], desc="‎New Chat"),
            el("AXGroup", [0, 2], [0, 85, 605, 900])]
    off, on = V27_STATE if v27 else ("Not selected", "Selected")
    return w, close_win, {"main": main, "newchat": newchat, "picker": picker(0) + rows(0),
                          "found": picker(0) + rows(1, state=off) + (more(346) if v27 else []),
                          "selected": picker(1) + [chip(SECRET)] + rows(1, state=on, top=365),
                          "name": name}


class Fake:
    """Records every native call; presses move between scripted screens."""
    GO = {("main", (0, 1)): "newchat", ("newchat", tuple(S + [0, 1, 0])): "picker",
          ("newchat", tuple(S + [0, 0, 1])): "main", ("picker", tuple(S + [0, 0, 0])): "newchat",
          ("found", tuple(S + [0, 0, 0])): "newchat", ("found", ROW + (0,)): "selected",
          ("selected", tuple(S + [0, 0, 2])): "name", ("name", tuple(S + [0, 0, 0])): "selected",
          ("selected", tuple(S + [0, 0, 0])): "newchat"}
    PICKERS = ("picker", "found", "selected")

    def __init__(self, focused=True, search_works=True, pid=4242, v27=False, cancel_to="main"):
        self.win, self.close_win, self.screens = screens(v27)
        if v27:
            # 27.1.19's picker Cancel: where it leads is not measured yet (main or New chat)
            self.GO = {**self.GO, **{(k, tuple(S + [0, 0, 0])): cancel_to
                                     for k in ("picker", "found", "selected")}}
        self.screen, self.calls, self.focused, self.works, self._pid = \
            "main", [], focused, search_works, pid
        self.field_value, self.pressed_on = None, []

    def pid(self):
        self.calls.append(("pid",))
        return self._pid

    def make_frontmost(self):
        self.calls.append(("make_frontmost",))
        return "ok", "frontmost", True

    def snapshot(self):
        self.calls.append(("snapshot",))
        els = [self.win, self.close_win] + self.screens[self.screen]
        if self.field_value is not None and self.screen in self.PICKERS:
            # The AX write lands in the field whether or not WhatsApp filters (review I-1).
            els = [dict(x, value=self.field_value) if tuple(x["path"]) == FIELD else x
                   for x in els]
        return {"ok": True, "frontmost": True, "windows": 1, "elements": els}

    def press(self, path, role, rule, expect=None, row=None):
        self.calls.append(("press", tuple(path), rule))
        self.rows_given = getattr(self, "rows_given", []) + [row]
        acts = next((x.get("actions") for x in self.snapshot()["elements"]
                     if tuple(x["path"]) == tuple(path)), None)
        if acts is not None and "AXPress" not in acts:
            return "no_action"
        self.pressed_on.append((self.screen, tuple(path), rule))
        self.screen = self.GO.get((self.screen, tuple(path)), self.screen)
        return "ok"

    def set_value(self, path, text):
        self.calls.append(("set_value", tuple(path)))
        self.field_value = text
        if self.works and self.screen == "picker":
            self.screen = "found"
        return "ok"

    def sleep(self, s):
        self.calls.append(("sleep", s))

    def deep_snapshot(self, path):
        self.calls.append(("deep_snapshot", tuple(path)))
        return [x for x in self.snapshot()["elements"] if x["path"][:len(path)] == path]

    def attr_lists(self, paths, names):
        self.calls.append(("attr_lists", len(paths)))
        els = self.snapshot()["elements"]
        kids = lambda p: [x for x in els if len(x["path"]) == len(p) + 1 and x["path"][:-1] == p]
        return [{n: {"err": 0, "items": kids(p)} for n in names} for p in paths]

    def hit_test(self, points):
        self.calls.append(("hit_test", len(points)))
        els = [x for x in self.snapshot()["elements"] if x["role"] == "AXGroup"
               and x["path"][:2] == S]
        return [next(({"role": x["role"], "frame": tool.frame(x)} for x in els
                      if x["pos"][1] <= y < x["pos"][1] + x["size"][1]), None)
                for _x, y in points]

    def focused_is(self, path):
        self.calls.append(("focused_is", tuple(path)))
        return self.focused

    def wake_search(self, path, text):
        self.calls.append(("wake_search", tuple(path)))
        if self.screen == "picker":
            self.screen = "found"
        return "ok"


def run(n, ids=({1, 2}, {1, 2})):
    seq = [frozenset(x) for x in ids]
    return tool.walk(NUMBER, n, group_ids=lambda: seq.pop(0), is_saved=lambda d: "no")


def presses(n):
    return [c for c in n.calls if c[0] == "press"]


OTHER = "Secondo Inventedperson"
SUBJECT = tuple(S + [0, 1, 0])


def rows_named(name, n=1, state="Not selected", top=270):
    return [dict(x, desc=name) if x.get("desc") != "Frequently contacted" else x
            for x in rows(n, state=state, top=top)]


def chip2(name):
    c = chip(name)
    return dict(c, path=S + [0, 1, 0, 9, 1], pos=[610, 274])


ALERT = [el("AXSheet", [0, 20], [600, 300, 300, 200]),
         el("AXButton", [0, 20, 0], [610, 450, 80, 30], desc="Cancel"),
         el("AXButton", [0, 20, 1], [700, 450, 80, 30], desc="Invite to group")]


# 27.1.19 run 8: Cancel on the picker with two members ticked opens this alert sheet inside the
# picker sheet (Cancel back to the picker, Discard leaves it). While it is up the picker's own
# contents are hidden: the screen is the picker sheet, two empty groups and the alert.
DISCARD = [el("AXSheet", S + [5], [590, 353, 260, 218], desc="Alert"),
           el("AXImage", S + [5, 0], [688, 373, 64, 64], desc="WhatsApp image"),
           el("AXStaticText", S + [5, 1], [608, 457, 224, 16], value="Discard group?"),
           el("AXStaticText", S + [5, 2], [608, 483, 224, 28], value="Invented body text"),
           el("AXButton", S + [5, 3], [600, 521, 122, 40], title="\u200eCancel",
              identifier="action-button--999"),
           el("AXButton", S + [5, 4], [718, 521, 122, 40], title="\u200eDiscard",
              identifier="action-button--998")]
DISCARD_BTN = tuple(S + [5, 4])


class CreateFake(Fake):
    """Fake extended past run 10: member 2's search, a two-chip strip, the name value and a
    Create that adds a group to the fake DB. Lessons additions: found2_rows (how many rows
    member 2's search finds), same_row (member 2's search finds member 1's row, already
    ticked: a contact with two numbers), after_create (the screen Create leaves: main, name
    for the name sheet still up, or alert for an alert sheet over the main window)."""
    PICKERS = ("picker", "found", "selected", "found2", "selected2")

    def __init__(self, chip2_value=OTHER, extra_chip=False, stuck2=False, readback=None,
                 creates_group=True, stale_chip1=False, found2_rows=1, same_row=False,
                 after_create="main", **kw):
        super().__init__(**kw)
        v27 = kw.get("v27", False)
        _, _, sc = screens(v27)
        p1 = [x for x in sc["selected"] if x.get("role") != "AXGroup" and
              x.get("role") != "AXStaticText" and x.get("desc") != "Frequently contacted"]
        two = ("\u200eAdd members, \u200e2 selected out of maximum of 1,499" if v27
               else "Add members 2/1024")
        head2 = [dict(x, desc=two) if x.get("role") == "AXHeading" and
                 "Add members" in str(x.get("desc")) else x for x in p1]
        chips2 = [chip2(chip2_value)] + ([dict(chip2("Zz"), path=S + [0, 1, 0, 9, 2])]
                                         if extra_chip else [])
        if stale_chip1:
            # member 1's chip replaced by a stranger as member 2's lands: still 2 chips, count
            # 2, but two chips the walk has not seen, member 2's own chip first
            c1 = [x for x in head2 if tuple(x["path"]) == tuple(S + [0, 1, 0, 9, 0])]
            assert len(c1) == 1
            head2 = [x for x in head2 if x is not c1[0]]
            chips2 = chips2 + [dict(c1[0], value="Stale Replaced", desc="Zyxwvuts")]
        self.screens["found2"] = p1 + (rows(1, state="Selected", top=365) if same_row
                                       else rows_named(OTHER, n=found2_rows, top=365)) + \
            (more(397 + 44 * (1 if same_row else found2_rows)) if v27 else [])
        self.screens["alert"] = self.screens["main"] + ALERT
        self.screens["selected2"] = (p1 if stuck2 else head2) + chips2 + \
            rows_named(OTHER, state="Selected", top=365)
        back = "discard" if v27 else "newchat"
        self.screens["discard"] = [self.screens["selected2"][0],
                                   el("AXGroup", S + [0], [516, 164, 480, 686]),
                                   el("AXGroup", S + [0, 0], [516, 164, 480, 686])] + DISCARD
        self.GO = {**self.GO, **{("found2", ROW + (0,)): "selected2",
                                 ("selected2", tuple(S + [0, 0, 2])): "name",
                                 ("name", tuple(S + [0, 0, 0])): "selected2",
                                 ("selected2", tuple(S + [0, 0, 0])): back,
                                 ("found2", tuple(S + [0, 0, 0])):
                                     kw.get("cancel_to", "main") if v27 else back,
                                 ("discard", tuple(S + [5, 3])): "selected2",
                                 ("discard", DISCARD_BTN): kw.get("cancel_to", "main")}}
        self.after_create = after_create
        self.readback, self.creates_group = readback, creates_group
        self.subject, self.create_calls, self.group_made = None, 0, False

    def snapshot(self):
        s = super().snapshot()
        if self.screen == "name" and self.subject is not None:
            v = self.readback if self.readback is not None else self.subject
            s["elements"] = [dict(x, value=v) if tuple(x["path"]) == SUBJECT else x
                             for x in s["elements"]]
        return s

    def set_value(self, path, text):
        if self.screen == "name":
            self.calls.append(("set_value", tuple(path)))
            self.subject = text
            return "ok"
        code = super().set_value(path, text)
        if self.screen == "selected":
            self.screen = "found2"
        return code

    def press_create(self, path, expect=None):
        self.calls.append(("press_create", tuple(path)))
        self.create_calls += 1
        self.screen = self.after_create
        self.group_made = self.creates_group
        return "ok"
