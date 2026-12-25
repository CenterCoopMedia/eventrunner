# Roadmap

v1 is five phases. The architecture spec and triage record are the contract. Issues in this repo are the queue.

First-customer readiness work is tracked in [epic #337](https://github.com/CenterCoopMedia/eventrunner/issues/337) and the [Run of Show v1 project](https://github.com/orgs/CenterCoopMedia/projects/2). The epic links each product issue and its acceptance criteria.

## M1: Prerequisites and repo bootstrap — effectively complete

Legal and operator setup that gated the public repo. Two residual operator tasks are closing today.

- [x] Copyright holder and LICENSE grantor: Center for Cooperative Media
- [x] CCM GitHub organization with operator admin
- [x] Trademark screen and domain acquisition for the working name
- [x] Postmark account (one account, per-client message streams)
- [x] Workspaces layout, day-one legal files, credential-free CI

## M2: Scaffold and core port — complete

A fresh Firebase project boots to a working generic event site, including event-neutral emailed-code login.

- [x] Event configuration layer (deploy-time env + runtime `config/*`)
- [x] Shared workspace package with functions vendor packing
- [x] Email core and adapters (Postmark, webhook, console)
- [x] Operator notifier and telemetry
- [x] OTP authentication with tokenized templates
- [x] CMS content with two-revision draft/publish
- [x] Pages-as-data
- [x] Admin config mutation endpoints
- [x] Theming
- [x] Schedule and bookmarks
- [x] Attendee profiles
- [x] `init-event` bootstrap
- [x] Credential-free CI and per-client deploy matrix

## M3: Feature port wave — complete

- [x] Speaker canonical store and invite pipeline
- [x] Speaker profile wizard and public pages
- [x] Session materials (two collections, embargo)
- [x] Media library with Storage rules hardening
- [x] Session reactions
- [x] Badges from per-event config
- [x] Schedule PDF and `updatesMeta` SSR
- [x] Live-updates admin form and feedback inbox

## M4: Ticketing adapter — complete

Last, because everything else has to be stable first.

- [x] TicketingProvider core (tickets collection, webhook dedup, sync queue)
- [x] Eventbrite adapter
- [x] Manual/CSV adapter
- [x] Registration state machine
- [x] Provider-owned registration prompts and ticket templates

### Native Stripe ticket commerce — implementation in review

[Epic #483](https://github.com/CenterCoopMedia/eventrunner/issues/483) extends the provider
layer with one organizer-owned Stripe account per deployment, a server-owned catalog,
capacity-safe hosted Checkout, authoritative reconciliation, purchaser/attendee separation,
and organizer admission/support controls. Existing Eventbrite, manual/CSV, none, and
external registration remain supported. The decision is recorded in
[ADR 0004](adr/0004-stripe-ticket-commerce.md); the
[Stripe launch and support runbook](operator/stripe-ticketing.md) covers readiness,
credential rotation, retention, and incident handling.

Implementation review and synthetic CI are separate from a merchant's launch decision.
An authorized Stripe sandbox rehearsal, final live configuration, and written commercial
and retention approvals remain deployment requirements. No client credentials, real
payment rehearsal, or live sales are supplied by the epic's repository tests.

- [ ] Complete review and CI for native Stripe ticket commerce ([#483](https://github.com/CenterCoopMedia/eventrunner/issues/483)).
- [ ] Embedded payment collection ([#325](https://github.com/CenterCoopMedia/eventrunner/issues/325)); the current implementation uses Stripe-hosted Checkout.
- [ ] Day/session/material-specific ticket entitlements ([#326](https://github.com/CenterCoopMedia/eventrunner/issues/326)); a ticket type can be valid for certain event days at the door ([#2454](https://github.com/CenterCoopMedia/eventrunner/issues/2454)), and every ticket grants full-event access in the app until an operator publishes ticket limits ([#1008](https://github.com/CenterCoopMedia/eventrunner/issues/1008)).

## M5: Packaging and transfer — in progress

Issues #92 and #79 moved to a new milestone, M5.1: Operator follow-ups, because they wait on a third party.

- [x] Operator documentation (deploy runbook, client onboarding, admin guide)
- [x] Cloud Run site-publisher
- [x] Community scaffolding completion
- [x] E2E suite on emulators in CI
- [x] First public push and issue migration (this repository)

Five items remain. Each needs an operator account this sandbox does not have.

- [ ] Hosted demo end-to-end verification and screenshots (#35); the [static visitor preview](https://eventrunner.org/demo/) and [hosted client demo](https://eventrunner-demo.web.app/) are available.
- [ ] Complete Postmark deployment, webhook setup, and delivery tests (#91)
- [ ] Demo discoverability: crawlable public demo routes (#96)
- [ ] Claim the Eventrunner npm package names and scopes (#99)
- [ ] Complete Eventrunner operator provisioning and launch readiness (#100)

## M5.1: Operator follow-ups

Items that wait on a third party.

- [ ] Trademark counsel review of the Eventrunner rename (#92)
- [ ] Verify the Eventbrite adapter against a real sandbox event (#79)

## M6: Agent-ready operations + WebMCP

Read-only diagnostics done. Write tools wait on a separate security and product review.

## M13: Registration and pitch steppers ([ADR 0008](adr/0008-registration-and-pitch-steppers.md)) — built, in review

Every public intake is a stepper with the same keyboard path, errors and save behaviour.

- [x] Stepper component and the admin setup page on it
- [x] Pitch stepper with co-presenters; staff lists for format, length and track
- [x] Admin pitch pages with CSV import and export for the new fields
- [x] Accept a pitch: a speaker per presenter, invited in one action
- [x] Speaker profile stepper with private logistics
- [x] Registration questions: the form editor, private answers, the attendee record and the export
- [x] Complete your registration, and the Stripe checkout in steps with questions
- [x] Promo codes ([ADR 0004](adr/0004-stripe-ticket-commerce.md))
- [x] Registrations import and the speaker logistics export

## M14: Client console ([ADR 0007](adr/0007-client-console-self-serve-onboarding.md)) — in progress

A client signs up, answers plain questions, connects Stripe or Eventbrite with a button, and gets a site. No keys, files or DNS.

- [x] Shared answer validator and the admin setup checklist
- [ ] Console foundation: sign-up, organizations, team invites
- [ ] Guided setup and the status page
- [ ] Stripe and Eventbrite connections (needs the owner's prerequisites)
- [ ] Operator review
- [ ] Provisioner (needs the owner's prerequisites)
- [ ] Custom web address; custom sender domain from the console
- [ ] Runbook and a live proof in a test folder

## Organization sites and small events ([ADR 0012](adr/0012-organization-sites.md)) — in progress

An organization has one site for its profile, webinars, workshops and trainings. Each conference keeps its own site and shows on the organization site as a link. The tracking issue is [#680](https://github.com/CenterCoopMedia/eventrunner/issues/680).

- [ ] Small event page (#682)
- [ ] Free sign-up and meeting link delivery (#683)
- [ ] Organizer profile and event list (#684)
- [ ] One admin for every event (#685)
- [ ] Start an organization site from the console (#686)
- [ ] Plans and data retention (#687, #675). Each needs an owner decision first.
- [ ] Move existing conference sites (#688). This is last, and each client's move is approved separately.

## Parity milestones

Prospective clients asked for the platform they used at CJS 2026. CJS parity is now the product target. See [docs/plans/2026-09-09-cjs-parity-gap.md](plans/2026-09-09-cjs-parity-gap.md) for the full gap analysis and issue list.

### M7: Public site completeness — complete

A visitor can reach and read every page the seed creates, and the site presents itself correctly to search engines and social previews.

- [x] Render the navigation from page documents (#147)
- [x] Add the sign-in and account control to the header (#148)
- [x] Build the footer link list and organizer links (#149)
- [x] Serve per route metadata from the server (#150)
- [x] Generate a sitemap, a robots file, and a web manifest at publish time (#151)
- [x] Reset scroll position on route change and add a back to top control (#152)
- [x] Add a countdown and a lifecycle aware home lead (#153)
- [x] Add a configured registration action (#154)
- [x] Add an information card arrangement to the home page (#155)
- [x] Add a sponsor strip section to the home page (#156)
- [x] Seed a recap page and a guidelines page (#157)
- [x] Seed a city guide page (#158)
- [x] Add an uploaded venue map with labelled rooms (#159)
- [x] Add search and a section index to long content pages (#160)
- [x] Add a session recording link field (#161)
- [x] Add raster app icons to the web manifest (#218)

Follow-ups filed while the milestone ran, carried into later milestones rather
than held against M7: #218, #219, #226, #227, #230, #231, #233, #234, #236.

### Design system: the editorial desk and the vocabulary expansion — in progress

The admin CMS moved onto the editorial desk on 2026-09-10 (#245): a dark rail, a
white title band, tinted state badges, 44px controls, and the event's own colours
worked into the admin's action family. The design vocabulary then expands in six
waves so a site and its admin read as designed. Tracking issue #249; direction
record `docs/plans/2026-09-10-design-vocabulary-expansion.md`. Every wave is one
pull request stacked on the wave below.

- [x] The admin CMS on the editorial desk, in the event's own colours (#245)
- [x] The direction record (#250)
- [x] Wave 1: the state grammar, the motion grammar and its test, eight shared
      controls, the stage and measure width system, the specimen book and its
      capture script; closed #219, #233, #236 (#254)
- [x] Wave 2: text, feedback and input devices; the fact and quote blocks (closed #234);
      five option groups on every style
- [ ] Wave 3: four illustration sets (a first pass sits on its branch)
- [ ] Wave 4: schedule devices on the schedule (#162 to #167) and the dashboard
      shells (#168, #210)
- [x] Wave 5: three site styles: Gallery, Listings and Playbill. Mosaic (#1903) is a fourth
- [ ] Wave 6: admin device specimen and visual acceptance (#551). The review document is `/specimen/admin`; hosted evidence and a human visual verdict complete acceptance.

The M9 operations pages, M10 editors/publishing, and the M11 announcement and invoice tools listed below already have their real implementations. Wave 6 reuses their presentation. Social acceptance and unfinished work stay with #205, #206 and #207 and their existing implementation children. The specimen does not reopen or certify those features.

### M8: Attendee and schedule experience — complete except #177

An attendee can find a session, build a personal schedule, and take it with them.

- [x] Add schedule search (#162)
- [x] Add format and track filters (#163)
- [x] Add a sort control and put filter state in the URL (#164)
- [x] Show bookmark counts on session rows (#165)
- [x] Add the print control, the PDF control, and a plain text view (#166)
- [x] Mark running and finished sessions during the event (#167)
- [x] Build the attendee dashboard shell (#168)
- [x] Add the personal schedule and resource cards to the dashboard (#169)
- [x] Add per session private notes (#170)
- [x] Generate a personal schedule PDF (#171)
- [x] Share a personal schedule from its own projection (#172)
- [x] Add the public shared schedule page (#173)
- [x] Add search and an organization filter to the attendee directory (#174)
- [x] Add photo cropping and default avatars to the photo fields (#175)
- [x] Add free text custom badges behind a flag (#176)
- [ ] Add optional calendar sync of saved sessions (#177)

### M9: Admin overview and operations

An organizer can see how the event is going and act on it without leaving the admin.

- [x] Add a server side event statistics endpoint (#178)
- [x] Add the admin overview page (#179)
- [x] Add milestones and goals to the event settings (#180)
- [x] Add the registration funnel and content readiness panels (#181)
- [x] Add session popularity to the admin (#182)
- [x] Add the outbound email log (#183)
- [x] Add attendee export (#184)
- [x] Extend attendee administration (#185)
- [x] Add operator and staff admin tiers (#186)
- [x] Add the admin access page (#187)
- [x] Add the change request queue (#188)
- [x] Add bulk material download and coverage tracking to the materials page (#189)

### M10: CMS editors and publishing

Every collection the site renders can be edited and published from the admin.

- [x] Add the updates editor (#190)
- [x] Add an update category and featured flag (#191)
- [x] Add the organizations editor (#192)
- [x] Add a sponsor detail page and package blocks (#193)
- [x] Add the timeline editor and the history section (#194)
- [x] Add the version history page (#195)
- [x] Add the pending changes page and banner (#196)
- [x] Add rich text editing for rich text fields (#197)
- [x] Add an editor tour and section edit links (#198)

### M11: Communication, social, and billing

Organizers can announce, message, and bill, and attendees can talk to each other where a client wants that.

- [x] Add the announcement store and the site banner (#199)
- [x] Extend live updates with categories, audience, and key dates (#200)
- [x] Add batch send to the email provider interface (#201)
- [x] Add the announcement email composer (#202)
- [x] Add saved templates and a send history to the composer (#203, #496, #497)
- [x] Add an editable speaker mail template (#204)
- [ ] Add the social feed read surface and moderation store (#205)
- [ ] Add the post composer and thread view (#206)
- [ ] Add the notification inbox (#207)
- [x] Add the invoice record and the admin invoice form (#208)
- [x] Add invoice output and the invoice list (#209). Issue, the PDF, mark paid, void, duplicate and the export shipped. Emailing the PDF (part 4) shipped.
- [x] Pay an issued invoice by card through a Stripe link (#519), with an amendment to ADR 0004. Needs the Stripe provider; a real Stripe test rehearsal is still to run.

### M12: Speaker experience

A speaker has one place that shows their session, what is still owed, and where to send it.

- [ ] Build the speaker dashboard shell (#210)
- [ ] Add the speaker countdown and status header (#211)
- [ ] Add the session hub with details and co-speaker tabs (#212)
- [ ] Give speakers their own material upload path (#213)
- [ ] Add speaker action items and a completion meter (#214)
- [ ] Add the speaker resources card (#215)
- [ ] Add discussion points submission (#216)

See [docs/adr/0001-event-platform-v1.md](adr/0001-event-platform-v1.md) and [docs/plans/2026-08-16-event-platform-v1-triage.md](plans/2026-08-16-event-platform-v1-triage.md).
