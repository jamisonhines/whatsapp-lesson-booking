Ski and snowboard lesson requests, one screen.

## What you get

- A **Lessons** page in the left sidebar: the list of requests with Overview as its first row. A booking has a header with its steps, then Chat, Lessons, People and Notes tabs, with a Facts column on a wide screen. It shows the price from your own price table, the client's WhatsApp chat (read-only) and an AI-drafted reply you can edit, copy or redraft.
- An **Overview** with a **Timeline** and a **Calendar** of every lesson and free slot (your start times from settings.md), and a **Commission** tab: who owes whom, Mark received and Mark paid, your usual cut and each instructor's own.
- **Who teaches** each lesson: you, another instructor you hand it to (they owe you a cut), or you for a client someone sent you (you owe them one).
- Calendar buttons on each lesson: copy the link for the client, or add it to your own calendar. With the Google Calendar sync on in settings.md, booked lessons go into your calendar by themselves.
- An **Agent** per booking you can ask to look things up, change the booking or write a draft. It never sends.
- A `bb lessons` command so agents can read and update the same bookings.
- Live updates: edit a booking file by hand and the open page changes at once.

## How it works

Each request is one markdown file in `<lessons folder>/bookings/`. The files are the only source of truth. Your name, place, time zone, lesson length, start times, currency and prices come from `settings.md` in the same folder. The plugin sends only when you tap Send on a saved draft: through WhatsApp on a Mac, in a private chat, in a linked group (when that Mac allows groups), as a real reply to a tagged text message, or to start a chat with a person who never wrote. It also makes a WhatsApp group for a booking when you tap Make group (on a Mac that allows it), links it and opens it; nothing is sent in it. Agents never send and never make groups. It reads WhatsApp's database on each Mac read-only and never marks messages read. Everything WhatsApp is off until you add a Mac in the plugin's settings.
