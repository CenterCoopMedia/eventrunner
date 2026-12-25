### Fixed

- A new client site that uses spreadsheet tickets gets a ticketing event ID, as a
  Stripe site does. Before, its imported tickets had no event, so limits on what
  each ticket opens could not cover them (#1008).
