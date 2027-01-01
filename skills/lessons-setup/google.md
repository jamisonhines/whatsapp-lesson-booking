# Google Calendar

Two parts: **sign in** (step 2 of the setup, before the page) and **turn on** (step 7, once the lessons are on the page). The user has two short stops at Google, both in part 1. You do the rest. The plugin uses the `gws` command on the Mac the bb server runs on; do all of this on that Mac.

`FOLDER` below is `$HOME/.config/gws-lessons`: set it in every command (`FOLDER="$HOME/.config/gws-lessons"; ...`). Use it even if `gws` is already signed in somewhere else on this Mac: leave other sign-ins alone.

# Part 1: sign in

Nothing is written in their calendar in this part. To see whether it was done before: `GOOGLE_WORKSPACE_CLI_CONFIG_DIR="$FOLDER" gws auth status`. If it names the calendar permissions, this part is done: ask once if that sign-in is the Google account where their lessons should go (say the address only if they ask).

## Before the first stop

1. `gws --version`. If it is missing: `npm install -g @googleworkspace/cli`, or with Homebrew `brew install googleworkspace-cli`. With neither, take the download for this Mac from https://github.com/googleworkspace/cli/releases.
2. Make the folder: `mkdir -p "$FOLDER" && chmod 700 "$FOLDER"`. If it already has a `client_secret.json`, keep it: skip the first stop and go to "Second stop" below.
3. Both stops happen in the browser on this Mac. If their Google is on another computer, they sign in to it here first.

## First stop: a sign-in file (about a minute)

Note the time, then open the page in the user's own browser, not one inside an app:

```sh
open 'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true'
```

> **Your turn, 1 of 2.** I opened a Google page. Check that the account at the top right is the one where your lessons should go. Leave everything as it is and click:
> 1. the box "I agree to the Google API Services: User Data Policy"
> 2. **Continue** (it stays gray until the box is ticked; then it can take a minute)
> 3. **Download JSON**
>
> Two codes show too. Don't copy them, I only need the download.

Watch `~/Downloads` in the background for a `client_secret*.json` newer than the time you noted, so they don't have to tell you. If you can't watch, or nothing comes in 5 minutes, ask. If they come back later and there are several, take the newest. Then move it without opening it, and close it to others:

```sh
mv -n "<the file>" "$FOLDER/client_secret.json" && chmod 600 "$FOLDER/client_secret.json"
```

Keep this file: the sign-in needs it later too.

If Google says they have no permission to create a project, the account belongs to a school or company: use a personal account, or ask its admin.

## Second stop: sign in

Run this in the background, with its output in a file only the user can read. It prints a link and waits:

```sh
S=https://www.googleapis.com/auth
GOOGLE_WORKSPACE_CLI_CONFIG_DIR="$FOLDER" gws auth login --scopes $S/calendar,$S/calendar.app.created,$S/calendar.acls,$S/calendar.calendars,$S/userinfo.email
```

All permissions are asked for at once, so sharing with other instructors needs no extra sign-in later. Open the link yourself with `open '<link>'`.

> **Your turn, 2 of 2.** Google's sign-in is open. Pick the same account, tick all the boxes, and click **Continue**.

If Google shows a warning, ask for a picture. A page that says Google hasn't checked this app is about the app they just made for themselves: **Advanced**, then the link that goes on. Anything else: stop and read it with them.

Then run `GOOGLE_WORKSPACE_CLI_CONFIG_DIR="$FOLDER" gws auth status` and check that the calendar permissions are in the list. One missing means a box was left empty: sign in again. Its answer, and the calendar list, hold their email address: don't repeat it.

Say that the sign-in works and that nothing was added to their calendar. Then go on with step 3 of the setup, [look.md](look.md).

# Part 2: turn on

Only when the page is there and the clients they picked are on it: then the list in step 4 below is their last look before anything lands in Google.

1. List their calendars: `gws calendar calendarList list` (with the folder set, as above). If there is no **Lessons** calendar, make it: `gws calendar calendars insert --json '{"summary":"Lessons","timeZone":"<time_zone in settings.md>"}'` (without the time zone it gets UTC). The same for **No lessons**, where days off go. If one of those names is already there, ask whether to use it. If its `timeZone` isn't the one in `settings.md`, that is fine: each lesson carries its own.
2. Ask which other calendars should block a lesson time. Their main one does by default. If they put other lessons or plans in the Lessons calendar by hand, those don't block a time: say so.
3. Add this inside the block between the two `---` lines of `settings.md`, with the real full path, in place of the comment that says there is no calendar section. Keep `connector: off` for now: with `gws` there, the plugin starts to sync seconds after you save.

   ```yaml
   calendar:
     connector: off
     account: <the full path of FOLDER>
     lessons_calendar: Lessons
     days_off_calendars: [No lessons]
     busy_calendars: [primary]
     all_day_blocks: [primary]
   ```

4. `bb lessons calendar sync --dry-run` lists what it would do and changes nothing. It works while the connector is off. Say in one line what will be added. It doesn't look for doubles, so read their calendar again for those days (the command is in [look.md](look.md)). If they already put one of these lessons in by hand, say that it will show twice, and name which. Wait for a yes. Then change `connector: off` to `connector: gws`, and check with `bb lessons calendar status` and `bb lessons setup`.
5. Lessons they had put in by hand: after the sync, offer to delete those events, with a list of each one's day, time and name. Delete only the ones they say yes to, one by one, and never anything else in their calendar. At that time there are two events now, and only theirs may go: get it with its `extendedProperties` and check that there is no `lessons_app` in it (the plugin's own have that), and that it has no guests. Then:

   ```sh
   GOOGLE_WORKSPACE_CLI_CONFIG_DIR="$FOLDER" gws calendar events delete --params '{"calendarId":"<id>","eventId":"<id>","sendUpdates":"none"}'
   ```

## If Google asks again later

The page then says the calendar is not signed in. Do the second stop again; the file is still there. Google may end a sign-in after a while; how long this kind lasts is not known yet. Always ask for the whole list of permissions again, or the others are lost.

## Mail and Drive too, if they ask

Lessons doesn't need this. Google's own tool, `gwscli`, lets their AI read mail, Drive and Docs. Follow https://developers.google.com/workspace/guides/workspace-cli-agent-setup.md.txt with these changes:

- Skip its step 2: use a copy of `client_secret.json` from the folder above, and keep the original.
- Its sign-in link can take 40 seconds to appear. Say so.
- Never run `gwscli auth logout` or `gwscli auth reset`: that may end the calendar sign-in too.
