"""How long the Mac has had no keyboard or mouse input, for the idle wait before a send.

`read()` gives seconds since the last hardware input, three readings of
CGEventSourceSecondsSinceLastEventType on the HID system state: any input, a key down, a left
click. These are the three readings the idle bench measured (tools/smoke/idle_smoke.py:
hid_any, hid_key, hid_click). The constants are copied from that file, never imported from
tools/ (the installer does not ship tools/). A reading that cannot be had, or that is not a
finite number of 0 or more, is None: the caller treats None as "cannot tell", never as idle.
The module never raises.
"""
from __future__ import annotations

import ctypes
import ctypes.util
import math

# SDK header constants (MacOSX26.5.sdk, System/Library/Frameworks/CoreGraphics.framework/
# Versions/A/Headers/; the 15.4 SDK has the same lines).
STATE_HID = 1             # kCGEventSourceStateHIDSystemState, CGEventTypes.h:483
EVT_ANY = 0xFFFFFFFF      # kCGAnyInputEventType ((CGEventType)(~0)), CGEventTypes.h:491;
#                           CGEventType is uint32_t, CGEventTypes.h:102
EVT_KEY_DOWN = 10         # kCGEventKeyDown = NX_KEYDOWN, CGEventTypes.h:116; IOKit
#                           hidsystem/IOLLEvent.h:106 defines NX_KEYDOWN 10
EVT_LEFT_DOWN = 1         # kCGEventLeftMouseDown = NX_LMOUSEDOWN, CGEventTypes.h:107;
#                           IOLLEvent.h:85 defines NX_LMOUSEDOWN 1
# The call: CGEventSourceSecondsSinceLastEventType(CGEventSourceStateID, CGEventType) returns
# CFTimeInterval (double), CGEventSource.h:141.
READINGS = (("any", EVT_ANY), ("key", EVT_KEY_DOWN), ("click", EVT_LEFT_DOWN))
# What only a person makes, each on its own clock (touched). Keys and clicks the sender posts
# to WhatsApp's pid reset `any` and none of these (measured 2026-12-30, macOS 26). CGEventTypes.h
# has them all but the gesture (a trackpad swipe): NSEventTypeGesture, 29, NSEvent.h.
EVT_RIGHT_DOWN, EVT_MOVED, EVT_DRAGGED, EVT_SCROLL, EVT_GESTURE = 3, 5, 6, 22, 29
PERSON = (EVT_KEY_DOWN, EVT_LEFT_DOWN, EVT_RIGHT_DOWN, EVT_MOVED, EVT_DRAGGED, EVT_SCROLL,
          EVT_GESTURE)


def _cg_function():
    lib = ctypes.CDLL(ctypes.util.find_library("CoreGraphics"))
    fn = lib.CGEventSourceSecondsSinceLastEventType
    fn.restype = ctypes.c_double
    fn.argtypes = [ctypes.c_int32, ctypes.c_uint32]
    return fn


def read(cg=None):
    """{"any": s, "key": s, "click": s} in seconds, or None when any of them cannot be read.
    `cg` is the CG function (tests pass a fake); by default the real one is loaded."""
    try:
        fn = _cg_function() if cg is None else cg
        out = {}
        for name, evt in READINGS:
            v = float(fn(STATE_HID, evt))
            if not math.isfinite(v) or v < 0:
                return None
            out[name] = v
        return out
    except Exception:  # noqa: BLE001  any failure is "cannot tell"
        return None


def touched(cg=None):
    """Seconds since a person last did anything at this Mac (the youngest of PERSON), or None
    when any of them cannot be read. `cg` as in read()."""
    try:
        fn = _cg_function() if cg is None else cg
        ages = [float(fn(STATE_HID, evt)) for evt in PERSON]
        return min(ages) if all(math.isfinite(v) and v >= 0 for v in ages) else None
    except Exception:  # noqa: BLE001  any failure is "cannot tell"
        return None
