### Fixed

- The deploy guard, the security rollout and client decommission now repeat a GitHub request after a
  server error, no answer or a rate limit, through the shared retry policy. A dispatch or
  other POST repeats only after a rate limit, so it cannot start a second run. A GitHub App token
  request repeats in every caller. A rate-limited request waits until GitHub's Retry-After or
  rate-limit reset; when that is longer than the caller's retry waits, it fails at once instead. (#1807)
