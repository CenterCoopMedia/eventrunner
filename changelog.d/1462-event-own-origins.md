### Fixed

- Event functions and Storage media now accept requests from every address
  Firebase Hosting serves the event on: the site's `web.app` and
  `firebaseapp.com` addresses and the origin of `EVENT_PUBLIC_URL`. Before,
  only origins listed by hand in `EVENT_ALLOWED_ORIGINS` were accepted, and
  three client sites' `firebaseapp.com` addresses were missing, so error
  reports and other calls from those addresses were blocked (#1462).
  `EVENT_ALLOWED_ORIGINS` now lists only extra addresses.
