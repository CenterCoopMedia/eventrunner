# ofj-erretry report: eventrunner #1807 class D

From: ofj-erretry (ofj-erretry), officejawn, ~/ofj-workers/ofj-erretry

## State

- PR: https://github.com/CenterCoopMedia/eventrunner/pull/1840 (head 5e60692734bf563dbaadb8773820665414840e4f, Refs #1807).
- Local tests: `node --test "console/functions/src/**/*.test.cjs" "scripts/**/*.test.cjs"`: 1859 pass, 0 fail.
- Review round 1 (local, nontrivial, codex gpt-6.1-terra xhigh; Kimi unavailable): 2 P2, both fixed in 5e60692. verify-fixes passed.
- `jawn-ops pr review 1840` ran a new review at sensitive risk (codex gpt-6.1-sol xhigh): 1 new P2. Receipt: ~/.local/state/jawn-ops/pr-review/centercoopmedia/eventrunner/1840/review-2195395530.txt

## Open question for the coordinator

Two findings conflict:

1. Round 1 P2 (fixed): a Retry-After wait inside retryHttp could pass the mailer's 30-second deadline when Postmark answers 429 with Retry-After. Fix: the caller's backoff always sets the wait.
2. pr review P2 (new): a GitHub 403 with Retry-After: 60 is now repeated after 1-5 seconds. GitHub's REST guidance says to wait for Retry-After; repeated blocked requests risk an integration ban. The base code did not repeat a 403.

Recommendation: honor Retry-After as the minimum wait only for a 403 with Retry-After (GitHub secondary limit). A 429 keeps the caller's backoff, so the mailer stays inside its deadline. Risk: Cloud Function GitHub callers (build dispatch, deployments view, scheduled dispatch) could sleep about 60 seconds inside a request. Alternative: drop the 403 retry (base behavior) and keep only the 5xx/429/transport retries.

## Not moved onto retryHttp (listed in the PR body)

- `.github/workflows/email-reconcile.yml`, `report-outcome.yml`: shell `gh api`; steps fail closed.
- `actions/github-script` steps in ci.yml, pages.yml, no-ai-attribution.yml.
- `console/functions/src/workflowDispatch.cjs` dispatch POST: a repeated dispatch starts a second run.

## Process questions

- `jawn-ops pr review` failed the first time (exit 3: "the reviewed worktree has no accepted review of this exact snapshot"), although the author worktree held an accepted verify-fixes pass. The second call ran a fresh review at sensitive risk instead of the requested nontrivial. Question: should pr review publish a verify-fixes pass, and why was the risk raised?
- Test setup: after the root `npm ci`, console/functions/node_modules/shared was a stale vendored tarball (no `./idempotency` export). `node scripts/prepare-functions.cjs` then `npm ci` fixed it; the lockfile integrity changes were reverted before commit.
