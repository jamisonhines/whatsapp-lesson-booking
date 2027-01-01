# The rest of Lessons

Each of these is separate. Offer them one at a time.

## Drafts: replies written for them

Needs WhatsApp, and Claude Code signed in on the Mac the bb server runs on (`claude auth status`; don't repeat its answer, it holds their email). If bb can't find it, set its full path in `claudePath`. Nothing is ever sent by itself.

1. **Their style.** `bb lessons study --dry-run` says how many chats it would read. Tell them plainly: samples of their own WhatsApp messages, each with the message before it, go to Claude once, to learn how they write; names and numbers are not kept. Ask who to leave out, and put those in `study_skip` in `settings.md`. Only after a yes: `bb lessons study`.
2. **What they teach.** Ask three or four questions from the headings in `ai/teaching.md` in their lessons folder (a first lesson, what to bring, kids, weather). Write the answers there in their words.
3. Turn it on: `on: true` under `auto_drafts` in `settings.md`. No reload.
4. Show it: a booking whose client wrote last gets a draft after a few quiet minutes. They read it, change it, and tap Send.

## The Agent: an assistant for each client

Needs Claude Code signed in on the Mac the bb server runs on, like the drafts. You do the rest, on that Mac:

```sh
mkdir -p ~/.lessons-agent
bb project create --name "Lessons Agent" --root ~/.lessons-agent --json
bb plugin config lessons set dispatchProject <the new project's id>
bb plugin config lessons set dispatchHost <this Mac's id, from bb machine list>
bb plugin reload lessons
```

If a project called Lessons Agent is already there, use it. Then tell them: the robot button on a booking knows that client, the one at the top of the list knows all of them. It can change bookings and write drafts. It never sends.

## Phone

1. The link works only with bb's remote access. `bb connect status` shows how it stands. Signed in but off: ask, then `bb connect on`. Signed out: say first that signing in gives their bb its own web address, which opens only for them and only while this Mac is on. After a yes, `bb account login` prints a link and a code: open the link.
   > **Your turn.** I opened bb's sign-in page. Sign in, or make an account. Check that it shows the code **<code>**, then approve it.

   The code runs out after about 10 minutes: then make a new one.
2. > **Your turn.** On the Lessons page, open **Settings**, **On your phone**. Scan the code with your phone, sign in, and tap **Add to home screen** (iPhone: Share, then **Add to Home Screen**).
3. A notification when a client writes, also when bb is closed, needs bb's phone app, signed in, with notifications allowed. It says who wrote, not what. None comes from 22:00 to 08:00.
4. Ask whether the icon opens Lessons: no program can see that. Send a test notification only after a yes, with `bb push-notifications send` (its `test` command doesn't reach the phone app).

## Other instructors

1. Ask who they pass lessons to or get clients from, and the usual commission. Then `bb lessons instructor default <percent>` and, for each, `bb lessons instructor add <name> [percent=<n>] [--whatsapp <number>]`. Find a number with `bb lessons whatsapp find <name>`.
2. Sharing open times needs Google Calendar here and a Google account there. Only the user turns it on:
   > **Your turn.** Tap the instructor, open **Calendar**, add their Google address, and tap **They can see when you are open**. Google emails them a link. They see only Open and Taken.
3. If the other instructor uses Lessons too, both turn it on for each other.

## Daily check: does sending still work?

WhatsApp changes, and then sending can stop. Once a day this tests everything except pressing Send, when nobody is using the Mac. Needs sending, and a second number of their own. Without a second number, leave it off.

1. In `settings.md`, under `health_check`: `booking` is the test booking's id, `number` is that second number in quotes, `macs` a word from the Mac's name, `on: true`.
2. Say that WhatsApp will move by itself, then `bb lessons health run <Mac name>`, and read the result with `bb lessons health`.

**Repairs by itself.** An AI can also try to fix broken sending. It changes the plugin's own code on this Mac and uses a good deal of AI time, so it stays off unless they ask. It needs the plugin loaded from a git folder on `main`, not installed from an address. Follow "The repair AI" in the plugin's README.
