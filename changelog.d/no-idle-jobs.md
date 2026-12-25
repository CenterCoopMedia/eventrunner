### Changed

- A change to the console team starts the team sync at once. Before, a sync ran every
  15 minutes, with or without a change. A sync that fails still runs again every 15 minutes
  until it succeeds, and one sync runs each day without a change.
- The check for missing emails reads only the reports closed since its last clean run, and
  all reports of the last 30 days once a day. It still runs every 10 minutes.
- The public announcement is written only when it changes, the ticket queue run reads the
  Stripe connection once, and the status page of a request stops reading in a hidden tab.
