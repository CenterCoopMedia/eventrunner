### Fixed

- The deploy guard, the security rollout and client decommission now repeat a GitHub request after a
  server error, no answer or a secondary rate limit (403 with Retry-After), through the shared retry policy. A dispatch or
  other POST repeats only after a rate limit, so it cannot start a second run. A GitHub App token
  request repeats in every caller. (#1807)
