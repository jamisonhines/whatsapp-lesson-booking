---
# Your lessons settings. The Lessons page reads this block between the two
# --- lines. A line starting with # is a note for you and changes nothing.
# Change the values to yours (the Settings tab on the Overview changes most of
# them, and keeps your notes). A bad value shows one plain problem line on the
# Lessons page, and no bookings or prices, until it is fixed.
#
# The text under the closing --- line is your own rules: the AI reads it whole
# every time it writes a draft, and so does the Agent. Replace the examples
# there with your own (what the price includes, how you take payment).

# name: your first name, as clients know you. Drafts are written as you, and a
# client's calendar link says "lesson with <name>".
name: Alex

# place: where you teach (a resort or town). Used in drafts, as the place of a
# calendar event that has no meeting point, and in a new WhatsApp group's name.
place: Snowpeak

# time_zone: the time zone every lesson date and start is in, written like
# Europe/Zurich or America/Denver (a "tz database" name). Leave it out and the
# Mac's own time zone is used; it is needed once the calendar is on.
time_zone: Europe/Zurich

# currency: the 3-letter code of the money you charge in, like USD, EUR, CHF.
# Another one only changes the label: no price is converted.
currency: USD

# lesson_minutes: how long one lesson is, in minutes (5 to 600), unless it has a
# length of its own. Change it on the Settings tab: that lets the lessons you
# already have keep their length. Changed here by hand, they all get the new
# one, and Google emails the clients with a calendar invite.
lesson_minutes: 120

# starts: when your lessons usually start, in 24-hour hh:mm, in quotes. A lesson
# at another time ("Another time" on its card) takes the starts it overlaps.
# Lessons you already have stay where they are when you change these.
# Starts must be at least lesson_minutes apart. Leave a gap for lunch by
# leaving that time out. Examples:
#   2-hour lessons:  lesson_minutes: 120  starts: ["09:00", "11:00", "14:00"]
#   1-hour lessons:  lesson_minutes: 60   starts: ["09:00", "10:00", "11:00", "13:00", "14:00", "15:00"]
#   30-minute ones:  lesson_minutes: 30   starts: ["09:00", "09:30", "10:00", "10:30", "11:00"]
starts: ["09:00", "11:00", "14:00"]

# prices: the price of one whole lesson (not per person), by how many people
# are on it. Each row starts at a number of lessons in the trip:
#   from_lessons: 1 is the row for a trip of 1 or more lessons (it must exist).
#   from_lessons: 3 is the row once the trip has 3 or more lessons (a discount).
# by_people is the price for 1 person, 2 people, 3 people and so on. Every row
# must have the same number of prices, and that number is the most people
# allowed on one lesson (here 4). Add or remove rows and prices to suit you.
# Requested and offered lessons count toward the trip; cancelled ones do not.
prices:
  - from_lessons: 1
    by_people: [120, 160, 200, 240]
  - from_lessons: 3
    by_people: [110, 150, 190, 230]

# confirm_hours: how long (1 to 720 hours) a calendar invite on an Offered
# lesson can wait for the client's Yes before its card turns amber. Nothing is
# cancelled or sent.
confirm_hours: 24

# one_day_per_week: two days of which you work only one in any week (Monday to
# Sunday). Once a lesson on one of them is Booked, Done or Paid, the other is
# blocked that week; Requested and Offered lessons do not block it. prefer is
# the day auto drafts offer first when both are open. Take the # off the three lines to use it.
# one_day_per_week:
#   days: [mon, fri]
#   prefer: mon

# auto_drafts: replies written for you when a client messages, never sent. See
# "Auto drafts and how they learn" in the plugin's README.
auto_drafts:
  # on: true turns auto drafts on. No reload needed.
  on: false
  # quiet_minutes: how long (1 to 60) a client must be quiet before a draft.
  quiet_minutes: 2
  # files: a path under this folder, or a full path that starts with /. voice is
  # an optional file of your own about how you write; take the # off to use it.
  files:
    # voice: ../notes/voice.md
    teaching: ai/teaching.md
    learned: ai/learned.md
  # study_skip: names or numbers, in quotes, that the one-time study never
  # reads, like ["Ben Jones"].
  study_skip: []

# health_check: once a day, a test run of sending on each Mac (it never presses
# Send). See "Daily health check" in the plugin's README.
health_check:
  # on: true turns it on. No reload needed.
  on: false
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

# repair: when the daily check finds sending broken, an AI fixes the plugin's
# code by itself, checks the fix and puts it live. It never presses Send.
# Needs health_check on. See "The repair AI" in the plugin's README.
repair:
  # on: true turns it on. No reload needed.
  on: false
  # repo: the folder bb loads this plugin from (a git checkout).
  repo: ~/Projects/bb-plugin-lessons
  # per_day: at most this many repairs a day (1 to 3).
  per_day: 3
  # tell: push (a phone notification when you must act) or notices (Notices only).
  tell: push

# calendar: there is no calendar section here, so Google Calendar sync is off.
# Adding one turns it on: see "Google Calendar" in the plugin's README for the
# lines to add.
---

# My own rules

- The price includes the lesson only. Lift pass and rental are not included.
- I take cash or bank transfer, paid at the end of the last lesson.
- Kids under 6: ask me before offering a lesson.
