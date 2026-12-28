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

## Auto drafts and how they learn

With auto drafts on, a client's message on a booking gets a reply drafted for you, and the lessons it offers are added to the booking. You read it, edit it if you like, and tap Send. It never sends anything and never notifies you: no push, badge, count or sound.

It needs WhatsApp reading (above) and Claude Code on the Mac the bb server runs on.

### Turning it on

Add this to `settings.md`, inside the block between the two `---` lines (a copy of the template has it already):

```yaml
auto_drafts:
  on: true
  quiet_minutes: 2
  files:
    # voice: ../notes/voice.md
    teaching: ai/teaching.md
    learned: ai/learned.md
  study_skip: []
```

No reload is needed. The **Auto drafts** card on the Overview shows whether it is on, the files and any problem with them, the skip list, the last learning run and a **Run study** button.

The plugin then looks once a minute at the chats on your bookings (each person's private chat and linked groups). Samples, cancelled bookings and bookings paid long ago are left out, and so is a chat whose newest message is already over 48 hours old when first seen. A chat is drafted for once the client has been quiet for `quiet_minutes`, wrote last, and the booking's draft box is empty or holds an untouched auto draft. A draft you wrote or edited, or one from AI draft or the Agent, is never replaced. Typing in the reply box holds auto drafts for that booking for 3 minutes, renewed while you keep typing. At most 60 runs a day.

On the page you see a **Draft ready** tag, a line above the box saying what was added ("Auto added: ..."), and sometimes "Left for you: ...". "No reply needed" and "Auto draft skipped" lines show only while auto drafts are on.

### What the AI is fed

A script gathers everything and makes one call. The AI has no tools.

| Input | Where from | Notes |
|---|---|---|
| The booking | the booking file | people, levels, lessons, prices, notes, status |
| The chats | WhatsApp on your Mac, read-only | the newest messages (up to 40) of the chat being answered; the booking's other chats as background |
| Prices and rules | `settings.md` | the price table and your own rules |
| Free times | your bookings, days off and calendar | the next 45 days, start by start |
| Voice | `files.voice` | optional; only read |
| Teaching | `files.teaching` | how you teach and answers to common questions |
| Learned | `files.learned` | how you write; only the rules being followed |

It also gets the kind of person (new or returning client, sport, private or group) and any message you tagged to answer. Each of the three files is cut at 12,000 characters.

**What it never sees** while drafting: other clients' names, the titles of calendar events, why a day is blocked, or any chat that is not on a booking. A time is open or taken. A time only another client has asked for says "open, also asked for by someone else", with no name, and this booking's own lessons are marked as its own. What you write yourself in your notes and the three files is sent as written. The study, below, is different: it reads your wider history.

### What it may change

It may add Requested or Offered lessons, and move a lesson that is Requested or Offered (or mark a Requested one Offered).

It never can book, cancel, mark done or paid, change a price, change people or levels, remove a lesson, touch a Booked lesson, or move a lesson that has a calendar invite (Google would email the client; while the calendar sync is on but has not read the calendar yet, every dated Offered lesson counts as invited). The code enforces this, not the prompt. It can also add a dated `Auto:` line to the booking's notes, saying what it added or moved, or something it wants you to know. What it wanted to do is listed under "Left for you". If it asks for a time that is taken or not allowed, nothing at all is applied and no draft is saved.

If an auto draft is not used (you clear it, a newer one replaces it, or you answer in your own words while auto drafts are on), the lessons it added or moved are taken back, with a dated note such as "you answered in the chat". A lesson it added is kept once you have changed anything on it. A lesson it moved goes back unless you have changed its date, time or status since; your other edits stay. A lesson with a calendar invite is never taken back. An auto draft you send from WhatsApp yourself (the WhatsApp link or a paste) counts as sent: its lessons stay.

### The study

A one-time read of your WhatsApp history that fills `learned.md` and `teaching.md` to start with. It needs the `auto_drafts` block (`on` may still be `false`).

```sh
bb lessons study --dry-run   # the date range read and the chat count per kind; sends nothing to the AI
bb lessons study             # or the card's Run study button
```

It reads private chats and groups where you wrote at least 5 messages (at most 200 chats), and takes samples of your messages, each with the message before it. **The samples go to the AI through your Claude Code sign-in**, as AI draft does. Kept: short style rules for each kind of person, and from client chats, questions about lessons with your answers. The study's style rules are followed right away. An answer holding a name or number from those chats is thrown away.

To keep someone out, list names or numbers in `study_skip`, like `["Ben Jones"]`. Their private chat, and any chat named after them, is left out, and in groups you share their messages are not sent. Your own messages in those groups still are. If `study_skip` has a problem line, the study refuses to run.

Running it again replaces the style rules the earlier study wrote, and adds only new questions. It does not shorten an over-long `learned.md`; the next nightly run that changes the file does.

### Writing `teaching.md` by hand

Write anything under its eight headings, in your own words:

- What a first lesson is like
- Ski or snowboard for a beginner
- What to bring
- Weather
- Kids
- Levels
- What I teach at each level
- Other questions

Lines you write are never changed by the plugin. Only its own lines, which end in an `<!-- id: ... -->` comment, can be updated.

### How `learned.md` grows

Once a night (in the 03:00 hour of your `time_zone`, only with `on: true`), the plugin compares its drafts with what you really sent and asks the AI what to learn. It also sends the AI the last 24 hours of the chats on your bookings where you wrote something in your own words, with the client's messages too. A new style rule waits under **Seen once** until a second conversation shows it too; only then does the drafter get it. Teaching answers are added right away. Past its size limit (4,000 characters for `learned.md`, 12,000 for `teaching.md`), a file is shortened, and only if every rule survives.

The run writes only `learned.md`, `teaching.md` and `changes.md`. The method is written out in [docs/learning-loop.md](docs/learning-loop.md).

An edit holding a name from your bookings (the client and their people), a group or chat name, or a number from the chats is dropped. Other names written in a chat (a child's, a hotel's) and places are not checked, and neither does the study check them. So read `learned.md` and `teaching.md` before you share them with anyone, for example as examples for another instructor.

### Undoing a learned change

`changes.md`, in the same folder as `learned.md`, lists every change with its text before and after. Open `learned.md` or `teaching.md` and delete or restore the line by hand. To stop a rule coming back, write your own line saying what you want instead: your lines are never changed.

### Keeping the files in a notes folder or wiki

Change the paths under `files` in `settings.md`, for example `teaching: /full/path/to/notes/teaching.md`. A path is either under the lessons folder or a full path that starts with `/` (no `~`). `changes.md` follows `learned.md`. The learning run never writes `settings.md`, the voice file or anything in `bookings/`: a `teaching` or `learned` path that would be one of those (or the other's file, or `changes.md`) keeps its default, and the card says so.

### Commands

```sh
bb lessons auto due                 # each watched chat and whether it is due now; changes nothing
bb lessons auto run <booking id>    # one auto draft now; --chat g2 or c1 picks the chat
bb lessons auto learn --dry-run     # what a learning run would read; writes nothing
bb lessons auto learn               # a learning run now, even with auto drafts off
```

`auto run` is a manual tool: it works with `on: false`, ignores the quiet time, who wrote last, the typing hold and the 60-a-day limit (its runs still count toward it). It still never replaces your draft, and refuses while a send is in progress.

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
