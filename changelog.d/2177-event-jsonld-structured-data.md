### Fixed

- Public route HTML no longer emits an `Event` JSON-LD block when `name`,
  `startDate`, or a valid `location` (a physical `PostalAddress` or an
  `https://` `venue.onlineUrl`) is missing (#2177). Complete events now emit
  `eventAttendanceMode` (`Offline`, `Online`, or `Mixed`), `eventStatus`
  (`EventScheduled` on open, non-archived sites), `offers` from the published
  Stripe ticket catalog, and `performer` from approved `speakers_public`
  records.
