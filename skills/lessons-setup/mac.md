# WhatsApp and sending

Both are about one Mac: it has the WhatsApp desktop app, linked to the user's phone, and bb. Before you start, see that WhatsApp is on this Mac (`ls -d /Applications/WhatsApp.app`). Then read "WhatsApp: read this first" in the plugin's README and tell the user in a few short lines what it says about the risk. Go on only after their yes. After a no, go to step 2 and don't bring it up again.

The plugin's folder is `rootDir` in `bb plugin list --json`, in the entry with id `lessons`.

## WhatsApp: see client chats

1. Check that WhatsApp is installed and open. If it isn't: App Store, WhatsApp, then link it with the phone (Settings, Linked devices).
2. `bb machine list` gives the Mac's id. Set it with a short name of one or two words (MacBook Air), then reload:

   ```sh
   bb plugin config lessons set readMacs '<id>=<name>'
   bb plugin reload lessons
   ```

   The reload may answer `needs-configuration` and that Lessons isn't set up yet: that is normal until the page is made.
3. `bb lessons setup`. If it finds no chats, first open WhatsApp (`open -a WhatsApp`) and ask whether their chats show there. A QR code means it still has to be linked: step 1. If the chats show, or if it says they can't be opened, open the settings page:

   ```sh
   open 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
   ```

   > **Your turn.** I opened a Mac settings page called Full Disk Access. Turn on the switch next to **bb**. This lets me read your chats on this Mac. If bb is not in the list: the **+** under it, Applications, bb.

   If the Mac asks to quit and reopen bb, they do that and then say "continue my setup".
4. Check again. Don't read any chat yet: that is step 3 of the setup, after its own yes.

## Sending: messages go out from the page

WhatsApp must work first. A small app on this Mac, Lessons Sender, presses Send after the user taps Send on the page. Never before.

1. `xcode-select -p`. If it fails, run `xcode-select --install`.
   > **Your turn.** Your Mac asks to install Apple's tools. Click **Install** and agree. It takes some minutes.
2. Ask for a chat to test with, never a client: a second number of their own is best (the daily check can use it too), else a friend or someone at home who knows about the test. Not WhatsApp's chat with themselves: the link to it opens WhatsApp's settings.
3. Install it so that it can send to that one chat only. From `sender-app` in the plugin's folder:

   ```sh
   /usr/bin/python3 -I -B install.py --allow <number with country code, no +>@s.whatsapp.net
   ```

4. Two switches, one at a time. Open each page yourself:

   ```sh
   open 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
   open 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
   ```

   > **Your turn.** Turn on the switch next to **Lessons Sender**. It lets the app press Send for you.

   If it isn't in the list: the **+** under it, then Cmd+Shift+G, `~/Applications`, Lessons Sender. After the Full Disk Access switch it can take 5 minutes before the app notices: wait, then check with `bb lessons setup`.

5. Make a booking for the test chat, then `bb lessons send-test <booking id> <Mac name>`: it does everything except press Send. Say first that WhatsApp will move by itself for a moment, and that they shouldn't touch the Mac until it is done. If it says it is not allowed to send to this chat, WhatsApp keeps that chat under another id: the message names it. Run `install.py allow <that id>` (running `--allow` again changes nothing), then test again.
6. When that passes, write a short draft in the test booking.
   > **Your turn.** Open the test booking and tap **Send**. Did it arrive?
7. Only then ask: "May it send to any client, when you tap Send?" After a yes: `install.py allow-all`. Ask once about groups: after a yes, `install.py allow-groups`, and `install.py allow-create` if it may also make groups (test that with `bb lessons group make-test`, which never presses Create).

Keep the test booking: the daily check can use it when it is a second number.
