# Lessons: WhatsApp lesson booking for ski and snowboard instructors

A plugin for [bb](https://getbb.app) that keeps your private lesson requests in one place. bb calls it "Lessons".

## What it is

- **One screen per lesson booking.** Each request is one plain text file in a folder you own. The Lessons page shows the list, and each booking has its lessons, people, notes and money.
- **A WhatsApp-style chat.** The page can show the client's WhatsApp chat next to the booking, with a draft reply you can edit, copy or open in WhatsApp.
- **Prices from your own table.** Your currency, lesson length, start times and prices live in your own `settings.md`. Nothing about money is built into the code.
- **Google Calendar sync.** Booked lessons can go into your Google Calendar by themselves, and your other calendars can mark the times you are busy.
- **An AI Agent per booking.** It answers your questions about the booking, looks things up and writes drafts. It never sends anything. You tap Send.
- **Other instructors and commission.** Hand a lesson to another instructor, or teach a client someone sent you, and see who owes whom.

## Requirements

- **bb** (0.50 or newer).
- **Claude Code** (the `claude` command) on the Mac the bb server runs on, for AI drafts and the Agent. Without it the rest still works.
- **Node.js with npm**, to install the plugin from its folder.
- **A Mac** for anything WhatsApp: the WhatsApp desktop app, linked to your phone. Everything else works without WhatsApp.

## Install

From the bb marketplace, once it is listed there.

Until then, from this repository:

```sh
git clone https://github.com/jamisonhines/whatsapp-lesson-booking
cd whatsapp-lesson-booking
npm ci
bb plugin install path:.
```

bb asks you to confirm before it installs. Keep the folder: bb runs the plugin from it. The plugin's id is `lessons` (`bb plugin list` shows it).

## Setup

Open [template/START-HERE.md](template/START-HERE.md) and follow its steps. In short: copy the `template/` folder to wherever you keep your files, set **Lessons folder** in bb (Plugins, Lessons, Settings) to the full path of your copy, then fill in `settings.md`.

Two things to know about the plugin settings:

- **Lessons folder** must be a full path that starts with `/`. A path with `~` does not work.
- After you change any plugin setting, run `bb plugin reload lessons`.

The folder, Mac and project settings start empty. With nothing set, the page tells you what to set and where.

## Optional parts

Each part is off until you turn it on. Skip any you don't need.

### Google Calendar

Puts booked lessons into a Google Calendar by themselves, checks your free times against your other calendars, and lets you send clients calendar invites from the page. It uses the `gws` command (Google Workspace CLI) on the Mac the bb server runs on.

1. Install the `gws` command (see its own instructions: https://github.com/googleworkspace/cli).
2. Pick a folder for the Google account the lessons use, for example `~/.config/gws-lessons`. The plugin runs gws with this folder (the `account` line below), so sign in from the same folder. Run these in one Terminal window:

   ```sh
   export GOOGLE_WORKSPACE_CLI_CONFIG_DIR="$HOME/.config/gws-lessons"
   gws auth setup                # once, if gws has no OAuth client yet (see gws's own instructions)
   gws auth login -s calendar    # opens the browser: sign in to the Google account for lessons
   gws auth status               # shows who is signed in
   ```

   Without the `export` line, gws uses its own default folder, `~/.config/gws`, which is not the one the plugin reads.
3. In Google Calendar, make a calendar called **Lessons** for the lessons to go into. If you want a calendar for days off, make one called **No lessons** too, or leave out the `days_off_calendars` line below. The plugin never makes a calendar: it finds yours by name, and a name it can't find is an error.
4. Add a `calendar:` section to your `settings.md`, inside the block between the two `---` lines:

   ```yaml
   calendar:
     connector: gws
     account: /full/path/to/.config/gws-lessons
     lessons_calendar: Lessons
     days_off_calendars: [No lessons]
     busy_calendars: [primary]
     all_day_blocks: [primary]
     color_id: 9
   ```

What each line means:

- `connector`: `gws` turns the sync on. Without a `calendar:` section, or with `connector` left out or set to `off`, the sync stays off.
- `account`: the folder gws signed in from, as a full path that starts with `/` (no `~`). Required. `echo "$HOME/.config/gws-lessons"` prints it.
- `lessons_calendar`: the calendar the lessons go into. Required. Use the calendar's name or its id.
- `days_off_calendars`: calendars where every event is a day off. Optional. While this is set and the sync is on, your days off live in that calendar, and `bb lessons off add` and `off remove` refuse.
- `busy_calendars`: calendars whose timed events block a lesson time when Google shows them as busy. Optional, `[primary]` if left out.
- `all_day_blocks`: calendars whose all-day events block the whole day. Optional, `[primary]` if left out.
- `color_id`: the Google Calendar color for lesson events, a number from 1 to 11. Optional.
- `gws_path`: the full path to `gws`, only if the plugin can't find it on its own. Optional.

Each calendar can be named by its name or its id; `primary` is your main calendar. `settings.md` also needs `time_zone` once the calendar is on. The older keys `calendar_id` and `blocked_calendars` still work.

Check it with `bb lessons calendar sync --dry-run` (lists every change it would make and makes none) and `bb lessons calendar status`. You don't need to reload the plugin after editing `settings.md`.

### WhatsApp reading

Shows each client's WhatsApp chat on the booking and lets AI drafts read it. It is off until you add a Mac. While it is off, the draft box, Copy text and Open in WhatsApp still work.

Read [WhatsApp: read this first](#whatsapp-read-this-first) before you turn it on.

1. The Mac needs the WhatsApp desktop app, linked to your phone, and bb running on it (the bb server's Mac, or another Mac added under Settings, Machines).
2. Find the Mac's host id: run `bb machine list` and copy its ID column.
3. In bb, open Plugins, Lessons, Settings, and set **Macs to read WhatsApp from** to `<host id>=<a name you choose>`, for example `<host id>=Office Mac`. For two Macs, separate them with a comma. The chat is read from each and the newest copy is shown.
4. Run `bb plugin reload lessons`.
5. On that Mac, give bb Full Disk Access (System Settings, Privacy and Security, Full Disk Access), so it can open WhatsApp's files. If the chat says WhatsApp's database can't be opened, check this first.

### Lessons Sender

A small Mac app that sends a saved draft through WhatsApp when you tap Send, and can make a WhatsApp group for a booking when you tap Make group. It needs WhatsApp reading on the same Mac first.

It needs Apple's Command Line Tools on that Mac, because the install builds a small app with `clang`: run `xcode-select --install` if you don't have them. Install it on that Mac with `install.py`, run from the `sender-app` folder of this repository. The steps, the macOS permissions it needs (Accessibility and Full Disk Access) and how it works are in [sender-app/README.md](sender-app/README.md).

It is off until you allow it. It sends only to the chats you list, and groups and group making stay off until you turn them on:

```sh
/usr/bin/python3 -I -B install.py --allow <chat id>   # install; sends only to the chats listed
/usr/bin/python3 -I -B install.py allow <chat id> ... # change the list
/usr/bin/python3 -I -B install.py allow-all           # any chat
/usr/bin/python3 -I -B install.py allow-groups        # may send in groups (needs allow-all first)
/usr/bin/python3 -I -B install.py no-groups
/usr/bin/python3 -I -B install.py allow-create        # may make groups
/usr/bin/python3 -I -B install.py no-create
```

A chat id is the phone number with its country code and no `+`, then `@s.whatsapp.net`. Running `allow` or `allow-all` again turns groups off. To have them back, run `allow-all`, then `allow-groups`.

Try it first with `bb lessons send-test <booking id> <mac>`: it does every step up to Send and never presses it. `<mac>` is the name you gave that Mac under WhatsApp reading, or one whole word of it, for example `bb lessons send-test <booking id> office`.

The plugin keeps a record of every send and every group it made in `~/.bb/plugins/lessons/data`. Going back to an older version of the plugin needs a step by hand: see [docs/rollback.md](docs/rollback.md).

### The Agent

An assistant for one client at a time: the robot button on a booking. It can look things up, change the booking and write a draft. It never sends anything to anyone.

bb does not make a project for the Agent by itself, so you make one once. On the Mac the bb server runs on:

1. Make the Agent folder and a bb project for it:

   ```sh
   mkdir -p ~/.lessons-agent
   bb project create --name "Lessons Agent" --root ~/.lessons-agent
   ```

2. Run `bb project list` and copy the new project's id into **Agent project** in the plugin settings.
3. Run `bb machine list` and copy the host id of the Mac the bb server runs on into **Agent Mac**.
4. Run `bb plugin reload lessons`.

The Agent folder is `~/.lessons-agent` unless you set **Agent folder** to another full path (then use that path in step 1). The plugin fills it the first time you message the Agent, and never writes over a file already there. Inside it, the Agent may only run `bb lessons` commands and read four things in your lessons folder: `CONTEXT.md`, `days-off.md`, `settings.md` and the logs in `dispatch/`.

The Agent's threads are hidden from the sidebar. The project itself stays there; you can collapse it.

## WhatsApp: read this first

WhatsApp has no official way to do this for a personal account. Reading opens WhatsApp's own files on your Mac, and sending presses buttons in the WhatsApp app for you. This can break when WhatsApp updates, and it may be against WhatsApp's terms. An account could be limited or banned. Use it at your own risk.

This project is not made by, linked to, or supported by WhatsApp or Meta.

## Working on the code

```sh
npm ci
npx vitest run
npx tsc -p .
cd sender-app && /usr/bin/python3 -B -m unittest discover -s tests
```

[PLUGIN_OVERVIEW.md](PLUGIN_OVERVIEW.md) says what the plugin does and how. `skills/lessons/SKILL.md` tells agents how to use `bb lessons`.

## As is

This is shared as is, under the MIT license. No support is promised. Issues and questions are welcome on GitHub.

## License

MIT. See [LICENSE](LICENSE).
