### Fixed

- Problem report emails ("We received your report" and the operator alert)
  send again. The console created its default Firebase app only when no app
  existed, and the app the Functions SDK creates for a Firestore trigger
  stopped that (#1512).
