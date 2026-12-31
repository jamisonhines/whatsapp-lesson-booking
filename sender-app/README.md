# Lessons Sender

The part of the Lessons plugin that presses Send in WhatsApp on a Mac. It runs as its own small app, "Lessons Sender", with its own macOS grants (Accessibility and Full Disk Access), so nothing else on the Mac gets them.

It runs as the app "Lessons Sender", with the launchd label `ge.jamisonhines.lessons-sender`, and keeps its jobs, results and settings in `~/Library/Application Support/lessons-sender`.

## How it works

The plugin's host entry (`host.ts`, in bb's daemon on each Mac) writes one job file, `jobs/job-<send_id>.json`, exactly `{send_id, chat_jid, text, created_at}` plus optional `dry`, `reply` (`{from_me, at, text}`), `new_chat` (`true`), `probe` (`"reply"`, dry runs only) and `trial` (`true`, dry runs only: a repair's test run, which never proves a WhatsApp version). The sender (a launchd loop) takes it, proves the chat on screen is the job's chat, checks the chat's last messages against WhatsApp's database, waits for 3 s with no keyboard or mouse input, presses Send once, and writes `results/<send_id>.json` (`sent`, `failed`, `unknown` or `dry`). It never sends a job twice and refuses jobs older than 300 s. `status.json` is its health, refreshed every 30 s.

`config.json` `allow_jids` lists the only chats it may send to (`null`: any chat). It starts as the test chat only.

## Making a WhatsApp group (create jobs)

The host entry can also write `jobs/create-<create_id>.json`, exactly `{create_id, name, members, created_at}` plus optional `dry` (`true`). `create_id` is `g` plus up to 39 letters, digits, `_` or `-`; `members` are 1 to 9 different numbers `+<digits>`; the name is 1 to 100 characters on one line. The sender takes send and create jobs oldest first, one at a time.

A Mac makes groups only after `install.py allow-create` (sets `create: true`); `install.py no-create` turns it off. It is off by default and separate from `allow-groups`. Without it every create job is `failed` `create_off`, nothing touched.

In order: a job older than 300 s is `failed` `stale`; the switch; the same send limits as a send (a create takes one slot, counted at the Create press); a real job needs this WhatsApp version proven for creates (`version_unproven`; a version proven for sends does not count); 3 s with no keyboard or mouse input; WhatsApp raised; the prechecks (`db_unreadable`, `own_number_unknown`, `member_is_own_number` against config `own_jid`, or when config has none, the number WhatsApp's own settings file holds (`OwnJabberID`, read with `plutil`), `name_already_used`); then the New group walk: each number searched and ticked, Next, the name typed and read back. Right before the one Create press the job's age is checked again (a walk can be long; too old backs out as `failed` `stale`, nothing pressed), then `results/pressing-<create_id>` is written. Then WhatsApp's database must show exactly one new group with that name and exactly those members.

**Nothing is pressed after Create.** No back out, no button in any sheet or alert that appears: the result says `left_open` and you close it. Create is pressed at most once per job, never retried, and nothing is ever sent or typed into a chat.

A dry job (`dry: true`) walks to the name step, reads the name back and backs out without pressing Create. A clean dry run records the WhatsApp version as proven for creates; real jobs on that version may then run.

The result, `results/<create_id>.json`, is exactly `{create_id, state, code, pressed, group_jid, left_open, finished}`, never the name or the numbers:

- `made`: Create pressed once and the database proves the group; `group_jid` is its id, `code` null.
- `dry`: a dry job walked to the name and backed out; `code` null.
- `failed`: Create was not pressed; `code` says why (for example `create_off`, `name_already_used`, `number_not_found`, `member_is_own_number`, `stale`).
- `unknown`: Create was pressed (or may have been) but the group is not proven, or a window or alert was left open (`left_open` true), or the sender restarted after the marker was written (`restart_after_press`; never pressed again). Check WhatsApp by hand.

`status.json` `create_guard` is `{version, proven}`: WhatsApp's version now and whether it is proven for creates.

## Install (on each Mac, in your own macOS user)

    /usr/bin/python3 -I -B install.py --allow <jid> [--allow <jid>]

Then System Settings, Privacy and Security: turn on **Accessibility** and **Full Disk Access** for "Lessons Sender". A rebuild with a changed launcher drops both; the install says so.

Change who it may send to: `install.py allow <jid> ...` or `install.py allow-all`.

Groups: a Mac sends in a WhatsApp group only after `install.py allow-groups` (sets `groups: true` and `allow_groups: "all"`; needs `allow_jids` null, so `allow-all` first). `install.py no-groups` turns it off. Running `allow-all` or `allow` again drops the group keys, so groups go off. The plugin only sends to groups linked to the booking.

Replies and new chats: a job with `reply` makes a real WhatsApp reply. The newest message from the client uses WhatsApp's Chat menu item "Reply to Last Message"; an older message, or one from you, is replied to from that message's menu on screen (on some WhatsApp versions an older message's menu does not open; then the sender refuses an older message). If the reply can't be made, nothing is typed or sent. A job with `new_chat` proves on screen and in WhatsApp's database that the chat is empty before pressing Send, and sends nothing if a message appears meanwhile. A dry run with `probe: "reply"` only measures the reply menus.

## Opening the chat

Before anything is typed the sender opens the recipient's chat and proves it is the right one (the chat header, then the messages on screen against WhatsApp's database). First it fixes what is in the way: an open menu or sheet is cancelled, a search left open in the chat list is cancelled, and when the sidebar shows another tab (Updates, Calls...) the Chats tab is pressed. Then it tries, in order, until a fresh look shows the chat open: the chat already open; the chat link (phone chats); WhatsApp brought to the front; the chat list's back button; the list scrolled to the top; **the search box** (pressed, the chat's name typed one key at a time into it with its focus proven before every key, the one matching row in "Search results" pressed, then the search cancelled before any check); the list scrolled down page by page. Two rows matching the name stop the send with nothing pressed (`search_ambiguous`). A chat left scrolled up is brought to its newest message with Chat > Jump to End, or by opening another chat that has no unread messages and coming back. Nothing is ever typed into a message box until the chat is proven.

Spare Mac: `install.py --spare` marks a Mac used only for sending (`spare: true` in config.json; `--no-spare` removes it; a plain reinstall keeps it). Only a spare Mac may quit and reopen WhatsApp, once per send, when its window stays unreadable or WhatsApp ignores a press, and only before anything is typed. A Mac without it (your own Mac) only gets the gentle fixes above. Going back to an older sender on a spare Mac: run `install.py --no-spare` first, because older versions refuse the `spare` key.

Dry runs for setup (`bb lessons send-test`): `--no-search` and `--no-scroll` turn rungs off, `--close-window` closes WhatsApp's window first (spare Macs only) and `--hard-recovery` turns the gentle reopens off, to prove the relaunch. `--probe search` only measures the search box.

## Tests

    /usr/bin/python3 -B -m unittest discover -s tests
