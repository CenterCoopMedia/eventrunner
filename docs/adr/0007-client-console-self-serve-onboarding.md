# ADR 0007: Client console for self-serve onboarding and provisioning

## Decision

A client gets an event site through a client console, with no manual step by the client or the
hosting team. One signup link builds one site in its own Firebase project: a conference site or
an organization site. Each further conference needs its own link
([ADR 0012](0012-organization-sites.md)).

- **A separate console project.** The console is its own Firebase project with its own config,
  rules, web app and functions. It is never deployed to a client project, and no client project
  reads its data. A built site's server may ask it for one thing: to connect the same Stripe
  account again. The site proves itself with the Google identity of its own runtime account.
- **Clicks, not keys.** Every account connection is an OAuth or hosted-onboarding button: Stripe
  Connect with Standard accounts ([ADR 0004](0004-stripe-ticket-commerce.md)) or Eventbrite OAuth
  with an event picker. No console field takes a key, token, provider-issued ID or DNS record.
  Connection tokens live only in Secret Manager, never in Firestore, a response, a log or the
  browser. The hosting team takes no fee on ticket sales.
- **Works by default.** A site runs and sends mail on a subdomain of the hosting domain at once.
  A custom web address or sender domain is an optional upgrade that the hosting team sets up;
  the event admin shows its automatically checked status.
- **One validator.** The console and `init-event.cjs` run the same answer rules from the shared
  package.
- **A single-use signup link is the only way in.** The service fee is invoiced outside the
  console, which holds no price or invoice data. An operator issues a link; it works once, for
  the first person with a verified address, and can expire or be revoked.
- **Accepting the agreement starts the build.** No operator approves a request. An operator can
  only decline a draft or close a request that reached the wrong person.
- **The build runs in GitHub Actions**, as a provisioner identity bound by Workload Identity
  Federation to `main`. The console holds only a GitHub App token that can start that workflow.
- **Closed by default.** No link can be created or redeemed, and no agreement accepted, until the
  agreement text and the build settings exist.
- **Setup and launch live in the event admin.** The client finishes and launches from the event's
  own setup checklist, which also serves a site onboarded by hand. Google sign-in stays with the
  hosting team because Google has no stable API to create its OAuth client.

## Why

The client must be able to go from one link to a working site alone, as on a commercial event
platform, without copying a key, editing DNS or learning about Firebase. Doing that by hand meant
the hosting team collected answers, pasted provider keys into Secret Manager and asked clients to
add DNS records.

Self-serve sign-up spends cloud projects on the hosting team's billing account. A link issued
only after an invoice is paid is the control on cost and abuse, so no cloud resource exists
before acceptance and no operator gate is needed in the client's path.

Creating projects needs folder-level project creator and billing rights. A credential with those
rights must not sit behind an internet-facing function, so the console only dispatches a
workflow that runs as a separately bound identity.

Stripe finishes a sign-in only for the console's key and returns people only to the console's
address, so a site cannot connect Stripe again alone. Its Owners often have no console account.
The provisioner moves the new key, because only it owns the client project. It does not open paid
sales, because only the site can show that Stripe accepts the key that the site itself uses.

Keeping the console in its own project keeps client projects free of shared intake data and
keeps one client's deploy from shipping the console.

## Options considered

- **Operator approval before the build.** Tried first. Replaced by the signup link, because a
  paid invoice already decides who may build and approval made the client wait on a person.
- **An event fee taken through Stripe Checkout in the console.** Tried; replaced by an invoice
  outside the console, because Stripe could not collect that fee.
- **Open sign-up.** Rejected: anyone could spend projects on the billing account unpaid.
- **An email allowlist on the link.** Rejected: an operator would have to learn the right address
  first, and a client who forwards the link to whoever sets up the site would be locked out.
- **Invoice number entry.** Rejected: the console would need invoice data to check against.
- **A shared secret for each site's calls to the console.** Rejected: each site would hold one more
  secret to issue, rotate and delete, and Google already signs an identity for each project.
- **Checking the site Owner's own sign-in in the console.** Rejected: the token does not say who is
  an Owner. Only the site's database does.
- **Running provisioning in a console function.** Rejected: it would put folder-level rights
  behind a public endpoint.
