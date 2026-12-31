# Deploy runbook

One-time setup an operator does per client deployment, before the first `workflow_dispatch` run of
`deploy.yml`. Everything here is provisioned once; `deploy-client.yml` then runs unattended. There is no service-account key
anywhere in this flow — auth is Workload Identity Federation (WIF), so nothing here is a secret an
operator has to store, rotate manually, or worry about leaking from a runner log.

Replace every `<...>` placeholder below. Nothing here is a value you leave as written.

## 0. Naming

Pick, once:

- `<GCP_PROJECT_ID>` — the Firebase/GCP project for this client (create it first —
  §2 below covers Firebase-specific prerequisites).
- `<GH_ORG>/<GH_REPO>` — this repository, e.g. `your-org/run-of-show`.
- `<CLIENT_ENV>` — the GitHub Environment name for this client, e.g. `cjs2027`. This is the
  value operators pass as `client` to `workflow_dispatch`.
- `<DEPLOY_SA>` — the deploy service account's short name, e.g. `deploy-cjs2027`.

## 1. Workload Identity Federation

Each client project has its own pool and provider. A provider conditioned on one environment cannot
be shared, as a rehearsal showed (§12.3). The site builder (§12) does all of this for a site made in
the client console. The commands below are for a site made by hand.

```sh
gcloud config set project <GCP_PROJECT_ID>

# One-time per GCP project — skip if it already exists.
gcloud iam workload-identity-pools create "github-actions" \
  --location="global" \
  --display-name="GitHub Actions"

gcloud iam workload-identity-pools providers create-oidc "github" \
  --location="global" \
  --workload-identity-pool="github-actions" \
  --display-name="GitHub OIDC" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_owner=assertion.repository_owner,attribute.ref=assertion.ref,attribute.repository_and_ref=assertion.repository + '#' + assertion.ref" \
  --attribute-condition="assertion.repository_owner == '<GH_ORG>'" \
  --issuer-uri="https://token.actions.githubusercontent.com"
```

`--attribute-condition` is the guardrail: without it, any GitHub Actions workflow from any repo that
can forge a matching subject claim could request a token. Scoping it to `repository_owner` is enough
at the *pool* level because the per-client principal binding below (§2) does the real narrowing —
down to one repository **and** one ref (`refs/heads/main`) together. `attribute.repository_and_ref`
is a mapped custom attribute for exactly that: IAM `principalSet` bindings match on a single
attribute value, and a repository-only or ref-only binding cannot be combined with a second one
(multiple `principalSet` members on a role binding are OR'd, not AND'd) — so a repository+ref
compound value is the only way to express "this repo, this branch, nothing else" as one condition.

**This closes a real gap, not a theoretical one.** Binding only on `attribute.repository` (an
earlier draft of this runbook did exactly that) lets *any* workflow run in this repository —
including one dispatched by a collaborator against a feature branch via
`gh workflow run deploy.yml --ref <branch> -f client=<env>` — impersonate the deploy service
account and ship that branch's code with the client's real credentials. An in-workflow ref check
(`deploy-client.yml`'s `guard` job) is necessary but not sufficient on its own: it runs as
code *from the ref being deployed*, so a workflow-modifying commit on that same branch could remove
or bypass the check before GCP is ever asked. The `principalSet` condition is enforced by Google's
IAM outside the runner and outside the repository's control entirely, which is why it is the primary
control and the in-workflow check is defense-in-depth only.

Capture the full provider resource name, which is that client's `WIF_PROVIDER` environment variable (§3):

```sh
gcloud iam workload-identity-pools providers describe "github" \
  --location="global" \
  --workload-identity-pool="github-actions" \
  --format="value(name)"
# projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github-actions/providers/github
```

## 2. Per-client service account

This section's list is incomplete: §12.3 has the grants and APIs a rehearsal showed it needs as well.

Firebase project prerequisites, first (once per client GCP project):

```sh
gcloud services enable \
  firebase.googleapis.com \
  cloudfunctions.googleapis.com \
  cloudbuild.googleapis.com \
  run.googleapis.com \
  firestore.googleapis.com \
  secretmanager.googleapis.com \
  cloudscheduler.googleapis.com \
  --project=<GCP_PROJECT_ID>

# If the project has never had Firebase added:
#   https://console.firebase.google.com/ → Add project → select <GCP_PROJECT_ID>
# Then, in the console: enable Firestore (Native mode), enable Storage, add a
# Hosting site (or use the default one — its ID is EVENT_HOSTING_SITE, §3).
```

Now the deploy principal:

```sh
gcloud iam service-accounts create "<DEPLOY_SA>" \
  --project=<GCP_PROJECT_ID> \
  --display-name="Event Runner deploy (<CLIENT_ENV>)"

DEPLOY_SA_EMAIL="<DEPLOY_SA>@<GCP_PROJECT_ID>.iam.gserviceaccount.com"

for role in \
  roles/firebasehosting.admin \
  roles/firebaserules.admin \
  roles/datastore.indexAdmin \
  roles/storage.admin \
  roles/cloudfunctions.developer \
  roles/run.developer \
  roles/iam.serviceAccountUser \
  roles/secretmanager.secretAccessor \
  roles/secretmanager.viewer \
  roles/cloudbuild.builds.editor \
  roles/artifactregistry.writer \
  roles/serviceusage.serviceUsageConsumer \
  roles/datastore.user \
  roles/cloudscheduler.admin
do
  gcloud projects add-iam-policy-binding <GCP_PROJECT_ID> \
    --member="serviceAccount:${DEPLOY_SA_EMAIL}" \
    --role="${role}" \
    --condition=None
done
```

Notes on that list: `cloudfunctions.developer` + `run.developer` + `iam.serviceAccountUser` +
`cloudbuild.builds.editor` + `artifactregistry.writer` are what `firebase deploy --only functions`
needs end to end (Cloud Functions v2 builds through Cloud Build and Artifact Registry, and the
deploying principal must be allowed to act as the runtime service account).
`secretmanager.viewer` lets the deploy read a bound secret's metadata and access policy.
`secretmanager.secretAccessor` is required only once the environment actually uses a secret
(ADR 0001, decision 2; `EMAIL_PROVIDER_API_KEY` etc.) — grant it up front so onboarding a provider later is a
config change, not an IAM change. **This binding is only what the *deploying* identity needs to
reference a secret while wiring up `defineSecret` at deploy time — it does NOT cover the deployed
function actually reading the secret's value at runtime. That is a separate binding, on the
project's default compute service account, done per secret in §2's Secret Manager step below; skip
it and every `defineSecret`-backed function fails at cold start or at read, not at deploy.**
`datastore.user` is what `generate-content.cjs` needs to read Firestore at deploy time (ADR 0001, decision 4);
`datastore.indexAdmin` is separate and is what deploys `firestore.indexes.json`.
`cloudscheduler.admin` is what `firebase deploy --only functions` needs to create/update the Cloud
Scheduler job behind `cleanupExpiredAuthChallenges` (an `onSchedule` v2 function,
`functions/src/auth/otp.cjs`) — every deployment has at least this one scheduled function, so the
role is not conditional the way `secretmanager.secretAccessor` is.
The same role creates the job behind `endExpiredStaffAccess` (`functions/src/admin/access.cjs`,
every minute, issue #331). It needs no secret. It reads `config/bootstrap` once a minute and writes
only when a staff grant's end time has passed.
The same role creates the job behind `runScheduledReminders` (`functions/src/reminders/run.cjs`,
every 60 minutes, issue #518). That function binds the mail provider's secrets, and the operator
webhook's when `EVENT_OPERATOR_NOTIFIER=webhook`, so the secret bindings in §2 cover it. It sends
nothing until staff approve a reminder schedule in the admin. Scheduled attendee reminders go on the announcement
stream: finish the Postmark Broadcasts stream (`docs/POSTMARK_PROVISIONING.md`, section 2a), set
`config/providers.email.announcementStream`, and send a test announcement before staff turn the
attendee schedule on. Until then the admin refuses to approve it and says why.
The same job sends the reminders for small events (`functions/src/events/notices.cjs`, issue #683).
That part reads `config/features` and stops there while the `events` feature is off.

Bind the deploy service account so **only** this repository, on `refs/heads/main`, may impersonate
it — both conditions in one `principalSet`, via the combined attribute mapped in §1:

```sh
gcloud iam service-accounts add-iam-policy-binding "${DEPLOY_SA_EMAIL}" \
  --project=<GCP_PROJECT_ID> \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github-actions/attribute.repository_and_ref/<GH_ORG>/<GH_REPO>#refs/heads/main"
```

Verify it — the policy should show exactly one member, and it must end in `#refs/heads/main`:

```sh
gcloud iam service-accounts get-iam-policy "${DEPLOY_SA_EMAIL}" --project=<GCP_PROJECT_ID> \
  --format="json(bindings)"
```

This is the actual enforcement. It holds regardless of what any workflow file in the repository
says, because Google's OIDC token exchange evaluates the `ref` claim GitHub put in the token — not
anything the workflow run controls — before minting a credential. A `workflow_dispatch` run against
a feature branch (`--ref some-branch`) presents a token whose `repository_and_ref` attribute does
not match `<GH_ORG>/<GH_REPO>#refs/heads/main`, so `google-github-actions/auth` fails at the token
exchange with `permission_denied` — before `deploy-client.yml` runs a single deploy step, and even
if that workflow's own `guard` job ref check had been edited or removed on that branch.
`workflow_dispatch` from `main` itself is unaffected: its ref is `refs/heads/main`, which matches.

**Second layer: a GitHub-side deployment branch rule.** Belt-and-suspenders, and cheap to set up —
repo Settings → Environments → `<CLIENT_ENV>` → Deployment branches and tags → **Selected branches
and tags** → add `main` only. This makes GitHub itself refuse to start any job whose `environment:`
is `<CLIENT_ENV>` unless the run's ref is `main`, independent of both the WIF condition and the
in-workflow check. Combine it with **Required reviewers** on the same screen for any client where a
human should see a dispatch before it runs.

**Storage rules and the account document.** `storage.rules` calls `firestore.exists` on public profile photo reads and owner deletes. Grant this role once per project, before the first deploy in §5. Without it, uploaded profile photos cannot load and cards fall back to initials. The deploy job does not grant it.

```sh
PROJECT_NUMBER="$(gcloud projects describe <GCP_PROJECT_ID> --format='value(projectNumber)')"
gcloud projects add-iam-policy-binding <GCP_PROJECT_ID> \
  --member="serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-firebasestorage.iam.gserviceaccount.com" \
  --role="roles/firebaserules.firestoreServiceAgent" \
  --condition=None
```

**Storage triggers.** `mediaImageSizes` and `mediaImageSizesCleanup` run on Cloud Storage events (issue #333). Eventarc delivers those events through Pub/Sub, so the Cloud Storage service agent must publish to Pub/Sub. The deploy service account cannot grant that role. Grant it once per project, before the first deploy that has these triggers:

```sh
GCS_AGENT="$(gcloud storage service-agent --project=<GCP_PROJECT_ID>)"
gcloud projects add-iam-policy-binding <GCP_PROJECT_ID> \
  --member="serviceAccount:${GCS_AGENT}" \
  --role="roles/pubsub.publisher" \
  --condition=None
```

Without it, the functions deploy fails to create these two triggers. The bucket in `EVENT_STORAGE_BUCKET` must be in the same location as `EVENT_FIREBASE_REGION`, or a multi-region that holds it (for example `US` for `us-central1`). Eventarc refuses a storage trigger in any other region.

## 3. GitHub Environment

Create the environment (repo Settings → Environments → New environment → name it exactly
`<CLIENT_ENV>`), then set its variables and secrets. The first table lists GitHub Environment
variables (`vars.*`). The Stripe account identifier uses an Environment secret so Actions
masks it before printing step metadata. It is an identifier, not a credential.
Before deploying this release to an existing Stripe environment, the coordinator must set
`EVENT_STRIPE_ACCOUNT_ID` as an Environment secret with the current organizer account ID.
Supply the value through stdin to `gh secret set`, then verify that the secret name exists.
Complete this setup for every Stripe environment before the release reaches `main`, because
the normal main push can start client deployments. Do not print the value or put it in an argument.

| Variable | Value |
|---|---|
| `WIF_PROVIDER` | the provider resource name from §1's `describe` output |
| `WIF_SERVICE_ACCOUNT` | `<DEPLOY_SA>@<GCP_PROJECT_ID>.iam.gserviceaccount.com` |
| `EVENT_SLUG` | lowercase identifier, e.g. `cjs2027` |
| `EVENT_FIREBASE_PROJECT_ID` | `<GCP_PROJECT_ID>` |
| `EVENT_FIREBASE_REGION` | `us-central1` unless the project's functions live elsewhere |
| `EVENT_HOSTING_SITE` | the Firebase Hosting site ID (Console → Hosting) |
| `EVENT_PUBLIC_URL` | canonical origin, e.g. `https://summit.example.org` |
| `EVENT_STORAGE_BUCKET` | the project's default Storage bucket |
| `EVENT_ALLOWED_ORIGINS` | comma-separated extra CORS origins. Functions and Storage already accept the Hosting site's `web.app` and `firebaseapp.com` addresses and the origin of `EVENT_PUBLIC_URL`; list only other addresses the site is served on, such as its `*.eventrunner.org` address after a move to a custom domain |
| `EVENT_EMAIL_PROVIDER` | `postmark` \| `webhook`. `console` is valid only when the GitHub Environment name is exactly `demo` |
| `EVENT_TICKETING_PROVIDER` | `eventbrite` \| `stripe` \| `manual` \| `none` |
| `EVENT_TICKETING_EVENT_ID` | Eventbrite event ID, or a stable internal event ID for Stripe or `manual`; required for Eventbrite and Stripe. Imported tickets store it, and [ticket limits](operator/ticket-resource-grants.md) need it. For `manual`, use the value of `EVENT_SLUG`, because a change to `stripe` sets that value. After you add or change the ID of a site with imported tickets, import the same file again with every column mapped |
| `EVENT_STRIPE_MODE` | explicit `test` or `live` when using Stripe; begin onboarding in `test` |
| `EVENT_OPERATOR_NOTIFIER` | `webhook` \| `email` \| `none` |
| `EVENT_OFFLINE_COPY` | `false` by default. `true` lets phones keep a saved copy of the public pages (§8, saved copies) |
| `EVENT_APP_CHECK_ENFORCED` | `false` by default. Set and verify the App Check site key before enabling enforcement for email-code sign-in, ticket checkout and event sign-up. |
| `EVENT_OTP_SEND_CEILING_PER_HOUR` | positive integer; defaults to `500` |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` | from Firebase Console → Project settings → your web app's SDK config |
| `VITE_FIREBASE_MEASUREMENT_ID` | optional; Firebase omits it when Google Analytics is disabled, and Eventrunner does not use it |
| `VITE_FIREBASE_APP_CHECK_SITE_KEY` | Public reCAPTCHA Enterprise site key registered for this Firebase web app. Leave empty when App Check is off. |
| `EVENT_SITE_PUBLISHER_ENABLED` | `false` by default. Set to `true` after provisioning the site-publisher Cloud Run job (§9.1) |
| `EVENT_PUBLISHER_SERVICE_ACCOUNT` | required when the publisher is enabled; the job's own runtime identity (§9) |
| `EVENT_FUNCTIONS_SERVICE_ACCOUNT` | optional; overrides the default compute service account that receives `run.jobsExecutorWithOverrides` on the publisher job (§9) |

To configure App Check, create a score-based website key in Google Cloud Fraud
Defense for the event's project. Keep domain verification enabled and list the
hostnames that serve the app. In the Firebase console, open Security → App Check →
Apps and register the web app with the reCAPTCHA Enterprise provider and that
same key. [Firebase setup guide](https://firebase.google.com/docs/app-check/web/recaptcha-enterprise-provider)

If the environment already has an App Check site key, confirm that the Firebase
web app is registered with reCAPTCHA Enterprise and that its registered key
matches `VITE_FIREBASE_APP_CHECK_SITE_KEY`. Finish any registration and key change
before you dispatch the deploy.

App Check activation requires two successful deploys. Set
`VITE_FIREBASE_APP_CHECK_SITE_KEY` and deploy with `EVENT_APP_CHECK_ENFORCED=false`.
On the deployed site, verify that the App Check token exchange succeeds when
requesting a sign-in code with a test account. Then set `EVENT_APP_CHECK_ENFORCED=true`
and deploy again. Functions deploys before the web bundle, so enabling enforcement
in the first deploy would block email-code sign-in and ticket checkout until the
browser gets the new bundle.

Enforcement covers the sign-in code request, its verification and public ticket
checkout (`ticketingCheckout`, paid and free). Staff comp orders and the ticket
catalog are not gated. A refused request gets one 401 answer: "A blocker
or the network stopped a security check. Allow the check for this site, or try another
browser."

Full list, with descriptions: `.env.example`.

Set the applicable rows as Environment **secrets**
(Settings → Environments → `<CLIENT_ENV>` → Secrets):

| Secret | Required when |
|---|---|
| `EVENT_STRIPE_ACCOUNT_ID` | `EVENT_TICKETING_PROVIDER = stripe`; the organizer-owned account identifier. Actions masks it in logs before the first step starts. Provisioning writes this secret automatically. |
| `EMAIL_PROVIDER_API_KEY` | `EVENT_EMAIL_PROVIDER = postmark` (server token) |
| `EMAIL_WEBHOOK_BASIC_AUTH` | `EVENT_EMAIL_PROVIDER = postmark` and delivery-event ingest is enabled |
| `EMAIL_WEBHOOK_URL`, `EMAIL_WEBHOOK_SECRET` | `EVENT_EMAIL_PROVIDER = webhook` |
| `TICKETING_API_TOKEN` | `EVENT_TICKETING_PROVIDER = eventbrite` or `stripe`; Stripe requires a secret or restricted key matching `EVENT_STRIPE_MODE`. With Stripe, `invoiceAdmin` binds it too, for invoice pay links. `manual` and `none` use no ticketing API token |
| `TICKETING_WEBHOOK_SECRET` | `eventbrite` or `stripe`; for Eventbrite, generate a random value of at least 32 characters (`openssl rand -hex 32`). Eventbrite does not sign deliveries, so `register-ticketing-webhook.cjs` puts this secret in the webhook URL. A live Stripe Connect build generates a per-site signing secret and shares it only with the trusted Console receiver; a direct test endpoint uses Stripe's endpoint signing secret. `manual` and `none` use no webhook secret |
| `OPERATOR_WEBHOOK_URL`, `OPERATOR_WEBHOOK_SECRET` | `EVENT_OPERATOR_NOTIFIER = webhook` |

There is deliberately no `FIREBASE_SERVICE_ACCOUNT` secret in this list — WIF (§1–2) replaces the
service-account-key deploy credential entirely.

There is also deliberately no `EMAIL_ACCOUNT_API_KEY` here: it's the Postmark **account** token,
consumed only by the operator-run `scripts/verify-sender-domain.cjs`, not by any deployed function
— none of the `defineSecret` lists below bind it. It stays in operator-controlled storage and is
never provisioned into a client's GitHub Environment or Secret Manager; see
`docs/POSTMARK_PROVISIONING.md` §3.

These provider secrets are consumed by the deployed Cloud Functions through `defineSecret` (Secret
Manager), not baked into the functions env file the `functions` job writes — create them in Secret
Manager once, before the first functions deploy for this client:

```sh
echo -n "<the actual API key>" | gcloud secrets create EMAIL_PROVIDER_API_KEY \
  --project=<GCP_PROJECT_ID> --data-file=- --replication-policy=automatic
# repeat per secret this client's provider selection actually needs
```

**Then bind `secretAccessor` on each secret to the function's RUNTIME service account — not the
deploy service account.** These are two different identities with two different jobs: `${DEPLOY_SA_EMAIL}`
(§2, above) only needs to *reference* the secret while deploying; the function's runtime identity is
what actually reads the secret's value on every invocation, and it is a separate principal that
`${DEPLOY_SA_EMAIL}`'s own `secretmanager.secretAccessor` grant does not cover. Cloud Functions v2
runs as the project's default compute service account. Both v1 Auth triggers explicitly use
that same account through the `EVENT_COMPUTE_SERVICE_ACCOUNT` SDK parameter. The deployment
workflow writes this nonsecret value into `functions/.env.<project-id>` from the project's real
number before full and partial deploys. For a manual deployment, set it to the same runtime email
shown below in that env file before running Firebase. No App Engine runtime is required.

```sh
PROJECT_NUMBER=$(gcloud projects describe <GCP_PROJECT_ID> --format="value(projectNumber)")
RUNTIME_SA_EMAIL="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

for secret in EMAIL_PROVIDER_API_KEY; do   # repeat the list for every secret this client uses
  gcloud secrets add-iam-policy-binding "${secret}" \
    --project=<GCP_PROJECT_ID> \
    --member="serviceAccount:${RUNTIME_SA_EMAIL}" \
    --role="roles/secretmanager.secretAccessor"
done
```

Skipping this step is a deploy-succeeds-runtime-fails trap: `firebase deploy --only functions` does
not read the secret's value, so the deploy itself can succeed with this binding missing, and the
function then fails at cold start (or at the first read, depending on `defineSecret` vs. lazy access)
with a Secret Manager permission error — which surfaces as a broken client feature, not a red CI run.

(Optional) restrict who can approve deploys to this environment: Settings → Environments →
`<CLIENT_ENV>` → Deployment protection rules → Required reviewers.

## 4. Which changes need which deploy

A merge to `main` deploys no client site. Each client site deploys only when an operator
dispatches `deploy.yml` with its `client`, or when a security rollout dispatches it.

`.github/deploy-surfaces.json` lists the paths each deploy surface depends on:
`functions`, `web` and `rules` for a client site, and `console` for the client
console. The client deploy's `changes` job (`scripts/functions-changed.cjs`)
skips the function steps only when nothing under `functions` differs from the
live SHA or from any newer attempted deploy, and every deployed function
already has this deploy's `EVENT_*` env and the latest version of each secret
it reads. A settings-only redeploy (a new public address, a moved Stripe
secret) therefore still deploys functions, and anything it cannot read deploys
them too. When the guard finds no complete deploy, both comparisons would
choose to deploy, so the workflow skips the comparison job and attempts both
writes. The function deploy scripts belong to the `functions` surface. The
index steps use their own comparison in the same job. The fleet
CLI (Oathgate, `eventrunner needs-deploy`) reads the same file to say whether
the commits since an environment's last deploy touch it. Pages deploys itself
on every push to `main`. Keep each pattern to a literal path, `dir/**`, or one
`*` in the last segment; `scripts/deploy-surfaces.test.cjs` refuses anything
else, because both readers must match a path the same way.

## 5. First deploy (provisioning a fresh project)

The Console seeds `config/event` before it dispatches `deploy.yml` once. It passes both
`provision: true` and `provision_run_id`, the ID of its own workflow run. Together these inputs
enable first-create batches after the deploy verifies an empty function inventory. They also
select the revision check at the native Firebase Hosting address. The provisioner verifies the
final public pages after the certificate is ready and before it sends the ready email.

The seed marks content versions as tracked when the build has just created the Firestore
database. The first public copy can then check its content against one shared Firestore
document. The deploy skips the legacy data migrations only when the guard verifies that
no earlier job wrote production and Functions confirms an empty inventory before its
first write. A build with prior writes still runs the migrations after a Functions deploy.

To provision a project manually, use the bootstrap workflow below before seeding the site.
The `content` job requires `config/event` (ADR 0001, decision 4).

**Step 1 — bootstrap dispatch.** Deploys only rules/indexes/storage (`provision`) and `functions`;
skips `content`/`build`/`hosting`/`smoke` entirely.

```
Actions tab → Deploy → Run workflow
  client: <CLIENT_ENV>
  provision: true
  bootstrap: true
```

`deploy-client.yml`'s `provision` job deploys `firestore:rules` and `storage`
on **every** run regardless of the `provision` input — that input exists for operator
intent and log clarity, not as a gate. The same job sets the Storage bucket's CORS rule to GET and HEAD from the site's own origins and `EVENT_ALLOWED_ORIGINS`, replacing any earlier rule, so pages can read image display-size manifests (#1128). The Storage rules role in §2 is required before this dispatch. `bootstrap: true` is the actual gate: it is what skips
`content` (and, transitively, `build`/`hosting`/`smoke`) on this run. A bootstrap always deploys
functions, and so does any run for an environment with no complete deploy on record.

**Deploy indexes first.** Firestore can report an index ready before it answers queries.
**Deploy Firestore indexes and functions** writes changed index definitions and verifies that every
declared index answers a query before it deploys Functions or lets Hosting start. Full deploys
verify the queries even when the index definitions match the deployed commits. A manual bootstrap
run deploys the indexes and skips the verification. The log names indexes that are still building.
If Google reports a failed index build, the job stops and names the index. Delete that index in
the Firebase console and run **Deploy** again.

The first Functions deploy contains event handlers with retry enabled. Firebase CLI requires an
explicit acceptance for a new retry policy, even in non-interactive mode. `--force` gives that
acceptance, but it also accepts function deletion and unsafe trigger migration. So
`scripts/deploy-functions.cjs` passes `--force` in two narrow cases only.

Each Functions deploy paces API writes and retries. The Functions budget allows at most 33 starts
in 60 seconds and 55 in 100 seconds across both generations. A new site's measured limits were 50
writes per minute for v1 and 60 for v2. The Cloud Run budget allows 40 starts per minute, below the
measured limit of 60. Each function create, update or delete reserves one slot in both budgets.
Direct Cloud Run writes such as invoker policies use the same Cloud Run budget. Upload URL
requests use the Functions budget. Reads continue while writes wait.

An HTTP 429 pauses every budget the request uses for 105 seconds and retries that request up to three total
attempts. If the last attempt still fails, the original response reaches Firebase's error
handling. Other HTTP failures retain Firebase's error handling. Logs contain only fixed
retry counts and wait times. The next CLI child starts at least 1.85 seconds after a successful
one and 105 seconds after a failed one, so a child that
stopped on a quota refusal cannot pass its window to the next. Existing initial-group and
inventory-recovery waits count toward that gap.

The workflow packs the shared package once. Each deploy batch verifies the archive against the
lockfiles. Outside the workflow, the batch runner prepares it before its first deploy.

**Batches.** Every updated Function starts a new copy, with one CPU, beside the old one,
and the project's Cloud Run CPU limit is shared by all of them. Copies stay for about 15 minutes.
An ordinary deploy that updated about 200 Functions at once used the limit up, and the site returned
503s (#2294). So the script first reads the limit of the project and compares it with what the deploy
needs: Functions × 2 copies (the new one beside the old one) × 2 (half of the limit stays free for
visitors). For 216 Functions that is 864 CPUs. Google's default is 200.

- The limit is high enough: one batch for each kind of Function, so three batches.
- A first deploy with a complete empty inventory and no earlier production writes uses two
  batches when one copy of every Function fits in 90% of the quota and at least 20 CPUs
  remain outside that allowance. The first batch installs event functions and browser
  handlers. The script checks the deployed inventory and the first batch's retry policies
  and secret bindings before it starts schedules, queues and ticket webhooks.
- Other first attempts on verified empty projects go in one batch per kind when the limit
  is at least 250 CPUs and one copy of every Function fits in 90% of the limit.
- For other empty projects, the first attempt can use batches of up to 40 for the first 90% of its
  CPU quota when at least 20 CPUs remain after that allowance. At 200 CPUs, that is the first 180
  Functions. It then uses batches of 10 while earlier copies can still be warm.
- Ordinary deploys with a lower limit and deploys that cannot read it use 10 Functions at a time
  (`BATCH_FUNCTIONS`). Recovery always goes 10 at a time. The log reports the batch size.

To raise the limit, the project owner asks Google in the console: **IAM & Admin → Quotas & System
Limits**, service **Cloud Run Admin API**, **Total CPU allocation, in milli vCPU, per project per
region**, region of the site. The value is in thousandths of a CPU. Take the number from the log line and leave room for new Functions.
The limit has no price of its own.

Each batch is one CLI child. A child
returns when its Functions' new revisions are ready, and the next batch starts then. Event and
blocking triggers go first, then scheduled and task-queue Functions, then HTTP and callable
Functions, each group by id. Each batch skips its unchanged Functions as a full deploy does:
the pinned CLI never skips a Function that an `--only` selector names, so
`scripts/lib/firebase-skip-unchanged.cjs` clears that mark in the first attempt's batches. Recovery groups update every Function they
name, because a create can carry the new hash before its invoker policy or schedule is set. A failed
batch stops the later ones and the log lists the Functions done, in the failed batch, and not
started. A rerun skips the batches that finished, because their Functions are unchanged.
Under a low limit, small batches and not a cap on running updates: a cap of 10 in one CLI run limits how many updates run
at once, not how many start each minute. Each update took about 15 seconds there, so rehearsal
started about 40 new copies a minute and Cloud Run refused 63 for CPU quota (run 51131490117).
Batches of 10 started 11 to 12 a minute with none refused, because each batch waits for its
CLI child to start and finish.

### Deploy the functions that use changed modules

Sites that use either explicit HTTP layout can deploy a subset after a
code-only change. The change check starts from one confirmed deployment and
checks current settings and secret versions first. The deploy maps modified
modules and their callers to function IDs, then deploys only those IDs. A
group runs one update even when several member modules change.

The deploy uses every active function when a dependency is unresolved,
shared inputs or startup code change, settings differ, or the inventory is
incomplete. It also uses the full active set to recover from a partial
selective deployment. Retirement and rollback keep the normal deploy path.
When an earlier grouped service remains deployed, a later release uses the
full active set. A service that returns to its old address must get current
code before Hosting routes traffic to it again.
Look for `backing modules changed` in the Functions job to see the scope.

### Switch an existing site to grouped HTTP functions

Use a rehearsal first. After the site owner approves the switch, set the
site's GitHub Environment variable `EVENT_HTTP_LAYOUT` to `grouped-v1` and
run one normal **Deploy**. The release creates and verifies the grouped
services before Hosting serves the bundle that calls them. Scheduled and
event functions keep their IDs. Stripe, Postmark and Eventbrite callbacks
also keep their registered URLs.

A Postmark and Stripe deployment of 222 direct functions keeps 58 IDs and
creates eight grouped services. The active layout has 66 functions. It
leaves 164 direct functions serving old tabs and links. A request that
arrives during the switch can finish at its prior address. Later releases
plan work for the 66 active IDs and skip settings and secret checks for
retained IDs. The inventory read still lists the retained functions so the
deploy can keep them. Keep their pinned secret versions active while old
clients still need them.

To switch back, set `EVENT_HTTP_LAYOUT` to `direct-v1` and run **Deploy**.
New pages use direct addresses again. Hosting still answers `/_api` for old
grouped tabs, and any retained group URL for an upload or download still
answers. Retire the exact approved IDs in a later release. Review the query
below, any old links and provider settings before approving deletion.

**Secrets.** After a complete deploy the script compares, by name, the secrets of every deployed
Function with the secrets that the code declares for this site's settings. A Function that lacks one
fails the deploy, and the log names both. Such a Function is ready but returns errors when it runs:
on November 4, 2026 a new site's Functions had no secrets, and only a call to one of them showed it.

**Removed Functions.** A deployed Function whose export left the code keeps running its old code.
A batch names only Functions in the code, so the CLI plans no deletion of a removed one. If a bare
`--only functions` deploy ever asks, the script answers "keep" for these Functions only
(`scripts/lib/firebase-keep-removed.cjs`), so any other planned deletion still stops the deploy. After each Functions deploy, the log has a warning with the
name of each one and of its Cloud Run service. The deploy deletes nothing by default.

Grouped HTTP functions keep their addresses when their members stay the same.
A split or merge gets a new address. Keep the old service through the release
so open tabs can finish file transfers and form submissions. Carry out the
retirement in a later deploy after the checks below.

To delete them:

1. Check when each one was last called. The deploy does not check this. With an account that can
   view the client project's logs, run:

   ```sh
   gcloud logging read \
     'resource.type="cloud_run_revision" AND resource.labels.service_name="<CLOUD_RUN_SERVICE>" AND log_id("run.googleapis.com/requests")' \
     --project=<GCP_PROJECT_ID> --freshness=30d --limit=1 --format='value(timestamp)'
   ```

   An empty answer means no request in the logs of the last 30 days. It proves nothing for the
   functions of the address log rule (§12.3): look for their own lines with
   `jsonPayload.message="request"` instead. Keep a Function that people
   called recently: an open tab or an old email can still use it. A scheduled or event-triggered
   Function is always called by its own trigger, which goes away with it.
2. Run **Deploy** for that client with the exact names in `retire_functions`, separated by commas.

The run deletes them (`scripts/retire-functions.cjs`) after the Functions deploy succeeds, in every
region where they are deployed. A scheduled Function's Cloud Scheduler job goes first. The run stops
before it deploys or deletes any Function when a name is still in the code, the commit is not the newest
one on `main`, `allow_older_sha` is on, or the Function is a blocking, task-queue or first-generation
one. Delete those three types by hand.

Before each Functions deploy, the script reads the complete Functions inventory through the pinned
`firebase-tools` backend used by `functions:list`. It rejects missing regional availability or any
unreachable region. A failed or partial inventory stops the deploy.

**Create the first Functions.** When the Console build or manual bootstrap verifies an empty
inventory, the script discovers all local Functions before deployment. It chooses the initial
batch size described above and waits for each batch before starting the next. The write pacing
stays below Google's write quotas: 60 per 60 seconds per region for second-generation Functions,
and 80 per 100 seconds per project for first-generation Functions. See
[Google's Functions quotas](https://docs.cloud.google.com/functions/quotas).

Each initial batch uses `--force` with explicit selectors to accept initial retry and cleanup
policies. The script rejects selectors that reach other local Functions. Before a later batch, it
reads the complete inventory again and stops if any target already exists. It does not repeat a
full deploy after the batches; it verifies the complete inventory instead. A failed batch enters
the recovery below when every cause is transient. Any other failed batch or inventory check stops
the run.

Initial `--force` also accepts Firebase CLI's default Artifact Registry cleanup policy: Container
images older than one day are deleted. This is build-artifact retention only; it does not change
deployed Functions or event data.

**Case 2: New retry policies.** On every other run, the script also discovers the local
Functions with the pinned `firebase-tools` runtime, the same discovery that `firebase deploy` runs.
A discovery failure stops the deploy. A retry policy is new when the Function is absent or its
deployed trigger has retry disabled. Existing Functions qualify only with the same platform,
codebase and trigger identity, including filters and document paths. An omitted trigger region
inherits the existing region. The script first runs one targeted deploy and logs its targets:

```sh
npx firebase deploy --only functions:<id>[,functions:<id>...] \
  --project <GCP_PROJECT_ID> --non-interactive --force
```

The script checks the complete inventory after this targeted deploy. Every targeted handler must
exist with retry enabled before the normal batches run without `--force`. If Firebase exits 0
without finishing a targeted create or retry-policy change, the quota recovery below runs first.
The handlers then exist with retry enabled, so Firebase does not ask again. Firebase continues
to stop for function deletion, unsafe trigger migration, and other protected changes. The script
refuses the targeted deploy, and deploys
nothing, in these cases:

- A Function with the same id exists outside the declared target regions.
- A selector also matches a deployed Function outside the intended creates or retry upgrades.
  Firebase matches `functions:<id>` against the
  dash-separated parts of each id, so `functions:foo` also selects `foo-bar`.
- A selector also matches a local Function outside the intended retry-policy targets.
- A retry setting or a retry handler's region is not a literal value.

With these checks, the targeted plan contains only creates and retry upgrades with unchanged
trigger identity. It cannot delete or recreate a Function. The targeted deploy can also accept other prompts for
the targeted creates and retry upgrades: their min-instances cost, an API they need, and a missing
Artifact Registry cleanup policy. A client deployment that already deploys without `--force`
already has a cleanup policy.

Retry-enabled event handlers can retry failed executions for up to seven days, so they must remain
idempotent. Review every new retry handler for idempotency before it merges.

**Retry enabled on an existing Function.** Case 2 accepts this automatically only when the
normalized trigger identity is unchanged. A changed event type, filter, path, platform or codebase
stops before deployment. Review that migration separately; do not add blanket `--force`.

**Recover a partial first Functions deploy.** A Firebase exit of 0 with missing Functions or
inactive targeted retry policies, and a nonzero exit with only transient causes, enter the bounded
recovery below. Do not start another deploy while that recovery is active. If the step fails, read
the failed Functions and causes at the end of its log, and repair the API, permission, quota, or
provider-configuration failure.
Keep the commit, `EVENT_FIREBASE_REGION`, and GitHub Environment provider settings unchanged.
Retry the Console build or rerun the same manual bootstrap dispatch. Each new attempt reads a
complete inventory. A nonempty inventory forbids full-deploy force. Case 2 creates the absent
retry handlers first, then the batches run without `--force`.

**Check after the batches.** After the last batch exits 0, the script discovers the local
Functions, if it has not yet, and reads the complete inventory again. Each local Function must be
there, with the same id, in each of its regions. A missing Function enters bounded quota recovery.
A region that is not literal, an incomplete inventory, or a discovery failure stops immediately.
`firebase-tools` 15.22.4 can exit 0 when a create gets a quota error, before the create is done,
and it then prints no summary. Fresh-client run 43091008410 left 17 Functions absent this way
(#827). Inventory verification prevents that incomplete result from counting as success.

**Recovery.** A large deploy can exceed Cloud Functions write quotas: v1 allows 80 requests per
100 seconds per project, and v2 allows 60 per 60 seconds per region. On a new project, the Eventarc
service agent and other agents can need a few minutes before their permissions work. When Firebase
exits nonzero, the helper reads the failed Functions and their causes from `firebase-debug.log` and
prints one line for each at the end of the step's log. It recovers only these cases:

- Firebase exits 0 with missing Functions or inactive targeted retry policies (#827).
- Every failed Function hit the write quota (HTTP 429).
- Every failed Function was new and was refused with HTTP 403 `PERMISSION_DENIED`,
  `FAILED_PRECONDITION`, or the Eventarc agent message. On a Function that already existed, the
  same refusal is a configuration fault and stops the step.

A quota failure waits 105 seconds. A new-project failure waits 2 minutes, then 4, then 8 minutes
for each later wait. The helper then reads a fresh complete inventory and deploys only the
unfinished Functions: the failed ones and any that are absent. Those deploys use explicit selectors
in batches of 10, without `--force`; new retry handlers among them go through the
Case 2 check first. Recovery stops when another wait would end more than 30 minutes after the first
failure. In the audit for #1807, the longest recovery that Actions history shows took 8 minutes.
See [Google's quota limits](https://docs.cloud.google.com/functions/quotas).

A stopped recovery fails the step with the failed Functions and causes, or the missing Function
names, and `Recovery stopped after <n> attempt(s)`. Any other nonzero Firebase exit, or an unknown
inventory, stops at once. Diagnose a failed step before a manual rerun; a waiting recovery is still
active work. Keep the existing smoke test after deployment.

Every other `firebase deploy` in the deploy workflows runs through `scripts/firebase-deploy.cjs`.
It uses the same argument builder, which never adds `--force`, and prints the same failure lines.

To read the complete inventory from an operator's machine, use a clean checkout with Node 22 and
`npm ci` complete:

```sh
EVENT_FIREBASE_PROJECT_ID=<GCP_PROJECT_ID> node - <<'NODE'
const { readCompleteInventory } = require('./scripts/deploy-functions.cjs');
readCompleteInventory(process.env.EVENT_FIREBASE_PROJECT_ID).then((functions) => {
  const rows = functions
    .map(({ id, region, platform }) => ({ id, region, platform }))
    .sort((a, b) => `${a.region}/${a.id}`.localeCompare(`${b.region}/${b.id}`));
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
}).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
NODE
```

**Upgrade order for unpublished counts.** Pause CMS saves, publishes, deletes, and seed jobs during
the first upgrade. Deploy Firestore rules and all Functions, then wait for the deploy and any older
in-flight CMS requests to finish. Before deploying the count-reading UI or resuming edits, make an
authenticated staff-admin POST to `cmsEnsurePendingCounts` with JSON body `{"force":true}`. Require
HTTP 200 with `{"ok":true}` and verify `cmsMeta/pending` against the Unpublished changes page. This
recounts all six dirty draft collections in one transaction, including any drift caused by old and
new function versions overlapping during deployment. Never initialize an existing site's count to
zero. The same forced request repairs a count that is too high after an out-of-band data edit.
The Unpublished changes page sends the same forced request when its rows and the stored count
still differ three seconds after they load, so opening that page also repairs a drifted count.

Ordinary requests to `cmsEnsurePendingCounts` with `{}` leave a valid summary unchanged. Draft
saves, publishes, and deletes also prepare a missing or invalid summary before changing the count.
Run only the upgraded `init-event.cjs` or `seed-demo-event.cjs` after the deploy; each prepares the
count before its first CMS write and uses the atomic save and publish paths. Existing unpublished
edits remain counted, and a seed dry run remains read-only.

**Step 2 — seed content**, from an operator's machine, once the bootstrap dispatch succeeds:

```sh
export FIRESTORE_EMULATOR_HOST=  # unset — this targets the real project
export EVENT_FIREBASE_PROJECT_ID=<GCP_PROJECT_ID>
export GOOGLE_APPLICATION_CREDENTIALS=<path to your own gcloud ADC, for this one-time step>
node scripts/init-event.cjs --answers client-answers.json --admin ops@example.org
node scripts/init-event.cjs --check
```

The Console provisioner runs `init-event.cjs` before dispatching `deploy-client.yml`. In this
manual procedure, run it from the operator's machine. See `scripts/README.md`. `--admin` seeds the operator tier. `--staff`
(repeatable) seeds staff, who run content, schedule, speakers, and attendees but not branding,
features, access, or deployment settings. Both can be granted later from admin Settings → Access.
A re-run of init never removes a grant made there, and it never puts back an address removed there:
on a re-run the answers file's lists are not re-applied, and only `--admin` and `--staff` add.

**Step 3 — normal dispatch**, now that `config/event` exists:

```
Actions tab → Deploy → Run workflow
  client: <CLIENT_ENV>
  provision: false
  bootstrap: false   (the default — leave it unchecked)
```

This run's `content` job succeeds, and `build`/`hosting`/`smoke` deploy the live site. From here on,
dispatch this way again for any change. A merge to `main` deploys no client site.

## 6. Verifying the setup

- `gcloud iam service-accounts get-iam-policy "${DEPLOY_SA_EMAIL}" --project=<GCP_PROJECT_ID>
  --format="json(bindings)"` shows the `workloadIdentityUser` binding from §2, and its member ends
  in `.../attribute.repository_and_ref/<GH_ORG>/<GH_REPO>#refs/heads/main` — not
  `attribute.repository/<GH_ORG>/<GH_REPO>` alone. A repository-only binding is the gap this runbook
  now closes: it lets any dispatched run on any branch of this repository impersonate the deploy
  service account.
- Confirm the negative case as well: `gh workflow run deploy.yml --ref
  <some-non-main-branch> -f client=<CLIENT_ENV>` must fail at the `google-github-actions/auth` step
  with a token-exchange `permission_denied` — that is the WIF condition doing its job. It should
  also fail earlier, at "Waiting for review" or immediately, if the deployment branch rule (§2) is
  set, since GitHub itself won't start a job against `<CLIENT_ENV>` from that ref.
- A `workflow_dispatch` run of `deploy.yml` with `client: <CLIENT_ENV>` **from `main`** should reach
  the `smoke` job and pass. It first reads from Google that every deployed function is ready, that
  its newest revision gets all requests, and that the public may call each name in
  `.github/smoke-endpoints.json`. This read starts no function. A `FAIL state` line names each
  function with a problem and the reason. The job then calls only the four functions in `CALLED`
  (`scripts/smoke-test.cjs`) for sign-in, the ticket list, the schedule and mail reports.
  On grouped sites it uses the browser's `/_api/` paths or the event's own
  Hosting origin for a mounted site. Mail reports and sites on the original
  layout use the direct `cloudfunctions.net` addresses. Do not make that list long: each call
  starts a copy that holds its CPU for about 15 minutes, and calling every function took a site to
  198 of its 200 CPUs (#2294). It also GETs
  `EVENT_PUBLIC_URL` and reads the live site: `version.json` must name the commit of the run,
  the home page, `/schedule`, `/speakers` and `/admin` must load the app, and `/low-bandwidth` must
  answer where the home page links to it. It does not sign in. The log names each called function
  that was not ready at first, its answers and the time it took. A `FAIL` line that says "had passed
  readiness" means that the function answered once and then failed its one check.
- To deploy one exact commit, set `sha` to its full SHA. Leave it empty to deploy the head of `main`.
  The guard refuses a commit that is not on `main`, a commit older than the live site unless
  `allow_older_sha` is on, and a commit from before the last change to `deploy-client.yml`: the steps
  come from the head of `main` and the scripts from the requested commit, so they must match. The
  run's title names the commit, because GitHub records the head of `main` as the run's own commit.
- To release one commit to several sites, dispatch the rehearsal site first with `sha: <the commit>`.
  When that run has passed and the site works, dispatch each client with the same `sha`. The fleet
  command `jawn-ops eventrunner release` does this. `main` can move on at any time.
- The Hosting predeploy (`scripts/prepare-hosting-shell.cjs`) reads `asset-files.json` from
  `EVENT_PUBLIC_URL` and ships the previous release's `assets/` files again for 48 hours
  (`scripts/lib/carry-assets.cjs`), so a tab opened before the deploy can still load its lazy
  chunks. A deploy without `EVENT_PUBLIC_URL`, or with the live list unreachable, carries nothing
  and logs why; open tabs then fall back to their one recovery reload.
- `updatesMeta` and `routeMeta` (`functions/src/public/og.cjs`) self-fetch the deployed hosting
  `index.html` as their SSR template and hold it per container (issue #27; M7 issue 4). That
  self-fetch carries its own three-second deadline (`TEMPLATE_FETCH_TIMEOUT_MS`), so a hosting
  connection that stalls rather than fails costs a reader three seconds and the held copy, not the
  function's whole timeout. After a hosting deploy a warm container still holds the previous
  build's asset references, and **`routeMeta` is the catch-all rewrite, so for it that stale copy
  is the first HTML every visitor gets.** The held copy is revalidated against hosting's ETag
  every ten seconds (`TEMPLATE_REVALIDATE_FLOOR_MS`), so the changeover takes at most ten seconds.
  No deploy redeploys these two functions for it; a hosting deploy by hand or by the publisher
  behaves the same way.
- **What each kind of file is cached for.** Hashed files under `/assets/` are kept for a year, because a changed file gets a new name. A hashed file that a deploy removed answers 404, not the page: the page kept for a year at that address would break whoever asked for it. Fonts keep a stable name, so they are kept for 30 days and a changed font can take that long to reach a returning reader. Pages revalidate on every load, in the console as well.
- **What `routeMeta` costs, and the cache header that bounds it.** Every public route that is not a
  static file now reaches a function on its first uncached load, rather than being rewritten
  straight to `index.html`. Three things bound that. A healthy response carries
  `Cache-Control: public, max-age=0, s-maxage=300, must-revalidate`, so the Hosting CDN — not the
  function — answers repeat traffic for the same URL, while `max-age=0, must-revalidate` keeps a
  reader's own browser from holding, or falling back to, a shell that names asset files a later
  deploy removed: `max-age=0` alone still lets a cache serve a stale copy under pressure. There is
  deliberately no `stale-while-revalidate` for the same reason. If a config or metadata lookup
  fails, the function serves the fallback with `s-maxage=15` so the CDN can absorb repeat
  requests during the outage and visitors can pick up recovered metadata sooner. The template
  is the revalidated per-container copy above, so
  a warm container transfers no body between deploys. And the config read is `core/config.cjs`'s
  shared 5-minute container cache, which `s-maxage` matches: a publish reaches search and social
  previews within that window instead of at the next cold start, and a hosting deploy clears the
  CDN. If a client reports a page preview that will not update, five minutes is the number to wait
  before looking for a real fault. The one cost the CDN does not absorb is scanner traffic:
  requests for addresses that do not exist (`/wp-login.php` and its friends) each miss the cache
  and reach the function, where they cost one Firestore page lookup and return the plain shell.
  That is a line on the functions invocation graph. `routeMeta` sets `maxInstances` to 20
  so that traffic stays bounded. The rewrite stays, because this function is the front door.
  App Check stays off this function. A crawler and a first visit have no App Check token.
- **The card image a deployment falls back to is a PNG, not the SVG placeholder.** The Open Graph
  and Twitter crawlers fetch the image themselves and do not reliably decode SVG, so a card built
  on `branding/og-default.svg` unfurls with an empty frame, which a reader takes for a broken link
  rather than a plain one. `routeMeta` therefore skips any SVG candidate, wherever it comes from (the
  `config/theme.logos.ogDefault` slot or `config/event.seo.defaultOgImagePath`, whose seeded value
  is that SVG), and points at `branding/og-default.png`, rendered by
  `scripts/dev/build-og-placeholder.mjs` and shipped in the web build. An operator who uploads a
  PNG or a JPEG through the Branding tab gets theirs instead. The tags state the image type always
  and the size only for the bundled card, which is the only one anything here has measured. The
  SVG stays in the bundle: the app renders it in-page, where SVG is fine.
- **`routeMeta` does not answer 5xx once it has ever fetched a template.** The site's whole front
  door is this function, so each read it makes degrades on its own: a hosting request that fails or
  answers non-2xx serves the held template, and a config read that fails — or an unset
  `EVENT_PUBLIC_URL` — serves that template with the event-level tags and no `noindex`, because a
  read that failed is not a page that does not exist. Only a container that has never fetched a
  template at all answers 500. If the first template fetch fails, check `EVENT_HOSTING_SITE`
  and confirm that `https://<site>.web.app/index.html` serves the app shell.
- The Hosting predeploy hook renames the built `index.html` to `app-shell.html`. This lets `/`
  reach `routeMeta` and preserves the exact shell bytes. The metadata functions still fetch
  `/index.html`, which Hosting rewrites to `/app-shell.html` ahead of the catch-all. The
  account and staff routes use the same static shell and retain their `noindex` headers.
  `/updates/**` reaches `updatesMeta` before `routeMeta` handles the remaining public routes.
  An authenticated route needs a static rewrite above the catch-all and a `noindex` header.
  `scripts/deploy-workflow.test.cjs` checks the rewrite order.
- The homepage uses the published hero title and subtitle for crawler metadata. Approved Spanish
  hero text adds `/?lang=es` and `/?lang=en` to the HTML alternates and sitemap. An unavailable
  Spanish version falls back to the English title, description and canonical. Hosting includes
  the query string in its cache key. Check alternating requests in an approved synthetic Hosting
  preview to verify the language, title, canonical and cache behavior together.
- Those same private sources appear again under `hosting.headers`, setting
  `X-Robots-Tag: noindex`. The shell they serve is one file for every route, so it cannot carry a
  per-route robots meta the way a `routeMeta` response can; hosting states it in the response
  header instead, which crawlers read the same way. Without it, the one part of the site with no
  server-set tags would be the part that most needs them.
- Both hosting rewrites name their function's Cloud Functions **region** in object form
  (`"function": { "functionId": "...", "region": "..." }`) — the shorthand string form
  (`"function": "routeMeta"`) silently defaults to `us-central1`, which would route every
  non-default-region client's public requests at a backend that does not exist there (a 404 from
  Hosting, not from the function). Region is per-client (`EVENT_FIREBASE_REGION`), while
  `firebase.json` is one file shared by every client's deploy — the same shape of problem
  `EVENT_HOSTING_SITE` is (target names, not literal site ids), and the same fix: the `hosting`
  job's "Set the function rewrite regions and routes for this project" step patches the **working copy** of
  `firebase.json` immediately before `firebase deploy --only hosting:site` reads it,
  defaulting to `us-central1` when `EVENT_FIREBASE_REGION` is unset (matching every other region
  default in this pipeline). It patches every object-form rewrite, so a rewrite added later cannot
  be left behind on the placeholder. Nothing is committed back — the committed file keeps
  `us-central1` as its placeholder, correct for that value and every client that doesn't override
  the region. The site publisher uses `patchHostingRoutes` in `scripts/lib/http-layout.cjs`
  to apply the region and the site's HTTP route map.
- **The staff end-time job exists.** After the first deploy that includes `endExpiredStaffAccess`,
  the same listing shows `firebase-schedule-endExpiredStaffAccess-<EVENT_FIREBASE_REGION>`, set to
  `every 1 minutes`, and it must be `ENABLED`. A paused job does not reopen an ended grant: the
  server and the rules still refuse it on every request. It only means a browser tab opened before
  the end time can keep reading until it reconnects.
- **The reminder scheduler job exists.** After the first deploy that includes
  `runScheduledReminders`, list the Cloud Scheduler jobs and find
  `firebase-schedule-runScheduledReminders-<EVENT_FIREBASE_REGION>`, set to `every 60 minutes`:

  ```sh
  gcloud scheduler jobs list --project=<GCP_PROJECT_ID> --location=<EVENT_FIREBASE_REGION> \
    --format="table(name,schedule,state)"
  ```

  The job must be `ENABLED`. A paused or missing job means no scheduled reminder goes out, and
  the admin's **Scheduled reminders** page then shows a last run older than an hour while a
  schedule is on. The job runs every hour on every deployment; a run with no schedule turned on
  reads one document and returns.
- If `google-github-actions/auth` fails with `permission_denied` on a run you expected to succeed
  (dispatched from `main`), the attribute condition (§1) or the repository+ref binding (§2) is the
  first thing to re-check — copy the exact `repository` and `ref` claims GitHub sent from the failed
  run's log against what the binding names.

### Compare public pages around a client deploy

A deploy must not change how a client's public site looks without the operator seeing the change.
Before a live client's site can deploy, capture its public pages before you dispatch `deploy.yml`.
After the `smoke` job passes, capture them again and compare:

```sh
node scripts/dev/compare-public-site.mjs --url "${EVENT_PUBLIC_URL}" --out before/
# dispatch and finish the deploy
node scripts/dev/compare-public-site.mjs --url "${EVENT_PUBLIC_URL}" --out after/ --baseline before/ --baseline-clock
```

The script reads the site's `sitemap.xml` and captures each page at 1440 and 390 px. It exits 1
and writes `after/report.md` when a page's text or pixels differ. Each listed page has a
`<page>-<width>-compare.png` (before, after, changed pixels in red) and, for text, a
`<page>.txt.diff`. Every capture in a run uses one fixed page clock, recorded in `capture.json` and `report.md`;
`--baseline-clock` reuses the before run's clock, so a countdown shows the same value in both. The
script captures each page twice; a page listed as "uncertain, look by hand" rendered differently
each time (the second capture is kept as `<page>-<width>-second.png`), often because live content
arrived late. Look at it, and run the
capture again before you use it as a baseline. The script captures only the pages in
`sitemap.xml`: a page published since the last deploy has no before capture and is listed as new. Show every listed change to the operator before you report the deploy done. The
comparison runs after the deploy, so an unexpected change is already live: roll back (§8) unless the
operator accepts it. An expected change (the content of this release) still needs that look. The script uses system Chrome with its sandbox on and needs no sign-in.

### Release one commit to every site

The fleet CLI does most of a release with one command, `jawn-ops eventrunner release --commit <sha>
--signer "<signature>"`: it deploys the rehearsal site, then all client sites at the same time. For
each site it reads the live pages and signs in as the operator. When every site is done, it reports
the shipped issues. A site can be held back or pinned to a commit. These steps are left for the
person or agent who releases:

1. **Choose the commit.** It must be the newest commit on `main`, and "CI gate" must have passed on
   it. Do not merge until the last site has been dispatched.
2. **Read what changed** since the commit that the clients have (`jawn-ops eventrunner live`). List the
   features to check in step 4. A change to the look or the words of a client site needs the
   owner's yes before step 5.
3. **Deploy the rehearsal site alone**: `jawn-ops eventrunner deploy rehearsal-nov4`. When `release`
   deploys the rehearsal itself, the clients start as soon as it succeeds and leave no time for step 4.
4. **Use the changed features on the rehearsal site**, on a phone width and a desktop width, signed
   in where the feature needs it. The automatic checks cover the state of the functions, sign-in and
   the main pages only. Capture the public pages of each client now (see above).
5. **Release.** Run `release` with `--dry-run`, read the plan, then run it without. The rehearsal
   shows `action=check_only` and is not deployed again. If a site fails, run the command that the
   output shows. The other sites are not affected.
6. **Compare the public pages of each client** with the captures from step 4, and show each change to
   the operator.

Measured on December 24, 2026 with three sites and about 210 functions, 10 functions at a time:

| Part | Minutes |
| --- | --- |
| Rehearsal deploy | 38, of which 33 for the functions |
| Step 4 and the start of the clients | 9 |
| Client deploys, side by side | 39, of which 34 for the functions |
| Whole release | 86 |

A release that changes no function takes about 6 minutes for each site.

### Field performance monitoring

Field performance monitoring is on by default for client sites. To turn it off for one site,
open **Settings → Features**, switch off **Field performance monitoring**, and save.
This sets `config/features.coreWebVitals` to `false`. An omitted setting uses the on default.
Event templates omit the source site's setting so the new site uses its own default.

On the next deploy, the upgrade removes the old `false` default stamped by `init-event-script`.
It keeps a client's explicit setting. The deployed public `/privacy` page displays the approved
collection and retention clauses when the site's published CMS content lacks them. Existing
CMS copy stays in place. The browser waits for live confirmation of the setting and the public
privacy page before sending its first beacon. If the page is unpublished or absent, reporting
stays paused. Demo and development builds send no beacons.

When enabled, the browser waits until after the first paint and samples 10% of documents. It keeps
the first report for each metric and navigation in a sampled document. Chrome reports supported soft
navigations. Other browsers use hard-navigation measurements. A total boot failure that never starts
the application cannot report a held-up state.

The browser reports Core Web Vitals and counts of waits that show the site's taking-longer message to
its own function. The application payload contains only a categorical route pattern, mobile or
desktop, a metric name, and a numeric value. The daily aggregate store contains the UTC day, route
pattern, device class, count maps keyed by metric and value bucket, and expiry time. Neither contains
a full URL, page-element selector, account identifier, cookie identifier, session identifier, IP
address, or IP address hash. Standard platform HTTP request logs are separate from the aggregate
store and are unchanged. The measurements use no third-party analytics endpoint.

The function stores only daily aggregate value buckets. Each bucket expires 30 days after the start
of its UTC day, so one observation is scheduled to expire after 29 to 30 days. The existing
maintenance job checks for expired aggregates every 30 minutes. A record can remain until the next
check. Browser support and the 10% sample can leave a route with few or no observations. The report
prints the upper edge of the bucket that contains the 75th percentile, so it is an approximation.
Anonymous input can be falsified by a hostile client. Use these results as field guidance, not as an
audit record.

Use the reporting script to read aggregates from a project or from a saved JSON fixture. It also
accepts a fixture on standard input. The script prints LCP, INP, CLS, the four LCP timing parts, and
held-up counts by route pattern and mobile or desktop class.

```sh
node scripts/report-web-vitals.cjs --project example-project-id
node scripts/report-web-vitals.cjs --input saved-web-vitals.json
node scripts/report-web-vitals.cjs --input - < saved-web-vitals.json
```

The project form uses Application Default Credentials. Run it only with an identity authorized to
read that client's aggregate collection.

### Recover tickets after missed provider webhooks

Staff select **Sync all tickets** in admin **Ticketing**. One `ticketingSync` run lasts at most 540 seconds. It starts no new page after 7 minutes or 50 pages and answers 200 with `truncated: true`, `stoppedReason` (`time-limit`, `page-limit` or `provider-error`) and `nextCursor`. To go on, POST `{ "cursor": "<nextCursor>" }`; the admin page does this with **Continue sync**. The cursor is the provider's page token and is not stored. A cursor the provider refuses answers 400 `bad-cursor`: start again with `{}`. Each ticket write is idempotent, so a repeated page or a new run is safe.

### Archiving an event with ticket sales

Pause new sales with the catalog's `salesPaused` setting while payment, held-capacity,
refund, dispute, or reconciliation work remains. Keep the event writable until those
obligations are settled and the existing `ticket_sync_queue` has no unresolved work.
Then enable `config/event.historicalDemo` to freeze the archive.

The archive flag stops native payment reconciliation, webhook queuing, and ticket
synchronization. These paths read the persisted policy before provider work and include
it in transactions that update orders, payment attempts, inventory, tickets, delivery
claims, and queued work. Freezing with an open payment or hold can therefore leave its
last local state unchanged even when Stripe later reports a payment or refund.

If an event was frozen before its obligations were settled, an authorized operator must
restore its writable policy and reconcile the existing orders before freezing it again.
Keep the original provider, account, payment attempts, and inventory records throughout
recovery; deleting a hold or making a replacement order does not establish the original
payment's outcome.

## 7. Rotating access

There is no key to rotate. To revoke a client's deploy access, remove the IAM policy binding from
§2 (`gcloud iam service-accounts remove-iam-policy-binding`) or delete the GitHub Environment; both
take effect on the next run, immediately.

## 8. Rolling back a bad deploy

`deploy-client.yml` deploys hosting, functions, rules/indexes, and content on every run — a bad
deploy is rarely just one of those. Roll back the piece that's actually broken; rolling back
everything when only one component regressed reintroduces whatever the other components' good
deploys fixed.

### Hosting

Firebase Hosting keeps prior releases. Fastest path is the Firebase Console — Hosting → the site →
release history → **Rollback** on the last-known-good release; it's a Console action against
`EVENT_HOSTING_SITE`, not a re-run of CI. From the CLI, with the same credentials an operator uses
for one-off scripts (not the deploy service account — this is a manual, watched action):

```sh
npx firebase hosting:clone <SITE_ID>@<GOOD_VERSION_ID> <SITE_ID>:live --project <GCP_PROJECT_ID>
```

Find `<GOOD_VERSION_ID>` in the Console's release history. The Firebase CLI has no command that
lists releases, and `hosting:clone` takes a version as `<SITE_ID>@<VERSION_ID>`, not as a channel.
This affects the served static bundle only — it does not touch functions, rules, or content.

New client sites keep the current Hosting release and three earlier releases on the live channel.
For an existing site, run this from the repository root with the authorized gcloud account. First
omit `--apply` to read the current setting. Apply the approved retention only after recording which
releases remain available for rollback.

```bash
set -o pipefail
gcloud auth print-access-token |
  node scripts/set-release-retention.cjs hosting <GCP_PROJECT_ID> <SITE_ID> --apply
```

The output gives the previous and confirmed count and the live release before and after the change.

### Saved copies of the public pages

`EVENT_OFFLINE_COPY` in the client's GitHub Environment decides whether phones keep a saved copy of
the public pages (ADR 0009). The Hosting predeploy writes the answer into `offline-policy.json`.

- To turn it on, set the variable to `true` and deploy the client. The site publisher job gets the
  variable in the same deploy, so a later content publish keeps the setting.
- To turn it off, set the variable to `false` or delete it, and deploy the client. Each phone deletes
  its saved copy the next time it opens or uses the site with a connection.
- Any other word stops the deploy.
- The copies also stay off while the site shows its coming-soon page, and for a build over
  2,097,152 bytes, for example after a change to larger fonts. The deploy log gives the size
  ("Public offline assets") and the reason. The next build that fits turns them on again.
- A Hosting rollback also brings back the `offline-policy.json` of that release. Read
  `<EVENT_PUBLIC_URL>/offline-policy.json` after a rollback.

### Functions

There is no one-click functions rollback the way Hosting has one; the fix is to redeploy the prior
good commit. Either revert on `main` and deploy normally, or dispatch the prior commit itself:

```sh
gh workflow run deploy.yml --ref main -f client=<CLIENT_ENV> -f sha=<GOOD_SHA> \
  -f allow_older_sha=true -f rollback_reason="<why>"
```

The dispatch ref stays `main`: the WIF binding (§1–2) refuses every other ref. The deploy covers
every surface, not only functions, and the guard refuses a commit from before the last change to
`deploy-client.yml`; revert on `main` then. Read "When NOT to roll back" below first.

### Firestore rules and indexes

`provision` deploys `firestore:rules` and `storage` on every run. **Deploy Firestore indexes and
functions** deploys changed indexes before the functions (§5). To roll back a rules regression,
revert on `main` and redeploy. Check for these two cases before you roll back.

- **A tightened rule that already blocked a write nobody needed** rolls back fine — nothing was
  lost by the tightening.
- **An index removed or narrowed** takes real time to rebuild once restored — Firestore composite
  index builds are not instant, and any query depending on the removed index fails (not degrades)
  until the rebuild finishes. Budget for that gap; it is not the same shape of "instant" as a
  Hosting rollback.

### Content snapshot implications

`content` (`generate-content.cjs`) regenerates `apps/web/src/generated/*` from live Firestore at
deploy time — rolling back **hosting** alone serves the *previous build's* generated snapshot,
which was correct for the config/content at that previous deploy's time, not for whatever's in
Firestore now. If a client has edited and published content since the bad deploy, a hosting-only
rollback can visibly regress their content even though nothing about their content itself broke.
When content has moved since the deploy you're rolling back from, prefer rolling forward (fix and
redeploy) over rolling back, or expect to re-publish the affected pages after the rollback.

**If this client has the site publisher enabled (§9), a hosting-only rollback does not hold.** The
next CMS publish invokes the `site-publisher` Cloud Run job, which rebuilds from its own image — the
one the last deploy pushed, i.e. the code you just rolled hosting back *from* — and redeploys
hosting over the rollback. So "re-publish the affected pages after the rollback", above, is the one
thing that will silently undo it. To hold a hosting rollback on a publisher-enabled client, either
set `EVENT_SITE_PUBLISHER_ENABLED=false` and deploy before rolling back, or roll the code back
properly (revert on `main`, deploy) so the rebuilt image carries the good code. §9.3 has the detail.

### When NOT to roll back

**Schema-forward migrations.** A deploy that changed the *shape* of a `config/*` document, added a
required field a running function now depends on, or changed what a Firestore trigger writes is not
safely undone by redeploying old function code against the new data shape (or vice versa) — the two
can disagree about what a document should look like, and that disagreement is a worse failure mode
than the original bug. If the deploy you want to roll back included a migration, roll **forward**
with a fix instead: write the small forward-fixing change, dispatch it, and treat the rollback
tooling above as being for deploys that were *behaviorally* wrong, not ones that changed a data
contract other code now depends on.

### Custom domain and readiness notes

A custom-domain rollback (attaching a different Hosting site, or reverting a
`EVENT_PUBLIC_URL`/authorized-domains change) does not take effect immediately even after the
Hosting/Auth Console steps are redone — DNS propagation and certificate issuance/reissuance can take
from minutes to about a day (§0–3, and `docs/CLIENT_ONBOARDING.md` §3 item 3). Re-run
`node scripts/init-event.cjs --check` after a domain change of any kind rather than assuming the
readiness table is still accurate; the sender-domain and Auth rows in particular are
operator-attested and do not re-verify themselves on a timer. See issue #66 for the fuller
per-client-subdomain (`client.eventrunner.org`) provisioning flow this repo will eventually build on
top of this same Hosting custom-domain mechanism — the wildcard-vs-per-client CNAME strategy is out
of scope here and tracked there, not in this runbook. The Cloud Run site-publisher has since landed
(#36) and is documented in §9; it is orthogonal to per-client subdomains, reaching the job as
ordinary per-client environment with no domain coupling, so nothing in §9 waits on #66.

### Custom web address status in the admin

An operator sets up a custom web address. A client admin cannot add or remove one: the `webAddress`
function refuses `add` and `remove` for every admin tier. **Settings → Web address** (ADR 0007)
shows the site's current address and, for a stored domain, its status (**Waiting for the
records**, **Ready to switch**, or **In use**) and **Check now**. A check, and the hourly
`webAddressCheck`, reads the domain's state in Firebase Hosting. The first time Hosting serves the
stored domain with a certificate, the check adds that domain to the Auth authorized domains, and
then the status says **Ready to switch**. A check never authorizes a domain Hosting does not serve,
or any domain but the stored one. If adding it fails, the record stays as it was and the next check
tries again.

The page reads the domain from the record `web_address/current`. Without that record the page shows
only the current address, and **Check now** answers "Contact us to set up your domain first."

To add a domain, run `scripts/add-web-address.cjs` with the client project's operator credentials,
the same as the removal script. Set `EVENT_HOSTING_SITE` too when the site is not the project id.

```bash
EVENT_FIREBASE_PROJECT_ID=<GCP_PROJECT_ID> node scripts/add-web-address.cjs summit.example.org --dry-run
EVENT_FIREBASE_PROJECT_ID=<GCP_PROJECT_ID> node scripts/add-web-address.cjs summit.example.org
```

`--dry-run` checks the domain and the stored record, and changes nothing. Without it the script:

1. Refuses a domain that is not a plain domain, and `*.web.app`, `*.firebaseapp.com` and
   `*.eventrunner.org` addresses. It refuses when a different domain is stored (remove that one
   first), and when a removal did not finish (run the removal again). When the same domain is
   stored it changes nothing and says so.
2. Asks Firebase Hosting for the domain. It reuses a domain Hosting already has, and restores one
   removed in the last 30 days.
3. Writes `web_address/current` with the status **Waiting for the records**, and prints the DNS
   records. Lines marked `Remove` are records that conflict with Hosting.

The record is written last. If the script stops part way, nothing is stored: run the same command
again. Hosting does not add the domain twice. The script does not change the authorized domains:
the check does that once Hosting serves the domain. The Hosting default domain stays a console
step (`docs/CLIENT_ONBOARDING.md` §3).

Then:

1. Give the client the printed records. If Hosting had not listed them yet, **Check now** on
   **Settings → Web address** shows them a few minutes later.
2. The hourly `webAddressCheck` and **Check now** move the status. It stays **Waiting for the
   records** until Hosting serves the domain with a certificate, which can take from minutes to
   about a day after the records are in. The first check after that adds the domain to the
   authorized domains, and the status shows **Ready to switch**.

The script needs, on the client project: `roles/firebasehosting.admin` (the Hosting domain),
`roles/datastore.user` (the record) and `roles/serviceusage.serviceUsageConsumer` (its Google calls
name the project for quota). A project Owner has all three, and so does the deploy service account
(§2).

The functions runtime account needs two roles on the client project for the status check, once.
`roles/firebaseauth.admin` lets the check read the authorized domains and add the stored domain:

```bash
gcloud projects add-iam-policy-binding <GCP_PROJECT_ID> \
  --member="serviceAccount:<FUNCTIONS_RUNTIME_ACCOUNT>" --role="roles/firebasehosting.admin"
gcloud projects add-iam-policy-binding <GCP_PROJECT_ID> \
  --member="serviceAccount:<FUNCTIONS_RUNTIME_ACCOUNT>" --role="roles/firebaseauth.admin"
```

The runtime account is `EVENT_FUNCTIONS_SERVICE_ACCOUNT` when set, else the project's default
compute service account. Without the roles the page answers "did not answer, try again" and the
function log names the refusal.

When the page says **Ready to switch**, finish the change by deploy, because the public address
is a deploy-time value:

1. Set `EVENT_PUBLIC_URL` to `https://<domain>` in the client's GitHub Environment (§3). Add the
   previous public address to `EVENT_ALLOWED_ORIGINS` if it is still served.
2. Deploy from `main`.
3. Run `node scripts/init-event.cjs --check`. The page shows **In use** after the next check.

The console's provisioner (ADR 0007, P8) will run this deploy for the client.

Until that deploy, email-code sign-in on the new domain fails with "We could not reach the sign-in
service". Google sign-in can work earlier, so it does not prove the email-code path.
The functions send CORS headers only for the deploy-time public address, the Hosting addresses and
`EVENT_ALLOWED_ORIGINS`. The public pages work before the deploy.

#### The www address

`add-web-address.cjs` stores one domain. When the client's domain is an apex domain such as
`summit.example.org` and the client wants `www.summit.example.org` to reach the event site, add
the www address in Hosting as a redirect to the apex. Ask first: when the www address already
serves another site, leave it alone. The record and the status check do not track the redirect.
Use an operator gcloud login on the client project. Set these first; the reads below use them:

```bash
P=<GCP_PROJECT_ID>; SITE=${EVENT_HOSTING_SITE:-$P}; D=summit.example.org
API="https://firebasehosting.googleapis.com/v1beta1/projects/$P/sites/$SITE/customDomains"
```

Only for the www redirect, create it:

```bash
curl -s -X POST -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "x-goog-user-project: $P" -H 'Content-Type: application/json' \
  --data "{\"redirectTarget\":\"$D\"}" "$API?customDomainId=www.$D"
```

Read a domain's state and DNS records with this function. Pass `www.$D` for the redirect, or `$D`
for the apex domain when the add script says Hosting is still preparing its records:

```bash
hosting_domain() {
  curl -s -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "x-goog-user-project: $P" \
    "$API/$1" | jq '{name, deleteTime, error: .error.status, hostState, ownershipState, cert: .cert.state,
      records: [.requiredDnsUpdates.desired[]?.records[]? | {domainName, type, rdata, requiredAction}],
      acme: [.cert.verification.dns.desired[]?.records[]? | {domainName, type, rdata, requiredAction}]}'
}
hosting_domain "www.$D"
```

Create each record marked `ADD` and delete each record marked `REMOVE`; a record marked `NONE` is
already right. For www, Hosting asks for a `CNAME www → <site>.web.app` and an
`_acme-challenge.www` TXT record. On Cloudflare, set the CNAME to **DNS only** (grey cloud). The
redirect works when the same read shows `HOST_ACTIVE`, `OWNERSHIP_ACTIVE` and `CERT_ACTIVE`. A new
record can take about 30 minutes to show as found, because resolvers keep the earlier empty answer
for the zone's negative-cache time.

#### Google sign-in on the site's own domain

Google's sign-in window says "Sign in to <auth domain>". By default that is
`<project>.firebaseapp.com`. Every web build checks whether the site's own domain (the host of
`EVENT_PUBLIC_URL`) can take its place (`apps/web/signInDomain.js`). It uses the domain when Hosting
serves `https://<domain>/__/auth/handler` and the project's Google OAuth client accepts that address
as a redirect URI. Otherwise it keeps the default. The build log shows the result in a
`sign-in domain:` line. The site uses its own domain only when a person is on that domain; its other
addresses keep the default.

Google has no API for either step below, so do them in the Cloud console of the client project. Then
run the Deploy workflow for the client.

1. Open `https://console.cloud.google.com/apis/credentials?project=<GCP_PROJECT_ID>`. Open **Web
   client (auto created by Google Service)**. Under **Authorized redirect URIs**, select **Add URI**,
   enter `https://<domain>/__/auth/handler`, and select **Save**. Keep the existing
   `firebaseapp.com` entry.
2. Open `https://console.cloud.google.com/auth/branding?project=<GCP_PROJECT_ID>`. Set **App name**
   to the event name and **User support email** to the support address. Under **App domain**, set the
   home page to `https://<domain>` and the privacy policy to `https://<domain>/privacy`. Leave the logo
   empty. Select **Save**. For an app in production with external users, Google can keep these
   settings as a draft until it verifies the brand. The **Branding** page then shows a verification
   status. Follow its steps
   ([brand verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)).

After step 1 and the deploy, the build log line names the domain, and the Google window on the site
says "Sign in to <domain>". After Google publishes the branding of step 2, the window shows the
event name.

## 9. Site publisher (optional, per client)

**What it does.** The frontend reads CMS content from Firestore at runtime, so a publish is already
live for human visitors the moment `cmsPublish` commits (ADR 0001, decision 4). What lags is the static
snapshot in the deployed bundle — the first paint, and the only thing a crawler that does not run
JavaScript ever sees. The `site-publisher` Cloud Run job closes that gap on demand: after a
successful publish, `cmsPublish` starts one execution, which runs `generate-content.cjs` against
this project's **published** collections, rebuilds the bundle with this client's `VITE_*` values,
and runs `firebase deploy --only hosting`. Entirely inside the client's own project, under the
job's own service account — no GitHub token, no `repository_dispatch`, no cross-project credential
(ADR 0001, decision 4; the container is `publisher/Dockerfile`, the logic is
`scripts/publish-site.cjs`).

A save of the event, feature or branding settings, opening or closing the site, a change to a
speaker the public can see, and the delete of a published record start the same job. Speaker edits
and deletes made while a job has not started yet share that job.

**Until a rebuild ends, or on a site without this job,** the snapshot is older than the site.
`routeMeta` and `updatesMeta` compare the build time in `index.html` with the last publish, delete,
settings save and public speaker change, and mark the page they serve. A marked page keeps its loading frame
until the live content answers, so readers do not see old content that jumps. After four seconds, or
with no connection, it shows the snapshot. A deploy or a rebuild ends this. The signed-in pages and
`/schedule/mine` are static files and carry no mark. A copy the CDN stored before the change stays
unmarked for up to five minutes.

**Sitemap, robots, and manifest do not wait for this job.** `scripts/publish-site.cjs` writes
`sitemap.xml`, `robots.txt`, and the web manifest from a live Firestore read, but this job runs only
when a CMS publish triggers it — a fresh deployment, and every ordinary `deploy-client.yml` run,
never runs it at all. That workflow's `build` job instead runs `scripts/write-site-files.cjs` right
after `npm run build`, from the SAME generated snapshot the build just used (never the committed
demo copy), through the same builders in `scripts/lib/site-manifest.cjs` — so a client's site never
goes without these files between its first deploy and its first content publish, whether or not the
site publisher is enabled at all.

**App icons.** The manifest lists `app-icon-192.png` and `app-icon-512.png`, which the `appIcon`
function serves from the live square icon slot (#1696), so a new upload needs no deploy. Both paths
also write the fallback icons the function redirects to, `branding/app-icon-192.png` and
`branding/app-icon-512.png` (#218). When the square icon slot
(`config/theme.logos.mark`) names an uploaded square PNG, the job reads it from
`EVENT_STORAGE_BUCKET` over its public download URL and resamples it. `branding/` is public read in
`storage.rules`, so neither the publisher nor the `build` job needs an IAM change or a credential
for this. Any other slot value ships the neutral placeholder icons, and the job log names the
reason on a line that starts `app icons: neutral placeholder:`. An icon problem never fails the job.

**It is optional.** With `EVENT_SITE_PUBLISHER_ENABLED` unset or `false`, nothing below exists, the
`publisher` deploy job is skipped, `EVENT_SITE_PUBLISHER_JOB` is never written into the functions
env, and `cmsPublish` skips the invoke without writing anything. That is the phase 2–4 behavior:
publishes work, and the crawler snapshot refreshes at the next deploy.

### 9.1 One-time setup per client

For a client the site builder made, run the **Provision client** workflow on `main` with the
client's request ID as `application_id` and `sync_publisher` checked
(`scripts/provision-client.cjs --sync-publisher`). It runs as the provisioner, the only identity
that owns a client project and so the only one that can make the IAM grants below. It checks that
the request, its build record, the project's owner label and the GitHub Environment all name the
same client. Then it does every step in this section, reads each grant back, and sets the two
Environment variables last, so a refused grant leaves the publisher off. A second run changes
nothing. It does not deploy: run one Deploy of `main` for the client afterwards.

The commands below are what that mode does. Run them by hand only for a project the site builder
did not make, as the client project provisioner, before enabling the publisher.

Enable the two APIs the job needs (`run.googleapis.com` is already in §2's list):

```sh
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  --project=<GCP_PROJECT_ID>
```

Create the job's runtime service account. **This is a different identity from the deploy service
account (§2) and from the functions runtime account (§3).** It is the account the job runs as, and
its grants are the entire blast radius of a compromised publisher image:

```sh
gcloud iam service-accounts create site-publisher \
  --project=<GCP_PROJECT_ID> \
  --display-name="Event Runner site publisher (<CLIENT_ENV>)"

PUBLISHER_SA_EMAIL="site-publisher@<GCP_PROJECT_ID>.iam.gserviceaccount.com"

for role in \
  roles/datastore.user \
  roles/firebasehosting.admin \
  roles/storage.objectViewer \
  roles/serviceusage.serviceUsageConsumer
do
  gcloud projects add-iam-policy-binding <GCP_PROJECT_ID> \
    --member="serviceAccount:${PUBLISHER_SA_EMAIL}" \
    --role="${role}" \
    --condition=None
done
```

Why exactly those four, and nothing more:

- `datastore.user` — `generate-content.cjs` reads `config/*` and the published CMS collections, and
  `publish-site.cjs` writes its terminal status back to the `cmsPublishQueue` row. Read-only
  (`datastore.viewer`) is not enough for that status write.
- `firebasehosting.admin` — the one thing the job exists to do. It cannot deploy functions, rules,
  or indexes: `publish-site.cjs` only ever runs `firebase deploy --only hosting:site`, and no role
  here would let it do otherwise.
- `storage.objectViewer` — branding assets under `EVENT_STORAGE_BUCKET` that the snapshot
  references. **Viewer, not admin**: the job never writes to Storage.
- `serviceUsageConsumer` — required for the Firebase CLI's API calls to bill against this project.

Notably absent: no `run.admin` (the job does not manage itself), no `artifactregistry` role (it does
not push images; the deploy service account does that), no `iam.serviceAccountUser`, and no
`secretmanager.secretAccessor` — the job needs no secrets.

The deploy service account (§2) already carries `artifactregistry.writer` and `run.developer`, which
let the workflow push the image and update the Cloud Run job. Give it
`iam.serviceAccountUser` on the publisher account so it can deploy a job that runs as that account:

```sh
gcloud iam service-accounts add-iam-policy-binding "${PUBLISHER_SA_EMAIL}" \
  --project=<GCP_PROJECT_ID> \
  --member="serviceAccount:${DEPLOY_SA_EMAIL}" \
  --role="roles/iam.serviceAccountUser"
```

Create the registry and job from the repository root in the client's project and region. Set `EVENT_FIREBASE_REGION` and
`EVENT_FUNCTIONS_SERVICE_ACCOUNT` in your shell to match the client's GitHub Environment if it
overrides either default. The initial container exits with an error if invoked. The first Deploy
installs the publisher image and uses its entrypoint.

```sh
(
  set -euo pipefail
  project="<GCP_PROJECT_ID>"
  region="${EVENT_FIREBASE_REGION:-us-central1}"
  retention=(--apply --dry-run)
  if ! gcloud artifacts repositories describe run-of-show \
      --location "$region" --project "$project" >/dev/null; then
    gcloud artifacts repositories create run-of-show \
      --repository-format=docker --location "$region" --project "$project" \
      --description="Run of Show site-publisher images"
    retention=(--apply)
  fi
  gcloud auth print-access-token |
    node scripts/set-release-retention.cjs publisher "$project" "$region" "${retention[@]}"
  if ! gcloud run jobs describe site-publisher --region "$region" --project "$project" >/dev/null; then
    gcloud run jobs create site-publisher \
      --image us-docker.pkg.dev/cloudrun/container/job:latest --command=/bin/false \
      --max-retries=0 --service-account "$PUBLISHER_SA_EMAIL" \
      --region "$region" --project "$project"
  fi
  runtime_sa="${EVENT_FUNCTIONS_SERVICE_ACCOUNT:-}"
  if [ -z "$runtime_sa" ]; then
    project_number="$(gcloud projects describe "$project" --format='value(projectNumber)')"
    runtime_sa="${project_number}-compute@developer.gserviceaccount.com"
  fi
  gcloud run jobs add-iam-policy-binding site-publisher \
    --region "$region" --project "$project" \
    --member="serviceAccount:${runtime_sa}" --role=roles/run.jobsExecutorWithOverrides
)
```

`cmsPublish` needs `roles/run.jobsExecutorWithOverrides` on this job to pass `PUBLISH_QUEUE_ID`
as a container override. The binding belongs to the functions runtime identity and applies only
to this job.
For an enabled client with an existing registry and job, this block keeps both
resources and adds the executor binding if it is missing.

Then set the two GitHub Environment variables from §3:

| Variable | Value |
|---|---|
| `EVENT_SITE_PUBLISHER_ENABLED` | `true` |
| `EVENT_PUBLISHER_SERVICE_ACCOUNT` | `site-publisher@<GCP_PROJECT_ID>.iam.gserviceaccount.com` |

`validateDeployEnv` fails the deploy if the flag is `true` and the account is unset — there is
deliberately no default, because a blank would hand the job whatever identity Cloud Run picks.

The next deploy from `main` checks the registry and the job's executor grant, then pushes an image
tagged with the commit SHA and updates the job with this client's environment.

**Ordering on the first enable.** The `publisher` job and the `functions` job run independently in
the same workflow run. Wait for the run to complete before publishing through the CMS.

### 9.2 Verifying it

```sh
# The job exists, runs as the right identity, and carries this client's env.
gcloud run jobs describe site-publisher \
  --region=<EVENT_FIREBASE_REGION> --project=<GCP_PROJECT_ID> \
  --format="yaml(spec.template.template.serviceAccountName, spec.template.template.containers[0].image)"

# run.jobsExecutorWithOverrides is bound on THE JOB, to the functions runtime account only.
gcloud run jobs get-iam-policy site-publisher \
  --region=<EVENT_FIREBASE_REGION> --project=<GCP_PROJECT_ID> --format="json(bindings)"

# End to end, without going through the CMS: start one execution by hand.
gcloud run jobs execute site-publisher --wait \
  --region=<EVENT_FIREBASE_REGION> --project=<GCP_PROJECT_ID>
```

A hand-started execution takes no `PUBLISH_QUEUE_ID`, so it publishes the site and writes no status
row — which makes it the safe way to test the container itself.

Then the real path: make a trivial CMS edit, publish it, and check that
`cmsGetPublishQueue` shows the row with `publisher.invoke.status: 'invoked'` followed by
`publisher.status: 'done'`, and that the deployed HTML source (not the rendered page —
`curl -s <EVENT_PUBLIC_URL> | grep`) carries the new content.

The exit code names the stage, so triage rarely needs the log:

| Exit | Meaning |
|---|---|
| `0` | published |
| `1` | an unexpected error in the entrypoint itself |
| `2` | the job's environment is invalid — nothing ran; compare `gcloud run jobs describe` against §3 |
| `3` | `generate-content.cjs` failed — usually `datastore.user` missing, or `config/event` absent |
| `4` | the vite build failed — a missing `VITE_*` value, or the task ran out of memory |
| `5` | `firebase deploy --only hosting` failed — usually `firebasehosting.admin` missing |
| `6` | writing sitemap.xml, robots.txt, or the web manifest failed — usually `config/event` or `cmsPages` unreadable; runs after the build, before hosting deploys |

Common failures on the invoke side, from the queue row's `publisher.invoke.error`:

- `Cloud Run responded 403` — the `run.jobsExecutorWithOverrides` grant is missing or was applied to the wrong
  identity. Re-check the runtime account against §3's `RUNTIME_SA_EMAIL`.
- `Cloud Run responded 404` — the job does not exist in that region. Check
  `EVENT_FIREBASE_REGION` matches where the deploy created it.

### 9.3 Interaction with rollback

§8 is the rollback procedure; this is only what changes once a client has a publisher. The publisher
deploys hosting from **whatever commit built its image**, not from the currently deployed bundle,
which turns §8's "Hosting" rollback from a durable action into a temporary one. Two consequences
worth knowing before an incident:

- **Rolling back hosting alone does not stick.** A Firebase Hosting rollback in the console is
  undone by the next CMS publish, because the job rebuilds from its image and redeploys. To hold a
  rollback, either disable the publisher (`EVENT_SITE_PUBLISHER_ENABLED=false`, then deploy) or roll
  the code back properly — revert on `main` and let the deploy rebuild the image.
- **Rolling back the code is a deploy.** Reverting on `main` rebuilds and repushes the image under
  the new commit SHA and updates the job, so the next publish uses the rolled-back code.

### 9.3.1 The publisher does not redeploy the SSR meta functions

Like a client deploy, a CMS publish changes the hosting release without restarting a single
function container. The publisher could not redeploy them anyway: its service account holds
`firebasehosting.admin` and nothing else, on purpose (§9.1).

That is survivable rather than an outage because the held template is revalidated against hosting's
ETag rather than trusted for a fixed span: past `TEMPLATE_REVALIDATE_FLOOR_MS` (ten seconds,
`functions/src/public/og.cjs`) the next request revalidates, the changed build answers 200 with the
new body, and the container is current from then on. The exposure is that ten-second floor, not the
five minutes a flat cache would have cost.

If a client does report a blank page straight after a publish, that window is the first thing to
rule out — wait ten seconds and reload. Redeploying the two functions
(`firebase deploy --only functions:updatesMeta,functions:routeMeta`) clears it immediately.

Stranded rows are not an incident. If neither `cmsPublish` nor the job reports a result, the
`cleanupStrandedPublishRows` sweep (`functions/src/maintenance/cleanup.cjs`, every 30 minutes) marks
the row failed after 90 minutes and alerts once — a failed publish row is resumable from the CMS,
and a failed publisher row just means the snapshot is stale until the next publish or deploy.

### 9.4 Cost

The job runs on demand — once per CMS publish or other change named in §9, plus whatever an operator starts by hand. There is
no idle cost: a Cloud Run job bills only while an execution is running, and it has no minimum
instances and no request-serving footprint between executions. One execution is a few minutes of 2
vCPU / 4 GiB, so a normal editing day costs cents. Each new publisher build pushes one tagged
manifest. The `run-of-show` repository keeps the current publisher image and three earlier images
when cleanup is active. Artifact Registry removes older versions in its background cleanup.
Existing repositories start in dry-run mode because earlier builds pushed multiple manifests per
tag. The cleanup deletes for real only after an operator applies it.

For a client the site builder made, use the **Provision client** workflow on `main`, one client per
run, with the request ID as `application_id` and one word in `publisher_cleanup`:

| `publisher_cleanup` | What it does |
|---|---|
| `check` | Reads only. Reports the mode, the number of images, the four images the policy keeps, the image the job uses, and each problem that would stop `apply`. |
| `prepare` | Sets the policy in dry-run mode if it is missing, and turns on the Artifact Registry data write audit log. Google records a dry run's deletions only there, and the log is off by default. |
| `apply` | Does the same reads as `check`. With no problem, it makes the policy delete and reads it back. |

1. Run `check`. If the policy or the log is missing, run `prepare` and wait at least a day. Google
   runs the cleanup about once a day.
2. Run `check` again. It must report no problem.
3. Run `apply`. Run `check` again a day later for the new number of images.

Leave the audit log on after `apply`. Google records cleanup deletions only there, so without it
nobody can see which image was deleted and when. Google keeps an entry for 30 days. `check` and `apply` also read it if an operator
puts the cleanup back in dry-run mode. It records only writes to Artifact Registry, which happen on
a publisher build, a site release or a cleanup, so it adds few entries.

`apply` stops when the job uses an image that is not among the newest four, for example after a
rollback, because the policy protects only the newest uploads. It also stops when a kept image has
no tag or is an index, when a dry run from the last three days names an image that was among the
newest four at that time, or when the log is empty or unread.

For a project the site builder did not make, inspect the same log and images by hand. Verify that
the log preserves the four newest published tags and the current job image before applying cleanup
without `--dry-run` (§9.1). To inspect the images:

```sh
gcloud artifacts docker images list \
  "<EVENT_FIREBASE_REGION>-docker.pkg.dev/<GCP_PROJECT_ID>/run-of-show/site-publisher" \
  --project=<GCP_PROJECT_ID>
```

The alternative — putting the snapshot refresh on a nightly schedule — is what phases 2–4 specified
and costs a build a day whether or not anything changed. Nothing in this repo
implements it: the refresh went straight from "next deploy" to this on-demand job.

### 9.5 What a site costs with no visitors

About **$3 a month**, and about **$4** with the publisher images that a site in regular use keeps.
Read on December 22, 2026 from a test site with no release and almost no visitors since December 3,
and priced at Google's list prices for `us-central1`. It is measured use at list price, not an invoice.

| Part | Use in 30 days | Cost |
|---|---|---|
| Functions, mostly the scheduled jobs | 82,000 vCPU-seconds, 11,000 GiB-seconds, 114,000 requests | $2.05 |
| Cloud Scheduler | 7 jobs | $0.70 |
| Secret Manager | 4 secret versions | $0.24 |
| Cloud Storage | 0.4 GiB | $0.01 |
| Firestore, Hosting and logs | Below the free amount of each project | $0 |
| Publisher images (section 9.4) | About 10 GiB on a site in regular use | $0.94 |

The table leaves out the free amounts that all projects of one billing account share, because more
sites use them up. It does not include Postmark, a domain, visitors, or the work of a release. The
function use is that of a normal day, times 30. On December 17 to 20, Google billed the hourly
reminder job for up to 50 times its normal time, about $1 in all. The cause is not known.

## 10. Project site on GitHub Pages

This section is not per client. It covers the project's own site: the homepage, the support,
privacy and terms pages, the product and About pages, the guides under `docs/docs/`, and the
static demo under `docs/demo/`.
`.github/workflows/pages.yml` builds the site and deploys it on every push to `main`.

**One value sets the address.** `scripts/lib/pages-site.cjs` holds the public address of the site:
an https origin and a path base. `scripts/build-pages.cjs`, `scripts/build-demo.cjs`, and
`scripts/check-docs.cjs` read it. It sets the canonical and social card URLs, every root-relative
link, the demo's Vite base, and how the link checker maps a path to a file under `docs/`.

| Address | Path base | Where it comes from |
|---|---|---|
| `https://eventrunner.org/` | `/` | the committed default |
| `https://centercoopmedia.github.io/eventrunner/` | `/eventrunner/` | the `PAGES_BASE_URL` repository variable, only to go back (below) |

The committed `docs/docs/` and the hand-written pages (`LANDING_PAGES` in `scripts/lib/pages-public-files.cjs`) are
built for the committed default. When the `PAGES_BASE_URL` repository variable is set, the
workflow renders the pages again for that address before it builds the demo and checks the links.
The workflow commits nothing.

**Only website files are uploaded.** After rendering and link checks, `scripts/stage-pages.cjs`
copies the allowlisted pages, assets, and built demo into `dist/pages`. The Pages artifact uses
that directory. Source Markdown, ADRs, operator runbooks, plans, and PR evidence stay in the
repository. Old engineering documentation URLs show a short, unindexed handoff to the source
on GitHub. Public guide navigation and search use only `SECTIONS` in
`scripts/lib/pages-manifest.cjs`. Add a new marketing route to `LANDING_PAGES` before linking
to it; put new marketing images under `docs/assets/`.

**The workflow does not deploy to a wrong address.** Before it deploys, the workflow compares the
address with the URL that Pages reports. If they are not the same, the run fails and the site that
is live now stays live. The message names both addresses.

**The address and the domain change together.** With a base of `/`, every link points at the
domain root. While the site is served at the github.io project path, those links break. A site
built for `/eventrunner/` breaks in the same way when it is served from the custom domain. Do the
steps below in this order.

### 10.1 Switch the site to eventrunner.org

1. **Verify ownership first.** In organization settings, open Pages → Verified domains and
   verify `eventrunner.org` with the required TXT record. Keep that verification record.
   Do not publish Pages DNS until GitHub confirms ownership.
2. **DNS.** For `eventrunner.org`, add `A` records to `185.199.108.153`, `185.199.109.153`,
   `185.199.110.153` and `185.199.111.153`, `AAAA` records to `2606:50c0:8000::153`,
   `2606:50c0:8001::153`, `2606:50c0:8002::153` and `2606:50c0:8003::153`, and
   `CNAME www → centercoopmedia.github.io`. On Cloudflare, set each record to **DNS only** (grey
   cloud). If a record is proxied, GitHub cannot issue the certificate. Leave the `MX` and `TXT`
   records alone: they carry the domain's email. Wait until `dig +short eventrunner.org A` returns
   the four addresses.
3. **Variables.** Go to Settings → Secrets and variables → Actions → Variables. Add the repository
   variables `PAGES_SUPPORT_NAME` and `PAGES_SUPPORT_EMAIL`, which fill in who clients reach on the
   homepage and the support, privacy and terms pages, and `PAGES_BASE_URL` with the value
   `https://eventrunner.org/`. Until step 4, a Pages
   run fails at the address check and deploys nothing. The live site does not change.
4. **Custom domain.** Go to Settings → Pages → Custom domain. Enter `eventrunner.org` and
   save. With a workflow-deployed site, GitHub ignores a `CNAME` file in the artifact, so this
   setting is the only place for the domain. From now until step 5 ends, the live site has broken
   links, so do step 5 immediately. The DNS check can finish while step 5 runs.
5. **Deploy.** Go to Actions → Pages → Run workflow, on `main`. The run renders the site for the
   new address, checks every link, compares the address with the Pages URL, and deploys.
6. **HTTPS.** When the DNS check passes and the certificate is issued, turn on "Enforce HTTPS" in
   Settings → Pages.

To check the result:

```sh
curl -sI https://eventrunner.org/ | head -1           # 200
curl -sIL https://eventrunner.org/support | grep '^HTTP' | tail -1            # 200
curl -sIL https://eventrunner.org/privacy | grep '^HTTP' | tail -1            # 200
curl -sIL https://eventrunner.org/terms-of-service | grep '^HTTP' | tail -1   # 200
curl -sI https://eventrunner.org/demo/ | head -1      # 200
curl -sI https://eventrunner.org/docs/ | head -1      # 200
curl -sI https://centercoopmedia.github.io/eventrunner/ | grep -i '^location'   # the new host
curl -s https://eventrunner.org/ | grep canonical     # https://eventrunner.org/
```

Open a documentation page and the demo, and make sure that the styles, fonts, favicon, and links
load from the new host.

The committed default in `scripts/lib/pages-site.cjs` is `https://eventrunner.org/`, so the
`PAGES_BASE_URL` variable is not needed for this domain and can be deleted. To serve the site from
a different domain later, set `DEFAULT_PAGES_BASE_URL` to it in a pull request, run
`node scripts/build-pages.cjs`, and commit the output together with the tests that name the
default address.

**To go back** to the github.io address, first remove every Pages A, AAAA and CNAME record
for the custom hostname, including `www`, and wait for their previous DNS TTLs to expire.
Keep the Pages custom-domain binding and organization verification until those cached records
have expired. Then delete the custom domain in Settings → Pages. Finally set the `PAGES_BASE_URL`
variable to `https://centercoopmedia.github.io/eventrunner/` and run the Pages workflow again.

To see what an address changes, without writing a file:

```sh
PAGES_BASE_URL=https://eventrunner.org/ node scripts/build-pages.cjs --check   # shows what would change
node scripts/lib/pages-site.cjs                                                    # prints the address in use
```

## 11. Client console

The client console ([ADR 0007](adr/0007-client-console-self-serve-onboarding.md)) is one CCM-owned Firebase project at `console.eventrunner.org`. It is not a client deployment, so sections 0 to 9 do not apply to it. Its code is in `console/`, and [console/README.md](../console/README.md) describes it. This section is the one-time setup and a manual deploy. The full runbook, with a deploy workflow, comes later.

### 11.1 One-time setup

1. Create the console Firebase project on the Blaze plan. Turn on Firestore (Native mode) and Authentication.
2. In Authentication, turn on these sign-in methods:
   - **Google**.
   - **Email/Password** with **Email link (passwordless sign-in)**.
   - **Microsoft**. This needs an app registration in Microsoft Entra ID (Azure portal, **App registrations**). Allow accounts in any organizational directory and personal Microsoft accounts. Add the redirect URI that the Firebase Microsoft provider shows (`https://<auth domain>/__/auth/handler`). Make a client secret, then put the application (client) ID and the secret in the Firebase Microsoft provider. Write down when the secret expires.
3. In Authentication settings, add `console.eventrunner.org` to the authorized domains.
4. In Hosting, add the custom domain `console.eventrunner.org`.
5. In Postmark, make a server for the console and verify its sender domain. Store the server token in the console project:

   ```sh
   cd console
   npx firebase functions:secrets:set CONSOLE_POSTMARK_TOKEN --project <console-project-id>
   ```

6. Write `console/functions/.env` (Git ignores it):

   ```sh
   CONSOLE_PUBLIC_URL=https://console.eventrunner.org
   CONSOLE_MAIL_FROM=Event Runner <hello@console.eventrunner.org>
   ```

7. In the Firestore data viewer, make the document `console_config/operators` with an array field `emails`. Add each CCM operator's address in lowercase.

   For a person who may read the console and change nothing, add the lowercase address to an array field `viewers` in the same document. It works after a console deploy that includes view-only access. To change an operator to view only, first check that `emails` keeps another operator who can sign in, add the address to `viewers`, then remove it from `emails`: an address in both lists is an operator. Each edit takes effect on the person's next request. Nothing else edits these lists, and nothing stops you from removing the last operator.
8. Set up account connections (ADR 0007). The two secrets must exist before any deploy, because a function that names a secret will not deploy without it. Until a provider is ready, store a placeholder and leave its client id out of `.env`: the tickets step then says the choice is not available yet.

   ```sh
   cd console
   npx firebase functions:secrets:set CONSOLE_STRIPE_SECRET_KEY --project <console-project-id>
   npx firebase functions:secrets:set CONSOLE_EVENTBRITE_CLIENT_SECRET --project <console-project-id>
   ```

   - **Stripe**: in the platform account, turn on Connect and OAuth for Standard accounts. Add the redirect URI `https://console.eventrunner.org/connect/stripe/return`. Put the Connect client id in `console/functions/.env` as `CONSOLE_STRIPE_CLIENT_ID`. Use the test mode client id and key for a rehearsal, with `CONSOLE_TEST_MODE` set (§11.2).
     - A new account's live client id stays unavailable until the sandbox setup is done, payments are activated, and the Connect integration questions are answered. Do them in that order.
     - The console's secret key exchanges and revokes connection tokens. Platform endpoint setup uses **Webhook Endpoints, Event Destinations: Write**, and OAuth uses **Connect OAuth: Write**, both on the platform account itself. Live builds register private routes to one shared Console receiver and do not read this platform API key. Set up `CONSOLE_STRIPE_WEBHOOK_SECRET`, the receiver's read access to `stripe-webhook-` secrets, and the provisioner's write access by following the [shared receiver migration runbook](runbooks/stripe-connect-receiver.md). Complete NC Local's migration before deploying the Console version that admits more live accounts.
     - Creating a live key emails a verification link to the Stripe login address. Give that address a working mail route first. If mail to it bounced earlier, Stripe can stop sending: **Personal details** then shows "We've had trouble sending you emails," and the key pop-up keeps saying a link was sent.
   - **Eventbrite**: make an app, and set its OAuth redirect URI to `https://console.eventrunner.org/connect/eventbrite/return`. Put its API key in `console/functions/.env` as `CONSOLE_EVENTBRITE_CLIENT_ID`, and its client secret in the secret above.
   - **Secret Manager**: turn on the Secret Manager API in the console project. Give the functions' runtime service account the **Secret Manager Admin** role, with an IAM condition on the secret name prefix `projects/<project-number>/secrets/connection-`, so it cannot change other secrets. Without a condition, the role reaches every secret in the project.

### 11.2 Deploy

Dispatch `.github/workflows/deploy-console.yml` from `main`. It runs in the GitHub Environment `console`, which is limited to `main`, and signs in with Workload Identity Federation as the console's deploy service account. The provider's condition names this workflow and that Environment, so no other workflow can use it.

To deploy one exact commit, set `sha` to its full SHA. Leave it empty to deploy the head of `main`. The guard refuses a commit that is not on `main`, and a commit older than the live console unless `allow_older_sha` is on. The run's title names the commit, because GitHub records the head of `main` as the run's own commit.

It deploys Firestore rules and indexes and waits until every index is ready, then the functions with `scripts/deploy-functions.cjs` from `console/` in the same batches as a client site, then hosting, whose rewrites name the functions. After hosting it reads `/version.json` from `CONSOLE_PUBLIC_URL`, which must name the deployed commit. A requested commit from before the Console published this file skips the check.

| Environment variable | Holds |
|---|---|
| `WIF_PROVIDER`, `WIF_SERVICE_ACCOUNT` | The deploy identity |
| `CONSOLE_PROJECT_ID` | The console project |
| `VITE_CONSOLE_FIREBASE_API_KEY`, `VITE_CONSOLE_FIREBASE_AUTH_DOMAIN`, `VITE_CONSOLE_FIREBASE_APP_ID` | The public web settings |
| `VITE_CONSOLE_SIGN_IN_PROVIDERS` | Comma-separated: `google`, `microsoft`. Leave it empty to offer only the emailed link. List a method only after step 2 of §11.1 sets it up, or its button fails for the client. |
| `VITE_CONSOLE_HELP_EMAIL` | The address clients see for reaching the hosting team, on every console page. Set it before sending a signup link: refusals and failed builds tell clients to ask the hosting team, and unset, no page says how. |
| `CONSOLE_HELP_NAME` | The person clients are told to ask, in the help line and in messages about signup links, withdrawn requests, failed builds and notes. Unset, they say the hosting team. |
| `CONSOLE_PUBLIC_URL`, `CONSOLE_MAIL_FROM` | Written to `console/functions/.env` at deploy |
| `CONSOLE_STRIPE_CLIENT_ID`, `CONSOLE_EVENTBRITE_CLIENT_ID` | Also written to `.env`. Unset means the choice is not available yet. |
| `CONSOLE_GITHUB_APP_ID`, `CONSOLE_GITHUB_INSTALLATION_ID`, `CONSOLE_GITHUB_REPOSITORY` | Also written to `.env`. Unset means a build does not start, and operators are told. |
| `CONSOLE_TEST_MODE` | Also written to `.env`. Leave it unset on a console that serves clients. `true` makes a rehearsal console: acceptance lets a test-mode ticket account through, and every build it starts runs in test mode. Only the ticket account is in test mode: a build still makes real, billed resources. |

A deploy does not delete a function that left the code. It finishes, and the log has a warning with the name and region of each one. A removed public function keeps answering at its direct address until it is deleted. This workflow has no `retire_functions` input, so check when the function was last called (**Removed Functions**, step 1), then run `npx firebase functions:delete <name> --region <region> --project <console-project-id>` from `console/`. Read the list it shows before you confirm.

Two optional values in the `console` Environment fill `console_config/alerts` on each deploy (`scripts/set-console-alerts.cjs`): the secret `CONSOLE_AGENT_ALERT_EMAILS` (comma-separated addresses for `agentEmails`) and the variable `CONSOLE_SKIP_ORDER_CHECK` (comma-separated project IDs for `skipOrderCheck`). The address list is a secret because the Actions log is public. An unset value leaves its field as it is, so clear a field in the Firebase console.

Every other secret stays in the console project's Secret Manager: `CONSOLE_POSTMARK_TOKEN`, `CONSOLE_STRIPE_SECRET_KEY`, `CONSOLE_STRIPE_WEBHOOK_SECRET`, `CONSOLE_EVENTBRITE_CLIENT_SECRET`, `CONSOLE_GITHUB_APP_PRIVATE_KEY`. A function that names a secret will not deploy without it, so until a provider is ready store a placeholder. The functions' runtime account needs read access to each one. Only `stripeConnectWebhook` binds the platform webhook signing secret; grant it read access to the `stripe-webhook-` prefix for site signing secrets. The provisioner needs `roles/secretmanager.viewer` on `CONSOLE_STRIPE_WEBHOOK_SECRET` to confirm setup from version metadata.

Set these up as the project owner before the first deploy, because the deploy account cannot:

- These APIs on the console project: `cloudfunctions`, `cloudbuild`, `run`, `eventarc`, `pubsub`, `cloudscheduler`, `artifactregistry`, `secretmanager`, `firestore`, `firebasehosting` and `identitytoolkit`.
- For the functions' runtime account, read access on each of the four secrets above. A project-level role doesn't satisfy the deploy's check, and the deploy account can't grant this, so without it the deploy stops. Run this once for each secret:

  ```sh
  gcloud secrets add-iam-policy-binding <secret-name> --project <console-project-id> \
    --member serviceAccount:<project-number>-compute@developer.gserviceaccount.com \
    --role roles/secretmanager.secretAccessor
  ```
- The Artifact Registry repository `gcf-artifacts` in `us-central1`, with the cleanup policy `firebase-functions-cleanup` (delete images older than 86400 seconds).
- For the Pub/Sub service agent, `roles/iam.serviceAccountTokenCreator`. For the functions' runtime account, `roles/run.invoker`, `roles/eventarc.eventReceiver`, `roles/datastore.user`, and `roles/iam.serviceAccountTokenCreator` on itself, so emailed sign-in can make tokens.
- For the deploy account, the role list in §2 without `roles/storage.admin`, plus `roles/secretmanager.viewer`, the custom role `eventrunnerDeployInvoker`, and `roles/iam.serviceAccountUser` on the compute runtime account and the App Engine default account when it exists. Firebase CLI's `checkServiceAccountIam` requires App Engine `actAs` before every Functions deploy, even when all functions run as compute. This grant does not give the App Engine account secret access.

To deploy by hand instead, run from the repository root with the console project's public web settings:

```sh
npm run prepare:functions && npm ci
VITE_CONSOLE_FIREBASE_API_KEY=... VITE_CONSOLE_FIREBASE_AUTH_DOMAIN=... \
VITE_CONSOLE_FIREBASE_PROJECT_ID=<console-project-id> VITE_CONSOLE_FIREBASE_APP_ID=... \
  npm run build:console
cd console
npx firebase deploy --project <console-project-id>
```

`console/firebase.json` deploys the console rules, indexes, functions and `web/dist` only. Never run this with a client project id, and never deploy the console from the repository root: the root `firebase.json` is the client deployment.

Check after the first deploy:

- Sign in at `https://console.eventrunner.org` with each of the three methods.
- Create a signup link (§11.3) and open it from a test address. Confirm that the organization and a draft request exist, and that the same link from another address says it has been used.
- From the test organization, invite a second address and accept the invite from that address.
- Sign in as an operator and confirm that the home page lists every organization.
- With a provider set up, connect a test account from the tickets step, then disconnect it. On Eventbrite, confirm that coming back works at all: its documents do not say it returns the `state` value, and without it the console refuses the connection.
- Answer the guided setup up to the agreement, then withdraw the test request. Do not accept the agreement here: accepting starts a real build, which section 12 covers.

### 11.3 Creating a signup link

A client starts from a signup link and from nowhere else. The event fee is invoiced outside the console ([ADR 0007](adr/0007-client-console-self-serve-onboarding.md)), and the console holds no fee, price or invoice data. Once the invoice is paid:

1. Sign in as an operator and open `/review/links`, which the review queue links to.
2. Enter the organization name and the recipient's email address. The client can change the organization name when they use the link.
3. Select **Create link**. The Console sends it and reports whether Postmark accepted the message. Use **Copy signup link** if the send could not be confirmed or you need to share the link another way. The Console shows the URL once. If you lose it, revoke it and create another.

From there the client signs in, enters the details and accepts the agreement, and the build starts. No operator step follows.

The first question is **What will you run?** The answer decides the questions that follow and the site that is built ([ADR 0012](adr/0012-organization-sites.md)):

| Answer | Questions | Site |
|---|---|---|
| **Small events** | The organization, its home page, the web address, the team and email. There are no event dates and no tickets. | The home page introduces the organization and lists its events. |
| **A conference** | The organization, the event with its dates and venue, the web address, the team, tickets and email. | A site for that one conference. |

The client can change the answer until they accept the agreement, and the console keeps what they typed for the other kind. Each kind has its own agreement. A client who changes the answer reads and accepts the text for the new kind. A conference is always a site of its own. When an organization that runs small events asks for a conference, create another signup link. An Owner adds the request to the same organization and answers **A conference**.

A client who is already an Owner of an organization can add the event to it instead of making a new one. The team carries over, and the new request starts with the website, mailing address and reply address of that organization's latest request that was not withdrawn or declined. The name you entered is then not used.

A link works once and expires after 30 days. It is not tied to an email address, so a forwarded link works for the first person who uses it. The page lists each link with its status, who used it and when. Select **Revoke** on an open link that went to the wrong place. When a client says a link says it is used, expired or revoked, create a new one.

If creating a link says sign-ups are closed, the message names what is missing: the agreement for conferences, the client folder, the billing account or the region. Set them at `/review/settings` (§12.1 step 9). While one is missing, an open link also refuses, and so does accepting the agreement.

### 11.4 Deleting an unused organization

Sign in as an operator, open the organization from **All organizations**, and
select **Delete organization** below its event sites. Read the confirmation,
which names the organization and says deletion cannot be undone. **Cancel**
keeps it. **Delete this organization** removes it and returns to the directory.
Owners and Editors do not get this action.

The server permits deletion only when every request is draft, withdrawn or
declined and none was ever approved, built or launched. A build record, client
project settings or retained agreement acceptance also prevents deletion, even
after a request was closed. Withdraw an unused draft request when you only need
to stop that request. Archive an existing site through **Decommission client**
(§12.6). A connection change in progress must finish before deletion.

One server call removes the organization, all members and invites, its unused
requests, explicitly linked signup links, reserved names, private connection
rows and pending connection states. Links with only a matching organization
name stay: names do not prove that a link belongs to this organization. Stored
account tokens use the existing cleanup process; unfinished cleanup stays
recorded for the retention job to retry. The `console_audit` entry contains only
`action: delete-organization`, `orgId`, `by` and `at`. The action cannot remove a
client project or a live site.

## 12. Site builder

The site builder builds one client's site after an Owner accepts the agreement, with nobody's help ([ADR 0007](adr/0007-client-console-self-serve-onboarding.md) §6). The console's `startBuild` dispatches `.github/workflows/provision-client.yml`, which runs `scripts/provision-client.cjs` as the provisioner service account. Sections 1 to 5 are the same work by hand, for a site made outside the console.

Each step reads the current state and does nothing when it is already right, so a failed run is repaired by running it again.

| Step | Work |
|---|---|
| `project` | Project `er-<name prefix>-<application digest>` in the client folder, billing, APIs |
| `firebase` | Firebase, Firestore, the default bucket, the Hosting site, the web app, sign-in |
| `web-address` | For a name with no records, write the A and ownership TXT records before asking Hosting to attach it. Include a 60-second TXT placeholder if the certificate challenge name is also empty. Replace the placeholder with Firebase's value when available. If Hosting refuses the request, remove only the records this build created. For an existing address, get Hosting's response before changing its records |
| `deploy-identity` | Deploy account, roles, its own identity pool, the agent grants, the image cleanup policy |
| `sign-in` | Authorized domains |
| `email` | Postmark server, streams, sender domain, its DNS records, the wait for verification (up to 30 minutes) |
| `tickets` | Tests the chosen token, moves it to the client project, deletes the console's copy and any leftover, sets up the Stripe webhook endpoint |
| `environment` | The client's GitHub Environment, its `main`-only rule and its variables |
| `seed` | Run `init-event.cjs` with the frozen answers and team. A first seed can publish while the history index builds. A retry that needs a prior revision waits for its history query to answer. Record sender verification and sync the team |
| `full-deploy` | `deploy.yml`, up to three tries. Check the release at the Firebase Hosting address. Apply new Hosting verification records while the deploy runs |
| `mail-webhooks` | Register Postmark delivery webhooks after the deploy provides the endpoint |
| `ticket-webhook` | Record the Stripe webhook or register the Eventbrite webhook against the deployed endpoint |
| `certificate` | Wait until Firebase reports active routing and ownership. If it reports `CERT_PROPAGATING`, verify TLS at a dedicated probe URL with a unique query. Pending preparation, validation or propagation can record `waiting` for a later check |
| `public-site` | Verify the deployed revision and pages at the public address |
| `ready` | Emails the Owners their admin panel link, sets `ready` |

Hosting can prepare the certificate while the builder installs the site. The seed writes `config/event` for the deploy's content snapshot. The deploy provides the function endpoints for the mail and ticket webhooks. A certificate retry can reuse the verified deploy and finish the public site check before the ready email.

The placeholder gives DNS resolvers an answer at `_acme-challenge.<name>` before Firebase checks that name. The short TTL lets a resolver refresh it soon after the builder updates it. The builder preserves an operator's challenge TXT and adds Firebase's proof alongside it when needed. It records the ID of any TXT it creates for later removal.

Read the `provision-client: Hosting` log lines to time a new address. They record the address and verification writes, the request to Hosting, changes in the provider's DNS check times and certificate state, and the first successful HTTPS probe. Compare the record writes with the provider's first new check time to see how long DNS discovery took.

The Console dispatches the same workflow with `team_sync`, which runs `provision-client.cjs --sync-teams` (issue #839). It does so when a person accepts an invite, when an Owner withdraws an invite, changes a role or removes a member, and when a build or a restore finishes. Each of these writes a new `change` to `team_sync/state` in the Console project, and a sync without a failure copies the `change` it read to `synced`. While the two differ, the `runTeamSyncDispatch` Cloud Scheduler job starts the sync again every 15 minutes, so a start or a run that failed is repeated. That job also starts one sync a day without a change. The workflow has no schedule of its own. For each `ready` or `launched` site it applies console team changes since the last sync: a person who accepts an invite is added, a role change moves the address between `adminEmails` and `staffEmails`, and a removal from the team, or a withdrawn invite, takes it off both. A pending invite adds nothing and removes nothing. An address that has site access while its invite is not accepted is listed at each sync as `team sync: <application id> review: <email> has site access as <tier>, but nobody accepted the console invite`. An operator checks that person, and removes access that is wrong on the site's Access page. If the person accepts later, the next sync adds them like any new teammate. `consoleInvitedEmails` on `config/bootstrap` holds the addresses that keep access this way. The first sync that writes this list keeps every invited address that has access from the console, and stores its time as `consoleInvitedSince`. After that, a member who is removed and invited again has no access until they accept. `consoleAdminEmails` and `consoleStaffEmails` on `config/bootstrap` record what the console granted, so an address an operator changed on the Access page stays as they left it until its console role changes. A site's first sync only records the console team and changes no access, so an earlier Access page removal is not undone. It logs one `team sync: <application id> review: <email> console <role>, site <tier>` warning for each address whose console role and site access differ; an operator checks each one and changes it by hand on the Access page. A `staffExpiry` that is not a plain map refuses every staff grant, and a sync leaves it as it is. When such a sync adds staff, it logs `team sync: <application id> review: staffExpiry is not a map; new staff <emails> are refused`. Provisioning logs the same warnings when its own sync step finds them. Actions logs are public, so a warning there shows `***` in place of each address, and the operator compares that site's console team with its Access page to find them. The Team page does not show an expired invite. To find its address, open the Console project's Firestore and look in `invites` for records with that organization's `orgId` and the `status` `pending`. These warnings do not fail the run. Support accounts are never added or removed, and a sync that would leave no client operator writes nothing and fails the run. A site whose build record names no project, or that has no `config/bootstrap`, is skipped with a `team sync: <application id> skipped: <reason>` warning, and the run still succeeds. Each address whose tier or end time a sync changes gets one `syncConsoleTeam` row in the site's admin log, with `system` as the actor.

### 12.1 One-time setup

Use placeholders from your own records. Nothing below belongs in the repository.

Set the Postmark server limit in **Console settings** from the current Postmark plan. On December 10, 2026, Basic listed five servers and Platform listed unlimited servers. Confirm the active plan before entering its limit or `unlimited`. A limit set too low can pause an otherwise valid build. A limit set too high can let the build reach Postmark before the provider refuses it. Update the setting after a plan change. [Postmark plans](https://postmarkapp.com/pricing/)

The **Build the site** job checks capacity before it creates site resources. The build record keeps the usage, limit, and reason for any unknown count. Confirmed exhaustion pauses the request and alerts the configured agents. A provider quota refusal during creation uses the same Owner message. Start a new build attempt after the hosting team clears the limit. The existing project and site records stay with the request.

1. **Provisioner service account, in the console project.**

   ```sh
   gcloud iam service-accounts create eventrunner-provisioner --project=<console-project-id> \
     --display-name="Event Runner site builder"
   PROVISIONER=eventrunner-provisioner@<console-project-id>.iam.gserviceaccount.com

   gcloud resource-manager folders add-iam-policy-binding <client-folder-number> \
     --member="serviceAccount:${PROVISIONER}" --role=roles/resourcemanager.projectCreator
   gcloud billing accounts add-iam-policy-binding <billing-account-id> \
     --member="serviceAccount:${PROVISIONER}" --role=roles/billing.user
   gcloud projects add-iam-policy-binding <console-project-id> \
     --member="serviceAccount:${PROVISIONER}" --role=roles/datastore.user --condition=None
   gcloud projects add-iam-policy-binding <console-project-id> \
     --member="serviceAccount:${PROVISIONER}" --role=roles/secretmanager.admin \
     --condition='title=site connection secrets,expression=resource.name.startsWith("projects/<console-project-number>/secrets/connection-") || resource.name.startsWith("projects/<console-project-number>/secrets/stripe-webhook-")'
   ```

   A project's creator becomes its owner. That is what lets the provisioner do everything else inside a client project, so it holds no role on the folder beyond creating projects.

2. **APIs on the console project.** A call with no quota project bills the caller's own project: `cloudresourcemanager`, `cloudbilling`, `serviceusage`, `iam`, `iamcredentials`, `sts`, `firebase`, `firestore`, `secretmanager`, `artifactregistry`.

3. **Identity for the workflow, in the console project.** The condition names the `provisioning` Environment and this one workflow.

   ```sh
   gcloud iam workload-identity-pools create github-actions --project=<console-project-id> \
     --location=global --display-name="GitHub Actions"
   gcloud iam workload-identity-pools providers create-oidc provisioner --project=<console-project-id> \
     --location=global --workload-identity-pool=github-actions --display-name="Site builder" \
     --issuer-uri="https://token.actions.githubusercontent.com" \
     --attribute-mapping="google.subject=assertion.sub,attribute.repository_and_ref=assertion.repository + '#' + assertion.ref" \
     --attribute-condition="assertion.repository_owner_id == '<owner-id>' && assertion.repository_id == '<repository-id>' && assertion.ref == 'refs/heads/main' && assertion.environment == 'provisioning' && assertion.workflow_ref == '<owner>/<repo>/.github/workflows/provision-client.yml@refs/heads/main'"
   gcloud iam service-accounts add-iam-policy-binding "${PROVISIONER}" --project=<console-project-id> \
     --role=roles/iam.workloadIdentityUser \
     --member="principalSet://iam.googleapis.com/projects/<console-project-number>/locations/global/workloadIdentityPools/github-actions/attribute.repository_and_ref/<owner>/<repo>#refs/heads/main"
   ```

4. **Two GitHub Apps**, each installed on this repository alone.

   | App | Repository permissions | Key lives in |
   |---|---|---|
   | Console | **Actions: write** | Secret Manager in the console project, `CONSOLE_GITHUB_APP_PRIVATE_KEY` |
   | Provisioner | **Administration: write**, **Environments: write**, **Actions: read** | The `provisioning` Environment, `PROVISIONER_APP_PRIVATE_KEY` |

   GitHub's permission list puts creating an Environment and its branch rule under Administration, Environment variables and secrets under Environments, and reading the Environment under Actions. The provisioner writes the Stripe account identifier as an Environment secret so Actions masks it before step metadata is printed. It encrypts the identifier with GitHub's public key. Client payment credentials stay in the client's Secret Manager. Administration is broad. The key exists only in the `provisioning` Environment. The build token requests Administration, Environments and Actions on this repository.

5. **The console's settings.** Set these as variables in the `console` Environment, which `deploy-console.yml` writes to `console/functions/.env`, and store the key. The secret must exist before any deploy. Until the App exists, store a placeholder: the console then refuses to start a build, and says so to operators.

   ```sh
   CONSOLE_GITHUB_APP_ID=<console app id>
   CONSOLE_GITHUB_INSTALLATION_ID=<console app installation id>
   CONSOLE_GITHUB_REPOSITORY=<owner>/<repo>
   ```

   ```sh
   cd console
   npx firebase functions:secrets:set CONSOLE_GITHUB_APP_PRIVATE_KEY --project <console-project-id>
   ```

6. **Cloudflare.** Make an API token with **Zone: DNS: Edit** on the `eventrunner.org` zone alone. The script refuses to write a name outside the site's own `<name>.eventrunner.org`.

7. **Postmark.** Use an account API token. It goes in the `provisioning` Environment only, never in a client project. Each client's server token goes to that client's Secret Manager.

8. **The `provisioning` GitHub Environment.** Allow `main` only. Add no required reviewers, because the point is that nobody has to be there.

   | Kind | Name | Value |
   |---|---|---|
   | Variable | `WIF_PROVIDER` | The provider from step 3 |
   | Variable | `WIF_SERVICE_ACCOUNT` | The provisioner's address |
   | Variable | `CONSOLE_PROJECT_ID` | The console project |
   | Variable | `CONSOLE_PUBLIC_URL` | `https://console.eventrunner.org` |
   | Variable | `CONSOLE_MAIL_FROM` | The console's sender |
   | Secret | `EVENT_SUPPORT_ADMIN_EMAILS` | Comma-separated CCM support identities for site operator access, permanent project Editor access and token signing on the existing compute runtime account. There is no default: without it a build, **Sync access** and the team sync stop at the start and name it. |
   | Secret, optional | `EVENT_SUPPORT_OPERATOR_EMAILS` | Comma-separated CCM support operators of the site only. A build and **Sync access** add them to the site's operators with the CCM support label. They get no Google Cloud role, so an address without a Google account belongs here and not in `EVENT_SUPPORT_ADMIN_EMAILS`: Google refuses such an address as an IAM member and the build stops. |
   | Secret | `EVENT_PROJECT_OWNER_EMAILS` | Comma-separated operators who own every client project. There is no default: without it a build and the owner sync stop at the start and name it. Google can refuse `roles/owner` for a user through the API, because a user must accept an invitation to become an owner. Then the operator gets `roles/resourcemanager.projectIamAdmin`, which lets them grant themselves any role. |
   | Secret | `EVENT_ALERT_EMAIL` | The one monitored inbox for platform alerts from each new site. There is no default: without it a build stops at the start and names it. |
   | Variable, optional | `EVENT_SUPPORT_SIGNERS` | Comma-separated `<project>=serviceAccount:<email>` entries. Each service account gets Token Creator on that one project's compute account at build and on **Sync access**. That account is the site's runtime identity, so the grant lets the listed account sign in as any site user and act with the runtime's access to the site's data. List only a test site: the Console deploy account is listed for the rehearsal site so the post-deploy report check can sign in there (docs/operator/problem-reports.md). |
   | Variable | `CLOUDFLARE_ZONE_ID` | The `eventrunner.org` zone |
   | Variable | `PROVISIONER_APP_ID`, `PROVISIONER_INSTALLATION_ID` | The provisioner App |
   | Secret | `PROVISIONER_APP_PRIVATE_KEY` | The provisioner App's key |
   | Secret | `CLOUDFLARE_API_TOKEN` | Step 6 |
   | Secret | `POSTMARK_ACCOUNT_TOKEN` | Step 7 |
   | Secret | `CONSOLE_POSTMARK_TOKEN` | A copy of the console's mail token, for the emails the build sends |

9. **Settings.** Set the client folder, billing account and region at `/review/settings` in the console, with the agreement for conferences. No signup link can be created until all four are set.

   Then save the agreement for small events, in its own form on the same page. Until it is saved, a client who chose small events cannot accept or start a site. Copy the conference text, and change only these two places:

   - Paragraph 2 becomes: “We build and host one website for the organization named in your setup, at the web address you chose. The site includes a home page, a list of your small events, sign-up for those events, pages your team can edit, an admin panel and event email. A conference is not included. The build starts as soon as you accept.”
   - The last sentence of paragraph 11 becomes: “Our total liability under this agreement is limited to the fees you paid for this site.”

   Joe approved these words on December 23, 2026 (#686). Paragraph 4 stays the same, so always state a hosting period on the invoice for a small events site. When you change the conference text later, make the same change in the small events text.

The `seed` step merges the configured support addresses into `config/bootstrap.adminEmails` alongside client Owners, and records `supportAdminEmails` for the Access page's CCM support label. A retry restores the configured support operators and keeps other operators. It leaves an address that an operator made **View only** as it is. Clients can change or remove these accounts under the normal last-operator rule. Provisioning sends no access-instructions email to support accounts. Disclose their access during onboarding; see [Client onboarding](CLIENT_ONBOARDING.md#7-first-operator-then-a-second).

Newly seeded sites route runtime platform alerts to the monitored inbox in the `EVENT_ALERT_EMAIL` secret, through `config/providers.notifier.operatorEmail`. Already seeded sites keep their saved notifier address. Build-failure emails (§12.2) go to `agentEmails` in the console's `console_config/alerts`, or to the console operator list in `console_config/operators` (§11.1) when that is unset.

The `deploy-identity` step grants each `user:<support address>` in `EVENT_SUPPORT_ADMIN_EMAILS` two permanent, unconditional IAM roles: `roles/editor` on the client project and `roles/iam.serviceAccountTokenCreator` on its existing compute runtime account. Editor permits changes to project resources and access to project data. Token Creator permits signing Firebase custom tokens for any site uid and minting access tokens as the runtime account. The signing role stays on that service account, rather than the whole project. Provisioning preserves existing bindings and restores missing support grants on retry, except for an address that an operator made **View only** on the site: a retry grants it neither role. A change on the site's Access page does not remove a role that exists. Run **Sync access** after it, as below. Removing the Editor binding does not remove the signing binding. Review all three access grants separately during offboarding. Disclose these capabilities during client handoff.

To repair the support signer grant on a completed client, or to take both roles from a support address that is now **View only** there, run:

```sh
gh workflow run provision-client.yml --repo CenterCoopMedia/eventrunner --ref main -f application_id=<application-id> -f sync_access=true
```

The access sync requires a `ready` or `launched` application, its matching completed build record and the saved client project. It reads the project and refuses a project whose id, active state or `eventrunner-request` owner label does not match the application. These checks prevent a stale or edited build record from changing another client's policy. They use the same owner label as provisioning and remain required while the existing-site maintenance path exists.

After those checks, the sync reads the site's View only list. A CCM support address on it (one in `EVENT_SUPPORT_ADMIN_EMAILS` or in the site's `supportAdminEmails`) loses `roles/editor` on the client project and `roles/iam.serviceAccountTokenCreator` on the compute account. The sync reads both policies back, and the run fails if the address still has either role, for example through a conditional binding, which the sync does not change. It removes no other role, such as the one from `EVENT_PROJECT_OWNER_EMAILS`, and nothing from a client's own person. Set **View only** first, then run the sync. The log line `verified that <n> View only support addresses have no Editor or signer role` is the readback. To give the roles back, make the address an operator again: the next sync adds the signing role of an address in `EVENT_SUPPORT_ADMIN_EMAILS`, and Editor has to be granted by hand.

The sync then reads the compute account's IAM policy. It adds only missing configured support users who are not View only to the account's unconditional `roles/iam.serviceAccountTokenCreator` binding, preserves every other member and binding, and reads the policy again. A missing readback fails the run. An already-correct policy gets no write. It then adds each address in `EVENT_SUPPORT_OPERATOR_EMAILS` that the site lacks to the site's operators, with the CCM support label, and skips an address that is View only there. The run log gives the number of configured addresses and says whether the site changed. This mode does not build or deploy the client, enroll automatic deployments, sync the Console team, change other project roles, other site access, content or providers, or send mail.

The `deploy-identity` step also gives each operator in `EVENT_PROJECT_OWNER_EMAILS` `roles/owner` on the client project, or `roles/resourcemanager.projectIamAdmin` where Google refuses Owner, and reads the grant back. Without this, the provisioner service account is the project's only owner, and no person can change its IAM. To give the same access on every built client project, run:

```sh
gh workflow run provision-client.yml --repo CenterCoopMedia/eventrunner --ref main -f sync_owners=true
```

The owner sync makes the same request, build record and owner-label checks as the access sync for each `ready` or `launched` application. It logs which role each operator holds after readback. A project that fails does not stop the others, and fails the run. A second run writes nothing, except one more Owner request where Google refused it before.

10. **Check the organization's policies on the client folder.** `iam.allowedPolicyMemberDomains` can refuse the `allUsers` binding public functions need. Allow public invocation on the client folder where required, or the deploy fails. Provisioning grants the compute account its required roles explicitly; it does not depend on automatic Editor grants.

### 12.2 When a build fails

Certificate preparation, validation or propagation can outlast the initial check. The run records **Waiting** and ends successfully. The request stays **Building**. The build-failure recipients (§12.1) get a notice with a link to Deployments. When the address is ready to check, select **Retry the build** in Deployments or **Check again** on the operator's request page. The run preserves its completed steps. The Owner sees that the Event Runner team will check the address again. The build watch leaves this run alone.

The review page shows each step, the failed step, its error and a link to the run. Build alerts include the request record, step, attempt and run link when available. A **BUILD_RETRYING** alert tells the hosting team the system will try again. A **BUILD_RECOVERED** alert reports a successful retry. For **BUILD_NEEDS_AGENT**, read the error, fix the cause and select **Retry the build**.

If the public check receives Firebase's **Site Not Found** page, the build records **Waiting** and alerts the hosting team. For a confirmed cached 404, use an authorized Hosting operator session. Confirm active routing and ownership, the expected commit at the native address, and a cached 404 at an ordinary public path. Confirm that the same path with a unique query serves the expected page. With the site's deploy work idle, read the current live version and clone that exact version on the same Hosting site with `finalize` enabled. After the clone finishes, verify that the source version is still live. Create a live release of the clone and check the ordinary public pages and `/version.json`. Then select **Retry the build**. [Clone a Hosting version](https://firebase.google.com/docs/reference/hosting/rest/v1beta1/sites.versions/clone) [Create a live release](https://firebase.google.com/docs/reference/hosting/rest/v1beta1/sites.releases/create)

The client tracker shows the stage, next stage and elapsed time. It tells the client when an automatic retry is running. A platform failure stays with the hosting team. The Owner gets an email when setup needs a valid ticket account or an Eventbrite event. The email links to the request, where the Owner can reconnect or select the event and retry. The daily limit applies to Owner retries.

| Error | Meaning |
|---|---|
| A sender domain that is not ready | DNS is still moving. Retry later. |
| `the deploy failed 3 times` | Read the linked run. A first deploy's quota and Eventarc failures are usually transient, so a retry often clears them. |
| A missing or rejected ticket credential, a test-mode account, or an unavailable Eventbrite event | Ask the Owner to reconnect the chosen account or select a valid Eventbrite event, then retry. The frozen answers stay as they are. |
| `exists outside the client folder` | The name's project already exists somewhere else. It needs a person. |
| `the run has no value for ...` | A setting from section 12.1 is missing. |

To close an accepted request that should not go on, such as a signup link that reached the wrong person, cancel its run if one is going, along with any `Deploy <name>` run in the Actions tab, because the console only knows about the build run. Wait for them to stop, then select **Close this request** on its review page. That ends the console's connections and deletes the tokens it holds. It frees the web address only if no build ever began. It removes nothing the build already made. A Stripe connection is revoked, but Eventbrite has no revoke call, so an Eventbrite token the build moved stays usable in the client project until you delete that project. Read the build record to see how far it got, then remove by hand what exists: the Google Cloud project, the DNS records for its address, the GitHub Environment, and the sender domain. Built web-address names stay reserved. New applications derive a distinct cloud project id from the application id; retries keep the saved project. Retry a failed build unless the client is finished with that name.

To run a rehearsal with a test-mode connection, set `CONSOLE_TEST_MODE` to `true` in the `console` Environment and deploy the console. Acceptance then lets a test-mode account through, and the build it starts runs in test mode. Remove the variable and deploy again before a client uses the console: until then, it accepts test-mode accounts. A test-mode build still makes real, billed resources: a Google Cloud project, DNS records and a deployment. Only the ticket account is in test mode.

To run an accepted request again in test mode, dispatch it by hand:

```sh
gh workflow run provision-client.yml --ref main -f application_id=<id> -f test_mode=true
```

A run that dies before the script starts, for example on a refused identity token, leaves no record: the request shows a started build and nothing else. Read the workflow's run list.

When the build is done, read on the client's review page which version of the agreement was accepted. If that version has the paragraph **Personal data after an event**, turn on the deletion for this site, because the agreement promises it. Do this before the event ends: an event that ended earlier is not covered. The commands are in [Archive handoff](operator/archive-handoff.md#who-agreed). If the agreement does not have the paragraph, leave the deletion off.

When the client's event site opens to the public, select **Mark as launched** on its review page.
That moves the request from `ready` to `launched` and emails each Owner "Your site is open to the public".

A new conference site starts in draft: `config/event.announcedAt` is null. When the client's event goes public, an operator sets **Announced** in admin **Event settings → Announce and archive**. Until then the home page shows no countdown, and registration answers do not lock. A site for small events has no announce date to set. It opens when an operator selects **Open the site** on **Unpublished changes**.

### 12.3 What the hand-built rehearsal taught

The script does each of these, and sections 1 to 3 are wrong or silent on them. Anyone building a client by hand has to do them too.

- A provider conditioned on one environment cannot be shared, so each client project has its own pool (`github-actions`, provider `github`), in place of section 1's shared one.
- The deploy account also needs the custom role `eventrunnerDeployInvoker`, with `cloudfunctions.functions.setIamPolicy`, `firebaseextensions.instances.list`, `firebasestorage.defaultBucket.get`, `resourcemanager.projects.getIamPolicy` and `run.services.setIamPolicy`.
- The deploy account needs `roles/iam.serviceAccountUser` on both the compute and the appspot service accounts, granted on each account and not on the project.
- The storage service agent may not exist. Create it (`gcloud beta services identity create --service=storage.googleapis.com`), then grant it `roles/pubsub.publisher`. A new agent can take minutes to be accepted.
- Google's request log keeps the full address of each call. Five functions are opened at an address that holds a private code or secret: `calendarFeed`, `cancelEventSignup`, `confirmEventEmails`, `emailUnsubscribe` and `ticketingWebhook` (`packages/shared/src/privateAddresses.cjs`). The provisioner adds one exclusion, `private-address-requests`, to the project's `_Default` log sink, which leaves out only the request entries of these five. Each of them writes its own line instead, with the function, the status and the duration. When Google refuses a call before the function starts, for example for quota, there is no such line; the project's `run.googleapis.com/request_count` metric still counts it. For a finished site, deploy it first so that the functions write their lines. Then run the **Provision client** workflow on `main` with the request ID as `application_id` and `check` in `address_log_rule`. It only reads, and the run fails when the rule is missing, off or different. `apply` sets the rule and reads it back. Entries that Google already stored stay until they expire. The demo site has no rule: it holds no real people, and it has no request ID, so this workflow cannot reach it.
- The provisioner makes the runtime grants before the first deploy. The compute account gets `roles/datastore.user` for Firestore, `roles/firebaseauth.admin` for account creation, verification and deletion, and `roles/firebasehosting.admin` for Settings and the hourly custom-domain check (§8). It also gets `roles/cloudbuild.builds.builder` for source reads, image writes and build logs; that role includes the Storage object operations the runtime uses. It needs no Editor grant: the same write removes the Editor role Google gives the compute account. A retry of the build removes it too, when an earlier run stopped before that step. A build never runs again on a finished site. For a finished site that still has the grant, run the **Provision client** workflow on `main` with the request ID as `application_id` and `check` in `editor_removal`. It only reads, and prints whether every call the functions make keeps a role. When it says `ready` and lists nothing to add, run it again with `apply`. That removes this one role from this one account, reads the project permissions back, and fails when anything else in them changed. Afterwards check a sign-in, a publish and an upload on the site. `node scripts/compute-editor-plan.cjs --project <GCP_PROJECT_ID>` prints the same plan for a project outside the site builder; it writes nothing. The existing Eventarc grants are `roles/run.invoker` and `roles/eventarc.eventReceiver`. Both the runtime itself and the configured CCM support users receive `roles/iam.serviceAccountTokenCreator` on the compute account. The support signing capabilities and offboarding requirements are in §12.1. The Pub/Sub agent gets `roles/iam.serviceAccountTokenCreator` for event delivery.
- `cloudbilling.googleapis.com` must be on, and the deploy account cannot turn it on. `gcloud services enable` takes at most 20 at a time (`SU_MAX_BATCH_SIZE_EXCEEDED`).
- The Hosting custom domain API is `v1beta1`. Firebase REST calls need the `x-goog-user-project` header.
- The `gcf-artifacts` repository needs the cleanup policy `firebase-functions-cleanup` (`olderThan: 86400s`), set by an owner. The deploy account cannot set it, even with `--force`, and a run without `--force` then fails.
- The provisioner creates the project's Eventarc service agent during deploy identity setup and verifies its `roles/eventarc.serviceAgent` grant before dispatch. The first deploy automatically retries quota errors and Eventarc permission errors during propagation. [Google Cloud Eventarc access control](https://docs.cloud.google.com/eventarc/standard/docs/access-control)
- `init-event.cjs` reports uploaded placeholders, protected client assets and errors separately. The provisioner refuses a branding error or a missing result, while an existing client logo stays untouched and does not fail a retry. Clear a credential's `quota_project_id` from another project before seeding; it can cause Storage errors ("User project specified in the request is invalid").

### 12.3.1 Mail to a site's own address

A site sends from `hello@<name>.eventrunner.org`. The same address receives mail, through the site's own Postmark server ([ADR 0013](adr/0013-mail-to-the-site-address.md)). The build sets it up, and no client does anything for it:

1. The site's name gets an A record to Firebase Hosting and a `hosting-site=<site>` TXT record, not the CNAME that Hosting asks for. A name with a CNAME cannot hold a mail server record. Keep the TXT record: it tells Hosting which site owns the name.
2. After the first deploy, the name gets the record `MX 10 inbound.postmarkapp.com`. The Postmark server gets the name as its inbound domain and the site's `receiveSiteMail` function as its inbound webhook, with the password in `EMAIL_WEBHOOK_BASIC_AUTH`.
3. `receiveSiteMail` sends each email to the people under **Mail to hello@… goes to** in Event settings. With an empty list, or when Postmark takes none of those addresses, it goes to the Owners.

When step 2 fails, the build goes on, the operators get an alert, and the MX record goes away again. The setup form and Event settings then keep refusing the address. The build record says `done` or `failed` in `resources.mailReceiving`.

**A site from before this change.** Deploy the site first, so that it has `receiveSiteMail`. Then run the check, which only reads:

```bash
gh workflow run provision-client.yml --repo CenterCoopMedia/eventrunner --ref main -f application_id=<request-id> -f site_mail=check
```

Run it again with `site_mail=apply`. Before any change it compares the website with the answer from Hosting's address, so a site that Hosting does not serve there is not touched. It replaces the CNAME in one step, waits five minutes for old DNS answers to end, and checks the website and its Hosting state. If they are not right within 10 more minutes, it puts the CNAME back and stops. If the run itself stops in the middle, run `site_mail=apply` again: it finishes the change or puts the CNAME back. A mail server record of another service stops the run: remove that record in Cloudflare, then run it again. The Cloudflare token needs only **Zone: DNS: Edit**.

**Mail that did not arrive.** Postmark tries a failed email 10 more times in about 10 hours. Every 6 hours `siteMailCheck` asks Postmark for email that failed for good or was blocked, and each one gives one operator alert. Open **Inbound** in the site's Postmark server, fix the cause and select **Retry** (or **Bypass** for a blocked one). An email of more than about 24 MB is over the limit of a Cloud Function, so it always ends there.

What Postmark's documents say (read on December 27, 2026):

- An inbound email [counts as one email](https://postmarkapp.com/support/article/1107-how-does-monthly-pricing-work) in the monthly volume, and each forwarded copy counts as one more. A blocked email does not count.
- All attachments of an inbound email can have [35 MB together](https://postmarkapp.com/support/article/1056-what-are-the-attachment-and-email-size-limits). An outbound email can have 10 MB in all, so `receiveSiteMail` leaves out files over about 7 MB and names them in the email.
- Postmark keeps an email for [45 days](https://postmarkapp.com/developer/api/messages-api) unless the plan's retention is changed, and a [blocked one for 10 days](https://postmarkapp.com/developer/user-guide/inbound/configure-inbound-blocking).
- Webhooks have [no signature](https://postmarkapp.com/developer/webhooks/webhooks-overview). The password in the webhook address is the check.

### 12.4 What only a live run can prove

The tests run against a fake of each service, and the fake answers as the rehearsal saw it or as the documents say. Check these on the first real build, on a throwaway name and in test mode:

- Google Cloud: a missing project answers 403 to the provisioner and creating it succeeds. The project's creator holds owner with these credentials. `identityPlatform:initializeAuth` is the right way to turn on sign-in, and the config answers 400 or 404 before it. The custom domain's `requiredDnsUpdates` and `cert.verification` field and value shapes. The default bucket's answer holds its name. `nam5` is accepted for `us-central1`.
- Workflow identity: `google-github-actions/auth` exports the project and quota variables the script clears from a child's environment. Its credentials keep working past an hour, for a run that waits on a certificate. Credentials from the auth action carry no `quota_project_id` of their own, and if they do, branding fails loudly.
- GitHub: `GITHUB_TOKEN` with `actions: write` dispatches `deploy.yml` and the run starts. `display_title` follows `run-name`. The build App token creates the Environment.
- Postmark: `ApiTokens[0]` on the account's `/servers` answer. `/message-streams` accepts a `Broadcasts` stream with Postmark-managed unsubscribe. Webhooks accept `HttpAuth`, pass Postmark's test of each trigger, and list the URL back in a form this comparison matches. `PUT /server` accepts an inbound domain soon after its MX record exists, and an empty one at a purge. `GET /messages/inbound` lists its rows under `InboundMessages`.
- Firebase Hosting: a new custom domain reaches `HOST_ACTIVE`, `OWNERSHIP_ACTIVE` and an active certificate with the A and `hosting-site` TXT records and no CNAME.
- Cloudflare: one batch can delete a CNAME and add an A and a TXT record at the same name. A TXT value comes back in the form it was stored. A `pm-bounces` CNAME and the certificate's records are not proxied.
- Stripe and Eventbrite: `GET /v1/account` answers with the connected account's id for a Connect OAuth token. Verify live Stripe delivery through the shared Console receiver using the [migration runbook](runbooks/stripe-connect-receiver.md); live builds register routes without managing endpoints. `GET /users/me/` answers for a live Eventbrite token.

### 12.4.1 Turn on Google sign-in after a build

The builder cannot turn on Google sign-in, because Firebase creates that sign-in client only in its console. Do this as soon as a build finishes:

1. Open the new project in the Firebase console as the admin account. It has `roles/firebase.admin` on the client folder.
2. Open **Authentication**, then **Sign-in method**. Add **Google**, and set the public name and the support email.
3. Sign in on the site with **Continue with Google**.
4. Run `node scripts/init-event.cjs --attest-auth` for that client, so the setup step shows **Done**.

To undo the folder role, remove the `roles/firebase.admin` binding for the admin account from the client folder.

### 12.5 Watching a site and stepping in

Nothing needs to be open during a build. Operators get an email when a build reports a failure or the watcher finds that its run ended before it could report. The review page at `/review/<application id>` shows the build steps. `<name>` is the client's Environment, which is also its web-address name.

| To | Do this |
|---|---|
| See which builds are going | `gh run list --workflow provision-client.yml` |
| See a site's deploys, including after launch | `gh run list --workflow deploy.yml`. Each run is titled `Deploy <name>` and deploys that one site |
| Follow one run until it ends | `gh run watch <run id>` |
| Read why a run failed | `gh run view <run id> --log-failed` |
| Stop a build | Select **Stop the build** in Deployments to stop the saved run and its active child deploys. If GitHub stops the run before the workflow writes its result, **Retry the build** appears after the build watch reads the terminal result |
| Retry a failed build | Select **Retry the build** in Deployments |
| Redeploy one live site | `gh workflow run deploy.yml --ref main -f client=<name>` |
| End a built site's Eventbrite connection, when its Owner asks | Eventbrite has no way to end one from our side. Add a new version of `TICKETING_API_TOKEN` holding `disconnected` in the client project's Secret Manager, disable the older versions, then redeploy the site. Say that the client's Eventbrite account may still list the app. Not yet run on a live site |
| Recover paid sales after a built site's Stripe disconnect | Follow [Stripe disconnect and recovery](#1251-stripe-disconnect-and-recovery) with the Owner's authorization |
| Check a live site answers | `curl -sI https://<name>.eventrunner.org/` and `curl -sI https://<name>.eventrunner.org/admin` |

If GitHub does not return a run ID, the build watch looks for the exact attempt. When the lookup finds no run, it resends the same attempt. Only one workflow run can claim it. When GitHub cannot answer a lookup, the Console keeps the attempt open. The claimed workflow can still report its result.

Fix the reported problem and select **Retry the build**. A retry can reuse a deployment if its revision and live release still match. If a code fix requires a new deployment after the content step has finished, dispatch **Deploy** on `main` with the client name, `provision: true`, and `provision_run_id` from the parent build. The deployment runs the full page check on the native Hosting address while the certificate is pending. When it finishes, retry the build to check the certificate and the public site. Use the plain redeploy in the table for a live site with a verified public address.

### 12.5.1 Stripe disconnect and recovery

On a built site's console status page, the Owner types `DISCONNECT` to end Stripe access. The dialog first shows the account's recent Stripe orders (paid count and latest sale from the 100 newest Checkout Sessions, and buyers still paying) and the next event day from the request. Scheduled and open paid sales stop. A buyer already in Stripe Checkout may still pay, and the site cannot read that payment with the refused key. The next check of the order (the buyer's order status page, or **Refresh order** in the Ticketing workspace) marks it for review with exception `stripe-connection-ended`. The order keeps its reserved capacity and gets no tickets, and nothing is refunded. An organizer checks the payment in Stripe before changing admission or capacity. A check after a replacement key clears the exception. For a planned disconnect, pause new sales in the site's Ticketing workspace and settle outstanding Checkout Sessions first.

When Stripe refuses the site's stored key, or Stripe reports that the account removed the platform, the site closes paid sales and writes `ticket_catalog/connection`. If paid sales are open or scheduled, the site sends one operator alert (kind `stripe-connection-ended`) for that ended connection within a few minutes. It does not repeat while the marker stays.

**Self-service.** An Owner selects **Connect Stripe again** in the site's Ticketing workspace and approves on Stripe's page. Only the same Stripe account and mode are accepted. The Console then starts **Provision client** with `connect_stripe` for that application. The run checks the account and mode, moves the key to the client project, registers the payment route and gives the running functions the new secret version. It does not deploy, so the site keeps its version. When every function has it, the run writes `reconnect.state: ready` on the marker. The site's two-minute job then asks Stripe with the new key. When Stripe accepts the key and allows payments, the site removes `ticket_catalog/connection`, which opens paid sales with the same catalog, and emails the Owners once. When Stripe accepts the key but does not allow payments, the marker says `waiting`, and the Owners get one email about that. The run itself never opens sales.

`reconnect.state` on the marker says where it is: `moving`, `ready` (every function has the key), `waiting` (Stripe accepts the key, but not payments yet) or `failed`. If the run stops, it writes `failed` and sends the operators one "Site needs attention" email. Read the run, fix the cause, then run **Provision client** on `main` with the application id and `connect_stripe`. It is safe to run again: a key that already moved is read from the client project. Its log is public and names no account or key.

The Console knows a site by the web app id in its build record. A site without one gets "This site cannot connect Stripe from here", and so does a site that the Console did not build. For those, and when the self-service way fails, recovery requires the Owner's approval and an operator. If the Owner cannot provide a compatible key, leave sales paused.

1. In Stripe, check outstanding Checkout Sessions and reconcile any payments against their site orders before issuing replacements or refunds.
2. Have the Owner create a restricted key for the same Stripe account and mode. Follow the [key rotation and verification steps](operator/stripe-ticketing.md#7-pause-rotate-credentials-and-recover-safely) to update `TICKETING_API_TOKEN`, redeploy the Stripe consumers, and verify the replacement access.
3. In the client project, remove the `ticket_catalog/connection` marker for the ended connection. In the site's Ticketing workspace, verify the catalog, current orders, and sale window. Resume new sales if the Owner authorizes it and confirm the public catalog reflects the expected availability.
4. Tell the Owner that the console will still show Stripe as disconnected. To retire the replacement key later, revoke it in Stripe.

### 12.5.2 First Stripe account on a site with imported tickets

An Owner of a built site that uses spreadsheet tickets selects **Connect Stripe** on the site's Ticketing page and approves on Stripe's page. The Console then starts **Provision client** with `connect_stripe`, as in 12.5.1. For a first account the run does this:

1. It checks the account and mode, and moves the key to the client project.
2. It claims the Stripe account for this site in `console_stripe_routes`, with `waiting: true`. The Console answers Stripe's notices for a waiting route itself and sends nothing to the site.
3. It pauses sales in a ticket catalog that is there already.
4. It writes the site's Stripe settings to its GitHub environment. `EVENT_TICKETING_PROVIDER` goes last.
5. If the site runs the same version as `main`, it deploys the site at once at that version. If not, it does not deploy. The site changes over with its next release.

The site's two-minute job then writes `ticket_catalog/connection` with `reconnect.state: moving`, so paid sales begin closed. It tells the Console that the site sells with Stripe. The Console removes `waiting`, so payment notices go to the site, and the marker says `ready`. The job then asks Stripe whether the account can take payments. If yes, it removes the marker. If not, the marker says `waiting` and what is `missing`, the Ticketing page names it, and the job asks again every two minutes. If Stripe refuses the key, the job removes `reconnect`, and the Owner can connect Stripe again. The Owners get one email for each of the two answers. Even then, the site sells nothing until an Owner publishes ticket types and opens sales. Imported tickets stay valid.

If two Owners are on Stripe's page at the same time, the one who finishes first keeps the account. The other one is told so, and the Console ends that other authorization at Stripe unless something else uses the account. While that account is on its way to the site, nobody can start another first connection. An Owner can choose another account after a run that failed, or after a disconnect on the Console before the site changes over. A run that says nothing for two hours counts as failed, or as `saved` when its settings are written.

`stripeStart.state` on the application says where it is. The Ticketing page asks the Console for it. The site's `ticket_catalog/start` marks that a change began, and its own state counts only while the Console does not answer. Its state `asked` means that the site has no answer from the Console yet, so the page shows an error instead of a state:

| State | Meaning |
| --- | --- |
| `moving` | The run has the key. |
| `changing` | The settings are written and the site is being deployed. |
| `saved` | The settings are written. The next deploy of the site changes it over. |
| `failed` | The run stopped before it changed the site's settings to Stripe. The Owner can select **Connect Stripe** again. |
| `done` | The site sells with Stripe. |

An Owner who wants to use only the imported list leaves sales off and goes on importing on the Ticketing page. The site's register button and registration with an account stay off, because the site sells with Stripe now. To bring them back, follow **Back to spreadsheet tickets** below.

If the run stops, the operators get one "Site needs attention" email. Read the run and fix the cause. Then run **Provision client** on `main` with the application id and `connect_stripe`. It is safe to run again. In the state `saved` you can also deploy the site with its next release.

If the Owner disconnects Stripe on the Console before the site changes over, the Ticketing page says that Stripe is not connected and that paid ticket sales are closed, with **Connect Stripe again**. In the states `changing` and `saved` the site still changes over. After the change, the page says the same, and the Owner connects the same account again (12.5.1). To keep the site on spreadsheet tickets instead, set `EVENT_TICKETING_PROVIDER` back to `manual` in the site's GitHub environment before its next deploy.

**Back to spreadsheet tickets, or another account, after the change-over.** The Console then takes only the same account. If Stripe refuses that account for good, the Ticketing page says "Stripe does not accept this account" and tells the Owner to contact support. The way back is the same for both:

1. Check in Stripe and in **Orders** that the site has no paid order. A site on `manual` does not read payments or refunds from Stripe.
2. Set `EVENT_TICKETING_PROVIDER` to `manual` in the site's GitHub environment and deploy the site. It uses its spreadsheet tickets again, with its register button.
3. Set `stripeStart.state` on the application to `failed`, and delete `ticket_catalog/start` in the site's Firestore. The Ticketing page then offers **Connect Stripe** again, also for another account.

Nobody has done this on a live site. Do it on the rehearsal site first.

**Watch the first real change-over.** An operator watches the first one on a client site. Agree the time with the Owner. Make these reads in this order. Do not print the account identifier or a key.

Before the Owner selects **Connect Stripe**:

1. `jawn-ops eventrunner live` says which version the site runs. If it is not the version of `main`, expect `saved` and no deploy.
2. The site's GitHub environment has `EVENT_TICKETING_PROVIDER` `manual`.
3. In the site's Firestore, count `tickets` with provider `manual`. Keep the number.
4. `ticket_access_policies/current` does not exist, or has `effectiveRevision` 0 and `candidateRevision` null.

After the Owner approves on Stripe's page:

5. The **Connect Stripe** job in **Provision client** passes. Its log names no account and no key.
6. `stripeStart.state` on the application goes from `moving` to `saved` or `changing`. The route in `console_stripe_routes` has this `appId` and `waiting: true`.
7. The environment has `EVENT_TICKETING_PROVIDER` `stripe`, and `EVENT_STRIPE_MODE` is the mode that you expect.
8. If there is a ticket catalog, `ticket_catalog/current` has `salesPaused: true`.
9. For `changing`, the Deploy run of the site passes, at the version from read 1.

Within five minutes after the deploy:

10. `stripeStart.state` is `done`, the route has no `waiting`, and `ticket_catalog/start` says `done`. If not, read the log of `processTicketSyncQueue` on the site. The state also stays when the site was deployed with an account that an Owner replaced since: the next deploy brings the new one.
11. The Ticketing page shows **Stripe sales** with the name of the account, and the public ticket page sells nothing. `ticket_catalog/connection` is gone, or has `reconnect.state: waiting` when Stripe does not allow payments yet.
12. The number of tickets with provider `manual` is the same as in read 3, and **Admission tickets** lists them as **Imported**.
13. Staff check in one imported ticket that the Owner names, and undo it. **View ticket** opens it with **Correct attendee** and **Cancel ticket**; do not press either on a real ticket.

After the Owner opens sales:

14. The first order is paid in the site, its ticket is in the list, and `stripeConnectWebhook` logged no failure for the site.

If a read is wrong, pause sales in the Ticketing workspace, then find the cause.

A site with published [ticket access rules](operator/ticket-resource-grants.md) refuses a first connection, because those rules name the ticket provider. Roll the rules back first.

### 12.6 Deleting a console-built site

Run **Decommission client** in GitHub Actions on `main`, with the console
application id and mode `archive`, `restore`, `cancel-restore`, `cancel-purge`,
`purge-now`, or `verify`. For `purge-now` and `cancel-purge`, enter the
application's exact site name in `confirm_site`, for example `nclocal`. The script checks the name against the
application; an empty or different name stops the run.
It uses the builder's `provisioning` Environment, identity, App, and secrets.
It refuses forks and shares the builder's concurrency group per application.
Stop separate `Deploy <name>` runs first.

- **Archive:** Disables Firebase Hosting and saves the serving version and
  previous application status. It keeps the project, data, buckets, DNS,
  secrets, and connections. `purgeAfter` is exactly 168 hours after
  `archivedAt`. Background services and charges continue. Allowed states are
  `ready`, `launched`, `draft`, or a failed build. Failed builds in this console
  usually have status `approved` or `building` with a failed build record.
- **Restore:** Start before `purgeAfter`. It releases the saved Hosting version
  and restores the previous status. Retry a failed restore with the same
  command; a restore started in time can finish after the deadline and blocks
  scheduled purge until it finishes or is canceled. A draft without a deployed
  version needs no deploy.
- **Cancel restore:** Clears `archive.restoring` on an archived application.
  Use it if a restore cannot finish. It keeps the archive deadline and saved
  version. It does not change Hosting; a failed restore can have released the
  site before it lost its response. Check Hosting or proceed with purge.
- **Purge:** The daily schedule runs expired archives at 09:23 UTC. Each job
  checks the deadline again after waiting for its concurrency group.
  `purge-now` requires the site-name confirmation, skips the recovery window,
  and clears a stuck restore claim. It can delete an application that is not
  archived, subject to the existing active-build and connection-change guards.
  Once purge starts, restore is refused.
- **Cancel purge:** Ends a `purge-now` that stopped because an empty site got a
  record of a person. See "Records of people after the site is off" below.

Purge removes resources in this order: Ticket webhooks; Postmark webhooks,
server and sender domain; console connection secrets; every Storage object
version and bucket; the default Firestore database; the Hosting custom domain;
site DNS records; the GitHub deployment Environment; the Google Cloud project;
then the console records. Environment variables and secrets go with the
Environment. Firebase apps, sign-in, deploy identities, identity pools, IAM
bindings, and client secrets go with the project. The shared billing account
and the client's ticket account remain. Google reports `DELETE_REQUESTED` and
completes its own deletion and retention process later.

An unbuilt application with no owned project or saved resource identities
removes only console data and connection secrets. Mail, DNS, and GitHub
Environment steps are skipped and reported. A matching resource name alone
does not prove ownership. Postmark discovery can use names only after the
project passes its application-label and folder checks. Saved Postmark IDs
and DNS records remain usable if the project is gone. The builder records
`resources.githubEnvironment` after its Environment ownership check or creation
claim; the Environment's owner variable is also checked before deletion.
The final console cleanup removes the application, build, signup links,
private connections, and OAuth state rows. It keeps an infrastructure-only
`console_deleted_sites/{applicationId}` tombstone with timestamps and completed
steps. Legal acceptance records and organization memberships keep their
existing retention rules. Built web-address names stay reserved; draft names
are released. Each new application's cloud project id includes a stable digest
suffix, while retries and cleanup use the recorded project id.

Each step reads and checks its result. Retry a failed purge with the same id.
The script does not turn off Storage retention, and it turns off Firestore
delete protection only for an empty site, as described next.

**Firestore delete protection.** New and retried client databases turn on
delete protection. Every purge (`purge-now`, the daily schedule, and a retried
purge) reads the default database first and stops with
`database: turn off database delete protection before purge` before it writes
a deletion record or removes anything. A scheduled run fails that application,
keeps it archived, and continues with the other expired archives; it fails
again each day until protection is off.

There is one exception. `purge-now` with the exact `confirm_site` turns protection
off itself when the site's own database counts 0 attendees, 0 sign-ups, 0
orders and 0 messages from people:

1. It counts before it stops or removes anything, so it refuses a site with
   people while that site still works.
2. Before the first deletion step it stops Hosting and deletes every function of
   the site, because only functions write these records. It waits 10 minutes, longer than
   the 540 seconds that a request in progress can still write.
3. It counts again. A person who arrived in the meantime still has every record
   and file, because no step has deleted them.
4. At the database step it counts, turns protection off, counts once more, and
   deletes the database.

Any count above 0, or a count it cannot read, stops the purge with
`database: delete protection stays on` and the reason. If the deletion stops
after protection is off, the script turns protection on again. Every retry of
that purge must pass the same counts. From step 2 on, an error also says that the
site is off and names the next step: `purge-now` again, or `cancel-purge` when a
count is above 0. The counts are:

| Count | Records |
|---|---|
| Attendees | accounts (`users`) without the `site_team` role, and `tickets` |
| Sign-ups | `event_signups` without the `deleted` status, `event_email_subscribers` and `event_email_requests` |
| Orders | `ticket_sync_queue`, `ticket_orders`, `ticket_payment_attempts` and `invoices` |
| Messages | `session_pitches`, `change_requests`, `contact_messages` and `feedback` |

Speakers, pages and other content do not count, so read the site before you
delete it. Speakers whom the team imported have no account until they sign in.
Every purge prints the number of speakers and team members before it stops or
removes anything, and `verify` prints it too. The numbers do not stop a purge.
Run `verify` first and read them. A test fails when a site gets a new collection that is neither
counted nor listed there with a reason.

**Records of people after the site is off.** `purge-now` cannot help here: it
stops on the same records each time. Run mode `cancel-purge` with the same
`confirm_site`. It never deletes a record, and it makes sure that delete
protection is on. The run log says which of these two cases applies:

- *No deletion step has run* (the count in step 3 stopped the purge). The site is
  an archived site again, with every record and file, and a new `purgeAfter` in 7
  days. It is still off. Run `restore` before that time, then run the site's
  deploy: `purge-now` deleted its functions, and the deploy creates them again.
  If the site must still go, ask its owner about the records first. When the
  owner agrees, turn protection off by hand as for any site with people.
- *A deletion step has run* (a later count stopped the purge). The site cannot be
  restored, because its mail, secrets or files can be gone. No visitor can add a
  record at that point, so find out who added it. The database stays. The purge
  now follows the rule for a site with people: turn protection off by hand when the
  deletion is approved, then run `purge-now` again.

For every other site, turn protection off by hand, and only when the
purge is approved:

1. Read the project from the application's private build record
   (`console_builds/{applicationId}.resources.projectId`). Confirm the project
   before you change it:

   ```sh
   gcloud projects describe <project-id> --format='value(lifecycleState,labels.eventrunner-request,parent.id)'
   gcloud firestore databases describe --project=<project-id> --database='(default)' --format='value(name,deleteProtectionState)'
   ```

   The project must be `ACTIVE`, carry the application's `eventrunner-request`
   label, and sit in the folder recorded in `resources.gcpFolder`. The database must show
   `DELETE_PROTECTION_ENABLED`. Stop on any other result.
2. Turn protection off with an account that has
   `datastore.databases.update` on that project (the provisioner's Owner
   grant from section 12.1 includes it):

   ```sh
   gcloud firestore databases update --project=<project-id> --database='(default)' --no-delete-protection
   ```

3. Read it back. The second command must print `DELETE_PROTECTION_DISABLED`:

   ```sh
   gcloud firestore databases describe --project=<project-id> --database='(default)' --format='value(deleteProtectionState)'
   ```

4. Run the purge as above, or wait for the next scheduled run. If you stop
   the purge, turn protection on again with `--delete-protection` and read it
   back.
`verify` prints a read-only JSON report for an application or tombstone. Purge
runs it at the end and fails for resources still present or reads it cannot
complete. When the project is `DELETE_REQUESTED` or absent, Hosting, buckets,
Firestore, the custom domain, and client secrets report
`pending-project-deletion`. Verification does not require child API reads that
can return 400 or 403 after project deletion. A completed project delete or its
tombstone checkpoint also permits 400 or 403 from the project read itself;
the report records `pending-project-deletion`. Denied reads without project
deletion evidence remain `unknown`. A completed `ticket-webhooks` tombstone
step is the deletion receipt; verification does not read its deleted account
token. An incomplete ticket step still needs the token. A successful purge
sets the tombstone's `verifiedAt`; this confirms the recorded cleanup and
project deletion request, not Google's final physical destruction.

DNS deletion touches only saved `resources.dnsRecords` entries. Type, name,
and content must match; when an entry has an ID, that ID must also match.
Other records at the same address remain. The builder saves record IDs after
each write and saves `{type, name, content}` before the call so a lost response
can be recovered. It keeps this inventory in
`console_builds.resources.dnsRecords`. For old builds, Hosting and Postmark
identify verification names to inspect, but cannot prove who created a
record. Unproven records stop purge before provider deletion. Confirm the
builder's original records, add only those exact entries to the private build's
`resources.dnsRecords`, and set `resources.dnsInventoryComplete` to `true` after
that review. Never add unrelated records.

To find an old build's records, look up the site name, `_acme-challenge.<site>`
and `pm-bounces.<site>` in public DNS. Postmark names the DKIM record
`<YYYYMMDDHHMMSS>pm._domainkey.<site>`, where the time is when the builder
created the sender domain (UTC), so a lookup over the build run's time window
finds it. The first purge, of `signuptest-nov5` on November 5, 2026, used this.

Postmark refuses `DELETE /servers/{id}` with HTTP 422 until Postmark support
turns on server deletion through the API for the account. The purge then logs
the refusal, removes everything else, and `verify` still lists `mail:servers`.
Delete the server in Postmark, then run `verify` again.

Use the workflow for archive and purge so removal and decommission share the application lock:

```sh
gh workflow run decommission-client.yml --ref main -f application_id=<id> -f mode=archive
gh workflow run decommission-client.yml --ref main -f application_id=<id> -f mode=purge-now -f confirm_site=<site-name>
```

Use the workflow's restore mode to restore Hosting.
With its credentials, these read/recovery commands are also available:

```sh
node scripts/decommission-client.cjs --application <id> --cancel-restore
node scripts/decommission-client.cjs --application <id> --verify
```

**IAM:** Section 12.1 makes the provisioner Owner of each project it creates.
With those grants still present, no extra Google IAM role is needed. Folder
`projectCreator` alone does not permit deletion. If Owner was removed, supply
these permissions on the client projects:

| Work | Required permissions or role |
|---|---|
| Read and delete the project | `resourcemanager.projects.get`, `resourcemanager.projects.delete`; `roles/resourcemanager.projectDeleter` supplies delete |
| Read and remove buckets and object versions | `roles/storage.admin` |
| Read and delete the default database | `datastore.databases.get`, `datastore.databases.delete`; `roles/datastore.owner` supplies both |
| Disable/restore Hosting and delete custom domains | `roles/firebasehosting.admin` |
| Read the deployed ticket token and list client secrets | `roles/secretmanager.secretAccessor`, `roles/secretmanager.viewer` |

The existing console `roles/datastore.user` and conditional
`roles/secretmanager.admin` grants cover console records, `connection-` tokens
and `stripe-webhook-` signing secrets. Cloudflare DNS Edit, the Postmark account token, and the provisioner
App permissions in section 12.1 already cover their deletion calls.

**Required setup change:** The WIF condition in section 12.1 permits only
`provision-client.yml`. Allow both workflows, keeping all other restrictions:

```text
assertion.repository_owner_id == '<owner-id>' &&
assertion.repository_id == '<repository-id>' &&
assertion.ref == 'refs/heads/main' &&
assertion.environment == 'provisioning' &&
(assertion.workflow_ref == '<owner>/<repo>/.github/workflows/provision-client.yml@refs/heads/main' ||
 assertion.workflow_ref == '<owner>/<repo>/.github/workflows/decommission-client.yml@refs/heads/main')
```

Fake-service tests cover the deletion contract. A live rehearsal is still
needed to confirm provider deletion behavior and readback after Google marks
a project for deletion.

### Security remediation: signup provenance and domain retirement

The console deploy runs `scripts/migrate-console-signup-links.cjs` before publishing.
It adds provenance only when exactly one redeemed operator-issued link matches the
draft, organization and original creator. Other old drafts are quarantined. They
cannot accept an agreement or start provisioning; contact the hosting team for a
new paid signup link. Acceptance checks that provenance inside its transaction.
The marker `data_migrations/console-signup-links-2026-11-06` makes later deploys
skip the scan, and the log shows only counts.

A web-address status check adds the stored domain to the sign-in authorized domains
only once Hosting serves it, and never while the record is being removed. If a removal
starts while a check is adding the domain, the check takes it back off.
To retire a client's stored custom domain, keep ownership of its DNS registration,
set `EVENT_FIREBASE_PROJECT_ID` (and `EVENT_HOSTING_SITE` if different), then run
`node scripts/remove-web-address.cjs exact.example.org` with that project's operator
credentials. The tool marks the record as removing, revokes Firebase sign-in,
removes Hosting, then forgets the record. A failure keeps a retryable record.
Retire DNS only after success. The script does not remove a www redirect ("The www address"
under "Custom web address status in the admin"): when the site has one, send `DELETE` to
`$API/www.$D` as set up there, run `hosting_domain "www.$D"` until it shows a `deleteTime` or
`NOT_FOUND`, then delete its two DNS records. Preserve unrelated authorized domains. Previously
removed domains with no remaining record require an operator audit of Firebase
Authentication's authorized domains before their registrations are relinquished.

App Check for the client console is being handled separately by the local operator.
It is excluded from this remediation rollout.

The November 6 security rollout is triggered once by merging
`.github/security-rollout-2026-11-06.json`. It deploys the console through its normal
workflow, then dispatches the normal Deploy workflow for each active client recorded by the console and waits for every result.
Target names come from the provisioner’s recorded GitHub Environment identity; the
workflow token does not need permission to list GitHub Environment variables. Sites recorded as archived, purged or still
building are excluded. A later manual **Deploy console** run can select
`rollout_clients` to retry the rollout. For sites that predate the console, supply
exact environment names in `legacy_clients`. Explicit targets still cannot restore archived,
purged or building console sites. If main advances during console deployment,
rerun on current main; the dispatcher refuses to attribute a newer deployment to
an older validated revision.

Client function deployment runs `scripts/migrate-security-data.cjs` once per project.
The migration removes operator email from public registration configuration, orphaned
speaker logistics and shared schedules, and uploader identity from old speaker photo
metadata. It removes purchaser-supplied directory/photo consent from old checkout
answer records. When the stored consent is still attributed to checkout, public profile visibility
returns to private until the holder explicitly chooses it again. Counts are logged without personal data.
A completion marker makes later runs skip the scan; incomplete cleanup is retryable.

It then runs `scripts/migrate-pitch-declined.cjs` once per project. It rewrites
pitches stored as `rejected` to `declined`, and moves each decline email record
from `notices.rejected` to `notices.declined`. If a pitch already has a
`notices.declined` record, the old record stays as it is. The code reads both
spellings, so the step is safe to run before or after any review. The marker
is `data_migrations/pitch-declined-2026-11-08`, and the log shows only counts.

Then it runs `scripts/migrate-ticket-dates.cjs` once per project. Before a fix,
the CSV ticket import stored `tickets` `createdAt` and `updatedAt` as numbers.
The step writes each one as a timestamp for the same moment and changes nothing
else. Add `--dry-run` to count without writing. The marker is
`data_migrations/ticket-dates-2026-11-09`, and the log shows only counts.

Then it runs `scripts/migrate-directory-visibility.cjs` once per project. While
**Public attendee profiles** is off, the directory copy of a profile that was set
to public says "attendees only". This step rewrites the copies that an earlier
release left public. It does not change what the person chose, so their choice
returns when the feature is turned on. Add `--dry-run` to count without writing.
The marker is `data_migrations/directory-visibility-2026-12-24`, and the log
shows only counts.

Then it runs `scripts/migrate-email-logos.cjs`. Emails show small copies of the
logo (PNG) and of the header picture (JPEG), and the upload trigger makes them
for every new branding and media library upload. An earlier upload has none, so
this step writes the copies beside its other sizes and adds them to its size
manifest. It changes nothing else and skips a manifest that already lists them.
The log shows how many uploads got copies and the size of the logo copy in bytes.

Last, it runs `scripts/track-content-versions.cjs`, which sets `tracked` on
`config/content_versions`. That record holds one version for each public
collection, and each function that changes public content replaces the version in
the same commit. A build stores the versions with its copy of the content, and a
page reads a collection only when its version is different. A build uses the
versions only while `tracked` is set, so the saving starts with the first build
after this step. Before functions from a release without this step take over (a
revert on `main`), delete the document `config/content_versions`. Those functions
do not replace the versions, and a page that is open would keep its copy. After
the delete, open pages read every collection again, and builds stop using the
versions until this step runs again.

New client builds and retries dispatch both provisioning and deployment from `main`.
A previous successful deployment is reusable only when GitHub proves that its commit
is the provisioning revision or a descendant of it, and its settings are current.
A deployment from older code is rebuilt. The shared web app, functions, security
rules and new-site defaults therefore carry these patches into future client sites;
there is no separate per-client patch copy to maintain. Local operator invocations
resolve the required main revision through GitHub before accepting a prior build.
