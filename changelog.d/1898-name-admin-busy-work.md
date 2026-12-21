### Changed

- Every admin busy control names its work, such as "Deleting the session…",
  "Publishing pages…" and "Recording the payment…", instead of a bare
  "Deleting…" (#1898). Each holds one width from the press, and
  `npm run check:copy` now blocks a one-word busy verb anywhere in the web app.
