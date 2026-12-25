### Fixed

- Save a second scan of a ticket that comes hours later on a phone without a network. The server
  decides the event day, so a check-in on the second day is no longer lost when the phone's clock
  is wrong (#2769).
- Warn on that phone each time it saved the same ticket before, also after more than 20 hours (#2769).
