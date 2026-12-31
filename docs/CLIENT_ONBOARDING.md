# Client onboarding

The operator's start-to-finish checklist for standing up **one client event**, from a signed
agreement to a live, launch-ready site. This is the provisioning and content checklist; the
infrastructure steps it points into live in [`docs/DEPLOY_RUNBOOK.md`](DEPLOY_RUNBOOK.md) so they
are documented once. When you finish, hand the client [`docs/handbook/for-clients.md`](handbook/for-clients.md)
and [`docs/handbook/for-event-staff.md`](handbook/for-event-staff.md) — see [Handoff](#handoff-to-the-client)
below.

**Done when:** `node scripts/init-event.cjs --check` exits 0 and the client's first two admins can
sign in and edit content.

## Service model and scope

CCM deploys and operates one Firebase project per client event. The client's staff run the admin
panel; the client does not fork the repository.

- **Licensing.** The code is [Apache-2.0](../LICENSE). CCM's service is the managed deployment,
  setup and onboarding (sender domain, tickets, first admin), and support while the event is live.
  The **Event Runner** name is CCM's; Apache-2.0 does not give anyone else the right to sell hosting
  under that name.
- **What v1 includes.** Schedule, speakers, attendees, the block CMS, emailed login codes,
  announcement email to registered attendees or speakers, session materials, a media library,
  Stripe, Eventbrite, or spreadsheet tickets, sponsor invoices, and the client's colors and fonts.
  What v1 does not include is in the
  [triage record](plans/2026-08-16-event-platform-v1-triage.md): video generation, social feeds,
  speaker chat.
- **Email.** Confirmation emails, speaker mail, and announcements go through Postmark from a sender
  address on the client's domain. Announcements use their own broadcast stream, apart from login
  codes and receipts, and suppress anyone who used the one-click unsubscribe link. The client adds
  SPF, DKIM, and a DMARC policy for the sender domain; without them, emailed codes get quarantined.
- **Past-event hosting.** Public pages, the schedule and the archive stay online after the event at
  no extra hosting cost. Event dates do not trigger a site shutdown. Public ticket sales close when
  registration closes or the event ends; the [handoff](#after-the-event-data-export-and-archive)
  closes the remaining event forms and makes the past site read-only.

## 0. Prerequisites

Before you start provisioning:

- You know what the client will run. A site for **small events** introduces the organization and lists
  its events. A site for **a conference** has one event with a schedule, speakers and tickets. A
  conference is always a site of its own ([ADR 0012](adr/0012-organization-sites.md)). In the
  console, this is the client's first question. In a hand-built answers file, a site for small events
  has `organizer` in place of the conference: see [`scripts/README.md`](../scripts/README.md). For
  that site, skip every step below about event dates, the venue, speakers and ticketing.
- The client has answered [`docs/handbook/for-clients.md`](handbook/for-clients.md)'s "What you
  will need to give us" list: for a conference, the event name/dates/timezone/venue, the public URL they want, who the
  first admins are, their ticketing choice, and a sender address on **their own domain**.
- You know which ticketing provider this is: `stripe` (native sales through the organizer's Stripe
  account), `eventbrite`, `manual` (CSV import), or `none`. Every
  onboarding step below that mentions ticketing is gated on this choice, not optional busywork —
  a `manual` deployment genuinely has no webhook step, not a skipped one.
- You have (or can get) `gcloud` access to create a GCP project, and Firebase Console access to add
  Firebase to it.

## 1. Project provisioning

Use the Console workflow for a managed build. The Console seeds the site and runs one deployment. For a manual build, follow the steps below. [Deploy runbook, §12](DEPLOY_RUNBOOK.md#12-site-builder)

1. **§0–2** — name the project, set up Workload Identity Federation (once per GCP org/project if
   not already done), create the project, enable its APIs, create the per-client deploy service
   account and bind it to `refs/heads/main` only.
2. **§3** — create the GitHub Environment for this client and set every `vars.*` and `secrets.*`
   row the runbook's tables list, including the provider secrets your ticketing/email choice needs.
3. **§5** — run the **bootstrap dispatch** (provision + functions only), confirming it succeeds
   before you touch this document again. Do not run the normal dispatch yet — there is no
   `config/event` document for it to build content from.

Stop here and come back to this document once the bootstrap dispatch is green.

## 2. init-event: the answers file

`init-event.cjs` is the one-time content bootstrap (`docs/DEPLOY_RUNBOOK.md` §5 step 2) — it does
not run from `deploy-client.yml`, and it is not repeatable in the way a deploy is: re-running it
never overwrites anything the client has already edited (`seeded: true` bookkeeping), so running it
again by mistake is safe, not silent data loss.

Build a `client-answers.json` from the client's intake (see `scripts/lib/answers.cjs` for the
prompt list and validation this file goes through — the same file interactive mode would produce
answering the same questions one at a time, and
[`docs/examples/demo-answers.json`](examples/demo-answers.json) for a filled-in example). At
minimum it needs the event name, dates, timezone, venue, the public URL, the ticketing provider
choice (and its event ID if `eventbrite`), the email provider choice, and the sender address.

```sh
export GOOGLE_APPLICATION_CREDENTIALS=<path to your own gcloud ADC, for this one-time step>
export EVENT_FIREBASE_PROJECT_ID=<the client's GCP project id>
node scripts/init-event.cjs --answers client-answers.json --admin <first-admin@client-domain>
```

Repeat `--admin` for a second address if you already know it — item 5 below still applies if you
don't yet. `--admin` seeds the **operator** tier (branding, features, access, deployment settings).
Pass `--staff <email>` for anyone who should run content, schedule, speakers, and attendees without
the deployment settings; staff can also be granted later from admin Settings → Access
(`docs/ADMIN_GUIDE.md`, "Who can do what").

This seeds `config/*`, the fifteen default pages, placeholder CMS content, the two legal page
templates (flagged `reviewRequired`, see item 4 below), the client-visible email template
overrides, and the placeholder branding assets. It then prints the manual checklist below and the
seven-row launch-readiness table as **warnings** — init itself never fails on an unmet item; only
`--check` (§6) gates going live.

## 3. The §5.6 items

These are the steps a deploy cannot automate — the same list `init-event.cjs` prints after seeding
(`scripts/lib/checklist.cjs`), reproduced here with the command for each so this document
stands on its own as a checklist you can work top to bottom.

### 1–2. Firebase Auth (manual console steps)

Firebase Console → Authentication:

1. **Sign-in method** → enable **Google**. Set the project support email and the public-facing app
   name — both appear in the Google consent dialog. Emailed one-time codes work without this;
   Google sign-in specifically does not.

   Until Google setup is recorded with `--attest-auth`, the sign-in form offers emailed codes.
   Recording the setup makes the Google option available too. The historical demo's admin sign-in
   remains Google-only.
2. **Settings → Authorized domains** → add the client's custom domain (the one from `EVENT_PUBLIC_URL`)
   **and** the Hosting default domain (`<EVENT_HOSTING_SITE>.web.app`). Sign-in fails silently on
   any domain not on this list — this bites operators who verify the custom domain and forget the
   default one is still needed for previews and the pre-cutover URL. For a custom domain added with
   `scripts/add-web-address.cjs` (item 3), the status check adds it to the list itself once Hosting
   serves it; the default domain is still yours to add.

There is no Admin SDK read for "is Google sign-in enabled" — nothing in the platform can check
this for you. Once both steps are done, record it:

```sh
node scripts/init-event.cjs --attest-auth
```

This stamps `config/event.auth` (`googleProviderEnabled`, `authorizedDomainsConfigured`,
`attestedAt`, `attestedBy`) and — because enabling Google sign-in changes what the seeded privacy
policy is *true about* — refreshes the two legal templates' sign-in clause through the normal seed
path (client edits are still never overwritten). This is what clears the Auth row in `--check`.

### 3. Firebase Hosting custom domain

For the client's own domain, add it with the script, not the Firebase console:

```sh
EVENT_FIREBASE_PROJECT_ID=<id> node scripts/add-web-address.cjs summit.example.org
```

It asks Hosting for the domain, stores the record that
**Settings → Web address** reads, and prints the DNS records (including the TXT record for
verification) to give the client. See "Custom web address status in the admin" in
`docs/DEPLOY_RUNBOOK.md`. Then wait for certificate issuance before announcing the site. The
first status check after Hosting serves the domain adds it to the authorized domains. Both
steps can take anywhere from minutes to about a day; re-check readiness (§6) rather than assuming
it finished. When the client wants the `www` address of an apex domain to reach the event site,
and it serves no other site, add it as a Hosting redirect ("The www address" in the same runbook
section).

The script refuses `*.eventrunner.org`. If this client's domain is a `*.eventrunner.org`
subdomain rather than their own domain, add it in Firebase Hosting and see the
wildcard-vs-per-client DNS note in `docs/DEPLOY_RUNBOOK.md` (issue #66) — the attach mechanics are
the same Hosting custom-domain flow either way.

### 4. Sender domain (SPF/DKIM/DMARC)

Emailed one-time codes are this platform's only sign-in path that depends on mail, and an
unauthenticated sender domain is exactly the condition that gets those codes quarantined by the
institutional mail filters a lot of this buyer set runs. Get the client to publish, in **their**
DNS, on the domain their sender address uses:

- an SPF record (or include) for the email provider,
- a DKIM TXT record from the provider console,
- a DMARC policy.

Then confirm:

```sh
node scripts/verify-sender-domain.cjs
```

Reads `config/event.sender.email` for the domain unless you pass `--domain`, and — on a **pass** —
is the *only* writer of `config/event.sender.domainVerified`/`domainVerifiedAt`, which is what
clears the sender row in `--check`. A provider with no domain API of its own (`webhook`, `console`)
can never get an automated pass; for those, confirm the DNS yourself and record it with
`--attest`:

```sh
node scripts/verify-sender-domain.cjs --attest
```

Don't skip this step because "the emails are going out fine in testing" — quarantine is
inconsistent across mail filters and shows up as an intermittent, hard-to-reproduce client
complaint weeks into the event, not a clean failure during setup.

Tell the client that the admin Email log keeps each sent-message row for 90 days. A row includes
the recipient address and may include the subject and rendered body. Automatic maintenance removes
the row after 90 days. Sign-in codes and speaker invitations do not store their subject or body.

### 5. Ticketing (capability-gated)

Complete the step for the provider this client selected. The checklist
(`scripts/lib/checklist.cjs`) supports native Stripe sales, Eventbrite, manual CSV import, and
deployments with no ticketing provider:

| Provider | Step |
|---|---|
| `stripe` | Follow [`docs/operator/stripe-ticketing.md`](operator/stripe-ticketing.md) from §1 to §5. It names the owners, sets up a test deployment, binds `TICKETING_API_TOKEN` and `TICKETING_WEBHOOK_SECRET`, registers and checks the webhook, and opens the catalog. The site shows **Get tickets** only after the catalog is published. |
| `eventbrite` | Create the API token in the ticketing provider (`TICKETING_API_TOKEN` — already set as a GitHub Environment secret per the runbook §3). Generate `TICKETING_WEBHOOK_SECRET` with `openssl rand -hex 32` and set it the same way. Eventbrite does not sign deliveries, so the script registers this secret in the webhook URL, and the function refuses a delivery without it. Then register the webhook: `node scripts/register-ticketing-webhook.cjs`. The script registers every Eventbrite action the adapter handles, refunds included. If it names an older webhook at the same endpoint, delete that webhook in Eventbrite. Confirm the delivery via `getTicketingStatus` (admin Settings, or the Cloud Functions log for the registration call). |
| `manual` | No webhook to register. Upload the first attendee CSV through the admin Ticketing tab instead — that upload *is* the equivalent step for this provider. |
| `none` | Nothing to do. There is no token, no webhook, and no import. |

`register-ticketing-webhook.cjs` checks the provider's own `registerWebhook` capability
(`typeof provider.registerWebhook === 'function'`), never a hardcoded provider-name comparison —
today only `eventbrite` implements it, but the script (and this checklist) does not need to change
if a future provider adds the capability.

### 6. Cloud Billing

Google Cloud Console → confirm the Cloud Billing API is enabled for the deploying service account.
Without it, the functions deploy fails its pre-flight check with a 403 that reads like an unrelated
permissions error, not a billing one — check this **before** the first real deploy dispatch, not
after debugging a cryptic failure.

### 7. First operator, then a second

Console-built sites also include CCM's configured support accounts as full operators. The builder reads `EVENT_SUPPORT_ADMIN_EMAILS`, merges those addresses into `config/bootstrap.adminEmails`, and identifies them through `config/bootstrap.supportAdminEmails`. The list is a secret on the `provisioning` environment and has no default. A build retry preserves client operators and adds the configured support accounts again. No support sign-in email is sent by provisioning. `EVENT_SUPPORT_OPERATOR_EMAILS` adds support operators in the same way, without the Google Cloud access described below.

Explain that CCM support can access site content, attendee records and settings for diagnosis and support. **Settings → Access** labels these accounts **CCM support**. Clients can change or remove them under the existing last-operator rule. Give another organizer operator access so the client team can manage access independently.

CCM support does not satisfy the second-operator setup check and is excluded from the Owner-alert recipients. The configured platform contact still gets a copy of client alerts.

The same support setting gives each listed identity permanent `roles/editor` access on the client's Google Cloud/Firebase project and `roles/iam.serviceAccountTokenCreator` on its existing compute runtime account. Editor permits resource changes and project data access. Token Creator lets support sign Firebase custom tokens for any site uid and mint access tokens as the runtime account. Provisioning preserves existing bindings and restores missing support grants on retry. Removing an account in **Settings → Access** removes neither IAM grant; removing Editor alone also leaves signing access. Explain all three grants during handoff and review each one during offboarding.

The first operator (from `--admin` above, or `config/bootstrap.adminEmails`) signs in and confirms
the admin panel loads. Point them at **Set up your event** on the rail: it shows every row of
`--check` (§4) as a step, says which steps are theirs, and links to the screen for each. Then, from **admin Settings → Access**, grant a second operator — do not
leave `config/bootstrap` as a single point of failure for a client who could lose access to one
inbox. `--check` (§6) requires at least two operator accounts for exactly this reason; staff
accounts do not count, because a staff account cannot restore anyone's access. Grant the client's
day-to-day editors as staff from the same page.

### Legal review sign-off

Not numbered in §5.6 (it's set at seed time, not checked off separately), but it gates go-live:
`init-event.cjs` seeds the privacy policy and terms of service from provider-aware templates
(`scripts/lib/legal.cjs`) with `config/event.legal.reviewRequired = true` and every jurisdiction- or
policy-dependent clause marked `[Client legal review required]`. While that flag is set, the admin
panel shows a persistent banner and the public pages carry a visible notice. There is no script for
this step — it is a human sign-off: the client's counsel reviews the seeded pages (edited in the
admin page editor like any other page) and an operator clears `legal.reviewRequired` from **admin
→ Set up your event** once they're comfortable (a confirmation box, then **Mark the review
complete**). Run `--attest-auth` before this sign-off. When a later run changes the words of either
page, it opens the review again and says so. Nothing in the platform ever asserts another organization's
terms on the client's behalf; the templates are a starting point, not a finished document.

The Privacy policy has conditional clauses for **Field performance monitoring**, which is on by
default for client sites. The next deploy adds the approved clauses to the public `/privacy` page
if that site's published CMS copy lacks them. Browsers wait for the public privacy page before
sending a beacon. Each UTC daily aggregate expires 30 days after its day starts, so one observation
is scheduled to expire after 29 to 30 days. To disable monitoring, go to **Settings → Features**,
switch off **Field performance monitoring**, and save. An event template leaves this choice
to the new site.

## 4. Readiness gating (`--check`)

Once every item above is done (or deliberately attested), confirm launch readiness read-only:

```sh
node scripts/init-event.cjs --check
```

This prints the same seven-row table `init-event.cjs` prints as warnings, but here it **gates**:
exit 0 only when every row is met (legal review cleared, sender domain verified/attested, at least
two admins, seeded-content threshold, and the rest — see `scripts/lib/readiness.cjs` for the full
row list and each row's remedy text). Exit non-zero means at least one row is still UNMET; the
remedy column says what to run or click to clear it. Re-run after each fix — this is meant to be
run repeatedly, not once.

## 5. Go live

1. `--check` is green.
2. Run the **normal dispatch** (`docs/DEPLOY_RUNBOOK.md` §5 step 3) — this is the first run whose
   `content`/`build`/`hosting`/`smoke` jobs actually execute, since `config/event` now
   exists.
3. Confirm `docs/DEPLOY_RUNBOOK.md` §6's verification steps: the smoke job passed, the custom
   domain resolves and serves the deployed site (not a certificate-pending placeholder), and a
   fresh sign-in works end to end (Google if enabled, and an emailed code).

## 6. Optional: Google Calendar sync (`config/features.calendarSync`)

This feature is **off by default**. [ADR 0003](adr/0003-optional-google-calendar-sync.md)
was accepted on November 16, 2026. Source acceptance does not authorize client setup or
activation. Keep every client's flag off until its authorized onboarding operator completes
this checklist and signs the dated test receipt. There is no new attestation flag or secret.

- [ ] Record the client's written opt-in, Firebase/Google Cloud project ID, project owner,
  and the operator authorized to configure it. The client owns the OAuth web client and
  consent-screen brand, answers Google's questions, and carries any verification review.
- [ ] Complete §3 items 1 and 2, including `init-event.cjs --attest-auth`: Google sign-in
  enabled and authorized domains configured. Follow [Firebase's Google provider setup](https://firebase.google.com/docs/auth/web/google-signin).
- [ ] Update the client's privacy page: at an attendee's request, the app creates a secondary
  Google calendar and sends the event name plus bookmarked session titles, descriptions,
  locations, start/end times and opaque session IDs. An email sign-in links the chosen Google
  account. Explain that **Disconnect Google Calendar** on My schedule removes the sessions the
  app added and asks Google to end access. Google's third-party access page ends access only:
  The synced sessions stay until the attendee deletes them. Record the client's
  legal/privacy approval after this edit.
- [ ] In the client's project, enable the Google Calendar API. Use the Firebase Google
  sign-in web client; its redirect URI includes `https://<auth-domain>/__/auth/handler`,
  including any custom auth domain, and JavaScript origins include the deployed site domains.
  No operator-owned OAuth client, browser client secret, or stored refresh token is used.
- [ ] Configure consent-screen branding: the event's public name, the client's support email,
  `EVENT_PUBLIC_URL`, the approved privacy page, and the client's authorized domain. The
  project owner verifies the domain in Search Console. Record any brand-verification
  submission date; complete verification if required by the console or the test shows a warning.
- [ ] Add only `https://www.googleapis.com/auth/calendar.app.created`. Read the current
  [Calendar scopes reference](https://developers.google.com/workspace/calendar/api/auth)
  and the project's Data access page; record the classification and date actually observed.
  If sensitive or restricted, stop activation until the client completes Google's applicable
  [verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification).
  Do not promise a review date or assume the classification from this document.
- [ ] Set the audience to External and list the synthetic test users while testing. Record
  the test deployment URL, tested source commit, audience and publishing status. Use an
  authorized synthetic deployment for the following checks; the target client flag stays off.
- [ ] Test the deployed My schedule control with signed-in synthetic Google and email
  attendees. Check a refused grant, missing client setup, expired/revoked access and a new
  grant, two simultaneous tabs on the same remembered calendar, session edits, all bookmark
  removals including the final one, and a partial failure followed by retry. Verify account
  changes and leaving the page cancel pending work. Verify calendar reuse after reload.
- [ ] Verify a manually added event is untouched, including on a calendar with multiple list
  pages. A remembered calendar's first sync in a page migrates session-only ownership tags
  before filtered reconciliation; a failed migration must remain retryable without replacement
  copies. Remove that discovery migration only after onboarding receipts establish that every
  supported remembered calendar has the fixed marker. Subsequent passes use the provider's
  ownership filter and retain every owned copy for duplicate removal.
- [ ] Select **Disconnect Google Calendar**, once after a sync and once after a reload. Check
  that the stated count matches the calendar, that only the synced sessions go, and that a
  manually added event stays. Then open Google's third-party access page and confirm that the
  site is gone from it: The app cannot read Google's answer. Sign in with Google again and
  expect Google's consent screen.
- [ ] Download and open the `.ics` fallback in idle, refused, setup, expired, partial, syncing
  and successful states, including an empty bookmark set. An empty file contains a calendar
  without session events; importing it does not remove earlier manual imports. Traverse the
  control and download with the keyboard and confirm visible focus and announced status.
- [ ] Confirm tokens remain in page memory only and local storage contains only the calendar
  ID, scoped by project, attendee and Google account. No sync runs with the browser closed.
  Clearing browser storage or using another browser can create another calendar.
- [ ] The operator who ran the checks records **name, date, project owner, scope classification,
  publishing status, source commit, test URL, synthetic audience, results and evidence links**
  in the client's onboarding notes. Record the signed-in attendee pass before activation.
- [ ] Set the target audience to In production and confirm it can grant access under the
  approved scope/brand configuration. In [Settings → Features](ADMIN_GUIDE.md#settings-features),
  confirm `schedule`, `sessionBookmarks` and `icsExport` are on. The named operator turns
  `calendarSync` on **last**, only under that client's activation authorization, and records
  the date and readback. Leave it off while any required check or approval is incomplete.
- [ ] Tell staff that turning the flag off hides the control at once and leaves attendee
  calendars in place. It also hides **Disconnect Google Calendar**, so attendees then end
  access from their own Google account and delete the calendar there themselves. The `.ics`
  download remains available without a Google grant.

## Reuse a past event as a template

Each conference runs in its own Firebase project. A second conference, or next year's edition of the same
one, gets a new project, not a new section of the old one. This keeps accounts, tickets, pitches
and logs of one event out of the other. A template carries the parts the client already approved:
branding, page templates and selected static settings.

### What a template carries

The export reads an allowlist. Anything not on the list stays in the past project, including any
collection added in a later release.

| Carried | Stays in the past project |
|---|---|
| `config/theme`: colours, fonts, style and layout choices | Logo and image files (the inventory lists them) |
| `config/features` and `config/badges` | `config/bootstrap` (the admin allowlist) and `config/providers` |
| `config/event`: tagline, timezone, operator and contact lines, social accounts, search description, registration action label | Name, dates, venue, tracks, registration window, sender, Auth attestation, legal review |
| Live page documents and their sections | Accounts, profiles, bookmarks and speakers |
| Live content blocks on those pages, including sponsor package blocks | Tickets, orders, payments and `ticket_sync_queue` |
| | Session pitches and the pitch call, schedule, sponsor organizations, timeline and updates |
| | Sent email rows, sign-in codes, rate limits, admin logs and every other record |

The privacy and terms content is not carried. Init builds it again from the new project's providers,
and legal review starts again. A block that init builds from settings is not carried either: the home
page title, the When and Where lines, the venue blocks, and the support and conduct contact links.
Init builds them from the new event's answers. A block that shows a stored file stays out: copy the
file into the new project and add the block there. The inventory names the file by its storage path
only, never by a download link.

A page in the template must keep the safety rules of a page saved in the admin. Only the default
system pages may be system pages, each at its own route. Other pages cannot use a reserved route,
such as `/admin` or `/pitch`. No two pages may share an id, a path or a section.

A content block in the template must keep the rules of a block saved in the content editor. Each
required field has a value, and a sponsor package limit is a whole number of 1 or more. Rich text
is cleaned by the editor's sanitizer before it is stored, so a script or an event handler in a
hand-edited file never reaches the site. A block that breaks a rule is named, and nothing is
written.

### Steps

1. Provision a new project for the new event (§1). Never point a template at the past project.
2. Print the inventory from the past project. This writes nothing:

   ```sh
   export EVENT_FIREBASE_PROJECT_ID=<the past event's project id>
   node scripts/export-event-template.cjs --dry-run
   ```

   Read every row. "Review" rows name each block that mentions the past event's name or year, names
   an email address, or quotes a person, and each carried contact address. They name the block, not
   its text. "Feature switches carried" lists each switch and marks the ones that open public intake.
3. Write the template file, then review the JSON with the client:

   ```sh
   node scripts/export-event-template.cjs --out past-event-template.json
   ```

   Pass `--page <id>` (repeatable) to carry only some pages. The default pages fill the rest.
4. Write the new answers file (§2). It needs the new name, dates later than every date of the past
   event, the sender address and a named owner. The owner must also be an operator:

   ```json
   {
     "event": { "name": "...", "shortName": "...", "timezone": "...", "days": [...], "sender": { "email": "..." } },
     "owner": { "name": "...", "email": "owner@client-domain" }
   }
   ```

5. Seed the new project from the template:

   ```sh
   export EVENT_FIREBASE_PROJECT_ID=<the new event's project id>
   node scripts/init-event.cjs --answers next-answers.json --admin owner@client-domain --template past-event-template.json
   ```

   Init refuses the template, and writes nothing, in each of these cases:

   - The project is the past project.
   - The project already holds any event record: configuration, pages, content, email templates,
     accounts, speakers, sessions, organizations, timeline entries, updates, tickets, orders,
     pitches, admin logs, email rows, or any other collection.
   - The project has Firebase Authentication accounts. Init checks this with real credentials. Under
     the Firestore emulator alone it cannot, so it prints a warning: confirm in the console that the
     project has no accounts.
   - `--force` is given.
   - The answers file has no dates, or a date that is not later than the past event.
   - The answers file has no named owner, or the owner is not an operator.

   `--dry-run` reports the writes first.

   **If the apply stops part way** (a network error, a closed laptop), run the same command again with
   the same template file. The first write of an apply is `config/template` with status `applying`.
   A rerun with the same template continues from there, as long as the project holds only what the
   apply writes. Init then sets the status to `applied`. A different template, or a project that has
   gained accounts or other records since, is refused. In that case delete the project and start
   again from a new one.
6. Work through §3 in full for the new project. The sender domain, ticketing provider, Auth steps and
   Cloud Billing start unmet, even when the past event passed them. Confirm that the billing account
   and the provider accounts are the ones for the new event.
7. Run `--check` (§4). A project made from a template has one more row, **Template reuse**. It passes
   when the apply finished, every event date is later than the past event, and the named owner is
   still an operator. Each reused block counts as seeded until an editor saves it, so review every page before
   launch.

### Accounts across separate events

Accounts belong to one project. An attendee of both events signs in to the new site and gets a new
account. Their profile, bookmarks, badges and tickets do not move. Grant operators and staff again
with `--admin`, `--staff` or admin Settings → Access. Invite speakers again. To show that someone came
before, an admin records it in **Past attendance** on that person's record in the new event
(`docs/ADMIN_GUIDE.md`).

### Export and archive of the past event

- The template file holds no accounts, but it holds the client's copy. Keep it with the client's
  records. Do not put it in a public repository or issue.
- Take the past event's own exports before you change it: the attendee export and the session
  materials archive (`docs/ADMIN_GUIDE.md`).
- Set the past event's archive date in admin Event settings. Its pages then show as back issues.
  With ticket sales, follow "Archiving an event with ticket sales" in `docs/DEPLOY_RUNBOOK.md` first.
- The past project keeps its records until the client asks for their removal. The new event does not
  read from the past project, so removing the past project later does not change the new event.

## Handoff to the client

Once the site is live, point the client at the two handbook pages instead of re-explaining their
content here:

- [`docs/handbook/for-clients.md`](handbook/for-clients.md) — what CCM handles, what their team
  handles, and how to reach support.
- [`docs/handbook/for-event-staff.md`](handbook/for-event-staff.md) — the narrative walkthrough of
  what staff can change without a developer: pages, schedule, speakers, attendees, live updates,
  theme, badges. Pair it with [`docs/ADMIN_GUIDE.md`](ADMIN_GUIDE.md) for the task-by-task reference
  to every admin surface.

### After the event: data export and archive

The public site stays online at no extra hosting cost, including after 30 days. The client keeps
its data. Hand over the event's records and agree how long personal data and backups are kept;
their retention period is separate from the public site's hosting. [Archive and hand off a past event](operator/archive-handoff.md) is the runbook:

1. An operator downloads the event data package from **Data export** (or runs `scripts/export-event-package.cjs` for a large event) and checks it with `--verify`.
2. The operator takes a Firebase managed export and copies the Storage bucket when the client wants a full backup.
3. Settle ticket orders and close the pitch call, then the operator sets the archive date and `config/event.historicalDemo` to keep the past site online and read-only. After `historicalDemo` is on, only Google sign-in opens the admin panel, so export first. Taking a site offline is a separate, explicitly authorized decommission; the event date is not that authorization.
4. The handoff record names the package date, the parts included, who received each file, and the retention period.

Explain the difference between access to the cloud project, the client's ownership of the data, and the portable export. The runbook's first table states it.

#### Agreement version and existing-site adoption

Joe approved the past-event hosting default on November 11, 2026 (#831). The agreement is operator
data in the Console, not a source file. The coordinator owns these live steps after this change is
deployed:

1. In **Review → Settings → Agreement for conferences**, read the current version and retain its version and
   checksum in the operator's private record. Replace the default hosting-period sentence with:
   “If the invoice states no hosting period, the public pages, schedule and archive stay online
   after the event at no extra cost.” Keep the other approved terms intact.
2. Select **Save agreement**. `saveAgreement` creates a new immutable version and an audit row.
   Read it back and record the new version and checksum. New clients accept that version through
   the existing setup agreement step; a stale version is refused by the existing acceptance API.
3. NC Local has one existing site. Record its application and existing accepted-version/checksum
   in the private handoff record, alongside the approved no-cost hosting extension and the new
   current agreement version. Keep its original acceptance, signer, date and text intact. This
   does not create another application, site or acceptance on the client's behalf.
4. Read NC Local's accepted-agreement page: the current hosting policy appears separately, and the
   signed version still matches its original record. Confirm its public site and published
   schedule remain reachable. Record these readbacks before the coordinator marks adoption done.

The Console retention job keeps built applications and their project/name references. It deletes
eligible withdrawn or declined requests, not a ready or launched site because its event is over.

Do not send the client screenshots of another client's event data, and do not put their attendee
list, admin emails, or any other client-specific detail in a public GitHub issue or discussion —
see `docs/handbook/for-clients.md`'s "How to start" note.
