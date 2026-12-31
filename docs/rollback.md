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

Versions without [sharing](../README.md#sharing-your-open-times-with-other-instructors) leave the `open or taken` calendar shared and stop updating it, so people would see times that are out of date. Before going back, turn every switch off and **Remove** everyone under **Also on your shared times**, or delete that calendar in Google Calendar.
They also drop the `google:` and `their_calendar:` lines from `instructors.md` the next time they save it (any instructor change), so keep a copy of the file.

Versions that know sharing but not `Open` blocks never update or remove those, so they would go on saying Open on times that are taken. Before going back to one, turn every switch off and delete the `open or taken` calendar in Google Calendar.
