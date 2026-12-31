# Review guide

This page is for the reviewer of each pull request in this repository. Read
it from the base commit of the pull request. It tells the reviewer where a
finding matters here and where it does not. Contributor rules are in [AGENTS.md](../AGENTS.md). This page does
not repeat them, and it does not override them.

## The project

Event Runner builds and runs event websites for client organizations. Each
client site has a public site for attendees and an admin, the event CMS at
`/admin`, that organizers use to edit their event. Operators use the Console to
provision, deploy and retire client sites. Agents write all of the code under a
coordinator. When a finding says that "someone" could change a setting or skip
a step, that someone is one of our own agents. Treat it as a process question
for the coordinator, not a code finding.

## Where a finding matters

- Client data: attendee records, registration answers and contact details.
  Watch for data that can reach another client, a public page, a log or a
  build artifact.
- Payments. Client money goes to the client's own payment account, and we hold
  none. Watch for a change that routes money elsewhere or exposes payment
  details.
- Email sending. Every email path needs a failure that someone can see. A step
  that reports success when the email did not send is a finding (owner rule,
  Dec. 1, 2026).
- Client public sites. A client's public words, photos, colors and layout
  change only when the client changes them. A change that alters a live public
  site without the client's own edit is a finding (owner rule, Dec. 2, 2026).
  The admin can change freely.
- Credentials, deploy and decommission workflows, and the identity each
  workflow uses.
- Public input: registration forms, report forms and public endpoints.
- Deletion of client data or saved organizer work.
- A deleted or weakened test with no other coverage.
- A step that waits for a guessed amount of time, or trusts a provider's
  "ready", when a signal it could monitor exists. It is a finding unless the
  pull request names the signals it looked for and why time is the fallback
  (owner rule, Dec. 31, 2026).
- Work without an event. A new timer, polling loop or always-on instance, or a
  full read of a collection for one changed item, is a finding unless the pull
  request names the real event or person that needs it.

## What is not a finding here

- Admin interface polish that a visual test already covers.
- End-to-end specs that already fail on `main`.
- A request to restore or keep removed code. Raise it only when you can name a
  live caller or reader at the base commit, or a stored record that the new code
  cannot read.
- A problem that the base commit already has. Show that the base commit behaves
  differently, or write one line for a follow-up issue instead of a finding.
- Requests for CI logs, production readbacks or other proof outside the diff.
  CI and the merge gate own that proof.
- A new check, limit or stop that does not guard one of the boundaries above.

## Decisions that reviewers keep raising

- No automatic Airtable sync. Organizers export a CSV and upload it in the
  admin (owner decision, Nov. 20, 2026). Removal of sync code is not a finding.
- Operators keep permanent access to each client site's data and admin, so
  that they can repair client data (owner decision, Nov. 11, 2026). Do not
  flag this access as excess.
- ADRs hold only the reason for a decision, with no status field. A changed
  decision replaces its ADR. See [AGENTS.md](../AGENTS.md#decision-records).

The coordinator adds a line here when a ruling sets a pattern.

## How to raise a P1

A P1 states four things: the input or state that causes the failure, the code
path from that input to the harm, why the base commit does not already do the
same, and what is harmed (client data, keys, a live client site, client
money). A P1 without all four is a P2 for the coordinator's list.

## Pull request body sections

The reviewer reads these sections when the body has them:

- **Scope**: what the change includes and leaves out.
- **Stack**: the previous and next pull requests. A gap that the next pull
  request names is covered.
- **Follow-ups**: issue numbers for P3 items and for problems that the base
  commit already has and the diff leaves unchanged. A listed item of that kind
  is covered. A P0, P1 or P2 problem that the diff introduces is never a
  follow-up.
- **Rulings**: links to coordinator rulings on this pull request. A ruled
  finding at the same place, or a reworded copy, is not raised again.
- **Removal**: code or behavior that the change deletes on purpose, and why
  nothing at the base commit still calls or reads it.

Review credits name no model or tool. Use the form "Independent full-diff
review passed at high effort."
