# Problem reports

The console and each client site's admin panel have a **Report a problem**
button. Signed-in people use it to describe a problem; the report also carries
the page address (without its query), the build id when one is set, and the
browser's last 50 warnings and errors, with credentials and email addresses
removed.

## Path

1. The browser posts to the console function `reportProblem`
   (`/api/reportProblem` on the console host). A client admin panel calls it
   cross-origin. Any https origin on the default port may call it, so a client
   site on its own domain works; the ID token, not the origin, decides who may
   send a report.
2. The function checks the Firebase ID token. A console token is checked with
   revocation. A client token is accepted only for a project this console
   built (a request that is building, ready or launched) or one listed in
   `CONSOLE_REPORT_PROJECTS`. The email must be verified. Each person gets ten
   reports an hour.
3. The function saves a private receipt in Console and emails the current
   Console operators. The alert carries the project, report ID, screenshot
   count, and a link to the signed-in Console receipt. The receipt includes
   contact information and expires after 30 days.
4. The function forwards the report to the operator's triage service at
   `CONSOLE_REPORT_INTAKE_URL`. Screenshots stay in Console. Operators can
   read the receipt in Console → Review → Problem reports during a relay outage.
5. The triage service sends the operator a Telegram card with **File**,
   **File + fix** and **Ignore**. File opens a GitHub issue in this repository
   without the reporter's email or browser messages. File + fix also starts a
   fix session that opens a pull request for review. Nothing merges or deploys
   on its own.

## Telling the reporter

When the receipt is saved, the reporter gets one "We received your report"
email from the Console sender. The `onProblemReportOperatorAlert` trigger
sends it with the operator alert, so `reportProblem` never holds the mail
secret. It repeats the report type, page, report reference (`er_<id>`) and
the text the reporter wrote. Browser messages and screenshots stay out of
it. The report still goes through when a send fails. The failure is
recorded on the receipt and fails the trigger run, as does an operator
alert that did not go out (its result is `operatorAlert.state` on the
receipt; an empty operator list counts as not sent), so it shows as a
function error. Every sent
email stores Postmark's MessageID on the receipt; a send without one counts
as failed.

When a filed issue closes, the reporter gets one more email from the Console
sender. The issue's first line, `<!-- eventrunner-report:er_<id> -->`, names
the Console receipt; the issue itself never holds the address.

1. `.github/workflows/report-outcome.yml` runs on `issues: closed` for an
   issue that starts with that marker. It posts the issue number, close
   reason, the issue author's repository permission and marker to
   `/api/reportOutcome` with the
   job's GitHub OIDC token (audience `eventrunner-report-outcome`). It reads
   `CONSOLE_PUBLIC_URL` from the `console` environment.
2. The function `reportOutcome` accepts only a token from that workflow on
   `main` in `CONSOLE_GITHUB_REPOSITORY`, for an `issues` event. It ignores an
   issue opened by anyone without write or admin permission on the
   repository, because anyone can copy a marker into a new issue. The
   permission comes from the repository, not the event's author
   association, which calls a member with private org membership an
   outsider.
3. Closed as completed: "We made a change for your report", with a link to
   the page. Closed as not planned or duplicate: "An update on your report",
   saying we looked at it and are not changing anything for it right now.
   Both name the report (type, page and the first line of the text).
4. To add a reason, post a comment with a line that starts
   `Note for the reporter:` before you close. The newest such line from a
   maintainer since the issue was last reopened is used, so a note from an
   earlier close is not repeated. A maintainer here means write or admin
   permission. Only the rest of that line reaches the email. Nothing else from the issue or its comments does.
5. Each receipt sends at most one "received", one "change made" and one
   "not changing now" email. Console → Review → Problem reports shows each
   email's state (sending, sent or not sent) and, for the close emails, the
   issue. A failed send turns the workflow run
   red and is not retried, because a lost provider answer could mean the
   email went out; the close stands.

An expired receipt (after 30 days) or a report that was never filed sends
nothing. `reportOutcome` answers HTTP 200 only for `sent` or `already`, and
`already` only when the earlier attempt was accepted. An earlier attempt
that failed or never finished answers 502 again, `ignored` answers 422 and
a missing receipt 404. The workflow run passes only on `sent` or
`already`; any other answer turns it red with the console's status and
reason, so a close that emails nobody is visible in Actions.

A fix PR that says `Fixes #<issue>` closes the issue at merge, before a
deploy, so the "change made" email says the change can take a day or two to
reach the page.

## Checking that every email went out

`.github/workflows/email-reconcile.yml` runs every 10 minutes: the
Console's `runEmailReconcileDispatch` Cloud Scheduler job dispatches it.
The workflow has no schedule of its own, because GitHub drops many
scheduled runs. It sends the report issues closed by someone with write or
admin permission since the last run that left no alert owed (`closes_since`)
to the Console function `emailReconcile`. Once a day, and in a manual run
without `closes_since`, it sends those of the last 30 days. It calls the
function with the job's GitHub OIDC token (audience
`eventrunner-email-reconcile`). The function looks at receipts and closes
older than 10 minutes, back to the earlier of two days ago and the end of
the last run that left no alert owed (`email_reconcile_state/cursor`).
Runs that never started are covered by the next one. Until the cursor
exists every run is a dry run over every receipt still kept (30 days): it
alerts nobody, writes a job summary ("dry run, no cursor, N entries would
alert") and fails when N is above zero. A manual run with `start_from` (an
ISO time) creates the cursor at that time and runs live from it; no run
then looks at receipts, closes or outcome attempts from before that time.
Once a cursor exists `start_from` is ignored. A miss already recorded as
sent to every recipient is not sent again (see the digest notes below for
the one exception):

- every receipt needs a sent "received" email;
- every closed report issue needs a sent outcome email for its close
  reason, unless its receipt expired or never existed (listed as skipped).

An outcome email that was attempted and not sent is a miss 10 minutes
after the attempt even when its issue has since been reopened.

Each live run sends one digest email to each address in the `agentEmails`
list of the Firestore document `console_config/alerts`, or to every Console
operator when that list is unset or empty. The digest covers all the misses
still owed to that recipient: a count per email type and each errorId with its
state (at most 50 rows, then how many more). It holds no reporter contact
details. One digest covers at most 400 misses; the summary says how many
more go in the next run's digest, and none are dropped. Delivery is at
least once: when the record write after an accepted digest fails, the run
fails and the next run sends the same digest again.

A manual run with the `dry_run` input lists the misses that would alert
(`wouldAlert`), with misses on client sites as one entry per kind, and sends no alert, writes no alert record
and leaves the cursor. Client sites still run their own order check, whose
cursor moves only past confirmed orders.

The workflow also sends a second token, which the Console passes to
`orderEmailCheck` on every client project it knows: the projects whose
first build finished and those in `CONSOLE_REPORT_PROJECTS` (see
[Stripe ticketing](stripe-ticketing.md)). Each paid order without a
confirmation is a miss, and so is a site that did not answer the check
(errorId `order-check:<project>`), for example one deployed before the
check existed. A project ID in the `skipOrderCheck` list of
`console_config/alerts` is not asked; use it only for a site that is never
deployed to again. A site that answers again clears that alert once every
recipient has it, so a later outage alerts again. Each site is called in the functions region its build
recorded; sites from before the console use `us-central1`.

Each miss has a stable errorId (`report-received:<receipt>`,
`report-outcome:<receipt>:<fixed|closed>:<issue>` or
`order-confirmation:<project>:<order>`). The first time a miss is seen, every
recipient gets it in a digest (that run's, or the next one when more
than 400 are owed), and the run fails. Later runs list the miss again
without another alert or failure. `email_reconcile_alerts/<errorId>` keeps
each recipient's digest MessageID. Every new miss is stored there before any
alert is sent. A recipient whose digest did not go out is tried again on
every run, even after the record leaves the two-day window, and each of
those runs fails until every recipient has it. A run stops 60 seconds after it starts,
discovery included; whatever is left counts as owed, so that run fails,
and the next run sends the remaining recipients their digest.

## Checking after each Console deploy

The `report-check` job in `deploy-console.yml` runs after every Console
deploy (`scripts/report-check.cjs`). It signs in as the synthetic reporter
named in `CONSOLE_REPORT_SYNTHETIC_UIDS` on the site at
`CONSOLE_REPORT_E2E_ORIGIN` (the rehearsal site) and sends a report through
the public `reportProblem` endpoint with that site's Origin, preflight
included, as the site's admin panel does. The Console keeps the receipt,
marks it `synthetic`, and does not send it to the triage service. Its
operator alert says it is the post-deploy check and goes to Postmark's
discard address instead of the operators, so a deploy mails no one. The job then reads the
"received" email's Postmark MessageID from the receipt through
`reportCheck` (with the job's GitHub OIDC token), closes the report through
the same send a closed issue uses, and requires the outcome email's
MessageID. The operator alert must also be sent. Last, `reportCheck`
counts the operator addresses and asks Postmark which operator and
`agentEmails` addresses are on the outbound stream's suppression list; the check fails when there is no operator
address or any address is suppressed, since a real alert to it would fail. Any
failure turns the deploy red. `reportCheck` answers only a receipt marked `synthetic`.

The check runs when the `console` environment sets
`CONSOLE_REPORT_E2E_ORIGIN` and `CONSOLE_REPORT_SYNTHETIC_UIDS`. With
neither set, the job notes that it did not run; with only one set, it
fails. To turn it on for an installation:

1. Pick a test client site the Console built. Step 4 needs its build
   record, so a site from before the Console cannot be used. Never use a
   client's live site.
2. In that site's Firebase Auth, create a user with Postmark's discard
   address `test@blackhole.postmarkapp.com` as its email, marked verified,
   with no password. Postmark accepts mail to that address and never
   delivers or bounces it, so later sends are not refused.
3. On the `console` environment, set `CONSOLE_REPORT_SYNTHETIC_UIDS` to
   `<project>:<uid>` for that user and `CONSOLE_REPORT_E2E_ORIGIN` to an
   https origin the site's own Hosting site serves: its `web.app` domain or
   a custom domain connected to it. The check reads the site's Firebase
   config from `/__/firebase/init.json` there, which a site published under
   a shared host mount does not serve. Deploy the Console so it reads the
   first setting.
4. On the `provisioning` environment, set `EVENT_SUPPORT_SIGNERS` to
   `<project>=serviceAccount:<Console deploy account>` and run **Provision
   client** with **Sync access** for that site. The deploy account can then
   sign the synthetic user's sign-in token. That binding also lets it act
   as the site's runtime account, which is why it is for a test site only
   (see the deploy runbook).

## Settings

Console project only:

- `CONSOLE_REPORT_INTAKE_URL`: the triage service's intake address.
- `CONSOLE_REPORT_PROJECTS`: optional, comma-separated client project ids for
  sites from before the console.
- Secrets `CONSOLE_REPORT_INTAKE_SECRET`, `CONSOLE_REPORT_ACCESS_ID` and
  `CONSOLE_REPORT_ACCESS_SECRET`: the intake key and the access-gate service
  token. The function deploy needs all three to exist.

Until they are set, the form answers "Reports are not switched on yet."
A client site can point at another console with `VITE_CONSOLE_ORIGIN`.

## Errors on client sites

Console → Review → Site errors shows, for every client site, how many errors
are open, how many are new in 24 hours, and the kinds of error with the page
they came from. It holds counts only: no message, name, email address or
error ID. Client sites have no page for their errors (#1657). The operator
alert for a new error has its details, and an operator sign-in reads the rows
through `listSystemErrors`.

The second step of `email-reconcile.yml` calls the Console function
`siteErrors` with the job's GitHub OIDC token (audience
`eventrunner-site-errors-read`) and a second token for the client sites
(audience `eventrunner-site-errors`). The Console asks `siteErrorCheck` on the
same sites as the order check, about every 30 minutes, and keeps each answer in
`site_error_checks/<project>`. **Check now** starts a run at once.

- **Not available: this site needs a newer version** means the site was
  deployed before the check existed. Deploy the site.
- **Could not check this site** means it did not answer. The last good numbers
  stay, with the time they were read.
- **The check has not run since** means no run has read the site for more than
  an hour. Look at the last `email-reconcile.yml` runs.

**Resolve** closes every open page error (`client-error`) of one page pattern
that the page showed; one that came later stays open, and the page says that it
is new. The Console keeps the request in `site_error_resolves` and who asked in
`console_audit`, starts a run, and sends the request with the next call to that
site. The site closes the errors in the name of "Event Runner team" and writes
one row to its admin log. When the site does not answer, the next run asks
again. Any other kind is about one thing on the site, such as a payment or a
deletion that waits, so it has no button: read its alert, act on it, then close
it with `resolveSystemErrors` and an operator sign-in.

The repository's run logs are public. The step logs one line,
`site-errors attention=yes checked=<time>`, and never a site or a count. It is
`yes` when any site has a new error in 24 hours or does not answer. A site
deployed before the check existed counts only if it answered before. For the
same reason a missed order email, or a site that did not answer the order check,
is logged only as `order-confirmation` or `order-check: missed, see the Console`.
The alert email names each site and order.
