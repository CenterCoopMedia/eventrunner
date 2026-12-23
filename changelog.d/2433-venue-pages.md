### Changed

- From the day before the event until it ends, a signed-in person with a ticket
  or a registration gets My schedule, session pages, My tickets, the program,
  their saved sessions and their tickets while the page is idle. These pages
  then open with no signal while the site stays open in the browser. My tickets
  shows the ticket code and the time it was saved. No ticket is stored on the
  phone, so after the tab closes the ticket needs a signal again. Save-Data and
  2G connections download nothing early (#2433).

### Fixed

- A page whose code did not load says that there is no connection, and loads by
  itself when the signal is back. It offered a reload that loses the whole site.
