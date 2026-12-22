# ADR 0003: Saved sessions in an attendee's own calendar

## Decision

There are two ways: a private address for any calendar app, and an optional Google Calendar sync.

An attendee may ask for a private calendar address of their saved sessions, `/calendar/<code>.ics` on the event's own site. The `icsExport` flag controls it, with the public schedule and session bookmarks. The code is 256 random bits and the only credential. The server stores it as it is, in a record that no client can read.

Attendees may sync their bookmarked sessions to Google Calendar when a deployment turns on the `calendarSync` feature flag. The flag is off by default and requires the public schedule, session bookmarks and the `.ics` export, which stays the fallback in every state.

- The app asks only for the `calendar.app.created` scope. It writes to one secondary calendar it creates per attendee and touches only events it marked as its own.
- The sync runs in the browser. The access token lives in page memory only. There is no refresh token, no server-side writer and no sync while the browser is closed.
- Each client's own Google Cloud project owns the OAuth client and the consent screen, and the client carries any Google verification. No operator-owned OAuth client or shared credential exists.
- A sync pass reconciles Google's state with the bookmark set. A failed write is retried by the next pass. Nothing is stored for later work, so the sync adds no queue.

This replaces the earlier choice in ADR 0001 to remove Google Calendar sync. Every other ADR 0001 decision stands.

## Why

ADR 0001 removed the sync because the reference implementation used `calendar.events`, a sensitive scope that reads and writes every calendar the attendee can see. Under deploy-per-client, Google's sensitive-scope review would repeat for every client and brand.

`calendar.app.created` is narrower: it cannot reach the primary calendar or any calendar the app did not create, and Google listed it as non-sensitive when this decision was made. That removes most of the per-client review cost. Classification can change, so the operator confirms it in the client's console before enabling. If Google marks it sensitive, the client takes the review and the flag stays off until approval.

Keeping the token in the browser means no new secret, no collection of per-attendee Google credentials, and no new rules to guard them. Filtering on the app's own marker means an event the attendee adds to the calendar by hand is never read, changed or deleted.

Some clients want the feature and accept the setup work; others do not. An opt-in flag with the `.ics` export as a guaranteed fallback serves both.

The private address needs no Google account, no consent screen and no setup by the client, and it works while the browser is closed. Its limit is that the calendar app decides when it looks again, which can take a day. A quick update needs write access to an account, and the Google sync is for that.

The stored code lets the owner see the address again on a second device. A person who can read the database can already read the saved sessions that the code opens. The site's own logs and analytics never hold the code, but Google Cloud's request log records the path of each request, so people with access to the project's logs can read it there.

## Options considered

- Store only a hash of the calendar code and show the address once. Rejected: a second device would need a new address, which stops the first one.
- Count requests per address in the database. Rejected: it adds a write to every request. Each server copy counts in memory, and the number of copies is limited.
- Request `calendar.events` and write to the primary calendar. Rejected: sensitive scope, per-client review, and access far beyond what the feature needs.
- One operator-owned OAuth client for all deployments. Rejected: the operator's name would appear on every client's consent screen, its secret would sit in every client project or the token exchange would run in the operator's project, and one Google action against that app would stop every client's sync at once.
- A server-side writer with a stored refresh token. Rejected: it adds a secret, a server-only collection of Google credentials with rules and rules tests, and a trigger that fans out on every session edit. Refresh tokens expire after seven days while a client's app is in testing status, so a client that skips setup would see the feature work for a week and stop. Sync with the browser closed needs its own decision.
- Store the calendar id on the user document. Deferred: it is an identifier, not a credential, but it needs a server write and a rules line. Browser storage is enough unless duplicate calendars are reported.
- Show the control beside each session on the schedule page. Rejected: one place on My schedule to grant access and read the sync state is clearer.
