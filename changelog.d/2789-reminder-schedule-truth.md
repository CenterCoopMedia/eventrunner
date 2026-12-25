### Fixed

- Scheduled reminders use the current event settings in the preview, the
  approval and the send. A venue that staff corrected a minute ago is in the
  preview, and the approval covers it (#2789).
- When a scheduled reminder pauses because the event details or the wording
  changed, the site's Owners get an email with a link to approve it again, on
  a site that sends its operator notices by email. Before, only the operator
  got it. A refused email goes out again an hour later (#2789).
- After the last reminder day, a change no longer pauses the schedule or tells
  anyone to approve it again (#2789).
- The Scheduled reminders page keeps the count of the last reminder day that
  sent any after a later check has nothing to send. It no longer says "sent 0
  emails" an hour after a reminder went out (#2789).
- The email log says that it is unavailable when the event settings cannot be
  read. The page waited without an answer (#2789).
