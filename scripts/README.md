# scripts

Operator tools. Every one of them runs against a Firestore emulator or a real project with
application-default credentials — none of them starts an interactive login, because they also run in
CI and over SSH where a browser prompt is a hang.

## Credentials

`scripts/lib/firebase-init.cjs` resolves credentials in one order, with no per-script variation:

1. `FIRESTORE_EMULATOR_HOST` — the emulator path; the Admin SDK needs no key.
2. `GOOGLE_APPLICATION_CREDENTIALS` — a credentials file. In CI it is the Workload Identity
   Federation file that `google-github-actions/auth` writes; there is no `FIREBASE_SERVICE_ACCOUNT` key.
3. `EVENT_GCLOUD_TOKEN` — short-lived Firestore access tokens from a saved `gcloud` login, with no
   key file. Set it to the service account to impersonate, or to `active` for the active gcloud
   account. Tokens stay in the script's memory. Storage needs a credentials file.
4. Application-default credentials already on the machine.

The project id always comes from `EVENT_FIREBASE_PROJECT_ID` (Tier A, `.env.example`). No script
hardcodes one.

Against the emulator:

```sh
npm run firebase -- emulators:start --only firestore --project demo-run-of-show
# in another shell
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
export EVENT_FIREBASE_PROJECT_ID=demo-run-of-show
node scripts/init-event.cjs --answers answers.json --admin ops@example.org --skip-branding
```

`npm run firebase -- emulators:exec --only firestore --project demo-run-of-show "<command>"` does the same in
one shot, which is how the scripts are smoke-tested.

## Landed

### `sweep-orphan-speaker-invites.cjs`

Removes invitation records left by earlier speaker deletions (#1123). From a checkout with
dependencies installed, set `CLIENT_PROJECT_ID` to one client's Firebase project ID and use
application-default credentials for that project.

```sh
EVENT_FIREBASE_PROJECT_ID="$CLIENT_PROJECT_ID" node scripts/sweep-orphan-speaker-invites.cjs --dry-run
```

The dry run needs Firestore read access (`roles/datastore.viewer`) and prints the orphan count.
After that client runs the hard-delete fix from #1119, an operator with `roles/datastore.user`
can run the same command with `--apply`. The apply command rechecks each speaker inside the
deletion transaction and writes the deletion count to
`data_migrations/speaker-invite-orphans-2026-11-19` as each batch commits. A retry after an
interruption retains that count. Once complete, a repeat apply skips the sweep. Deployment
does not run this command.

An invitation is eligible only when it names a valid speaker ID and the speaker document is
absent. Existing speakers, including those marked removed, keep their invitation records.

### `client-host-worker-version.cjs`

Records and restores the version of a client-host router Worker (#1125). It calls the Cloudflare
API with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, not Firebase credentials.

```sh
node scripts/client-host-worker-version.cjs capture <worker>
node scripts/client-host-worker-version.cjs restore <worker> <recorded version id> https://<host>/<mount>/...
```

`capture` prints the one version serving the Worker. `restore` deploys that recorded version at
100%, reads back the active deployment and requests each mounted base until it answers 200. The order of use is in
[docs/runbooks/event-mount-operations.md](../docs/runbooks/event-mount-operations.md).

### `prepare-functions.cjs`

Packs `packages/shared` into `functions/vendor/shared.tgz` (ADR 0001, decision 3) and copies the same
tarball to `console/functions/vendor/shared.tgz` (ADR 0007). It refreshes both
functions lockfiles and the root lockfile. CI and the functions predeploy hook of both
`firebase.json` files run it.

### `init-event.cjs`

Bootstraps a fresh deployment (issue #18). Writes the five `config/*` documents plus
`config/bootstrap` (`adminEmails` for operators, `staffEmails` for staff; issue #186), seeds the
fifteen default pages (§5.3) and their placeholder content
(§5.4), seeds the provider-aware privacy and terms templates (§5.5), uploads the neutral branding
placeholders, then prints the manual checklist (§5.6) and the launch-readiness table.

```sh
node scripts/init-event.cjs --answers client-answers.json --admin ops@example.org
node scripts/init-event.cjs --check          # launch-readiness gate; exits non-zero if unmet
node scripts/init-event.cjs --attest-auth    # record the manual Firebase Auth steps
```

| Flag | Meaning |
|---|---|
| `--answers <file>` | client answers JSON; without it the script prompts interactively (needs a TTY) |
| `--admin <email>` | first operator address, repeatable; wins over the answers file |
| `--staff <email>` | staff address (content, schedule, speakers, attendees), repeatable; wins over the answers file |
| `--force` | re-run against a project that already has `config/event` |
| `--check` | read-only launch-readiness check (the seven §5.1.1 rows) |
| `--attest-auth` | record that the manual Auth console steps are done, and refresh the still-seeded legal copy that describes sign-in |
| `--dry-run` | report every write without performing it |
| `--skip-branding` | do not upload the placeholder branding assets |
| `--seeded-threshold <n>` | how many seeded blocks `--check` tolerates (default 0) |
| `--template <file>` | seed a new, empty project from an event template (`export-event-template.cjs`); needs new dates and an `owner` in the answers file |

**Init exits 0 even with unmet readiness rows, by design** (§5.1.1): `legal.reviewRequired` is true
on every fresh deployment because init sets it, and clearing it needs an admin UI that only exists
after the hosting deploy a non-zero exit would have blocked. `--check` is the gate on going live;
`init` is the gate on nothing.

Init validates Tier A (`packages/shared/src/config/deploy.cjs`) before its first write: a missing or
invalid `EVENT_*` key is fatal, missing `VITE_*` keys warn (they gate the build, not the seed), and
under `FIRESTORE_EMULATOR_HOST` everything is a warning because the emulator is not a deployment.

**Re-running never clobbers a client.** A seeded document is refreshed only while it still carries
`seeded: true`; editing it in the CMS clears the flag and init leaves it alone from then on — even
under `--force`, which only relaxes the "this project is already initialized" refusal. Both
revisions are checked, so an unpublished editor draft protects its document too. Branding follows
the same rule in Storage: init stamps `metadata.seeded=true` on what it uploads and never overwrites
an object without that stamp. `config/*`
documents are skipped on re-run unless `--force`, and even then the fields another writer owns
(sender verification, the legal review flag, `announcedAt`/`archivedAt`, the auth attestation,
ticketing webhook stamps) are preserved. `config/bootstrap` is never reduced by a re-run: an
account an operator granted from admin Settings → Access stays granted. Nor is it quietly refilled:
on a re-run against an existing `config/bootstrap` the answers file's `adminEmails` and
`staffEmails` are not re-applied, so an address an operator removed or demoted on the Access page
stays where the operator put it. Only explicit `--admin` and `--staff` flags add on a re-run, and
the output names what was added. An address on both lists is stored as an operator only.

**A re-run also removes a block this release no longer seeds.** Seeding writes and refreshes; it
never deletes, so a block dropped from the defaults keeps drawing on every site an earlier release
set up — `hero__register_cta`, the old home page Register button, is the one this release drops.
A re-run deletes it in both revisions and names what it deleted in the output. The ownership rule is
the one above, unchanged: a document you have edited, or one you wrote yourself at the same id, is
kept and reported as kept.

The answers file is JSON:

```json
{
  "adminEmails": ["ops@example.org"],
  "staffEmails": ["desk@example.org"],
  "event": { "name": "…", "shortName": "…", "timezone": "America/New_York",
             "days": [{ "id": "day-1", "label": "Day one", "date": "2027-05-13",
                        "startTime": "09:00", "endTime": "17:00" }],
             "venue": { "…": "…" }, "sender": { "email": "hello@example.org" },
             "legal": { "operatorName": "…", "supportEmail": "…" },
             "social": { "handles": [{ "platform": "Mastodon",
                                       "url": "https://example.org/@event" }] } },
  "features": { "badges": true }
}
```

A site that runs only small events ([ADR 0012](../docs/adr/0012-organization-sites.md)) has an
`organizer` in place of a conference. `config/event` then holds only the site's settings, so
`event` takes `shortName`, `timezone`, `sender`, `legal` and `social`, and any other key is refused.
The site's name comes from the organizer:

```json
{
  "adminEmails": ["ops@example.org"],
  "organizer": { "name": "Example Press Club", "summary": "…", "website": "https://example.org",
                 "contactEmail": "hello@example.org" },
  "event": { "timezone": "America/New_York", "sender": { "email": "hello@example.org" },
             "legal": { "operatorName": "Example Press Club", "supportEmail": "hello@example.org" } }
}
```

Provider selection is deliberately NOT read from the file: it is Tier A
(`EVENT_EMAIL_PROVIDER`, `EVENT_TICKETING_PROVIDER`, `EVENT_OPERATOR_NOTIFIER`), and Tier A wins on
conflict (§2.2). An answers file that sets one gets a warning.

### `export-event-template.cjs`

Reads a past event's reusable setup into a reviewable template file (issue #328). It reads the
project in `EVENT_FIREBASE_PROJECT_ID` and writes nothing to it. The allowlist lives in
`scripts/lib/event-template.cjs`: theme choices, features, badges, selected `config/event` fields,
live pages and the content blocks on them. Anything not on the list stays behind, so a new collection
is excluded until someone adds it there.

```sh
node scripts/export-event-template.cjs --dry-run                      # the inventory; no file
node scripts/export-event-template.cjs --out past-event-template.json # refuses an existing file
node scripts/export-event-template.cjs --out t.json --page home --page faq
```

The inventory names every excluded collection with its size and reason, the carried feature switches,
the stored files to copy by hand (storage paths only), and the blocks to review: those that mention
the past event, name an email address or quote a person. Settings-built blocks (CONFIG_SEEDS) are
never exported; init builds them from the new answers. Apply the file with `init-event.cjs --template`
against a new project. Init re-checks the allowlist, the page rules and the inventory shape, so a
hand-edited file that carries `bootstrap`, a sender, a system page at a new route or an unknown field
is refused. It also refuses the source project, a project that already holds data or Auth accounts,
`--force`, dates not later than the past event, and a missing owner. An apply that stops part way
leaves `config/template` at `applying`; the same command resumes it.
`tests/event-template.rules.test.js` proves two projects stay isolated on the emulator.

### `seed-demo-event.cjs`

Seeds the public demo instance (§5.4, milestone issue #35): an explicitly approved historical
NC Local mock-up with eight selected sessions, public speaker affiliations and exact historical
partner roles. It includes no private contacts or attendee data. Registration and email actions
are disabled in static and seeded historical demos. Refuses a project id that is not a demo project —
either an exact `DEMO_PROJECT_ID` or a delimited `demo` component (`demo-run-of-show`, not
`democratic-media-prod`) — unless `--i-know-this-is-not-a-demo-project` is passed — the one thing this script must never do is
publish placeholder speakers on a client's live site. Idempotent on the same terms as init.

```sh
node scripts/seed-demo-event.cjs [--dry-run] [--force]
```

Existing demo projects require `--force` to refresh configuration, including
`config/event.historicalDemo`, which disables account and support email actions
in normal Hosting builds. Preview with `--dry-run --force`. The migration removes
only superseded Harborlight IDs that remain seed-owned, checking both CMS
revisions and speaker account, edit, invitation and slug protections. Retirement
requires `--force` and starts only after the replacement config, CMS collections
and speakers are written successfully. A plain run reports that retirement was
skipped; `--dry-run` previews what `--force` would retire. Speakers referenced by
remaining live or draft sessions are also protected.

### `generate-content.cjs`

Writes the five `apps/web/src/generated/*` files the web app renders on first paint (§2.4, §8.6).

```sh
node scripts/generate-content.cjs --demo                       # regenerate the committed snapshot
node scripts/generate-content.cjs --demo --check               # diff only; exits non-zero on drift
node scripts/generate-content.cjs --out "$RUNNER_TEMP/generated"   # deploy-time, out of tree
```

`--demo` reads the in-repo fixture (`scripts/lib/demo-event.cjs`) — no credentials, no network, so
fork PRs can run it. Reading a real project **requires** an output directory outside the checkout:
any `--out` (or `GENERATED_DIR`) path inside the repository is refused, because a client's content
sitting anywhere in the working tree of a public repo is one `git add -A` from being committed
(§8.6). The hygiene gate also runs as a unit test
(`scripts/lib/emit.test.cjs`), which fails if the committed snapshot is stale or has been
overwritten with anything other than demo data.

`seed-demo-event.cjs` and `generate-content.cjs --demo` read the same fixture, so the demo instance
and the committed snapshot cannot drift apart.

### `publish-site.cjs`

The entrypoint of the `site-publisher` Cloud Run job (§8.4 phase 5, issue #36): generate the
content snapshot from this project's published collections, build the web app against it, write
sitemap.xml/robots.txt/the web manifest into the built output, deploy hosting. It is the only
script here that normally runs inside a container rather than from a laptop —
`publisher/Dockerfile` is a packaging of this repository whose `ENTRYPOINT` is this file.

```sh
node scripts/publish-site.cjs             # what the job runs
node scripts/publish-site.cjs --dry-run   # print the plan, execute nothing
```

Configuration is the ordinary per-client Tier A environment, validated by the same
`validateDeployEnv` the deploy workflow uses, so there is one definition of "configured" rather
than a second that can drift. `PUBLISH_QUEUE_ID`, which `cmsPublish` passes as a per-execution
override, names the `cmsPublishQueue` row the terminal status is written back to; without it the
job publishes and writes no status, which is what makes a hand-started execution safe.

Exit codes name the stage — `2` configuration, `3` generation, `4` build, `5` hosting deploy,
`6` sitemap/robots/manifest — so `gcloud run jobs executions describe` is usually enough to
triage without opening the log. Setup, verification, and the rollback interaction:
`docs/DEPLOY_RUNBOOK.md` §9.

The sitemap/robots/manifest write (`scripts/lib/site-manifest.cjs`) is not a spawned step: it
reads this project's own `config/event`, `config/features`, `config/theme`, and every `cmsPages`
document — unfiltered, unlike the content snapshot, because a hidden page still has to be named in
robots.txt — straight through the same `db` handle the queue-status write already uses. Visibility
alone does not decide what is public: a system page's own feature flag (`features.schedule`,
`features.updates`, …) can be off while `visible: true`, and the attendee directory
(`Attendees.jsx`) additionally requires the viewer be signed in whenever
`features.publicAttendeeProfiles` is off — the default — so that route is excluded from the
sitemap and disallowed in robots.txt until an operator turns the flag on. The manifest lists two
raster app icons for purpose `any`, `app-icon-192.png` and `app-icon-512.png`. The `appIcon`
function serves them from the live `config/theme.logos.mark` (`functions/src/public/appIcon.cjs`),
so a new upload needs no deploy. The same step writes the fallback files the function redirects to,
`branding/app-icon-192.png` and `branding/app-icon-512.png` (`scripts/lib/app-icons.cjs`). When the
slot names an uploaded square PNG (`branding/{assetId}/{name}.png`, 512 to 4096 pixels), the job reads
it from `EVENT_STORAGE_BUCKET` over its public download URL and resamples it. In every other case the
committed neutral placeholders ship, and the log line `app icons: neutral placeholder: <reason>` says
why. An icon problem never fails the publish; only a failed file write does (exit `6`).

This job only runs when a CMS publish triggers it (`functions/src/cms/publisher.cjs`) — a fresh
deployment, and every ordinary code deploy, never runs it at all. `write-site-files.cjs`, below,
covers that other path with the same builders, so a site never goes without a sitemap and a robots
file between the first deploy and the first content publish.

### `prepare-hosting-shell.cjs`

The Hosting predeploy prepares the app shell for both workflow deploys and CMS-triggered publisher
deploys. Set the client Environment variable `EVENT_GOOGLE_SITE_VERIFICATION_FILES` to a JSON array
such as `["google123abc.html"]` when Google requires HTML file verification. The predeploy writes
each file with the content `google-site-verification: <file-name>`. Only `google*.html` file names
made from letters, numbers, underscores and hyphens are accepted; invalid config stops the deploy.
Leave the variable unset for clients that do not need it.

The same step writes `offline-policy.json`. `EVENT_OFFLINE_COPY=true` turns on the saved copies of the
public pages; an empty value or `false` turns them off, and any other word stops the deploy.
A build that phones cannot save, over the size limit or without open public pages, also turns them off.

### `write-site-files.cjs`

Writes sitemap.xml, robots.txt, and the web manifest from a generated content snapshot rather than
a live Firestore read — the ordinary code-deploy path's counterpart to `publish-site.cjs`'s Cloud
Run job. Both call the same builders in `scripts/lib/site-manifest.cjs`, so there is one source of
truth for what belongs in each file; only where the input documents come from differs.

```sh
node scripts/write-site-files.cjs --dist apps/web/dist --public-url https://example.org
node scripts/write-site-files.cjs --dist apps/web/dist --generated /tmp/generated --public-url https://example.org
node scripts/write-site-files.cjs --dist apps/web/dist --generated /tmp/generated --public-url https://example.org \
  --storage-bucket my-project.appspot.com
```

`--generated` defaults to the committed `apps/web/src/generated` (the demo's own source of truth —
`build-demo.cjs` calls this with no `--generated` for exactly that reason). `deploy-client.yml`'s
`build` job instead points `--generated` at the real, out-of-tree per-client snapshot
`generate-content.cjs` already wrote earlier in the same workflow run, right after `npm run build`
produces `apps/web/dist` from that same snapshot.

For a mounted event, the host owner merges the generated `Disallow` lines into
the wildcard group in the shared host's root `/robots.txt` and adds the event's
`Sitemap` line. The mounted file contains rules for that event's paths. The
client router serves the sitemap at `<mount>/sitemap.xml`.

The script also writes the two app icons, the same way `publish-site.cjs` does, from the snapshot's
`theme.logos.mark`. `--storage-bucket` names the bucket an uploaded square PNG is read from, over
its public download URL, so the workflow step needs no credentials; `deploy-client.yml` passes
`EVENT_STORAGE_BUCKET`. Without the flag nothing is fetched and the committed placeholder icons
ship, which keeps `build-demo.cjs` and the tests offline. A sitemap that exits `4` writes nothing,
the icons included.

`apps/web/src/generated/*.js` are Vite's own ES modules, not CommonJS, so they are loaded with
dynamic `import()` rather than `require()`. `cmsUpdates` has no generated-snapshot counterpart at
all (`Updates.jsx` reads it through a live Firestore listener, never the build-time snapshot — see
`scripts/lib/emit.cjs`), so update detail routes are always empty from this path; only the Cloud
Run publisher, which does have a live read, can list them. A generated snapshot's `theme` export is
also a projection with no `colors` field (they go to `theme.css` as RGB triples instead), so a
manifest built from it never carries `theme_color`/`background_color` — `buildWebManifest`'s
existing "only when configured" behavior doing the right thing with what this path can see.

### `build-demo.cjs`

Builds the public click-through demo and syncs it into `docs/demo/`, which GitHub Pages serves at
`demo/` under the site address (`scripts/lib/pages-site.cjs`), today
`https://eventrunner.org/demo/`. `docs/demo/` is build output and is not
committed: `.github/workflows/pages.yml` runs this script on every push to `main` and deploys
`docs/` with the result. The one script here that touches no
Firestore at all: it is `vite build` with `VITE_DEMO_MODE=1` and `--base` set to the site's demo
path (`/demo/` by default), run
against the committed historical demo snapshot, followed by `write-site-files.cjs` writing a real
sitemap.xml/robots.txt/manifest into the same output (public URL: the site's origin plus
`--base`) — so the published demo carries real ones, not only the neutral fallback Vite copies from
`apps/web/public/manifest.webmanifest`.

```sh
npm run build:demo                              # build + sync into docs/demo/
node scripts/build-demo.cjs --dry-run           # print the plan, execute nothing
node scripts/build-demo.cjs --base /x/ --out docs/preview
node scripts/build-demo.cjs --check             # build twice, compare, run the budget (CI)
```

`--check` writes nothing to the working tree. It builds into two scratch directories, fails if the
builds differ in any byte, and runs `scripts/ci/bundle-budget.cjs` on the result.

`scripts/dev/build-demo-at.cjs --rev <full-SHA> --out <dir>` builds the demo of another commit in a
temporary worktree, with that commit's own locked dependencies, and copies it to `--out`. The CI E2E
job uses it for the "before" side of the public demo screenshots
(`scripts/dev/capture-demo-visuals.mjs --base <SHA> --before <dir>`; `--after` defaults to
`docs/demo/`).

`VITE_DEMO_MODE` (read once, in `apps/web/src/lib/demoMode.js`) is what makes the output safe to
serve with no backend: HashRouter instead of BrowserRouter (GitHub Pages has no rewrites, and the
site-root `404.html` shim would belong to the docs site, not to this build), the Firestore client
taken offline before any listener attaches, the content overlay not subscribed at all (an empty
offline read would otherwise wholesale-replace the snapshot), App Check never initialized, sign-in
replaced with a "disabled in this demo" notice, and a standing demo banner. A normal client build
never sets the flag, so every one of those branches compiles away — `deploy-client.yml` and
`publish-site.cjs` are unaffected.

`GENERATED_DIR` is cleared for the child process: the demo is the committed fixture, never a
deploy-time export of a real client (§8.6). `--out` is refused outside the repository, because the
destination is deleted before the copy. The script commits nothing, and `docs/demo/` is ignored by
git.

### `build-pages.cjs`

Renders the documentation site GitHub Pages serves at `docs/` under the site address, today
`https://eventrunner.org/docs/`. The Markdown in this repository is the only
source; the HTML under `docs/docs/` is generated output and is committed.

The site address is one value, in `scripts/lib/pages-site.cjs`: an https origin and a path base.
This script, `build-demo.cjs`, and `check-docs.cjs` read it. `PAGES_BASE_URL` overrides the
committed default for one run, and `node scripts/lib/pages-site.cjs` prints the address in use.
This script also moves the hand-written pages listed in `scripts/lib/pages-public-files.cjs`
to that address: their canonical and social card URLs. `--check` fails when they name another
address. The Pages workflow reads the `PAGES_BASE_URL` repository variable; the switch to the
custom domain is in `docs/DEPLOY_RUNBOOK.md` §10.

```sh
node scripts/build-pages.cjs                    # write docs/tokens.css + docs/docs/
node scripts/build-pages.cjs --check            # compare only, write nothing
```

It also writes `docs/tokens.css`, the Pages site's scale and palette. Those values are not a copy:
they are resolved from `design/tokens/` through `scripts/lib/tokens.cjs`, the same generator that
writes `apps/web/src/generated/theme.css`, narrowed to the tokens the site uses. `docs/styles.css`
is the handwritten half — layout, devices, rhythm — and reads them by name. The token generator is
reached through `scripts/lib/shared-theme.cjs` rather than the bare `shared/theme` specifier,
because the documentation CI tier has no `node_modules` for the workspace link to live in.

`scripts/lib/pages-manifest.cjs` lists the public guides and their routes in `SECTIONS`. Engineering
documents remain on GitHub. `LEGACY_PAGES` keeps old documentation URLs useful with short,
unindexed handoff pages; those pages stay out of guide navigation and search.
`scripts/lib/markdown-pages.cjs` is a small dependency-free Markdown renderer that
escapes every character it takes from the source, so no document can inject markup into the site.
Relative links to other published documents become site routes; links to anything else in the
repository become GitHub URLs, and the build lists them.

`--check` is the freshness gate, and it works like `generate-content.cjs --check`: it fails on any
file whose committed bytes differ from a fresh render, on any unexpected file left in `docs/docs/`,
and on a `docs/tokens.css` that no longer matches `design/tokens/`. `scripts/build-pages.test.cjs`
runs it, so the documentation CI tier enforces it with the runner's Node and no `npm install`.

### `stage-pages.cjs`

Creates the website upload in `dist/pages` after the docs and demo builds. It copies only paths
allowed by `scripts/lib/pages-public-files.cjs`: public marketing pages, generated guides and
legacy handoff pages, website assets, and the built demo. Source records and evidence stay in
the repository. Video transcripts and font license notes are intentional downloadable assets.

The script refuses an incomplete page or demo build before replacing a previous staging
directory. It also refuses symbolic links. The Pages workflow uploads `dist/pages`; it never
uploads the source `docs/` directory. `scripts/stage-pages.test.cjs` runs in the documentation
CI job and checks both included assets and excluded source records.

### `dev/compare-public-site.mjs`

Captures every page in a client site's `sitemap.xml` (including language versions and a mounted base path) at 1440 and 390 px (full-page PNG, plus
the page text at 1440 px) and compares them with a saved capture. It lists each page whose text
or pixels differ and writes a side-by-side image for each (baseline, current, changed pixels in
red). Use it around a client deploy ([runbook §6](../docs/DEPLOY_RUNBOOK.md#6-verifying-the-setup)).

```sh
node scripts/dev/compare-public-site.mjs --url https://summit.example.org --out before/
node scripts/dev/compare-public-site.mjs --url https://summit.example.org --out after/ --baseline before/ --baseline-clock
```

It uses system Chrome (`CHROME=<path>`, otherwise Playwright's `chrome` channel) with the sandbox
on, and exits 1 when any page differs. From a root shell, where Chrome refuses its sandbox, set
`PW_TEST_CONNECT_WS_ENDPOINT` to a browser started as another user.

### `dev/check-public-site.mjs`

Runs in the GitHub-hosted **Demo build hygiene** job after the demo build. It checks the
marketing pages and guides at desktop, phone, and narrow widths in both display modes,
including local links, assets, schedule interactions, guide search, old engineering URLs,
reduced motion, and reading without JavaScript. Chromium keeps its sandbox enabled and
serves only allowlisted files from the checkout; external requests are blocked.

The job uploads full-page screenshots and `manifest.json` as **public-site-visual-evidence**,
including failure captures when a check fails. Rendered site and publication-tool changes
select this job without requiring the emulator suites. This script refuses local execution;
use the repository's hosted CI workflow for verification.

### `verify-sender-domain.cjs`

Wraps the configured EmailProvider's `verifySenderDomain()` as the onboarding checklist command
(§5.6 item 4, issue #9). The domain comes from `config/event.sender.email` unless `--domain` is
given. On a pass it stamps `config/event.sender.domainVerified/domainVerifiedAt` — this script is
the only writer of that pair (§1.3) — which clears the launch-readiness sender row.

```sh
EVENT_EMAIL_PROVIDER=postmark EMAIL_PROVIDER_API_KEY=… EMAIL_ACCOUNT_API_KEY=… \
  node scripts/verify-sender-domain.cjs
node scripts/verify-sender-domain.cjs --domain example.org --no-write
```

`webhook` and `console` expose no domain API. For those, `--attest` records an operator attestation
(`sender.domainVerifiedBy = 'operator-attested'`) after you have checked the relay's DNS yourself —
without it the launch-readiness sender row could never be cleared and a webhook deployment would be
permanently unlaunchable. A capable provider refuses `--attest`; its own check is the answer. A
definitive DKIM/return-path failure on the configured domain also CLEARS a previously stored
verification, so `--check` can never pass on a stamp that live DNS has just contradicted (an
inconclusive "unknown" result never clears it).

The verification gate is **DKIM + return-path**. SPF is reported for information only and never
decides the verdict: Postmark's Domains API deprecates the field and satisfies SPF through the
return-path CNAME, so there is no separate SPF record to publish (issue #93).

Exit codes: `0` verified (or the provider has no domain to verify), `1` not verified, `2`
misconfigured. Postmark reports domain state only to an **account** token, so
`EMAIL_ACCOUNT_API_KEY` is needed in addition to the server token; without it the provider reports
`unknown` rather than guessing.

### `check-mail-hosts.cjs`

Lists, for each built client site, whether the host of every address people write to can receive
mail: `sender.replyTo`, the three `legal` addresses and the organizer profile's contact address. It
writes nothing and prints setting names, never an address. Addresses typed into page content are not
checked. It reads the console project and each client project, so run it with credentials that can
read them all.

```sh
CONSOLE_PROJECT_ID=… node scripts/check-mail-hosts.cjs
```

Exit codes: `0` every address can receive mail, `1` one cannot, or a site could not be read. A DNS
lookup with no answer prints `unknown` and does not change the exit code.

### `dev/capture-specimen.mjs`

Captures the specimen book (`apps/web/src/pages/specimen/`) once per site style, display mode and
viewport width, so review evidence is a command rather than a script somebody writes again next
time.

It needs a served build. Either point it at a server you already started with `--base-url`, or give
it a built directory with `--dist` and it serves that itself on `--port` (default 8901) and stops
when it is done.

```sh
VITE_DEMO_MODE=1 npm run build -w apps/web -- \
  --base /demo/ --outDir /tmp/specimen-demo --emptyOutDir
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node scripts/dev/capture-specimen.mjs \
  --dist /tmp/specimen-demo --out docs/plans/evidence/specimen
```

| Option | What it does |
| --- | --- |
| `--out <dir>` | where the PNGs go. Required. |
| `--dist <dir>` / `--base-url <url>` | the build to open. Give one, not both. |
| `--styles <list>` | comma-separated style ids. Default: all six. |
| `--modes <list>` | `light`, `dark`, or both. Default: both. |
| `--widths <list>` | comma-separated widths. Default: `1440,390`. |
| `--only <section id>` | capture one section, for example `specimen-controls`. |
| `--scale <n>` | device scale factor. Default: 1. |
| `--port <n>` | the port `--dist` is served on. Default: 8901. |
| `--base-path <path>` | the path the build is served under. Default: `/demo/`. |

Each file is named `<style>--<mode>--<width>.png`, and a section capture adds the section id. The
book is a long page, so a full-page PNG at 1440 runs to about 2MB: `--scale 0.5` brings one under
1.5MB, and `--only` keeps a section capture small at full scale. A half-scale full-page capture is
not legible to a person, so the committed evidence is section captures at full scale and the
full set is what this script regenerates on demand.

A section capture brings its section into view, waits, and then hides everything the page fixes to
the viewport before it shoots, because the back-to-top control mounts on scroll and would otherwise
land in the middle of the picture.

It needs the `playwright` package and a Chromium binary through `PLAYWRIGHT_BROWSERS_PATH`. It
never runs `playwright install`: a missing browser fails fast with a message rather than reaching
for the network.

Exit codes: `0` ok, `1` the capture failed, `2` bad arguments, `3` no build at `--dist`.

### `dev/build-app-icons.mjs`

Draws the neutral placeholder app icons, `apps/web/public/branding/app-icon-192.png` and
`app-icon-512.png`, from the default mark's numbers (`PLACEHOLDER_MARK` in
`scripts/lib/app-icons.cjs`). The ground fills the square and the ring stays inside the maskable
safe zone. Nothing in the dependencies rasterizes SVG, so it draws the pixels itself and encodes
them with `node:zlib`, like `dev/build-og-placeholder.mjs`. The output is committed. The publish
scripts copy those bytes and never re-encode them, so `build-demo.cjs --check` stays byte stable.

```sh
node scripts/dev/build-app-icons.mjs           # write both files
node scripts/dev/build-app-icons.mjs --check   # compare pixels, write nothing
```

`scripts/lib/app-icons.test.cjs` fails when a committed icon no longer matches a fresh render, or
when `mark.svg` no longer holds the numbers the drawing uses. Running the script alone does not
clear the second failure. After a change to `mark.svg`, do these steps in order:

1. Update `PLACEHOLDER_MARK` in `scripts/lib/app-icons.cjs` to match the new `mark.svg`. If the
   shapes change, update `renderPlaceholderIcon` too.
2. Run `node scripts/dev/build-app-icons.mjs`.
3. Commit both PNGs with the change.

### `dev/build-social-cards.mjs`

Renders the Event Runner Badger identity from `design/brand/` SVG sources.
It writes the three 1200 by 630 share cards, the console and docs SVG and
32px PNG favicons, both 180px Apple touch icons, and the console 192px and
512px app icons. The card template keeps each surface's existing text.
All icons use `design/brand/badger-face.svg`; the app icons have an opaque
accent ground and keep the face inside the maskable safe circle.

```sh
node scripts/dev/build-social-cards.mjs
node scripts/dev/build-social-cards.mjs --check
```

The script spawns system Chrome headless and embeds the fonts from
`docs/fonts/`. Run it in a local terminal outside the agent sandbox.
Set `CHROME` to its executable, or use the standard macOS
Google Chrome path, `google-chrome`, or `chromium` on `PATH`. No browser
package is required. `--check` renders in a temporary directory and compares
bytes without writing repository files. See [the brand file list](../design/brand/README.md).

## Planned

`grant-admin`, `export-attendees`, `generate-favicons`. Credentials go
through `scripts/lib/firebase-init.cjs` and the Tier A env vars. No hardcoded project IDs.

## Tests

Pure logic is unit-tested with `node:test`, colocated next to each module (`scripts/**/*.test.cjs`,
run by `npm test`): answers parsing, seed document shapes against the REAL `validatePageDoc` and
config validators, the readiness table, the idempotency merge rules, the generated-file emitters
(including the byte-for-byte snapshot check), and the write path against the in-memory Firestore
fake. The end-to-end path is exercised against the Firestore emulator with
`firebase emulators:exec`, as documented above.
