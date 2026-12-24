### Fixed

- When an event gets a new date while the email before its deletion is refused,
  the error list shows one open alert, for the new date (#2542).
- Two deletion runs at the same time no longer report a failure when one of them
  finished the work (#2501).
