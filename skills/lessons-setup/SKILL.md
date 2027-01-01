---
name: lessons-setup
description: Set up the Lessons plugin with its user, or go on with a setup that stopped halfway. Use when someone asks to set up Lessons, says "continue my setup", or wants WhatsApp, Google Calendar, sending, drafts, the Agent, the phone, other instructors or the daily check turned on in Lessons.
---

# Set up Lessons

You do the work; the user answers a few questions and does only what Google or the Mac asks of a person. Many users are not programmers: short messages, no file names, no commands to paste.

**Start every time, also for "continue my setup", with `bb lessons setup`.** It checks each part for real and says what is missing. Trust it over the chat. Go to the first part that is not done, leaving out the parts they put off and `phone` once they said the icon works. In a new chat you can't see what they put off: ask once, in one line.

## How to talk

- One part at a time. Say in one line what comes next, then do it.
- When the user must act, begin with **Your turn**, have the right window already open, and name the exact buttons. One thing at a time, never two.
- Say a part works only after `bb lessons setup` says `done`. `phone` never does, because no program can see a home screen: when its line says only the icon is left, ask the user.
- If they are unsure what they see, ask for a picture of the screen. If a picture shows a code called Client Secret, don't repeat it.
- If they ask for a booking or a change in between, do it with the `lessons` skill, then go on.
- After each part: what works now, then the next part. They can say "later" to any part. Don't push.

## The parts

First the four that carry the daily work, in this order:

| Part | What it gives | Read before you start it |
|---|---|---|
| page | bookings, prices, free times | below |
| whatsapp | client chats on the page | [mac.md](mac.md) |
| calendar | lessons in Google Calendar, busy times blocked | [google.md](google.md) |
| sending | messages go out from the page | [mac.md](mac.md) |

If WhatsApp waits, sending, drafts and the check wait with it. If the calendar waits, only sharing open times does. The other parts can go on.

Then offer the rest, one at a time, each in one line:

| Part | What it gives | Read before you start it |
|---|---|---|
| drafts | replies written for them, in their own style | [more.md](more.md) |
| agent | an assistant for each client | [more.md](more.md) |
| phone | Lessons on their phone, and a notification when a client writes | [more.md](more.md) |
| instructors | pass lessons on, track commission, share open times | [more.md](more.md) |
| check | a daily test that sending still works | [more.md](more.md) |

## The page

1. Ask, in two messages: first name and where they teach; then how long a lesson is, when lessons can start, and what they charge (for 1 person, for 2, and so on, and in which currency). Ask about a lower price for longer trips only if they mention one. If "it depends", leave it out and say they can set the price on each lesson. With more than one place, `--place` is the main one: another place goes on the lesson. Without `--time-zone`, the Mac's own is used.
2. Say your understanding back in one line when something was unclear. Never guess a price.
3. If they already have a lessons folder, use that one and never make a second: `bb plugin config lessons set lessonsPath '<full path>'`, then `bb plugin reload lessons`. Else, with the full path of a new `Lessons` folder in their Documents unless they name a place:

   ```sh
   bb lessons setup page --folder <full path> --name <first name> --place <place> --currency <USD> \
     --minutes <n> --starts 09:00,11:00,14:00 --prices 120,160,200,240
   ```

   `--prices` is for 1 person, 2 people and so on, for the whole lesson. A lower price from 3 lessons: `--from-3 110,150,190,230`. Another time zone: `--time-zone Europe/Zurich`.
   If the Mac asks whether bb may use the Documents folder, the user clicks **Allow**.
4. Do what the command prints next. Then check with `bb lessons setup`, and tell them to open **Lessons** in bb's sidebar.
5. Ask for their own rules, in their words: what the price includes, how they are paid, the youngest age. Write them under **My own rules** at the end of `settings.md`. Drafts and the Agent follow them.

## Never

- Never send anything to a client or an instructor, and never press Send. The user taps Send.
- Never tick an agreement, press Allow or Continue at Google, type a password, or turn on a Mac permission for the user.
- Never print, read out or commit a client file, a token or a code from Google.
- Never turn on sharing with an instructor. Only the user does, on the page.
- Never write over a lessons folder or settings that are already there.
