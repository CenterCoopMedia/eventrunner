### Fixed

- My schedule, sign-in and ticket pages no longer wait without an end when the security check does
  not load, for example after a time with no signal. The page tries the check again by itself. When
  the server refuses a request because the check was stopped, the page says so and what to do (#634).
