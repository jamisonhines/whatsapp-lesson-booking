# Lessons: WhatsApp lesson booking for ski and snowboard instructors

A plugin for [bb](https://getbb.app) that keeps your private lesson requests in one place. bb calls it "Lessons".

## What it is

- **One screen per lesson booking.** Each request is one plain text file in a folder you own. The Lessons page shows the list, and each booking has its lessons, people, notes and money.
- **A WhatsApp-style chat.** The page can show the client's WhatsApp chat next to the booking, with a draft reply you can edit, copy or open in WhatsApp.
- **Notices.** A button on the Overview counts the lessons that have no date, no time or a far-off date to check (samples and cancelled lessons left out). It opens them, with the Auto drafts card. An orange dot with no number means only auto drafts need a look: paused, a problem or a failed study.
- **More room to read.** A wheel or touch scroll down folds the headers and tabs away; scroll up, reach the top or move the focus into them to bring them back, or press Escape while the focus is in that part of the page. They stay while you type, while a menu, dialog, Notices or the phone's steps list is open, and in a box with too little to scroll.
- **Lessons by day.** A booking's Lessons tab puts each day's lessons under one heading, which shows the day's hours and number of lessons (cancelled ones not counted); a day with only cancelled lessons says "cancelled".
- **Prices from your own table.** Your currency, lesson length, start times and prices live in your own `settings.md`. Nothing about money is built into the code.
- **A Settings tab.** Change prices, calendars, start times and more on the page, without opening the file.
- **Google Calendar sync.** Booked lessons can go into your Google Calendar by themselves, and your other calendars can mark the times you are busy.
- **An AI Agent per booking.** It answers your questions about the booking, looks things up and writes drafts. It never sends anything. You tap Send.
- **A general Agent.** One place to ask where all the chats and lessons stand, and to say what changed.
- **A chat with each instructor.** The same chat, draft and Send as a client's. Ask the Agent there to read what they wrote and fill in the lessons on a booking.
- **Other instructors and commission.** Hand a lesson to another instructor, or teach a client someone sent you, and see who owes whom.
- **Lesson requests.** Ask another instructor to take a lesson with a WhatsApp message, and answer theirs with Accept or Decline. The client's name and number go over only after a yes.
- **Sharing open times.** Let an instructor see when you are open, one person at a time, and see when they are. Off for everyone until you turn it on.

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

bb asks you to confirm before it installs (an AI asks you first, then adds `--yes`). Keep the folder: bb runs the plugin from it. The plugin's id is `lessons` (`bb plugin list` shows it).

## Setup

**Let your AI do it.** In a new bb thread, say:

> Set up Lessons with me.

It connects WhatsApp and Google first. Then, after your yes, it looks at what it knows about your lessons, your calendar and the chats about lessons, and fills in your settings, clients and lessons for you to review. Nothing goes into your calendar before you say so. After that it sets up sending, and offers the rest: drafts, the Agent, your phone, other instructors and the daily check. You do only what Google and your Mac ask of a person. Stopped halfway? Say "continue my setup". `bb lessons setup` shows what works and what is missing.

**By hand.** Open [template/START-HERE.md](template/START-HERE.md) and follow its steps. In short: copy the `template/` folder to wherever you keep your files, set **Lessons folder** in bb (Plugins, Lessons, Settings) to the full path of your copy, then fill in `settings.md`.

Two things to know about the plugin settings:

- **Lessons folder** must be a full path that starts with `/`. A path with `~` does not work.
- After you change any plugin setting, run `bb plugin reload lessons`.

The folder, Mac and project settings start empty. With nothing set, the page tells you what to set and where.

## The Settings tab

The Overview's **Settings** tab changes most of `settings.md` for you: prices, trip sizes, the currency and the lesson length, the calendar bookings go into, the calendar days off come from, start times, "only one of these two days a week", auto drafts and their quiet time, and how long an invite may wait for a Yes. Each card has its own **Save**. The Calendars card also shows the calendar other instructors see and who sees it now; you choose who on the Commission tab.

- **Your file stays yours.** A save changes only what you changed in that card. Your notes and your own rules stay. If the file was changed since the page read it, the save is refused and the page shows the new values.
- **Prices ask first.** A new price list would also change what Offered, Booked, Done and Paid lessons cost. When it would, the page lists them and you pick **Keep their old price** or **Change them too**. A kept price stays, also when more lessons are added to the trip. Requested lessons use the new prices.
- **Trip sizes.** Type where a size ends ("1 to 3 lessons") and the next one starts one later. A trip size with a note of its own in `settings.md` can't be moved from the tab, only its prices can.
- **The currency is a label.** Another one never converts an amount: $400 becomes €400. When bookings hold agreed prices it asks first. Changed together with prices it is one question: **Keep the old numbers** holds the number, now in the new currency.
- **The lesson length** (in the Prices card) must fit your start times: for longer lessons, change the starts first, under Times. Lessons you already have keep the length they had, here and in Google Calendar, and nobody is emailed. Prices are per lesson and stay as they are. A booking file with a problem stops it, by name.
- **A new bookings calendar moves the lessons.** The page asks first, copies the lessons to the new calendar and takes them out of the old one. Nobody is emailed. It refuses while a lesson that has not ended has an invite out. Past lessons with an invite are copied and also stay in the old calendar. The sync only looks 60 days back and 400 ahead, so events outside that stay where they are.
- **Days off** come from one calendar picked here, or none. Several named in `settings.md` stay until you pick another in their place.
- **Start times** can change while lessons are booked. Those lessons stay at their own time, the page says whose, and a new start they overlap is not free that day.
- **A lesson at another time**, such as 10:30 to 13:00: pick **Another time** in the time list on its card. It takes every start it overlaps. A request from another instructor keeps the hours they wrote.
- **Only in the file:** your name, place and time zone (shown on the tab), your own rules, and the rest, such as the calendar account and `health_check`. The calendar cards need the [calendar sync](#google-calendar) on, and auto drafts need their `auto_drafts` block.

Once your `settings.md` is there, the tab is the only part of the plugin that changes it. `bb lessons setup page` makes the file, and never writes over one.

## On your phone

**The icon.** Settings has a card, **On your phone**, with a QR code and a link. Scan it, sign in to bb if it asks, and tap **Add to home screen**: an icon called Lessons, beside bb's own, that opens this page. On an iPhone it is Share, then **Add to Home Screen**. The link needs bb's remote access (Remote access in bb's settings, or `bb connect`), and opens nothing for someone who is not signed in to your bb.

**When a client writes.** You get one notification, "Anna wrote", and then none for that chat until you open it in Lessons or answer it in WhatsApp. None comes from 22:00 to 08:00 in `settings.md`'s time zone; a chat still waiting at 08:00 is told then. It says who wrote and not what, since notifications pass through bb's and your phone maker's servers. It needs WhatsApp reading (below). To get it while bb is closed you need bb's phone app; the icon alone can't. Turn it off with `bb plugin config lessons set clientPush false`, or in the plugin's settings.

## Optional parts

Each part is off until you turn it on. Skip any you don't need.

### Google Calendar

Puts booked lessons into a Google Calendar by themselves, checks your free times against your other calendars, and lets you send clients calendar invites from the page. It uses the `gws` command (Google Workspace CLI) on the Mac the bb server runs on.

1. Install the `gws` command (see its own instructions: https://github.com/googleworkspace/cli).
2. Pick a folder for the Google account the lessons use, for example `~/.config/gws-lessons`. The plugin runs gws with this folder (the `account` line below), so sign in from the same folder. Run these in one Terminal window:

   ```sh
   export GOOGLE_WORKSPACE_CLI_CONFIG_DIR="$HOME/.config/gws-lessons"
   mkdir -p "$GOOGLE_WORKSPACE_CLI_CONFIG_DIR" && chmod 700 "$GOOGLE_WORKSPACE_CLI_CONFIG_DIR"
   ```

   Then make a sign-in file: open Google's [personal setup page](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true) with your lessons account, tick the policy box, click **Continue**, then **Download JSON**. Move that file into the folder above and name it `client_secret.json`. Keep it private. In the same Terminal window:

   ```sh
   chmod 600 "$GOOGLE_WORKSPACE_CLI_CONFIG_DIR/client_secret.json"
   S=https://www.googleapis.com/auth
   gws auth login --scopes $S/calendar,$S/calendar.app.created,$S/calendar.acls,$S/calendar.calendars,$S/userinfo.email
   gws auth status
   ```

   `login` prints a link: open it, sign in to the same account and tick every box. `status` shows who is signed in and what you allowed. If Google ends the sign-in later, run `login` again.

   Without the `export` line, gws uses its own default folder, `~/.config/gws`, which is not the one the plugin reads.
3. In Google Calendar, make a calendar called **Lessons** for the lessons to go into. If you want a calendar for days off, make one called **No lessons** too, or leave out the `days_off_calendars` line below. For these two the plugin never makes a calendar: it finds yours by name, and a name it can't find is an error. (It makes one of its own only for [sharing](#sharing-your-open-times-with-other-instructors).)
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
- `days_off_calendars`: calendars where every event is a day off. Optional. While this is set and the sync is on, your days off live in that calendar: make a time or a day [busy or free on the page](#making-a-time-or-a-day-busy), or add an event there yourself. `bb lessons off add` and `off remove` refuse.
- `busy_calendars`: calendars whose timed events block a lesson time when Google shows them as busy. Optional, `[primary]` if left out.
- `all_day_blocks`: calendars whose all-day events block the whole day. Optional, `[primary]` if left out.
- `color_id`: the Google Calendar color for lesson events, a number from 1 to 11. Optional.
- `gws_path`: the full path to `gws`, only if the plugin can't find it on its own. Optional.

Each calendar can be named by its name or its id; `primary` is your main calendar. `settings.md` also needs `time_zone` once the calendar is on. The older keys `calendar_id` and `blocked_calendars` still work.

Check it with `bb lessons calendar sync --dry-run` (lists every change it would make and makes none) and `bb lessons calendar status`. You don't need to reload the plugin after editing `settings.md`.

### Making a time or a day busy

On the Overview, with or without the Google Calendar sync:

- **Timeline:** tap a day, or one of its free or busy times. Each time that is free or busy gets a toggle, and the day gets one for all of it: on is free. A tap anywhere on a time then switches it. Days folded into one line ("all free") unfold with a tap first.
- **Calendar:** hold a day, slide to the last one and let go. If the first day has a free time, all of them become busy; if it is busy, they open. A short tap still opens the day.

Lessons never change. With the sync on it is written to the first of your `days_off_calendars`, as an event called "Busy" that invites nobody; opening a time shortens or removes the events there. Opening a day leaves an event that takes none of your lesson times, like a dinner. Without one it goes into `days-off.md`. A time blocked by another calendar, by an event with guests, by your own events when your main calendar holds the days off, or by your one-day-a-week rule has no toggle, and the line under it says where to change it.

### Sharing your open times with other instructors

So you can pass lessons to each other. It needs the Google Calendar sync above, and the other instructor needs a Google account.

**Turning it on.** Tap the instructor in the list, open their **Calendar** tab, add their Google address, then tap **They can see when you are open**. It asks first. Tap **Share** and Google emails them a link. It is off for everyone until you do this, and only the page can do it: no `bb lessons` command and no agent shares.

**Deleting an instructor.** **Delete instructor** at the bottom of their **Commission** tab asks first. It waits until every cut with them is settled and no message to them is still on its way, and turns their sharing off before the card goes: if Google doesn't confirm that, nothing is deleted. Lessons already settled keep their name (`past_instructors` in `instructors.md`). Only the page deletes, no `bb lessons` command.

**What they see.** One calendar the app makes, `<your name>: open or taken`, shared to read and no more. Its blocks say `Open` or `Taken` and nothing else: no names, prices, places or reasons. They can read all that is in it, so add nothing to it yourself.

**Another calendar for it.** In **Settings**, Calendars, **Instructors see** lists the calendars you own. Pick one, or **Make a new one**, and tap **Save**. One that can't be used is grey, with why: bookings or days off use it, it is your main calendar, it is already shared, or it has other events or a description of its own. The people you share with don't move along, so turn sharing off for everyone first. A pick shares with nobody. The calendar from before stays in your Google Calendar: only the `Open` and `Taken` blocks are taken out of it.

- Taken: your Booked, Done and Paid lessons, days off, busy times from your calendars, and the other day of your one-day-a-week rule.
- Open: a green block for each of your lesson starts that is free. A Requested or Offered lesson holds no time, and nor does one you handed to someone else.
- They can tell 60 days ahead. After that it all shows as taken.
- Night, lunch and starts that have begun have no block.
- Someone you shared with before there were Open blocks sees only when you are taken. Turn their switch off and on to give them the rest.

The first fill takes a few minutes. From then on, while bb is running, it is updated after each change and every 15 minutes, also when nobody is on it. If something that closes a time can't be read, nothing is opened, and the page says your shared times may be out of date.

**Seeing theirs.** They share their own Google Calendar with you, free/busy is enough. **Copy what to ask** on their **Calendar** tab gives you the words to send. The tab then shows when they look open, month by month, and the list for handing a lesson over says `looks open` or `taken`. The app reads only their busy times, never titles. "Looks", because a day off they marked as free in Google can't be seen. If they keep a separate calendar for this, pick it under **Their times come from**.

**When they use this plugin too.** They turn on **They can see when you are open** for you, and Google emails you. Open that email and add the calendar to your Google Calendar: Google doesn't add it by itself. Lessons then finds it (it can take 15 minutes) and reads it instead of their main calendar, so their days off count. The card names the calendar it reads. When Google doesn't say whose calendar it is, and its name fits the card, the card offers it with **Use it** and shows no times until you tap. When nothing fits, pick it under **Their times come from**.

**In the Calendar.** Once someone's times are known, the Overview's **Calendar** has a row on top: **You**, then each of them. Tap a name to see their months, open or taken at your lesson starts. Tap a day and the Timeline says when they look open that day.

**One extra sign-in, only if you signed in before 2027.** The setup above now asks for everything at once. Making and sharing a calendar needs two Google permissions that the older setup did not ask for, and picking one you made yourself needs a third (`calendar.calendars`). Until you give them, turning a switch on doesn't share: a note at the top says "Google needs your OK once before Lessons can share. Ask Claude to set up sharing." and the card says "See the note at the top." Do these in one Terminal window:

1. Set the folder. If your `account` line names another one, put your own path here.

   ```sh
   export GOOGLE_WORKSPACE_CLI_CONFIG_DIR="$HOME/.config/gws-lessons"
   ```

2. List what you have now, and save a copy of the list under `scopes`. If no list appears, stop here and don't sign in.

   ```sh
   gws auth status
   ```

3. Before you run this, put your saved scopes in place of `<OLD_SCOPES>`, with commas and no spaces.

   ```sh
   gws auth login --scopes <OLD_SCOPES>,https://www.googleapis.com/auth/calendar.app.created,https://www.googleapis.com/auth/calendar.acls,https://www.googleapis.com/auth/calendar.calendars
   ```

   It prints a link. Open it in your browser, sign in to the same Google account as before, and tick every box on Google's screen.

4. Run `gws auth status` again and compare: every old scope must still be there, and the three new ones.

Asking for only the new scopes would probably drop the others. The same goes for any later sign-in: ask for everything again.

**Taking it back.** Tap the switch off on their **Calendar** tab. It stays on, and says so, if Google can't be reached. Anyone else who can see the calendar is listed in **Settings**, Calendars, under **Also on your shared times**, with **Remove**.

By hand, in Google Calendar on a computer: open the settings of the `open or taken` calendar and remove the person under **Shared with**. Deleting that calendar ends it for everyone. Do that too if you remove the plugin or turn the calendar sync off for good: otherwise people keep seeing a calendar that is no longer updated.

### WhatsApp reading

Shows each client's WhatsApp chat on the booking and lets AI drafts read it. It is off until you add a Mac. While it is off, the draft box, Copy text and Open in WhatsApp still work.

Read [WhatsApp: read this first](#whatsapp-read-this-first) before you turn it on.

1. The Mac needs the WhatsApp desktop app, linked to your phone, and bb running on it (the bb server's Mac, or another Mac added under Settings, Machines).
2. Find the Mac's host id: run `bb machine list` and copy its ID column.
3. In bb, open Plugins, Lessons, Settings, and set **Macs to read WhatsApp from** to `<host id>=<a name you choose>`, for example `<host id>=Office Mac`. For two Macs, separate them with a comma. The chat is read from each and the newest copy is shown.
4. Run `bb plugin reload lessons`.
5. On that Mac, give bb Full Disk Access (System Settings, Privacy and Security, Full Disk Access), so it can open WhatsApp's files. If the chat says WhatsApp's database can't be opened, check this first.

**Adding people from WhatsApp.** With a Mac set, the **+** (Add someone) on the bookings list searches the WhatsApp chats of the Macs in **Macs to read WhatsApp from**; there is no other setting. It opens on the newest chats, and a name or 3 or more digits narrows them. Pick a person to make them a booking (Ski or Snowboard) or an instructor, with the number WhatsApp holds; **Type a name instead** still works. The same search is behind **+ Add** on a booking's People tab and **Add an instructor** under Instructors in the list. It reads, read-only, the names, numbers and last message time of private chats: never message text, never groups. The list is kept only in the server's memory, for at most 2 minutes, and is never written to disk or logs. `bb lessons whatsapp find <text>` prints up to 10 matches. Two more commands are for the setup, and for you or your AI: `bb lessons whatsapp search <word,word,...> [--days 90]` names the private chats where one of the words was written (name, number, when, how many; the Mac looks at the messages itself and no text leaves it), and `bb lessons whatsapp read <number> [--limit <n>]` prints one private chat. The Agent may run none of the three. An instructor's number is the `whatsapp:` line in `instructors.md`, also set with `bb lessons instructor add <name> --whatsapp <number>` or `instructor set <id> whatsapp=<number|none>`. It shows on their card with **Chat** and **Open in WhatsApp**. Nothing goes to them unless you tap Send in [their chat](#a-chat-with-each-instructor).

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

Try it first with `bb lessons send-test <booking id> <mac>`: it does every step up to Send, in the client's own chat whatever chat is open, and never presses it. `<mac>` is the name you gave that Mac under WhatsApp reading, or one whole word of it, for example `bb lessons send-test <booking id> office`.

The plugin keeps a record of every send and every group it made in `~/.bb/plugins/lessons/data`. Going back to an older version of the plugin needs a step by hand: see [docs/rollback.md](docs/rollback.md).

#### Daily health check

Once a day the plugin does a test run of sending on each Mac you name, so you hear about a broken sender before you need it. It is the same test as `send-test`: every step up to Send, and it never presses it. It runs on a test booking whose chat is your own other number. It is off until you turn it on.

To turn it on, add this to `settings.md`, between its `---` lines (or change the `health_check` block that is there). You don't need to reload the plugin.

```yaml
health_check:
  # on: true turns it on. No reload needed.
  on: true
  # booking: a booking whose chat is your own other number.
  booking: your-test-booking
  # number: that number, as in the booking, in quotes. A test run that starts by
  # itself opens no other chat, and the repair AI needs it.
  number: "+44 7700 900123"
  # macs: the Macs to check, by a word of their name in the plugin settings.
  macs: [air, pro]
  # from and until: the hours a check may run, in your time_zone, in quotes.
  from: "06:00"
  until: "22:00"
```

Use your test booking's id for `booking`, your other number for `number` (a check then never opens another person's chat, even if the booking's client changes; without it the check runs and says so, but [the repair AI](#the-repair-ai) stays off), and words from your own Macs' names for `macs`. Each of those Macs needs Lessons Sender, and must be allowed to send to the test chat.

**When it runs.** Once a day, between `from` and `until`, and again soon after WhatsApp, macOS or bb changes version. It only starts when the Mac is unlocked, its screen is on, WhatsApp is open, Lessons Sender is running and allowed to control the screen, nobody has touched the Mac for 4 minutes, no app kept its screen on in that time (a video or a call), and no send or group make is running. It checks one Mac at a time. After one failure it tries once more, 15 minutes or more later. If you come back to the Mac during a run (a touch of the trackpad is enough), if bb restarts, or if the Mac is no longer ready when the run is about to start, it counts as interrupted, not as a failure. A Mac gets at most 4 automatic runs a day.

While a Mac is being checked, Send uses another Mac. If that Mac is the only one that can send, the page says "The daily check is running on the <Mac>. Try again in a minute."

**What you see.** Notices on the Overview counts a Mac that failed (twice in a day, or once with no retry left before `until`) and a Mac not checked for 2 days in a row. A failed Mac stays marked until a later run passes. A pass, or a single day without a check, is a quiet line there. A clean run after a WhatsApp update also lets real sends through again.

```sh
bb lessons health              # each Mac's last run, or why it waits, and the versions seen; --json for the raw data
bb lessons health run <mac>    # one check on that Mac now
```

`health run` does not wait for the 4 minutes (but it refuses while an app keeps the screen on, and for 4 minutes after), and works with `on: false` once the block has a booking and Macs. It never presses Send either.

The record is in `~/.bb/plugins/lessons/data/health.json`, with the runs of the last 30 days.

#### The repair AI

When the daily check finds sending broken on a Mac, an AI can try to fix it for you. It is off until you turn it on.

**What it does**

- It works on a copy of the plugin's own code, and is told to add a test with its fix.
- The plugin checks the fix. It looks at which files changed and for private data, a second AI reads the change, then the tests run.
- A fix to the sender is first tried on the Mac with a test run, which never presses Send. The old sender goes back after each try.
- A fix that passes goes live: it is merged into your plugin folder and built. A changed sender is put on your Macs, and a changed plugin is restarted. Then test runs check the fix. The Mac the fix is for must get it and pass. Your other Mac gets a changed sender when it is free; if it is not free for a day after the fix went live, it keeps the old one.
- It is taken back if the build, a sender update or the start fails, or a test run fails on the Mac it was for or on one that worked before. A Mac that was already failing for another reason does not take it back. A fix that can't be proved in 3 days is taken back too.

**What it never does**

- It never presses Send or Create.
- It is not allowed to change the safety checks or the protected files, and the plugin refuses a fix that does. Protected are: the sender's main steps for pressing Send, checking the chat and waiting while you type; its files for jobs, allowed chats, limits, the version check and making groups; its installer and launcher; the plugin's send and job files; the files behind the health check, the AI drafts and the AI's threads, which also judge a repair; and the repair's own code. The code under those steps that reads WhatsApp's screen and clicks can be changed, because that is what breaks, and the second AI reads those changes. A fix that needs a new key press, or a new way to press, is refused too: a person has to make it.
- It never pushes your folder anywhere.

The checks stop honest mistakes and casual ways around them, not someone who is determined to get past them. A fix that goes live is the code your own Send then runs. Only the repair's own runs are sure never to press Send.

**What you see**

A repair that is running, or a fix that went live, is a quiet line in **Notices**. The "fixed by itself" line goes after 3 days. Some things count there, as something to look at, mainly: a repair that could not fix it or stopped halfway, a fix that was taken back, and a Mac that needs you. A quiet line also says when a planted test fault (a `rehearsal: plant` commit, which breaks something on purpose) is on `main`: no repair starts by itself then. With `tell: push` you also get one phone notification for each problem, and one after a fix that you should know about. Phone notifications need them set up in bb.

While a repair tests or updates a Mac, that Mac takes no send for those minutes, and no Mac does while the plugin restarts. If no other Mac can send, Send tells you why: "The repair is testing the <Mac>. Try again in a minute." or "Updating the sender on the <Mac>. Try again in a minute." If the old sender can't be put back on a Mac, that Mac takes no send until it is. In a repair that stopped halfway, or in any repair once the old sender could not be put back for 30 minutes, `bb lessons repair clear <id>` lets the Mac send again with the sender it has, as soon as the plugin knows that nothing of the repair still runs there. That is most often within a minute. That may be the test sender or the fix's sender. The old one is still put back as soon as that works.

**Turning it on**

You need:

- The daily check on, with its `number` (`health_check` above). The repair works on the Macs named there.
- bb's server running on a Mac.
- The plugin loaded from a git folder on its `main` branch, with `npm install` run there. A fix waits to go live while that folder has other work not committed or is on another branch. It waits at most 3 days, then it is dropped.
- Claude Code set up in bb.
- A bb project for the repair: set up [the Agent](#the-agent), or set **Repair project** in the plugin's settings.

Then add this to `settings.md`, between its `---` lines (or change the `repair` block that is there). You don't need to reload the plugin.

```yaml
repair:
  # on: true turns it on. No reload needed.
  on: true
  # repo: the folder bb loads this plugin from (a git checkout).
  repo: ~/Projects/bb-plugin-lessons
  # per_day: at most this many repairs a day (1 to 3).
  per_day: 3
  # tell: push (a phone notification when you must act) or notices (Notices only).
  tell: push
```

You can also add `scan:`, the full path of a Python script of your own that looks for private data. It is run on a copy of the fix and on a copy of your `main`, each time with the copy's folder and `--history`. It must end with 0 (nothing found) or 1 (something found), and print one line for each find. Only what the fix adds is refused.

In bb, the plugin's settings have **Repair project** and **Repair model**. Left empty, the repair uses the Agent's; one of the two projects has to be set.

Turning it off (`on: false`) ends a repair that is not going live yet. One that is already going live finishes.

**Limits**

- One repair at a time.
- At most 90 minutes of the AI's work (waiting for a Mac does not count) and 6 test runs on your Macs, all together. A test run whose Mac was never free, or that you came back to, does not count. If a day after the repair began its last test run still has not had its Mac, the repair ends.
- A fix refused by the checks twice ends the repair.
- At most 3 repairs a day, and 2 in 3 days for the same failure. A repair that ended because the Mac was never free does not count in those 2.
- After a fix is taken back, no new repair for the same failure for a day.

**When the plugin itself stops loading**

A bb update can stop the plugin from loading, and then it can't repair itself. A small watchdog does it: a bb automation that runs every 30 minutes. It works the same way, but gets one go at the checks, changes only the plugin's code and tests (never the sender), and takes the fix back if the plugin still does not load. A plugin that bb calls incompatible is not repaired. With `tell: push` you get a phone notification; with `tell: notices` nothing can tell you while the plugin is down. `on: false` in `settings.md` stops the watchdog from starting anything new. A fix in the middle of going live still finishes, and is undone if it broke the plugin. While repair is off, a fault that shows up later is not undone.

Make the automation once, after the plugin has run for a minute with repair on. It needs node 24 or newer (`command -v node` shows where yours is). Fill in the parts in `<...>`: `bb project list` shows the project ids, and the folders are full paths.

```bash
bb automation create --project <project id> --name "Lessons watchdog" \
  --cron "*/30 * * * *" --timezone <your time zone> \
  --interpreter bash --timeout 14m --working-directory <plugin folder> \
  --env-json '{"LESSONS_REPO":"<plugin folder>","LESSONS_DATA":"<bb data folder>/plugins/lessons/data","LESSONS_NODE":"<node>"}' \
  --script 'exec "$LESSONS_NODE" --no-warnings "$LESSONS_REPO/repair-workspace/watchdog.mjs"'
```

`<bb data folder>` is usually the `.bb` folder in your home folder.

**Commands**

```bash
bb lessons repair                   # is it on, the newest repair, how many today
bb lessons repair start <mac>       # start a repair now, when that Mac's last check failed
bb lessons repair log <id>          # what one repair did
bb lessons repair clear <id>        # after you have looked at a repair that is in the way (see below)
```

A repair that stopped halfway blocks new repairs until it is cleared. So does a watchdog repair that did not finish. `clear` also takes a repair whose old sender could not be put back for 30 minutes (see What you see). After 2 hours the plugin ends it by itself if the AI's change was not being merged yet. If it was further on, you can clear it then. The record of each repair is in `~/.bb/plugins/lessons/data/repairs/`.

### The Agent

An assistant for one client at a time: the robot button on a booking. It can look things up, change the booking and write a draft. It never sends anything to anyone.

When it needs your yes or a choice, its answer ends with up to 3 options, each with a button. A tap sends the words on that card as your own message, nothing else. You can always type instead.

The robot button at the top of the list opens the **general Agent**, over every booking and every chat. Ask it where things stand: it says who is waiting for an answer, what is next on each booking and which drafts are not sent, and says so when a chat could not be read. Tell it what changed and it updates the bookings; it asks first before a new booking, a cancel or a delete. Each draft it writes gets a button that opens its chat, where you send it.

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

### A chat with each instructor

Tap an instructor in the list and their WhatsApp chat opens, with three more tabs beside it: **Lessons** (those they sent you and those you handed to them), **Commission** (their cut, what is owed, their number) and **Calendar** (when they look open, and whether they see your times). The chat has the messages, the reply box, AI draft, Open in WhatsApp and Send, as in a client's chat. It needs their WhatsApp number on the Commission tab, and uses the same Macs and settings as the clients' chats.

- **The Agent** there knows they are another instructor, not a client. Ask it to read what they wrote and fill it in: it says what it understood, and asks before it adds a new booking. The lessons go on a booking, never on the chat.
- **AI draft** knows the lessons between you and their cuts. It may name a client, but it is told to leave out clients' numbers and any day, price or cut you haven't said.
- Auto drafts and the nightly learning never read these chats. You can link a WhatsApp group you already have, but not make a new one there.
- The draft and notes are kept in `instructor-chats/instructor--<their id>.md`, made the first time something is saved. The name and number always come from the card. Deleting the instructor closes the chat and leaves that file.

### Passing a lesson on

On the lesson, tap the pencil beside who teaches it, pick **I hand it to another instructor**, the instructor and the cut, then **Ask first**. A message with the days, people, levels and prices, and no name or number, lands in that instructor's chat. Read it and tap Send. Nothing here sends by itself.

1. If they use this plugin too, your message is a card in their chat with **Accept** and **Decline**. If not, they answer `yes` or `no` with the code in the message. An answer in other words, or by phone, you enter yourself: **They said yes** or **They said no**.
2. After a yes, tap **Send name and number**. The lesson is now handed over, at the price in the message.
3. They tap **Add to the booking**, and the name, number, levels and meeting point are on their booking.

Until you answer, their request also stands on its day in the Timeline, with **Accept**, **Decline** and what else you have then, and the Calendar shows an orange dot. Your yes or no still waits in the chat's box for your Send. It blocks no time: the start counts as free until you accept. The page looks through the instructors' chats for new requests when you open it, at most every 2 minutes.

**Call it off** takes the lesson back and writes them a message. The requests are small files in the plugin's own data folder (`requests/`).

## Auto drafts and how they learn

With auto drafts on, a client's message on a booking gets a reply drafted for you, and the lessons it offers are added to the booking. You read it, edit it if you like, and tap Send. It never sends anything, and a draft never notifies you: no push, badge, count or sound. (A client's message does, once per chat: see On your phone.)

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

No reload is needed. The **Auto drafts** card (the Overview's **Notices** button, then **Details**) shows whether it is on, the files and any problem with them, the skip list, the last learning run and a **Run study** button.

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
bb lessons health                   # the daily check of sending (see Daily health check above)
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
