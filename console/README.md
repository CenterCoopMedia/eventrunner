# Client console

The client console is where a client opens a signup link, names its organization, invites its team and answers the guided setup for its event site. It runs at `console.eventrunner.org` in its own Firebase project, which CCM owns. It is not part of a client deployment, and no client project reads from it. [ADR 0007](../docs/adr/0007-client-console-self-serve-onboarding.md) is the decision record.

This folder holds sign-in, organizations and the team (P4), the guided setup with its status page (P5), account connections (P6), operator review (P7), signup links and the agreement (ADR 0007), and the start of the site builder (P8). The builder itself is `scripts/provision-client.cjs`, run by `.github/workflows/provision-client.yml`.

## Deployments

The hosting team's **Deployments** page, linked from the review queue, lists every
site whose build has started or failed to start. It shows the build step, elapsed
time, last error and run link. **Retry the build** lives here; the request's review
page links here. Owners retain their retry on the request status page.

The page refreshes once a minute while visible and stops when closed. Recent
deploy runs include manual dispatches and automatic main deployments, matched
to the clients in their jobs. **Check earlier runs** pages through earlier GitHub
runs; an empty page for a site does not mean the site has never deployed.

**Stop the build** requires confirmation, waits for the parent provision run to
stop, then cancels its tagged deploy runs. If cancellation is still in progress,
the page reports that and the operator can retry. Created resources stay in
place. **Redeploy site** requires confirmation and dispatches the recorded
environment from main for a ready or launched site.

Every 15 minutes, `runSiteHealth` reads each ready or launched site's recorded
Event Runner address and its admin page. It stores HTTP status and check time,
and emails the existing console operator list once per outage. Successful
recipients are recorded; failed recipients are tried again after ten minutes.
A successful check rearms the next outage notice. The health job has a nine-minute
execution limit so a slow address does not consume the default one-minute limit.
It follows no redirects and stores no response text. A redirect counts as an
answer. These checks do not prove page rendering, sign-in or ticket processing.

## What is here

| Path | What it is |
|---|---|
| `firebase.json` | The console project's own Firebase configuration: functions, rules, indexes and hosting. |
| `firestore.rules` | Read rules for the browser. The browser writes nothing. |
| `firestore.indexes.json` | The collection-group index for "my organizations", the review queue index (`status`, `updatedAt` descending), and the retention index (`status`, `updatedAt` ascending). |
| `functions/` | The server functions. They own every write. `functions/vendor/shared.tgz` is the shared package, packed by `npm run prepare:functions`. |
| `web/` | The web app (Vite and React). It builds to `web/dist`. |
| `tests/` | The rules suite. It runs on the Firestore emulator. |

The client deploy (`.github/workflows/deploy-client.yml` with the root `firebase.json`) never reads this folder. `scripts/console-isolation.test.cjs` checks that.

## Sign-in

A person signs in with Google, with Microsoft, or with a link sent by email. Every write needs a verified email address. When a provider does not confirm the address, the console asks the person to get a sign-in link by email, which confirms it.

The console uses plain words. It never says Firebase, project, tenant, environment, webhook or secret. The hosting team's review pages are the one exception: they name the build settings (project id, environment name) as the provisioner uses them, and only operators and view-only people see them.

## Data model

| Document | Fields | Written by |
|---|---|---|
| `organizations/{orgId}` | `name`, `createdAt`, `createdBy` (uid) | `redeemSignupLink`; deleted with its members and unused requests by `deleteOrganization` |
| `organizations/{orgId}/members/{uid}` | `uid`, `email` (lowercase), `role` (`owner` or `editor`), `joinedAt` | `redeemSignupLink`, `acceptInvite`, `changeMemberRole`, `removeMember` |
| `invites/{inviteId}` | `orgId`, `email` (lowercase), `role`, `tokenHash` (SHA-256 of the token), `status` (`pending`, `accepted`, `replaced` or `withdrawn`), `invitedBy`, `invitedByEmail`, `createdAt`, `expiresAt`, after use `acceptedBy` and `acceptedAt`, and after a withdrawal `withdrawnBy` and `withdrawnAt` | `inviteMember`, `getInvite`, `acceptInvite`, `withdrawInvite` |
| `signup_links/{linkId}` | `organizationName`, `tokenHash` (SHA-256 of the token), `status` (`open`, `used` or `revoked`), `createdBy`, `createdAt`, `expiresAt`, optional Postmark `emailReceipt` (`messageId`, `at`), and after use `usedBy`, `usedEmail`, `usedAt`, `orgId` and `appId`. No browser can read it. | `createSignupLink`, `revokeSignupLink`, `redeemSignupLink` |
| `applications/{appId}` | `orgId`, `status`, `answers`, `frozen` (a copy of `answers` at acceptance, else null), `createdBy`, `createdAt`, `updatedAt`, `updatedBy`, `submittedAt`, `submittedBy`, `history` (a list of `{ status, at, by, note }`, oldest first), `review` (null, or `{ note, by, at, settings: null }` on a decline, a close or a launch), `agreementAcceptance` (null, or `{ id, kind, version, sha256, name, legalName, title, email, at }`, the pointer to the current record), `buildStart` (`{ state, at }`, with `state` `pending`, `started` or `failed`), `connections` (see "Account connections"), `stripeStart` (`{ state, at }`, where a first Stripe connection from the site is: `moving`, `changing`, `saved`, `failed` or `done`) | `redeemSignupLink`, `saveApplicationStep`, `acceptAgreement`, `withdrawApplication`, `retryBuild`; `declineApplication`, `closeApplication`, `launchApplication`, `deleteSpamApplication`, the retention job. Only `declineApplication`, `closeApplication` and `launchApplication` write `review`. Only `completeConnection`, `finishSiteStripe`, `disconnectAccount`, `chooseEventbriteEvent` and `closeApplication` write `connections`. `finishSiteStripe`, `siteStripeStarted` and `provision-client.cjs` write `stripeStart`. |
| `console_connections/{appId}` | `stripe` (`accountId`, `connectedBy`, `livemode`), `eventbrite` (`accountId`, `connectedBy`, `eventOrganizationId`). No browser can read it, operators included. | `completeConnection`, `finishSiteStripe`, `disconnectAccount`, `chooseEventbriteEvent`; deleted with the application by spam delete and the retention job |
| `console_connection_states/{hash}` | `uid`, `orgId`, `appId`, `provider`, `createdAt`, `expiresAt` for a connection in progress. One from a client site has `siteUid`, `verifierHash`, `first`, `accountId` (null for a first connection), `livemode` and `returnUrl` in place of `uid`. The id is the SHA-256 of the `state` value. No browser can read it. | `startConnection`, `completeConnection`, `startSiteStripe`, `finishSiteStripe`; the retention job sweeps expired ones |
| `console_token_deletions/{appId}` | `connected` (the accounts) and `at`, for a closed or deleted request whose token or route cleanup is unfinished; `routesOnly: true` when only a connection change's route release failed. No browser can read it. | Close or delete of a request, or a failed route release; removed after cleanup, with retention retrying unfinished work. A routes-only retry does not touch tokens. |
| `site_names/{name}` | `appId`, `orgId`, `reservedAt` | `saveApplicationStep` (web-address step), `withdrawApplication`; review frees a name on decline, spam delete and retention. |
| `console_config/operators` | `emails` (lowercase) of the operators, and optional `viewers` (lowercase) of the view-only people | A CCM operator, by hand in the Firebase console |
| `console_config/alerts` | `agentEmails` (the mailboxes that get the email-miss digests and the build and site fault notices; unset, every operator gets them) and `skipOrderCheck` (project IDs the order email check does not ask). It gives no Console access. | `scripts/set-console-alerts.cjs` on each console deploy, or a CCM operator by hand in the Firebase console |
| `console_config/settings` | `gcpFolder`, `billingAccount`, `region`, optional `billingProjectLimit` | `saveConsoleSettings`. The site builder reads them for every build. |
| `console_config/agreement` | `version`, `title`, `body`, `sha256`, `savedAt`, `savedBy`: the current agreement for a conference site | `saveAgreement` |
| `console_config/agreement/versions/{version}` | The same fields. Each version is created once and never changes. | `saveAgreement` |
| `console_config/agreementSmallEvents`, and its `versions/{version}` | The same fields, for a small events site. It counts its own versions. | `saveAgreement` with `kind: 'smallEvents'` |
| `agreement_acceptances/{id}` | `kind` (`conference` or `smallEvents`, the text that was accepted; a record without it is a conference one), `version`, `sha256`, `typedName`, `legalName`, `title`, `email` (verified), `uid`, `orgId`, `appId`, `at`. Created once, never changed, and kept when the request is deleted. | `acceptAgreement` |
| `console_rate_limits/{key}` | `count`, `windowStart` | The functions |
| `console_builds/{appId}` | The build record: `state` (`queued`, `running`, `failed` or `done`), `runUrl`, `testMode`, `startedAt`, `updatedAt`, `finishedAt`, `failedStep`, `error`, `ownersEmailedAt`, `steps` (a list of `{ id, label, state, at, detail }`). No browser can read it: an operator sees it through `getApplicationForReview`, and a client sees only the status. | `scripts/provision-client.cjs`, `retryBuild` |
| `console_audit/{id}` | `action`, `appId`, `linkId` or `orgId`, `by` (a uid, `retention`, `console`, `build` or `build-watch`), `at`, and `version` and `kind` on `save-agreement`. No client data. Organization deletion writes only `action: delete-organization`, `orgId`, `by` and `at`. | `deleteOrganization`, `saveConsoleSettings`, `saveAgreement`, `createSignupLink`, `revokeSignupLink`, `closeApplication`, `deleteSpamApplication`, `retryBuild`, the retention job, the build watch, and a build that does not start |

An application is one event and one site. The client sees it as "your request". Its statuses are `draft`, `approved`, `building`, `ready`, `launched`, `withdrawn`, `declined` and `archived` (ADR 0007). One module, `packages/shared/src/consoleRequest.cjs`, holds the list, the groups the code checks, the moves the code makes and both sets of labels. An application is open unless it is `withdrawn` or `declined`. The hosting team moves a `ready` site to `launched` with **Mark as launched** when the event site opens to the public. `archived` is written by `scripts/decommission-client.cjs`.

A request is `draft` from the moment a signup link is used. It becomes `approved` when an Owner accepts the agreement, which starts the build, and nothing holds it in between.

`answers` has one part for each step that takes answers:

```json
{
  "site": { "kind": "conference" },
  "organization": { "name": "", "website": "", "address": "" },
  "event": {
    "name": "", "shortName": "", "tagline": "", "timezone": "",
    "days": [{ "date": "2027-05-13", "startTime": "09:00", "endTime": "17:00", "label": "Workshops" }],
    "venue": { "name": "", "address": "" }
  },
  "organizer": { "summary": "", "description": "", "contactEmail": "", "timezone": "" },
  "webAddress": { "name": "nclocal" },
  "tickets": { "choice": "stripe" },
  "email": { "senderName": "", "replyTo": "" }
}
```

`tickets.choice` is `stripe`, `eventbrite`, `spreadsheet`, `none`, or null before the client chooses.

`site.kind` is `conference`, `smallEvents`, or null before the client chooses. A client must choose before the agreement opens. A `smallEvents` site ([ADR 0012](../docs/adr/0012-organization-sites.md)) answers `organizer` and never `event` or `tickets`. The draft keeps answers the client typed for the other kind, and the frozen answers leave them out.

The team step has no answers: it uses the members and invites.

A web-address name is 3 to 27 characters of lowercase letters, digits and hyphens. It does not start or end with a hyphen, and it is not on the reserved list in `functions/src/siteNames.cjs`. One `site_names` document per name means one holder per name.

A member record repeats its own uid. Firestore cannot query a collection group by document id, and "my organizations" is one collection-group query on that field.

## Roles

- **Owner**: runs the event site and manages the team. In the event admin, an Owner is an operator.
- **CCM support**: the builder merges `EVENT_SUPPORT_ADMIN_EMAILS` into the site's operator list. These accounts are labeled in Access, have full operator permissions, and use the same change/removal rules as other operators. A build retry adds the configured support accounts again and preserves client operators.

  The same setting gives those Google users permanent Editor access to the client Firebase/GCP project and Token Creator on its existing compute runtime account. Support can sign in as any site user and mint runtime access tokens. The provisioner preserves other bindings and restores missing support grants on retry. Removing site access removes neither IAM grant, and removing Editor alone leaves signing access. CCM reviews each grant separately during offboarding.
- **Editor**: edits the event content. In the event admin, an Editor is staff.
- **Operator**: a CCM person named in `console_config/operators`. An operator can read every organization and team, and reviews requests. An operator does not change a client's team.
- **View-only person**: an address in `viewers` of `console_config/operators`. This person reads every page that an operator reads, and the server refuses every operator action with `403 view-only`. An address in both lists is an operator. A view-only person who is also a member of an organization keeps that role there. View-only people get no operator email. No page or function changes either list: a CCM operator edits them by hand in the Firebase console, and keeps at least one address in `emails`.

An organization always keeps at least one Owner. The console recommends two Owners, so one lost inbox can't lock a team out. It is not a condition of finishing the setup, starting the build or launching.

## Functions

Each function is an HTTP POST with a JSON body and the person's ID token. The web app calls `/api/<name>`, and `firebase.json` sends that path to the function of the same name.

A confirmed change also needs `expectedVersion`: the `confirmationVersion` of the record as its screen read it. These changes are role changes, member removal, withdraw, decline, launch, close, spam delete, signup link revoke, redeploy, organization delete, and event mount publish and remove. If the version is missing or the record changed since that read, the change is refused with 409 `stale-confirmation` and nothing is written.

| Function | Who | What it does |
|---|---|---|
| `listOrganizations` | Anyone signed in | Lists my organizations. An operator or a view-only person also gets every organization. |
| `deleteOrganization` | Operators only | Requires `orgId`, `confirm: true` and the `expectedVersion` of its `preview: true` read. One transaction checks that every request is draft, withdrawn or declined and was never approved, built or launched, with no build record, client project settings or retained agreement acceptance. Deletes the organization, members, invites, explicitly linked signup links, unused requests, reserved names, private connection rows and pending connection states. Writes a minimal audit entry. Stored account tokens use the existing durable cleanup and retention retry. |
| `getSignupLink` | Anyone signed in, with the token | Says whether a signup link can be used. See "Signup links". |
| `redeemSignupLink` | Anyone signed in, with the token | Uses the link: makes the organization, its Owner and a draft request in one transaction. See "Signup links". |
| `getTeam` | Members, operators and view-only people | Lists the members, the open invites, and how many Owners launch still needs. |
| `inviteMember` | Owners | Emails an invite with an Owner or Editor role. Twenty a day for one organization, thirty a day for one person. |
| `getInvite` | The invited address | Names the organization and role an open invite offers, or why it can no longer be used. |
| `acceptInvite` | The invited address | Joins the organization. The link works once and expires after seven days. |
| `withdrawInvite` | Owners | Withdraws an invite that nobody has accepted. Its link stops working. An invite that was accepted gets `410`, and one that was replaced or withdrawn gets `409`. |
| `changeMemberRole` | Owners | Changes a role. The last Owner cannot step down. |
| `removeMember` | Owners | Removes a member. The last Owner cannot be removed. |
| `listApplications` | Members, operators and view-only people | Lists the organization's requests, newest first. |
| `getApplication` | Members, operators and view-only people | Reads one request, with its errors by field, the progress of each step, the note from the hosting team, what the caller can do, `signups` (`{ open }`) and `build` (`{ failed, needsReconnect }`). The client never gets the error, the run link or the step detail. An operator or a view-only person also gets `frozen`, `review` and who made each change. |
| `saveApplicationStep` | Members | Saves one step's answers while the request is `draft`. Returns that step's errors by field. The `site` step returns the errors of every step, because the kind of site decides which answers count. It also returns `signups`, because each kind has its own agreement. The web-address step saves only a name the request can hold: it reserves the name and releases the old one in one transaction. |
| `checkWebAddress` | Anyone signed in | Says at once if a name has a bad format, is reserved, or is held by another request. |
| `getAgreement` | Members, operators and view-only people | Reads the current agreement for the request's kind of site, and answers that `kind`. Once a request is accepted, reads the accepted text and version and who accepted it. `agreement` is null when none is set. |
| `acceptAgreement` | Owners | Needs a draft, every step to pass, sign-ups open, a live connection (on a live console, not a test-mode one), the kind and version on the page, and a typed name, legal name and job title. Copies `answers` to `frozen`, creates the record in `agreement_acceptances`, sets `approved` and starts the build. See "Signup links and the agreement". Five a day for one account. An older version, or the text for the other kind of site, gets `409 agreement-changed`. |
| `withdrawApplication` | Owners | Sets `withdrawn` on a draft, releases the name, and emails the Owners. After acceptance it refuses, because the site is being built. |

A refusal for a form carries `error.fields`, a map of field path to message, for example `{ "event.days.0.date": "Enter a real date." }`.

The answers are checked with the same rules as `scripts/init-event.cjs` (ADR 0007). `functions/src/checks.cjs` turns them into the answers file `init-event.cjs` reads (`toInitAnswers`), builds `config/event` with the shared `buildEvent`, and checks it with the shared `validateEventConfig`. A small-events site also has an `organizer` profile, which the shared `validateOrganizer` checks. Each error goes back to its field in plain words. The sender address of a new site is `hello@<name>.eventrunner.org`.

The reply address and the public contact email must be on a host that receives mail. `addMailErrors` looks up the host's mail server (MX) records with `shared/mailHost` when a step is saved, when a draft is read and when an Owner accepts. An answer of "no mail server" is a field error. A DNS failure is not, so it never stops a save.

A status email that fails is logged and does not undo the change. The status page shows the true state.

| `listApplicationsForReview` | Operators and view-only people | Lists requests with one status, newest change first, with the organization name. |
| `getApplicationForReview` | Operators and view-only people | One request: its `revision`, the frozen answers, the history, the team and its open invites, the ticket choice, the connection state and the build record. |
| `declineApplication` | Operators | `draft` to `declined`. Needs a note of at most 2,000 characters. Frees the web-address name. Emails the Owners. |
| `closeApplication` | Operators | Closes an accepted request once no run is alive, with a note: it becomes `declined`, ends its connections in the console, and writes an audit record. An Eventbrite token a run moved stays in the client project until that project is deleted. It frees its name only if no run ever began, because a run may have made the name's project. It removes nothing a run made. |
| `launchApplication` | Operators | `ready` to `launched` (**Mark as launched**), when the event site opens to the public. Emails the Owners. |
| `deleteSpamApplication` | Operators | Deletes a request that is not approved, frees its name, and writes an audit record. Needs `confirm: true` and `expectedVersion`. |
| `retryBuild` | Owners and operators | Runs a failed build again. An Owner has a daily limit. A build that has not failed gets `409 not-retryable`, and a ticket account that is gone, in test mode or being changed gets `409 connection-needed`. |
| `createSignupLink` | Operators | Makes a signup link for an organization name, calls `sendSignupLink` with `recipientEmail`, and returns the URL and whether Postmark accepted the message. The form sends one `createId` until the server answers, so a second press after a lost answer gets `409 already-created` and sends no second email. See "Signup links". |
| `listSignupLinks` | Operators and view-only people | The newest 100 links, with an open link past its date shown as `expired`. Never the URL or the token hash. |
| `revokeSignupLink` | Operators | Revokes an open link. Any other link gets `409`. Writes an audit record. |
| `getConsoleSettings` | Operators and view-only people | Reads `console_config/settings` and the current agreement. |
| `saveConsoleSettings` | Operators | Checks and saves the build settings, and writes an audit record. |
| `saveAgreement` | Operators | Saves the title and text as a new version, and writes an audit record. The same text saves nothing. |
| `startConnection` | Owners | Returns the provider's page to send the browser to. Thirty a day for one account. |
| `completeConnection` | The person who started it | Takes `state` and `code` from the return page, and finishes the connection. |
| `startSiteStripe` | A built site's server | Returns Stripe's page for an Owner who connects Stripe from the site's admin: the same account again, or a first account on a site with imported tickets. Thirty a day for one site. |
| `siteStripeReturn` | Whoever has the `state` | Tells the return page which page of the site to go back to. |
| `finishSiteStripe` | A built site's server | Takes `state`, `verifier` and `code`, finishes the connection and starts the run that moves the key to the site. Another account or mode gets `409 different-account`; a first connection takes any account that no other live site has. |
| `siteStripeStarted` | A built site's server | The site sells with Stripe now: ends a first connection, sends payment notices to the site, and answers whether the account is still connected. While a run still has to write its settings it answers `done: false`, and the site asks again. |
| `siteStripeState` | A built site's server | Whether the Stripe account is still connected, for a site that has not changed over yet. |
| `disconnectAccount` | Owners | For an unbuilt request, deletes the stored token and keeps the provider connection when another request uses the account. Returns `revoked` and `shared`. For built-site Stripe, send `confirmation: "DISCONNECT"` to revoke access at Stripe. A missing or different phrase returns `400 confirmation-required`. An account another site uses returns `409 account-shared`. |
| `listEventbriteEvents` | Owners | The client's upcoming Eventbrite events, for the picker. |
| `chooseEventbriteEvent` | Owners | Saves one event from that list. It checks the id against the list, so nothing typed can get in. |

The review functions read the operator allowlist on each call. A caller who is not on it gets `403 not-operator`, and the web page says "This page is for the hosting team".

The invite email carries the token after `#` in the link, so the browser does not send it to a server. The database keeps only its SHA-256. A new invite to the same address replaces the open one. An Owner can withdraw an open invite on the Team page. After that its link is not valid, and the same address can be invited again with a new link.

Mail goes through an injected mailer (`mailer.cjs`). Its methods include `sendInvite`, `sendSignupLink` (to the signup recipient), `sendStatusChange` (to the Owners), `sendOperatorNotice` and `sendSubmissionAlert` (to each operator, or to `agentEmails` for faults and email misses), `sendAgreementCopy` (to the signer), and `sendReportReceived` and `sendReportOutcome` (to a problem reporter). In production it is Postmark, with the console project's own `CONSOLE_POSTMARK_TOKEN` secret. A successful send returns Postmark's MessageID. Callers that keep state for a message store the ID with it. The tests make no network call.

## Signup links and the agreement

ADR 0007 is the decision. The event fee is invoiced outside the console, and the console holds no fee, price or invoice data. A client finishes with no human after the first step: an operator creates a link once the invoice is paid, the client signs in, enters the details, and an Owner accepts the agreement. The build then starts. [The runbook](../docs/DEPLOY_RUNBOOK.md) section 11.3 has the operator's steps.

**A link.** `functions/src/signupLinks.cjs` holds the code, modelled on invites. The address is `<CONSOLE_PUBLIC_URL>/start/<linkId>#token=<token>`. The token is 32 random bytes after `#`, so the browser does not send it during navigation. The database keeps only its SHA-256, compared in constant time. A forwardable link works once and expires after 30 days. The Console emails the link to the recipient and gives the operator one chance to copy it. Postmark acceptance is recorded on the link with its message ID and timestamp. The link remains usable when the mail provider cannot confirm acceptance. `createLink(deps, { organizationName, by })` creates the link and can be called by automatic invoices later.

**Refusals.** Before anything else, `getSignupLink` and `redeemSignupLink` check the token. A wrong token and a missing link get the same `404 link-invalid`. A link used by someone else gets `410 link-used`, a revoked one `410 link-revoked` and an old one `410 link-expired`. Each message tells the client to ask for a new link.

**Using a link.** `redeemSignupLink` runs one transaction: it reads the link and the signup terms again, creates the organization, the Owner and the draft request, and marks the link used. Any refusal leaves nothing behind. The same person repeating it gets the same organization and request, so a double click or a reload never makes two.

**Closed by default.** `readSignupTerms` returns `{ open, agreement, missing }`. `open` needs a usable agreement and `gcpFolder`, `billingAccount` and `region`, so nothing starts that cannot build. An agreement whose text no longer matches its `sha256` counts as missing. A small events request needs the small events agreement and never falls back to the conference text. A signup link has no kind yet, so creating or using one checks the conference agreement. While closed, `createSignupLink`, `redeemSignupLink` and `acceptAgreement` refuse with `409 signups-closed`, and the message to the operator names what is missing. With `CONSOLE_PUBLIC_URL` unset, `createSignupLink` refuses with `not-configured`.

**Accepting.** One transaction sets `approved`, `frozen`, `submittedAt`, `submittedBy`, `agreementAcceptance`, `buildStart` (`pending`) and a history entry. A connection dropped since the first check refuses. After the commit it starts the build first, so a slow email can never lose it, then emails the Owners, sends the signer a copy and notifies operators. Each of those runs alone: a failure neither throws nor skips the next. The answer is `{ status, acceptanceId, copySent, emailed, buildStarted }`. A build that does not start is not an error to the client, and the status page shows it.

The signer's copy retries temporary network failures, HTTP 429 and server errors up to three attempts, with one- and two-second waits. It renders the message and dated PDF once, so every attempt uses the accepted version and date. Permanent provider refusals stop immediately. Exhausted retries still report `copySent: false`; the acceptance and build stay intact. This is a bounded delivery retry, with no queue or later resend. An ambiguous network failure can produce another copy of the same signed document. Stored agreement versions and acceptance records remain immutable.

The agreement text is plain text. The web page renders it as text in paragraphs, never as HTML. This repository holds no agreement text: operators enter it at `/review/settings`. ADR 0007 asks for legal review of the text before a real client signs.

## Operator review

No operator decision stands between a client and a build (ADR 0007). The queue at `/review` and the page at `/review/<appId>` show the frozen answers, the team, the history and the build record. An operator can:

- **Decline** a draft with a note. The web-address name becomes free, and each Owner gets an email. A failed email does not undo the decision, and when any Owner was not emailed, the page says so.
- **Close request** for an accepted request once no run is alive, with a note. See `closeApplication`.
- **Mark as launched** when a `ready` site opens to the public.
- **Retry the build** from Deployments at `/review/deployments` when a build has failed.
- **Delete as spam**. See below.

A decline sends `revision`, the length of `history` that `getApplicationForReview` gave the page. It runs in one transaction that reads the request first. When the status is not `draft`, or the history length is not the revision, the operator gets `409 status-changed` and reloads.

**Build settings.** The site builder takes its settings from `console_config/settings`, the web-address name and the application id. Operators edit `gcpFolder`, `billingAccount` and `region` at `/review/settings`. A new `projectId` is `er-<name prefix>-<suffix>`, with up to ten name characters and the first 16 hexadecimal characters of the application id's SHA-256 digest. The `environment` is `<name>`. Retries keep the saved project id, region, folder and environment. A new application for the same name gets a different suffix. Project ids have 6 to 30 characters: lowercase letters, digits and hyphens, a letter first and no hyphen last. The server checks every value and names the bad field.

**Starting and retrying a build.** `startBuild` dispatches `provision-client.yml` with a GitHub App token that holds `actions: write` on this repository. When a build fails to start or stops, the Console records the failure and alerts the hosting team. The client status page says setup is still in progress. Owners get a **Reconnect** email when setup needs them to restore a ticket account or select an Eventbrite event. The hosting team can retry from Deployments. One transaction claims a retry, so overlapping presses cannot start two builds. [The runbook](../docs/DEPLOY_RUNBOOK.md) section 12 has the setup and the error list.

**Spam.** **Delete as spam** deletes a request that is not yet approved and frees its name, unless a build began for it before it was closed. A request that is approved or later cannot be deleted this way, because a site can exist for it.

**Tracking setup.** The request status page shows the current build stage, what comes next, the elapsed time and any automatic retry in progress. It shows the time from the recorded start. The one-hour message changes only the display. The page directs setup questions to the Event Runner help inbox.

**Waiting for a web address.** If certificate preparation, validation or propagation outlasts the initial check, the run records `waiting` and ends successfully. The request stays `building`. The status page tells Owners the Event Runner team will check again. The hosting team receives a notice and can resume from Deployments. Completed setup stays recorded.

**Build watch.** The scheduled function `runBuildWatch` follows a saved run ID and reports a terminal result when the workflow could not report it. For an unanswered dispatch, it looks for the exact attempt. An empty lookup lets it resend the same request. The first run to claim that attempt owns the build. An unavailable run result leaves the claim open until GitHub or the workflow reports what happened.

**Retention.** The scheduled function `runApplicationRetention` runs each day at 04:17 Eastern time. It deletes `withdrawn` and `declined` requests 90 days after `updatedAt`, and frees their names unless a build began for them. A `draft` stays, because it belongs to a client whose invoice was paid. The records in `agreement_acceptances` are never deleted. It checks each request again inside its own transaction, so a request that changed after the query stays. A second run is safe. Each delete writes an audit record. A request with a connection change running stays. After the request is gone it deletes the stored account tokens and ends each connection at the provider, unless another request uses the account. A token that cannot be deleted keeps its `console_token_deletions` row, and the next run tries again. The same run sweeps expired `console_connection_states`.

## Shared client hosts

[ADR 0010](../docs/adr/0010-events-under-one-client-host.md) gives an event a public path on an approved client host. Its web-address reservation keeps identifying its own project, deployment environment and original address.

The Console exposes two authenticated POST actions. `consentEventMount` takes `appId`, `orgId`, `publicBase` and `confirm: true`. An Owner of that application’s organization confirms the exact HTTPS base. The application records the canonical base, the Owner’s UID and the time. Decline and withdrawal clear pending consent.

`manageEventMount` requires a Console operator. The `enroll` action takes the application ID and the same `publicBase` and checks the recorded consent against the current Owner membership. For the first event on a host, the operator supplies `confirmAuthority: true` and an `authorityReference` for evidence of verified host control. Use an internal reference ID. A managed host already assigned as an event web address requires that event to enroll first. Later events each require their own Owner’s consent. The `get` action returns the event’s private route record to the operator.

`console_client_hosts/{host}` stores the operator’s authority verification reference, UID and time. `console_event_mounts/{appId}` stores the host, complete mount, public base, application ID, Firebase project ID, fixed Firebase Hosting origin and lifecycle state, along with the recorded consent and operator enrollment. The Console service owns both private collections.

The host transaction rejects duplicate and ancestor/descendant paths. The root, Firebase infrastructure paths, host-level files, and the first path segments `admin`, `api`, `assets`, `auth` and `unsubscribe` are reserved. An enrolled address stays tied to its original event. Closing an enrolled failed build marks that enrollment removed alongside the request status. Purge keeps its path reservation and removes the consent and operator details.

During an approved cutover, the operator uses `publish` with the application ID, exact approved `publicBase`, the `publicTitle` the Owner wants visitors to see, `confirm: true`, and the `expectedVersion` from `get`. The event must be built, with its original project and Hosting site. Repeating `publish` can update the public title. `resolveEventPublicBase` selects the mounted address only for a published record. Until then, provisioning, ordinary deploy and CMS publication use the event’s standalone settings. An Owner can keep a past event publicly listed by leaving its route published.

The Console and decommission workflow use `CONSOLE_CLIENT_ROUTE_MAP_BUCKET` for the dedicated Cloud Storage bucket backed by their existing Google identities. A host has one JSON object named `<host>.json`. It contains the host revision, export time and the published events’ mounts, approved public titles and fixed Hosting origins. A configured first enrollment writes an empty map until the first event publishes. Route changes write the approved host projection with a generation precondition, then read it back at the same public URL the router reads. Responses include the export version and time. On a failed readback the action reports failure. Correct the reported cause and repeat the same action to confirm the pending change. The bucket setup and real cutover belong to the shared-host rehearsal.

Run **Provision client** with `sync_event_mount` to apply the published address. It checks the environment owner, project and Hosting site, and records the existing standalone URL, including any custom domain, before the first mounted write. It then runs the ordinary full **Deploy** from current `main` and waits for success. The site must already run that commit. If `main` has a newer one, the run stops before it changes anything: release `main` to the site, then run it again. The deploy and CMS publisher use the same `EVENT_PUBLIC_URL` and `VITE_EVENT_PUBLIC_URL` inputs, with the event’s own auth domain. The approved cutover makes the public route reachable for the normal deploy smoke test. After the deployment succeeds, the provisioner records the applied address and verifies the map with the listing title. Repeat the sync to retry a failed map write after a confirmed deployment. The Console links to the last successfully applied address.

For rollback, `remove` with `confirm: true` and the `expectedVersion` from `get` removes that route and retains its address reservation. Run `sync_event_mount` again to apply the standalone configuration and deploy. If the old standalone address became the shared host, the event rolls back to its fixed Hosting origin. Decommission archive retires a published route, restore reinstates the saved route, and purge removes it. These actions verify the exported map with the route change. The shared host retains its address and ACME records when a single event is purged. The routed browser and provider cutover proof belongs to the shared-host rehearsal.

## Account connections

ADR 0007 is the decision. In the tickets step, and on the status page while the request is a draft or its build has failed, an Owner connects the client's own Stripe or Eventbrite account with a button, and picks an Eventbrite event from a list. `functions/src/connections.cjs` holds the flow, `connectors.cjs` the provider calls, and `secretStore.cjs` the Secret Manager calls. All three are injected, and the tests use fakes.

1. `startConnection` stores the SHA-256 of a random `state`, tied to the person, the request and the provider, for 60 minutes. It returns the provider's page, and the browser goes there.
2. The provider sends the browser to `/connect/<provider>/return`. That page removes the code from the address and posts it to `completeConnection`.
3. `completeConnection` uses up the `state` in a transaction, so it works once and only for the person who started it. It trades the code for a token, records the connection, and writes the token to the console's Secret Manager as `connection-<provider>-<appId>`.

**From a client site.** An Owner of a built site can connect the same Stripe account again without a Console sign-in (`functions/src/siteStripe.cjs`). The site's server proves which site it is with a Google identity token of its runtime account, for the audience `eventrunner-console-site` (`siteIdentity.cjs`). The project number in that account must match the `webAppId` of exactly one finished build. The `state` is tied to the site, the Owner's account id there, the Stripe account and mode, and a secret that only that browser session has. The return page sends the browser back to the site, and the site's server finishes. `finishSiteStripe` then starts `provision-client.yml` with `connect_stripe` and the application id. That run checks the account and mode again, moves the token to the client project, registers the payment route and gives the site's running functions the new key, with no deploy ([runbook §12.5.1](../docs/DEPLOY_RUNBOOK.md#1251-stripe-disconnect-and-recovery)). If the run does not start, the answer is `502 not-started` and the Owner connects again. A first connection (`first: true`, for a site with imported tickets) has no account to match. Its run also writes the site's Stripe settings and deploys the site at its own version, or leaves that to the next release ([runbook §12.5.2](../docs/DEPLOY_RUNBOOK.md#1252-first-stripe-account-on-a-site-with-imported-tickets)). The site's side is `functions/src/ticketing/stripeReconnect.cjs`.

The redirect address comes from `CONSOLE_PUBLIC_URL`, never from the request. The web app goes only to the provider's own https page, and comes back only to a request page inside the console.

**Where each thing is kept.**

| Where | What | Who can read it |
|---|---|---|
| `applications/{appId}.connections` | `stripe`: `connected`, `displayName`, `livemode`, `connectedAt`. `eventbrite`: `connected`, `displayName`, `connectedAt`, `event` (`id`, `name`, `start`). | Every member of the organization and every operator, directly |
| `console_connections/{appId}` | The account id, who connected it, Stripe's `livemode`, and the event's Eventbrite organization | The functions |
| Secret Manager | The token | The functions |

**Sharing an account.** One account can serve several requests, in one organization or several. Ending a connection at the provider ends it for all of them, live sites included. The Console checks other private connections and Stripe routes before revoking an account, keeping authorization when another request or site uses it, or when it cannot tell. A request's own token is always deleted. A row stays when the site builder moves a token to a client project, so it speaks for that site even if the application is later removed. A connection finishing in the moment between that check and the revoke can still be ended.

**Live Stripe delivery.** Distinct live accounts can connect independently. Each live site's build records a private route in `console_stripe_routes` and copies its site signing secret to the Console's `stripe-webhook-` secret prefix. One platform Connect endpoint sends events to `stripeConnectWebhook`. It verifies the platform signature before reading the route, then forwards the original bytes only to that site's `ticketingWebhook`, signed with the site's secret. A route with `waiting: true` claims the account for a site that still imports its tickets; its events are acknowledged and not forwarded. A signed live account without a route is acknowledged without forwarding; a structured warning records only its account and event IDs. The `stripe_connect_unrouted` logs-based counter counts those warnings. This avoids retries for an unbuilt or retired site disabling the shared endpoint for every client. Bad or missing signatures return 400; missing HTTP paths return 404. A failed routed delivery remains retryable. Direct test accounts keep their own endpoints. The [migration runbook](../docs/runbooks/stripe-connect-receiver.md) records setup and verification.

[Live Connect endpoints also receive test events](https://support.stripe.com/questions/connect-account-webhook-configurations). After signature and account-ID validation, a boolean `livemode: false` receives `200 ignored` with one log line containing only validated account and event IDs. The receiver does not look up a route, read a site secret, forward the event or change state. Missing or invalid account IDs and non-boolean mode values return 400.

**When a connection can change.** While the request is `draft`, an Owner can connect, reconnect and disconnect. From `approved` on it cannot change, because the build uses it, with one exception: while the request is `approved` or `building` and its build has failed, an Owner can reconnect the chosen account, and only that one. The frozen answers stay frozen, and only the connection changes. A `withdrawn` or `declined` request can only disconnect. A `ready` or `launched` site's Owner can end its Stripe connection, through Stripe, unless another site uses the account. Its Eventbrite connection is an operator step ([runbook](../docs/DEPLOY_RUNBOOK.md) §12.5).

After a Stripe replacement, disconnect, operator close or request deletion, the Console releases only that application's routes whose accounts are no longer named by its private connection row. Recorded-token deletion retries use the same application identity and keep their existing work row until token and route cleanup finish. The transaction respects an active connection-change lease, so a replacement can still roll back to the previous route. Current and other applications' routes stay intact. The provider-revocation decision runs first; a failed route cleanup is logged and recorded as a routes-only retry for retention, while the completed connection keeps its normal reply.

**For the site builder (P8).** The builder reads the token with `connectionSecretId` and the details from `connections[provider]` and `console_connections`. `deleteStoredConnection(deps, appId, provider)` deletes the console's copy after the move, keeps the row in `console_connections`, and does not end the connection. Only the provider the client chose moves, so the builder also deletes any token left for the other one, and any test-mode token unless the run is in test mode.

The console does not hear about a client who removes the app from their provider account, so it shows that account as connected until the client reconnects. The builder tests each token before it moves it.

## Settings

| Name | Where | What it is |
|---|---|---|
| `CONSOLE_POSTMARK_TOKEN` | Secret Manager in the console project | The Postmark server token for invite and status email |
| The client folder, billing account and region | `/review/settings` | Where client sites are built. Signup links stay closed until all three are set. |
| The agreement | `/review/settings` | The title and text clients accept. Signup links stay closed until it is set. Each save with new text is a new version. |
| `CONSOLE_GITHUB_APP_ID`, `CONSOLE_GITHUB_INSTALLATION_ID` | `functions/.env` | The console's GitHub App, which holds `actions: write` only. Unset, a build does not start, and operators are told. |
| `CONSOLE_GITHUB_REPOSITORY` | `functions/.env` | The repository holding `provision-client.yml`, as `owner/name` |
| `CONSOLE_GITHUB_APP_PRIVATE_KEY` | Secret Manager in the console project | That App's private key. It must exist before a deploy, and a placeholder refuses to start a build. |
| `CONSOLE_TEST_MODE` | `functions/.env` | `true` on a rehearsal console only: a test-mode ticket account can accept, and every build runs in test mode. Only the ticket account is in test mode: a build still makes real, billed resources. Unset on a console that serves clients. |
| `CONSOLE_MAIL_FROM` | `functions/.env` | The sender, for example `Event Runner <hello@console.eventrunner.org>` |
| `CONSOLE_PUBLIC_URL` | `functions/.env` | `https://console.eventrunner.org`, for invite links, signup links, the links in status email and the addresses providers return to |
| `CONSOLE_STRIPE_SECRET_KEY` | Secret Manager in the console project | A live restricted platform key with Connect OAuth: Write for client connections, and Webhook Endpoints, Event Destinations: Write for operator endpoint maintenance (a test key on a rehearsal console). Live site builds register routes without reading this key. It must exist before a deploy, and a deploy picks up each new version. |
| `CONSOLE_STRIPE_WEBHOOK_SECRET` | Secret Manager in the console project | The shared platform endpoint's signing secret, bound only to `stripeConnectWebhook`. It must exist before a Console deployment. The receiver also needs read access to the `stripe-webhook-` prefix; the provisioner manages the per-site copies. |
| `CONSOLE_STRIPE_CLIENT_ID` | `functions/.env` | The platform's Connect client id. Unset, the choice says it is not available yet. |
| `CONSOLE_EVENTBRITE_CLIENT_SECRET` | Secret Manager in the console project | The Eventbrite app's client secret |
| `CONSOLE_EVENTBRITE_CLIENT_ID` | `functions/.env` | The Eventbrite app's API key. Unset, the choice says it is not available yet. |
| `CONSOLE_ALLOWED_ORIGINS` | `functions/.env` | Extra origins for a local dev server, comma-separated |
| `VITE_CONSOLE_FIREBASE_*` | Build environment | The console project's public web settings: `API_KEY`, `AUTH_DOMAIN`, `PROJECT_ID`, `APP_ID` |
| `VITE_CONSOLE_HELP_EMAIL` | Build environment | The address clients see for reaching the hosting team. Unset, no page shows one. |
| `CONSOLE_HELP_NAME` | Repo variable, passed to the web build and the functions | The person clients are told to ask, in the help line and in messages about signup links, withdrawn requests, failed builds and notes. Unset, they say the hosting team. |
| `VITE_CONSOLE_API_BASE` | Build environment | Only for local development against the functions emulator |
| `VITE_CONSOLE_SIGN_IN_PROVIDERS` | Repo variable, passed to the web build | The sign-in buttons, comma-separated. Unset: `google,microsoft` |
| `CONSOLE_REPORT_INTAKE_URL` | `functions/.env` | Where "Report a problem" sends reports (the operator's triage service) |
| `CONSOLE_REPORT_PROJECTS` | `functions/.env` | Extra client projects whose admins may report, for sites from before the console |
| `CONSOLE_REPORT_SYNTHETIC_UIDS` | `functions/.env` and the `report-check` deploy job | `<project>:<uid>` of the post-deploy check's synthetic reporter: its reports are kept and emailed but never sent to the triage service |
| `CONSOLE_REPORT_E2E_ORIGIN` | the `report-check` deploy job | The client site the post-deploy check reports from |
| `CONSOLE_REPORT_INTAKE_SECRET` | Secret Manager in the console project | The triage service's intake key |
| `CONSOLE_REPORT_ACCESS_ID`, `CONSOLE_REPORT_ACCESS_SECRET` | Secret Manager in the console project | The access-gate service token for that intake path: its id and its secret |

### Check the billing account’s project slots

Set **Projects per billing account** in Console settings to the confirmed account limit. The build preflight reports a blank limit to the hosting team. The Console Functions runtime and the provisioner service accounts need `billing.resourceAssociations.list` on that billing account for an exact count. **Billing Account Viewer** includes that permission. Enable the Cloud Billing API in the Console project.

When an owner submits an agreement with a confirmed billing limit, the Console reads the current project list. At one slot left, it emails the operators and starts the build. A full account leaves the request in draft and records one alert for that request and limit in the server-only rate-limit collection. The build preflight uses the same private notice record and emails the configured agent alert mailboxes once for each new or changed unknown Postmark server, Cloud Billing or DNS limit. It records Postmark sending-domain usage in the build record because the API has no plan limit for that count. The build can continue when a shared limit is unknown. The provisioner reports the linked count after a refused billing link. [View the linked projects and required permissions](https://docs.cloud.google.com/billing/docs/how-to/view-linked)

## The guided setup in the web app

| Address | Page |
|---|---|
| `/` | The reader's organizations. A reader with none is told that event sites start from a signup link, and that a teammate joins from an invite email. |
| `/start/:linkId` | A signup link. It reads the token from the address, then asks for the organization name. A link this person already used goes straight to the request. |
| `/organizations/:orgId` | The organization and its event site |
| `/organizations/:orgId/applications/:appId/<step>` | One step of the setup. A conference has the steps `site`, `organization`, `event`, `web-address`, `team`, `tickets`, `email`, `review` and `agreement`. A site for small events has `organizer` in place of `event`, and no `tickets`. |
| `/organizations/:orgId/applications/:appId` | The status page: the plain stages, the note from the hosting team, the connected account, **Withdraw the request** on a draft, and the failed-build steps. |
| `/connect/:provider/return` | Where a provider sends the browser back. It finishes the connection and returns to the page the client left. |
| `/review/links` | Operators only: create a signup link, copy it once, and see and revoke links. |

Each step saves as the client types, after a short pause. Next, Back and the step list send a waiting save first. When a save fails, the step stays open and says the answers are not saved; the next try sends them again, and Next waits until they are saved. When the server refuses a web-address name, it keeps the old name, so the review holds the request and links to the step until a new name saves. Errors show by field once the client touches the field. Add `?check=1` to a step address to show all of its errors and put the focus on the first one; the review links use it. The tickets step saves the choice, then for Stripe and Eventbrite shows **Connect with Stripe** or **Connect with Eventbrite**. It saves waiting answers before the browser leaves for the provider. The answers check needs a live connection, and for Eventbrite a chosen event, before the request can move on.

The agreement step is last, and opens when every answer passes and sign-ups are open. After acceptance the client goes to the status page, which says the site is being built. An address for a step that is not open goes to the last open one, and an address for a step of the other kind of site goes to the first step. Before the client answers the first step, only that step is open. The step list shows those steps without a link.

## Tests

Run these from the repository root. None of them needs credentials.

```sh
npm run prepare:functions   # once, so console/functions can load the shared package
npm test               # includes console/functions/src/*.test.cjs (fake database, fake auth, fake mailer, a fixed clock)
npm run test:console   # the web pages (vitest); npm run test:web runs it too
npm run test:rules     # includes console/tests/console.rules.test.js on the emulator
npm run lint           # covers console/
```

## Deploy

The one-time setup and the deploy steps are in [docs/DEPLOY_RUNBOOK.md](../docs/DEPLOY_RUNBOOK.md), section "Client console".

## Brand files

Page titles use `web/src/PageHeading.jsx`, which keeps the semantic heading
and its route focus target while placing a still, decorative Badger beside
wrapping text. The drawing stays in the page flow at 48px, or 36px on phones.
Refresh and close actions remain beside their existing heading groups.
Loading and build feedback keep their separate waiting animation.

The masthead uses the running Badger mark. `web/public/favicon.svg` uses the
face on an accent tile, with a dark-mode variant. `web/public/og-console.png`
is the dark-panel sharing image. The PNG favicon, Apple touch icon, and app
icons use the same face. `web/public/manifest.webmanifest` lists the app icons
and uses the dark console theme and background colors.

Sources and the selected concepts are in [design/brand](../design/brand/README.md).
Run `node scripts/dev/build-social-cards.mjs` from the repository root to
rebuild the SVG cards, favicons, and all PNGs with system Chrome headless.
Run the render command in a local terminal outside the agent sandbox.
Use `--check` to compare without writing repository files. Set `CHROME` if
Chrome is not at the standard macOS path or on `PATH`.
