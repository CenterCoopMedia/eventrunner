### Changed

- Give private configuration values as secrets. The site builder reads
  `EVENT_SUPPORT_ADMIN_EMAILS`, `EVENT_PROJECT_OWNER_EMAILS` and the new
  `EVENT_ALERT_EMAIL` from secrets with no default. A run that needs a missing
  one stops before it changes anything and names it.
