### Changed

- From the day before the event until it ends, a signed-in person with a ticket
  or a registration gets the code of My schedule, a session and My tickets, and
  their saved sessions, while the page is idle, so these pages open with no
  signal. Save-Data and 2G
  connections download nothing early (#2433).

### Fixed

- A page whose code did not load says that there is no connection, and loads by
  itself when the signal is back. It offered a reload that loses the whole site.
