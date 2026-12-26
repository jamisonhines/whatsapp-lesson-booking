# Going back to an older version

Lessons keeps its send and create records in `~/.bb/plugins/lessons/data/` (the `sends` and `creates` folders).
Older versions (those without `src/datadir.ts`) look only in `~/.bb/`.
Without this step an older version forgets what was sent and which groups were made: a message could go twice, a group could be made twice, and a "Maybe sent" lock would be gone.

1. Disable the plugin, so nothing runs meanwhile.
2. Copy (never move) the files in `sends` and `creates`, those that exist, from `~/.bb/plugins/lessons/data/` to `~/.bb/sends/` and `~/.bb/creates/`.
3. Check out the older version, build, enable, reload.

Going forward again: disable, check out the newer version, copy the same files the other way over the ones in `~/.bb/plugins/lessons/data/`, then build, enable and reload.
The plugin copies the old folders only once, at its first start, so this step is by hand.

Older versions ignore a lesson's `price:` override (they show the list price and drop the override on the next write of that lesson) and refuse prices over 2000, so before going back, list the lessons that have `price:` set (for example `grep -l "price:" bookings/*.md`) and note their prices.
