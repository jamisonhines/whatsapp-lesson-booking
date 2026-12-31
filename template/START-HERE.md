# Start here

This folder is your lessons folder: one file per lesson request in `bookings/`, and your own settings beside them. The Lessons page in bb shows it. Nothing here is sent to anyone.

## First steps (about 10 minutes)

1. **Copy this folder** somewhere you keep files, for example as `lessons` in your Documents folder. Give it any name. Keep working in the copy, not in the plugin's own `template/` folder.
2. **Point bb at it.** In bb, open Plugins, Lessons, Settings, and set **Lessons folder** to the full path of your copy: it starts with `/` and `~` does not work. To get it, right-click the folder in Finder, hold Option and choose Copy "lessons" as Pathname. Then reload the plugin: run `bb plugin reload lessons`, or ask an agent to. Until it is set, the Lessons page says "Pick your lessons folder..."; until you reload, the page does not refresh by itself when a file changes.
3. **Edit `settings.md`.** Put in your name, the place you teach, your time zone, your currency, how long one lesson is, your start times and your price table. Every key has a note above it saying what it means and how to write it, including 1-hour and 30-minute lessons. Under the settings, replace the example "My own rules" with yours: the AI reads them every time it writes a draft.
4. **Open the Lessons page** and look at the two sample bookings: Anna (a New request, no dates yet, with a draft reply) and Ben (Confirmed: two lessons booked on one day). Tap a name to see its lessons, people and money. They are made-up (`sample: true`); delete their files from `bookings/` once you have looked.

That is enough to start: add a booking from the page, or ask an agent to run `bb lessons add`. `CONTEXT.md` explains the booking file and the steps; agents read it before they change anything.

## Optional, when you want them

Each of these has its own section in the plugin's README. Skip any you don't need. After any change in the plugin settings, reload the plugin (`bb plugin reload lessons`).

- **Google Calendar**: put booked lessons into your Google Calendar by themselves, check your free days against it, and send clients calendar invites. You add a `calendar` section to `settings.md`.
- **WhatsApp reading**: show each client's WhatsApp chat on the page and let AI draft read it. Needs a Mac with WhatsApp, added in the plugin settings, then a reload (`bb plugin reload lessons`). Without it, the draft box, Copy text and Open in WhatsApp still work.
- **Lessons Sender**: a small Mac app that sends a draft through WhatsApp when you tap Send. Needs WhatsApp reading first.
- **The Agent**: an assistant for one client at a time (the robot button on a booking). Needs an "Agent project" and an "Agent Mac" in the plugin settings, then a reload (`bb plugin reload lessons`).

## What's in this folder

- `settings.md`: your name, place, time zone, currency, lesson length, start times, prices, and your own rules.
- `bookings/`: one file per lesson request.
- `instructors.md`: other instructors you hand lessons to or get clients from, and the commission. Giorgi and Nika are made-up examples.
- `days-off.md`: days and times you are not free.
- `instructor-chats/`: the draft and notes of your chat with each instructor. The plugin makes it the first time you save one.
- `dispatch/`: the Agent's saved conversations, one file per booking or instructor chat.
- `CONTEXT.md`: how a booking file works, for you and for agents.
