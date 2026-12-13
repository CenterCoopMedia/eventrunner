### Fixed

- A deploy no longer fails on one temporary answer from a Google API. Every Google API call that firebase-tools makes during a deploy (functions, invoker IAM, hosting, rules, indexes and the functions inventory), and the console report check's sign-in calls, now retry a 429 or 5xx up to five times over 30 seconds and then fail with the last status and Google's message. Any other 4xx still fails at once (#1950).
