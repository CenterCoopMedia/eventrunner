### Fixed

- Problem report emails ("We received your report" and the operator alert)
  send again. The console created its default Firebase app only when no app
  existed, and the report intake's per-client app stopped that (#1512).
