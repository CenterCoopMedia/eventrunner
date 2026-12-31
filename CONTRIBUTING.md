# Contributing

Thanks for wanting to help. This is the public platform repo. The live Collaborative Journalism Summit site stays in `jamditis/cjs2026` and is not the place to send platform PRs.

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Reports go to info@eventrunner.org.

## Where to start

Pick the path that matches what you are doing. If you are not changing code, you probably want [Discussions](https://github.com/CenterCoopMedia/eventrunner/discussions) or the [wiki](https://github.com/CenterCoopMedia/eventrunner/wiki), not a pull request.

| You are… | Do this |
|---|---|
| An attendee who cannot sign in, find a session, or open materials | [Q&A](https://github.com/CenterCoopMedia/eventrunner/discussions/new?category=q-a) |
| Event staff stuck in the CMS, schedule, or speaker tools | [Q&A](https://github.com/CenterCoopMedia/eventrunner/discussions/new?category=q-a) |
| An organization that wants CCM to run your event | [General](https://github.com/CenterCoopMedia/eventrunner/discussions/new?category=general) or email info@eventrunner.org |
| Reporting a bug in the shared product | [Bug form](https://github.com/CenterCoopMedia/eventrunner/issues/new?template=bug.yml) |
| Asking for a product change | [Feature form](https://github.com/CenterCoopMedia/eventrunner/issues/new?template=feature.yml) |
| Sending code or docs | Open or link an issue, then a pull request |

If CCM is operating the event site for you and the problem is access, content, or your specific deployment, email info@eventrunner.org. That is support, not a public ticket.

## Contribution policy

We take:

- Bug fixes with a failing test when one can exist
- Features that match the [roadmap](docs/ROADMAP.md) or have a linked, accepted issue
- Docs, wiki corrections, and accessibility fixes
- Repro cases that do not include real attendee or client data

We will bounce:

- Hardcoded event names, cities, hex colors, or domains
- Personal infrastructure (hostnames, chat IDs, personal emails, private operator adapters)
- Secrets, live-project credentials, or real PII in tests, fixtures, screenshots, or logs
- A second queue. `ticket_sync_queue` is the only queue in the system
- Features already cut from v1 (video generator, bulk broadcast, social feeds, speaker chat) unless a linked issue reopens the case. Sponsor invoicing was reopened by #208.
- Drive-by refactors with no product change

The [governance](GOVERNANCE.md) note is the short version of who decides.

## Dev setup

1. Fork and clone this repository.
2. Run `nvm use` to select Node 22.23.5 (`node -v`). Other supported releases are Node 22.23.5 or later in 22.x, Node 24.22.3 or later in 24.x, and Node 26.15.1 and later. The Cloud Functions runtime pins Node 22, so `functions/package.json` declares `"node": "22"` and npm warns (`EBADENGINE`) on newer majors.
3. From the repo root:

```bash
npm run prepare:functions   # packs packages/shared into functions/vendor/ — required before install
npm install
npm run lint
npm test
npm run test:rules   # needs Java 25+ for the Firebase emulators
```

The Firebase CLI is `firebase-tools` 16, a root devDependency, so `npx firebase` and `npm run firebase -- …` run the pinned version. Version 16 does not start the emulators on Java below 25. Local runs keep the emulator files in `~/.cache/firebase/emulators-eventrunner`, so a project with another `firebase-tools` version does not delete them. Start emulators with `npm run firebase -- …`: `npx firebase` uses the folder that all projects share. `FIREBASE_EMULATORS_PATH` sets another folder.

No `.env` and no cloud credentials are required for any of these — `test:rules` starts local Firestore and Storage emulators against a `demo-*` project id.

`apps/web` has its own vitest suite (`npm run test -w apps/web`) and its own dev loop against the Functions/Firestore/Auth emulators — see [apps/web/README.md](apps/web/README.md) for the full commands, including the Playwright-driven sign-in smoke test (`scripts/dev/login-smoke.mjs`).

## How to send a change

1. Search issues and the [project board](https://github.com/orgs/CenterCoopMedia/projects/2). The **What this is** column is the plain-language version of each title.
2. Open an issue first if the change is more than a typo. Use the form that matches the work.
3. Branch from `main`. One logical change per branch.
4. Add or update tests next to the code (`*.test.cjs` beside the module).
5. For a behavior change, add one file under `changelog.d/` using the
   [fragment format](changelog.d/README.md). Name it `<issue>-<short-slug>.md` and describe the
   change for someone reading the release notes. Pure refactors and test-only changes need none.
   For a change that an event organizer can see or turn on, also
   [tell organizers about it](#tell-organizers-about-a-feature).
6. Fill in the pull request template, including how you verified the change.
7. Sign off each commit (`git commit -s`) under the [Developer Certificate of Origin](https://developercertificate.org/).

### Sign your commits (DCO)

Every commit needs a `Signed-off-by` trailer:

```
git commit -s -m "Fix schedule timezone rollover"
```

That adds a line to the commit message — `Signed-off-by: Your Name <you@example.org>` — using the name and email from your git config. It is not a CLA and nobody countersigns it; by adding it you are personally certifying the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change or otherwise have the right to submit it under this project's license, and that you understand it is public and permanently recorded with your contribution.

Forgot on a commit that is not pushed yet: `git commit --amend -s`. Forgot on several: `git rebase --signoff <base-branch>` rewrites every commit on your branch to add the trailer, then force-push your branch (never `main`).

**CI enforces this.** The `dco` job in `.github/workflows/ci.yml` walks every non-merge commit in the pull request's range and fails if any is missing the trailer — `node scripts/check-dco.cjs <base-sha> <head-sha>`, credential-free, so it runs identically on a fork PR. A PR failing only the DCO check does not need new code: sign off the existing commits as above and push.

### Shared package

`packages/shared` is CommonJS first. Add a `.mjs` re-export shim next to every new `.cjs` module.

### There is exactly one queue

`ticket_sync_queue` is the only queue in this system, and it is not a precedent. It exists for one reason the code cannot work around: the ticketing provider's own read APIs are eventually consistent, so an order a webhook announces is often not readable yet. It is scoped to `functions/src/ticketing/`, capped at six attempts, and raises an operator alert when it gives up — nothing is ever dropped silently.

Everything else sends, writes, or fails in the request that asked for it. Email in particular has no queue: a managed provider owns retry and pacing ([ADR 0001](docs/adr/0001-event-platform-v1.md), decision 7). A pull request that adds a second queue, a scheduled retry collection, a "pending work" document set, or a drain function needs an ADR first — say what makes the work impossible to do inline, and why a provider or a trigger cannot do it. See [ADR 0001](docs/adr/0001-event-platform-v1.md), decision 7 and the rejected option of porting the queued email machinery.

Scheduled reminders are the one timed sender, and [ADR 0006](docs/adr/0006-scheduled-reminders.md) is why they are not a queue. Each run works out what is due from the schedule settings and the clock. Its ledger records only what was sent, and no run reads it to find work. It sends through the same paths as a staff send. A change that stores work for a later run, or retries a failed send in the background, needs a new ADR.

### Accessibility

UI changes need a keyboard path and visible focus. If you change a flow that attendees or staff use, say how you checked it (keyboard, zoom, or a screen reader). Do not rely on color alone.

The full interface bar — accessibility, typography, color tokens, motion, and microcopy — is [docs/interface-guidelines.md](docs/interface-guidelines.md). UI pull requests are reviewed against it.

## Tests

| Command | What it covers |
|---|---|
| `npm run lint` | ESLint over every workspace, including the hex-literal ban (ADR 0001, decision 10) and `react-hooks/rules-of-hooks`. It refuses a new raw timer, and a new comment with a ruling, review finding, date or issue number. `eslint-suppressions.json` holds the number of old ones in each file; after you remove one, run `npx eslint . --prune-suppressions` |
| `npm test` | `packages/shared`, `functions`, `console/functions` and `scripts` unit tests (Node `--test`, fakes — no emulator) |
| `npm run test:rules` | Firestore and Storage security rules on the Firebase emulators |
| `npm run test -w apps/web` | `apps/web` component/context/lib unit tests (vitest + Testing Library, jsdom — no emulator) |
| `npm run build -w apps/web` | Production build of `apps/web`; credential-free with dummy `VITE_FIREBASE_*` values |
| `npm run test:e2e` | Playwright end-to-end suite (OTP sign-in, CMS edit → publish → public, speaker invite → accept → wizard, ticket claim → approved → bookmark, browser installability of the default manifest and app icons) against the full Firebase emulator suite, seeded from the synthetic demo fixture — see [`e2e/`](e2e/) |
| `./gitleaks detect --source .` | Secret scan (`.gitleaks.toml`) — CI downloads and checksum-verifies the gitleaks CLI directly rather than a marketplace action, so it stays credential-free on a fork PR (an org-repo license secret is not something a fork PR could ever have) |
| `node scripts/build-pages.cjs --check` | The committed documentation site under `docs/docs/` matches a fresh render of the source Markdown — see [scripts/README.md](scripts/README.md) |
| `node scripts/check-dco.cjs <base> <head>` | Every non-merge commit in the pull request's range carries a DCO `Signed-off-by` trailer — see [Sign your commits](#sign-your-commits-dco) |
| `node scripts/dev/login-smoke.mjs` | Live Playwright smoke test of the emailed-code sign-in flow against the Functions/Firestore/Auth emulators (dev tool, not run by CI) |

CI runs the trust checks and selected tiers on every pull request. Pushes to main and manual runs check the full hosted matrix. Fork PRs run on GitHub-hosted runners without credentials.

### Proportional CI

Pull requests run the trust checks (DCO and secret scanning) plus the smallest
path-selected tier. The repository-owned `scripts/ci/classify-changes.cjs`
classifier emits the selections; mixed changes take the union of their tiers.
A pull request runs that classifier from the base commit, so the pull request cannot replace the rules that select the security tiers.
The browser tests (`e2e`) run in the merge queue, not on each pull request, and
the queue cannot merge without them. A pull request runs them when it changes
them, or when it has the `run-e2e` label. After you add the label, push or
choose "Re-run all jobs".
The `CI gate` job is the stable aggregate check for branch protection. A job
that the classifier did not select is expected to be skipped. The gate runs
with `always()` and rejects cancelled or failed selected tiers. A cancelled
latest run must be rerun successfully before merging. The push to main runs
every tier and scans the full Git history for secrets. All tiers remain
credential-free.

### Local CI on operator machines

Run expensive checks on an operator machine before opening a PR. Use Node 22,
Java 25, and Playwright Chromium with its sandbox enabled. The runner packs the
shared package and installs the locked dependencies before testing. The emulator tests bind
to localhost and use synthetic data. Run them in an isolated checkout with no
production credentials. Keep concurrent emulator jobs on separate machines.

Commit the change and regenerate required output first. With a clean worktree
that contains its base commit, run:

```sh
node scripts/ci/run-local.cjs --base <full-base-sha> --report /tmp/eventrunner-ci.json
```

The runner selects the same tiers as Actions, records each successful check,
and refuses a receipt if the worktree changes during the run. Keep its output
and receipt with the task record. Push the tested branch, then publish the
receipt before creating the PR:

```sh
node scripts/ci/run-local.cjs --base <full-base-sha> --report /tmp/eventrunner-ci.json \
  --publish --repo CenterCoopMedia/eventrunner
```

The repository variable `LOCAL_CI_ACTOR_ID` identifies the trusted status
publisher by its numeric GitHub user ID. For a same-repository PR, Actions
checks the newest status on the exact head, with the full base SHA in its
context. The result must come from that publisher and be less than 24 hours
old. The verifier is read from the PR's base. Missing, stale, conflicting, or
untrusted results use the hosted checks. Fork PRs always use hosted checks.
An updated base or head needs a new local run. Main pushes and manual runs
always use the hosted matrix. Superseded PR runs are canceled.

GitHub still runs DCO, secret scanning, and the required `CI gate`. Branch
protection and review requirements stay in force. The local publisher is a
trusted operator attestation; it is not the independent credential boundary
tracked in [issue #259](https://github.com/CenterCoopMedia/eventrunner/issues/259).

### Merge queue

Each merge group is classified against its own base, which is the previous
entry's group commit or `main` for the first entry. It runs only the tiers its
own change selects. A merge group whose head tree equals the head tree of a
passed pull request run does not run its tiers again when that run passed
every job the group selects. A pull request run tests its head merged into its
target branch, so the tree compared is that merge commit's tree, which the
changes job's checkout step names. The tree includes the workflow files, so the
test inputs are the same. A pull request that used local results does not qualify.
`scripts/ci/tested-tree.cjs` holds the rule and is read from the group's base.
Any other merge group runs its selected tiers on hosted runners. DCO is not
run again, and the secret scan and `CI gate` always run.

A push to `main` runs every tier, less each tier that a run of its tree already
passed, when a merge-queue run passed that exact commit. A tier counts when one
successful merge-queue or pull request run of that tree passed all of its jobs,
with every e2e shard. The queue skips the tiers its changed paths do not
select, so the push still runs those; they back up the path classifier. A push
with no passed merge-queue run of its commit runs every tier. Each push to
`main` has its own concurrency group, so a newer push does not wait behind an
older one.

The documentation check validates local links and the Pages entrypoint's basic
metadata. Generated pages under `docs/docs/**` must also carry an SVG favicon,
canonical URL, and complete Open Graph and Twitter metadata. The built demo in
`docs/demo/**` remains outside that generated-page metadata rule until the demo
redesign in #109; its metadata is owned there. Root-page social metadata is
tracked in #105.

`docs/demo/**` is build output and is not committed. Do not rebuild or commit it
in a pull request. `.github/workflows/pages.yml` builds it with
`scripts/build-demo.cjs` on every push to `main` and deploys `docs/` with it to
GitHub Pages. Links into `docs/demo/` are checked only when a local build is
present; the Pages workflow checks them after its build.

`docs/docs/**` is generated output, not a place to edit. `scripts/build-pages.cjs`
renders it from the Markdown listed in `scripts/lib/pages-manifest.cjs`, and
`scripts/build-pages.test.cjs` fails the documentation tier when the committed
HTML has drifted from a fresh render — the same freshness rule
`apps/web/src/generated/**` lives under. Edit the Markdown, then run
`node scripts/build-pages.cjs` and commit both.

In this table, E2E runs in the merge queue, and on a pull request only as
[Proportional CI](#proportional-ci) says.

| Changed paths | Selected tier |
|---|---|
| Markdown, `docs/**` except `docs/demo/**`, handbook files, and issue/discussion templates | Documentation checks: local links, generated Pages HTML markup, and `docs/docs/**` freshness. `README.md`, `console/README.md`, `docs/index.html`, `docs/handbook/**` and five guides in `docs/` also select lint, because `npm run check:copy` reads them. `docs/ADMIN_GUIDE.md` and `apps/web/public/fonts/README.md` also select shared/functions unit tests, because a unit test reads each |
| Documentation generators (`scripts/build-pages.cjs`, `scripts/build-pages.test.cjs`, `scripts/lib/pages-*.cjs`, `scripts/lib/markdown-pages.cjs`) | Documentation checks, lint, the dependency audit policy, and shared/functions unit tests |
| `scripts/build-demo.cjs` or `scripts/build-demo.test.cjs` | Lint, the dependency audit policy, shared/functions unit tests, demo generator tests, and demo build hygiene: two identical builds and the demo bundle budget |
| The Pages site address (`scripts/lib/pages-site.cjs` and its test) | Documentation checks, lint, the dependency audit policy, shared/functions unit tests, and demo build hygiene |
| `apps/web/**` | Lint, the dependency audit policy, shared/functions unit tests (some read `apps/web`), web unit tests, web build, generated-content hygiene, demo hygiene, and E2E |
| `functions/**` | Lint, the dependency audit policy, shared/functions unit tests, rules emulators, and E2E |
| `packages/shared/**` | Lint, the dependency audit policy, shared/functions unit tests, web unit tests, web build, generated-content hygiene, demo hygiene, rules emulators, and E2E |
| `firestore.rules` or `storage.rules` | Shared/functions unit tests (some read the rules), rules emulators, and E2E |
| `tests/*.rules.test.js` | Lint and rules emulators |
| `console/web/**` | Lint, the dependency audit policy, web unit tests, web build, and console E2E |
| `console/functions/**` | Lint, the dependency audit policy, shared/functions unit tests, and console E2E |
| `console/firestore.rules` or `console/firestore.indexes.json` | Rules emulators |
| `console/tests/*.rules.test.js` | Lint and rules emulators |
| `console/firebase.json` | Web build and rules emulators |
| Workflows, tool configuration, package manifests or locks, Firebase configuration, `e2e/**`, `publisher/**`, other scripts, or an unrecognized path | Full matrix: documentation checks, lint, the dependency audit policy, shared/functions unit tests, web unit tests, web build, generated-content hygiene, demo hygiene, rules emulators, and E2E |

Changes that match more than one row run the union of the selected tiers.
The main branch protection rule requires the stable `CI gate` check.

`npm run test:e2e` needs Java 25+ (the same Firestore/Storage emulators `test:rules` uses) and a Chromium build Playwright can find. It never runs `playwright install` itself: point `PLAYWRIGHT_BROWSERS_PATH` at an existing install, or run `npx playwright install --with-deps chromium` once yourself first — `.github/workflows/ci.yml`'s `e2e` job does the latter, cached.

CI runs the full browser suite in six shards, split by measured spec duration ([`scripts/ci/e2e-shards.cjs`](scripts/ci/e2e-shards.cjs), where `SHARD_COUNT` sets the number), and the web unit tests in two. When only console code needs browser coverage, one emulator job runs the `console-*.spec.js` files. The CI gate requires every selected job to pass. To repeat one browser shard locally, run it with the count CI uses, for example `PLAYWRIGHT_SHARD=2/6 npm run test:e2e`; another count splits the files differently. To run the console specs, use `PLAYWRIGHT_CONSOLE_ONLY=true npm run test:e2e`. To run a second suite on the same machine, start it from another checkout: every emulator run picks free ports for the emulators and the dev server ([`scripts/dev/emulators.cjs`](scripts/dev/emulators.cjs)), and a variable such as `FIRESTORE_EMULATOR_PORT=8080` pins one. One checkout runs one e2e run at a time: `run-e2e.sh` and `tasks/director/capture.sh` refuse a second through [`scripts/dev/e2e-lock.sh`](scripts/dev/e2e-lock.sh), which needs `flock` (on macOS, `brew install flock`). For one web shard, run `npm run test -w apps/web -- --shard=1/2`.

The copy of `scripts/ci/classify-changes.cjs` on the PR's base branch selects the jobs. A change to that script takes effect for PRs based on the updated branch.

## Releases

Behavior PRs add a [changelog fragment](changelog.d/README.md). The release PR collects the
fragments into `CHANGELOG.md` and deletes the collected files. Tags, collection steps and what
a release includes are in [RELEASING.md](RELEASING.md).

Use theme tokens for colors. Hex color literals (`#336699`) are allowed in `functions/src/email/templates/**`, `functions/src/schedule/pdf.cjs`, `functions/src/pdf/kit.cjs`, `console/functions/src/emailLayout.cjs`, `packages/shared/src/operatorAlertLayout.cjs`, and `apps/web/src/generated/theme.css`.

## Tell organizers about a feature

In the same pull request, add `apps/web/src/admin/whatsNew/<short-name>.json` with `date`, `title`, `summary` and either `feature` (its key in `config/features`) or `to` (the admin page, such as `ticketing`); add `setup` when it needs something outside the switch, and `needs` (`team` or `stripe`) when an organizer cannot use the switch without the Event Runner team or Stripe tickets. A site that runs small events hides the entries for conference pages and switches by itself; add `"conference": true` to an entry for another page that only helps a conference.
Write for an event organizer: one or two plain sentences, no code terms and no issue numbers. An entry that small-event sites see too cannot say sponsor, ticket, attendee or another conference word; `AdminWhatsNew.test.jsx` names the word it finds. Every feature key needs one entry, and `whatsNewEntries.test.js` names a key that has none.

## Security

Do not open a public issue for a vulnerability. Use [private reporting](https://github.com/CenterCoopMedia/eventrunner/security) or see [SECURITY.md](SECURITY.md).

## Questions

- Product and "how do I": [Discussions](https://github.com/CenterCoopMedia/eventrunner/discussions)
- Handbook for attendees, staff, and clients: [wiki](https://github.com/CenterCoopMedia/eventrunner/wiki)
- Hosted-event support: info@eventrunner.org

### Required branch and connector checks

Every change to `main` must use a pull request. Branch protection applies to administrators,
blocks force pushes and deletion, requires an up-to-date `CI gate`, and requires resolved
review conversations. Do not bypass or disable these rules to land a repair.

The connector bot reviews pull requests separately from CI. Inspect its completed review,
fix verified findings, run the affected checks, push the fixes, and resolve only completed
conversations. Check the final diff before merging. Use a focused review when a later fix
changes behavior that the completed review did not cover.

GitHub Actions does not poll for connector reviews. The required `CI gate` and resolved
review conversations remain enforced by branch protection.

When web source changes, regenerate the synthetic content with
`node scripts/generate-content.cjs --demo` and run its `--check` mode. Run
`node scripts/build-demo.cjs --check` to prove the demo builds, builds the same
twice, and fits its budget. Do not commit `docs/demo/`; it is build output. Regenerate documentation with `node scripts/build-pages.cjs` after source
Markdown changes. Sign off all repair commits with `git commit -s`.

Branch rules control Git operations. An administrator credential can still edit those rules.
Agents should use a separate identity with write access and no repository or organization
administration permission; keep rule administration with the human owner.
