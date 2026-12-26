"""Entry script of Lessons Sender.app (the launcher runs it with -I -B and ignores its own arguments).

-I leaves this folder off sys.path, so it is put there by hand. The sender reads its config and
job folders from ~/Library/Application Support/lessons-sender (sender/common.py)."""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from sender.agent import main  # noqa: E402

sys.exit(main())
