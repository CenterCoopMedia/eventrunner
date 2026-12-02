### Fixed

- Keep the public page from dropping about 52 px when the header and home ticket button appears. The deploy and the site publisher now write the ticketing provider into the site snapshot: Eventbrite, manual and no-provider sites draw their button on the first paint, and Stripe sites hold its place until the catalog check confirms a published catalog (#1580).
