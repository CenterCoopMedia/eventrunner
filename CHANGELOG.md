# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- Raise the Node 26 engine floor to 26.15.1 so that Node 26 releases affected by
  CVE-2026-143945 (26.15.0 and earlier) no longer satisfy the engines range.
- Select the November 2026 Node.js security releases: Node 22.23.5 for development,
  CI and publisher images, with patched minimums of 24.22.3 and 26.13.1 on the other
  supported release lines. Cloud Functions keep their provider-managed Node 22 runtime.
- Move the Firebase CLI to `firebase-tools` 15.39.0. 15.38.0 sends emulator calls to hosts in
  `NO_PROXY` directly, and the CLI now ships Firestore emulator v1.22.0, so the pinned jar in
  `scripts/dev/firebase.cjs` is gone. This drops the basic-ftp, csv-parse and stream-json
  advisories (#1436).

### Added

- A published or accepted speaker who signs in with the verified email address on their speaker
  record reaches the speaker dashboard without an invitation link. Publishing a speaker joins an
  account that already has that address. A draft, an invited speaker, a revoked account and an
  address on two current speaker records are never joined on their own. The Speakers list marks and
  filters speakers with no account, and reminders to them say which address to sign in with (#1778).
- New Console-built sites include configured CCM support operators alongside the client's
  operators. Settings → Access labels them **CCM support** and uses the normal change, removal
  and last-operator rules. Provisioning retries preserve client operators and restore configured
  support access. The same identities receive permanent Editor access to the client Firebase/GCP
  project, separate from the site's Access controls. Onboarding and privacy text disclose both
  access levels (#837).
- **Disconnect Google Calendar** on My schedule. It states how many sessions it will remove,
  removes only the events the site added, and asks Google to end access. If a session could not
  be removed, it says so and stays connected for a retry (#548).
- The post composer and thread view of the private feed (#511). An approved attendee or a speaker
  writes a post on the Attendees page and replies on the post's thread page
  (`/attendees/posts/:postId`); a staff grant alone reads, reports and removes but cannot post. A
  retry after a lost answer stores one post, a removed post is never sent again on its own, and an
  account switch drops the draft and the thread at once. A removed root shows **Original post
  removed** and keeps its replies. The feature stays off: `socialFeed` defaults to false and its
  switch stays hidden.
- The attendee side of the private feed (#788). When the feed is on, an approved attendee, a
  speaker, or current staff sees the newest posts on the Attendees page and can report one; a report
  sends only the post id. Nothing is requested until the live features document turns on both
  `socialFeed` and `attendeeDirectory` for a reader with a current grant, and an account switch
  hides the previous account's feed at once. The admin Features page does not show the **Attendee
  feed** switch until the whole feature is accepted, so `socialFeed` stays off on every site.
- The backend for a private attendee feed (#506), behind a new `socialFeed` flag that is off by
  default. Attendee reads and reports need both `socialFeed` and `attendeeDirectory`, and a current
  approved or speaker account, or a current staff grant. `reportSocialPost` stores one private,
  text-free report per post and reporter. `removeSocialPost` (staff) replaces a post with a
  content-free placeholder and writes one audit row in the same transaction; staff can still read
  and remove with the flags off. An account delete removes the account's active posts and its
  reports, and keeps a placeholder that staff wrote during the delete. Backend post/reply creation (#510)
  requires a current approved/speaker account and both flags; retries are idempotent and removed IDs stay closed. The composer is #511.
- Admin Ticketing has a **Sync all tickets** action (Eventbrite and Stripe), with **Continue sync**
  for a run that stops early, and a **Create account** action on an unclaimed ticket. `ticketingSync`
  has a 540-second limit, stops before it, reports what it saved, and resumes from a returned
  `nextCursor`.
- A new account gets one welcome email with a sign-in link. An Owner or an Editor gets none. The
  Email log lists it under the source **Welcome email**.
- Operators can set the announce and archive dates in admin Event settings, and the page shows
  the event's current phase. Before this, nothing could set them, and every site stayed in draft:
  no home countdown, and registration answers never locked. The save refuses a
  malformed date, and an archive date with no announce date or before it.

- A client homepage, plus support, privacy and terms pages, for the project site. The former
  landing page is now the project status page at `/project/`. The address for the custom domain
  is `https://eventrunner.org/`, and repository variables set the support name and address.

### Security

- Attendee profiles now enforce text, photo-path, and social-handle size limits
  before saving or publishing directory entries (#569). Public projections also
  bound older or server-written data. Oversized account fields must be shortened
  before further edits; existing public projections need the trusted refresh only
  if an operator finds entries above these limits. Unchanged legacy social maps
  still permit edits and privacy withdrawal; new or modified maps must meet every
  bound. Text validation runs before photo upload, preserving the local crop when
  an oversized field needs correction.
- Profile photo uploads now have per-account limits: Four reserved or retained
  objects below 2 MiB each and ten upload attempts in each fixed one-hour window,
  anchored at its first attempt (#572). Later upload requests reclaim expired,
  unused allocations after one hour; failed writes and
  deletes retain their reservations until cleanup succeeds. Deploy the compatible
  function, rules, and client together. Retrying an expired staged upload first
  deletes it before uploading again. A failed cleanup after account removal can
  leave an inaccessible object for operator cleanup. Cached or downloaded public
  images cannot be recalled; the existing cache lifetime is one hour.
- Profile photos are decoded on the server, checked against byte and pixel limits,
  and re-encoded as metadata-free WebP images within 512 × 512 before publication
  (#565). Direct client uploads are denied. Legacy photos require re-uploading;
  profile cards show initials until then. Deploy the function before or alongside
  the client and Storage rules. Attendees with an older open tab must reload before
  uploading a replacement photo. Public reads also require a live account, so a
  late upload after account removal stays inaccessible if its cleanup fails.

### Added

- The guided setup in the client console (ADR 0007 §3, P5). An Owner
  starts a request for an event site from the organization page. The
  client answers seven steps, one per page at its own address, with a
  step list, Back and Next, and each answer saves as the client types.
  The event answers are checked with the shared rules that
  `init-event.cjs` uses. The web-address step shows
  `name.eventrunner.org` and says at once if the name is taken; a saved
  name is reserved, so two requests never hold one name. The tickets
  step records the choice only. **Create my site** needs every answer
  and two Owners. It freezes the answers and emails the Owners and the
  CCM operators. The status page shows the plain stages, the note when
  the hosting team asks for changes, and **Withdraw**. An organization
  can have three open requests, and one account can send five a day.
  `scripts/prepare-functions.cjs` now vendors the shared package into
  `console/functions` too, with its own lockfile.
- **Settings → Web address** (ADR 0007 §8, P9a): an operator adds a custom
  web address. The new `webAddress` function asks Firebase Hosting for the
  domain and shows the records to add; **Check now** and the hourly
  `webAddressCheck` read Hosting's state, and a live domain is added to the
  Auth authorized domains. The switch of `EVENT_PUBLIC_URL` stays a deploy,
  run by the hosting team until the provisioner exists. The functions runtime
  account needs `roles/firebasehosting.admin` and `roles/firebaseauth.admin`
  (DEPLOY_RUNBOOK). `web_address` is server-only. The custom sender domain
  (P9b) waits for the console, because Postmark's account-level token stays out
  of client projects.
- The client console foundation (ADR 0007 §1 and §2, P4) in `console/`. It
  is its own Firebase project, with its own rules, functions and web app,
  and the client deploy never ships it. A client signs in with Google,
  Microsoft or a link sent by email, names an organization, and invites
  teammates as Owners or Editors. Invites expire after seven days, work
  once, and store only a hash of the token. An organization always keeps
  at least one Owner, and the team page says that launch needs two. CCM
  operators on `console_config/operators` can read every organization.
  Every write needs a verified email, invites and new organizations are
  rate limited, and the browser writes nothing. The console has its own
  favicon and sharing image. `npm test`, `npm run test:web` (through the
  new `npm run test:console`), `npm run test:rules` and `npm run lint`
  cover it. The one-time setup is in `docs/DEPLOY_RUNBOOK.md` §11.
- **Operator review** in the client console (ADR 0007 §5, P7). The hosting
  team reads a queue of requests by status, opens one to see its frozen
  answers, team and history, and then requests changes or declines (each with
  a note) or approves. Approval records the build settings: the Google Cloud
  folder, billing account and region from the new console settings page, and
  a project id and environment name made from the web address (`er-nclocal`
  and `nclocal`). An operator can change each value, and the server checks
  each one. Each decision runs in a transaction that checks the status, and
  emails each Owner. Operators can delete a spam request, and a daily job
  deletes withdrawn and declined requests 90 days after the last change. Both
  free the web address and write an audit record with no client data.
  Approval does not start the build yet (P8).
- **Speaker logistics** spreadsheet in **Data export** (ADR 0008 §7, staff
  tier): travel, access needs, and audio and video needs from
  `speaker_logistics`, joined to each speaker's name and email. The event data
  package still leaves these private answers out, so this is the one export
  of them; a dataset may now name no package file (`packagePath: null`).
- **Registrations** in **Import records** (ADR 0008 §7). With the manual
  ticketing provider, each row makes a valid ticket: ticket ID, email, names,
  ticket type, and one `answer:<question id>` column per registration
  question, read with the new shared `answerFromText` (the reverse of
  `answerText`). Answers are checked against the live form; required ones may
  be left for the attendee. Until a claim they wait in server-only
  `ticket_answer_holds/{ticketId}`, and `claimTicket` moves them to
  `ticket_answers` (the attendee's own record wins). Re-import is the usual
  three-way merge; a claimed ticket's email never changes by import, and a new
  email on an unclaimed ticket replaces the held answers with the row's own.
  The directory question is never imported. Any other provider refuses every
  row. Deploy the functions and rules together.
- Promo codes for Stripe ticket sales (ADR 0004 amendment 2026-11-04, ADR 0008
  §6). Staff and operators save codes on the commerce admin endpoint
  (`promoCodes`, `savePromoCode`, `deletePromoCode`): percent or amount off each
  ticket, the ticket types, a use limit and a per-order limit in tickets, start
  and end times, active or not. The server applies a code inside the reservation
  transaction and sends the lower unit price to Stripe; a use is held with the
  reservation and given back when an unpaid hold expires, so racing checkouts
  cannot pass a limit. `ticketingPromoPreview` prices a cart with a code for the
  review step. The preview and checkout with a code share 20 code checks per account
  in 15 minutes, so failed guesses are limited too. Orders keep the code in
  `promo`; the orders CSV gains **Promo code** and **Promo discount**, and the
  event package gains `orders/promo_codes.json`. Clients cannot read or write
  `ticket_promo_codes`. Deploy the functions and rules together, and add
  `ticketingPromoPreview` to the deployed functions. Staff manage codes under
  **Promo codes** on the ticketing page; attendees apply a code on the checkout
  **Review** step and see the lower total, and the order view shows the code.
- The Stripe ticket page is now steps: Tickets, Attendees, Questions (when
  the registration form asks any), Review, then Pay (ADR 0008 §5). Answers
  for each attendee are checked when the order is reserved, held on that
  seat, and moved to the attendee's own `ticket_answers` record when they
  claim the ticket. Giving a seat to a different email drops its answers.
- **Complete your registration** (`/registration`, ADR 0008 §5): a signed-in
  attendee answers the registration questions, one step per valid ticket,
  then Review. The dashboard reminds them until every ticket has answers.
  With no ticketing provider, answers are kept for the account
  (`ticket_answers/account-{uid}`). Approving an attendee now sends
  `attendee.approved` once per account. `registration` is a reserved page
  path.
- Registration answers (ADR 0008 §4): `saveTicketAnswers` stores one
  attendee's answers per ticket in the private `ticket_answers`, checked
  against the form revision they answered. The ticket holder can save until
  registration closes; staff at any time. The Attendees page counts diet,
  access and photo answers and shows each attendee's own; the attendee
  export adds one `Answer: …` column per question. Answers are deleted with
  the account and left out of the archive package.
- **Settings → Registration form** (operators): turn on the standard
  attendee questions (organization, job title, dietary needs, access needs,
  photo consent, directory listing), make them required, and write up to 10
  questions of your own, with a live preview of the attendee's view. Saved
  to `config/registration_form` with a revision guard through
  `updateRegistrationForm` (ADR 0008 §4).
- The speaker profile is now five steps at `/speaker/profile`: About you,
  Bio and photo, Links, Logistics, and Review. Each step saves when the
  speaker moves on. Speakers can add pronouns, which show on the public
  speaker page. Travel, access, and audio and video answers go to a new
  staff-only record (`speaker_logistics`), shown on the speaker's admin page
  and never published. The first submit sends `speaker.profile_received`
  once (ADR 0008 §3, as amended).
- Accepting a pitch into drafts now makes one draft speaker per presenter.
  A presenter whose email is already on a speaker is linked, not copied. The
  convert dialog has **Invite the presenters now**, on by default, which sends
  each new speaker the speaker invite in the same action and reports who was
  invited (ADR 0008 §3).

- The session pitch CSV import, export and Airtable refresh carry the pitch
  stepper's fields (ADR 0008 §2). The import reads optional `summary`,
  `lengthMinutes`, `track`, `audienceLevel`, `leadName`, `leadRole`,
  `accessNeeds`, `notes` and `presenter_1_name` … `presenter_4_role` columns;
  a file without them imports as before. The export writes the same columns.
  Airtable maps the eight single-value fields; co-presenters come by CSV.

- Session pitches in the admin match the list idiom of Speakers: the queue
  at `/admin/pitches` with a count and header actions, one pitch at
  `/admin/pitches/<id>` with **Accept**, **Decline** and **Mark in review**
  buttons, separate private notes, and **Edit pitch** (`editSessionPitch`,
  which keeps the submitted copy and audits each change), the call, form and
  email settings at `/admin/pitches/settings`, and CSV and Airtable imports at
  `/admin/pitches/import`.

- The session pitch form is a five-step stepper (ADR 0008 §2): the session
  (title, one-line summary, description), its format, length, track and
  audience, the presenters (the lead and up to four co-presenters), access
  needs and notes, then review and submit. Staff set the format, length and
  track choices and the co-presenter limit under **Manage the pitch form**
  (`updatePitchFormOptions`). The review panel shows every new field. A pitch
  from before reads as one lead presenter. The submit limit is now 96 KB.

- A shared stepper (`components/forms/Stepper.jsx`, ADR 0008 §1): the step
  list, the step heading and Back and Next, in the public and admin tiers.
  The admin setup page uses it, and the specimen book draws it. The
  interface guidelines gain a Steppers section.

- **Set up your event** (`/admin/setup`, ADR 0007): the launch-readiness rows
  as a stepper in the admin panel, one step at a time at its own address
  (`/admin/setup/<step>`), with the step list beside it. Each step says who does it (the client,
  the hosting team, or both), its state from the server, and the screen that
  completes it. An operator can now mark the legal review complete there.
  Before this, no admin screen cleared `legal.reviewRequired`, although the
  docs said Settings did. `init-event.cjs --check` stays the launch gate.
  The readiness check (`webMcpCheckEventReadiness`) now reads the config fresh,
  not from the five-minute container cache, so a saved step shows at once.

- Change request progress and outcome emails (#330). A signed-in sender reads their own
  requests on **Your change requests** (`/profile/change-requests`): the status, the
  history of status changes, and, once a request is done or declined, the reply and the
  result link staff wrote for them. The new endpoint `listMyChangeRequests` answers only
  the caller's requests and only those fields. Staff record the reply and an optional
  result link with `saveChangeRequestOutcome`. The link must be on the site's own origin,
  and staff must confirm they opened it. Two emails, both off by default, are turned on by
  an operator through `saveChangeRequestNoticeSettings`: an acknowledgement when a request
  is stored, and one outcome email the first time a request is done or declined. They have
  fixed wording, quote nothing of the request, go on the transactional stream, use one
  send-once key per attempt, and skip an address with a suppression record. Staff can
  retry a failed email with `retryChangeRequestNotice`. A new admin-readable collection,
  `change_request_settings`, holds the settings.
- Organization representatives (#334). Staff give one account access to one
  organization from the organization editor, and remove it there. The
  representative edits the short description, the about text and the website
  at `/profile/organization`. Each edit waits for staff review: staff apply it
  to the draft and publish as usual, so the public page changes only after
  that. Apply keeps every staff edit to other fields and stops on a field
  staff changed since. The name, logo, tier, order, visibility and every
  other organization stay with staff. Only staff read who represents an
  organization. Each grant, removal, edit, apply and discard writes an admin
  log entry. Deleting the organization or the account removes the access.
  New staff-tier endpoint `organizationRepresentatives`, new account
  endpoint `ownOrganizationProfile`, and two staff-readable collections,
  `organization_representatives` and `organization_edit_requests`.
- Staff access with an end time (#331). On the Access page, an operator can set a time
  when a staff grant ends, at most 90 days ahead, for a demo or a short engagement. The
  server and the database rules check the end time on every request and refuse the
  account from that moment. A new scheduled function, `endExpiredStaffAccess`, runs every
  minute and takes ended grants off the access list, with one admin log row each by the
  "system" actor, so a browser connection opened before the end time also loses access
  within a minute. A sign-in token from before the end gives
  no access after it. Operator access never ends, so the last operator cannot lose access
  this way. An end time that cannot be read refuses the account. The table shows each end
  time and marks an ended grant when the time passes, without a reload. The admin log records the old and the new end time.
  Until the end time, the account is a full staff account and can edit and publish
  content; an end time does not make it read-only.
- Display sizes for uploaded images (#333). When an image lands in `cms-images/`,
  `branding/` or `speaker-photos/`, the new storage trigger `mediaImageSizes` writes WebP
  copies at each of 320, 640, 1280 and 1920 pixels that is narrower than the original, in
  a `_sizes/{generation}/` folder beside it. A `manifest.json` records the generation, each
  copy's real width, or why it wrote nothing. A run checks that the name still holds its
  generation before it writes copies and after it writes the manifest, so an overwrite
  never leaves copies of the old picture. Copies are turned upright and carry no EXIF,
  GPS, XMP or ICC data. The trigger reads the bytes, not the declared type, and refuses
  non-images, SVG, GIF, animated images, files over 5 MiB and images over 40 megapixels.
  The original is never changed. Speaker portraits, the speaker page headshot, sponsor
  logos, the lead image and the event hero read the manifest and list each copy at its
  real width in `srcset`, then the original at its own width, with the original as `src`.
  With no manifest, or if a copy fails to load, the page shows the original, so older
  uploads still show. The second trigger, `mediaImageSizesCleanup`, deletes the copies
  when their original is deleted. A lead or hero image picked from the media library now
  loads from Storage; it was a relative link to the site before. Sponsor logos now fill
  their mark box. The functions gain one dependency, `sharp` 0.35.5. A deploy needs one
  new IAM grant first (`docs/DEPLOY_RUNBOOK.md`, section 2).
- Invoices, part 5 (#519): pay an issued invoice by card through a Stripe link. When the
  site's ticketing provider is Stripe and its account, mode and key are set, staff select
  **Make a card payment link** on an issued invoice. The server builds a Stripe-hosted,
  card-only Checkout Session from the frozen invoice: the invoice total, the invoice
  currency, and the invoice number as the description. The browser sends only the invoice
  id. The link works for 23 hours and one link is open at a time. It shows on the record,
  prints on the PDF and goes in the invoice email while it works. Stripe's signed payment
  event, read again from Stripe, marks the invoice paid with the method **Card (Stripe)**
  and the Stripe ids, and writes the audit row and the delivery claim in the same
  transaction, so a repeated event changes nothing. A payment after a void, after another
  payment, through a closed link, for another amount or currency, or through an unknown
  page is recorded on the invoice for review, logged, and raised to the operator, never
  applied; a payment through an unknown page also closes every open link, and no new
  link is made until an operator closes the review with a note, which also resolves its
  alert. The paid date is the day of Stripe's event. Void and **Mark paid** close an open link
  and ask Stripe to end it. Without Stripe the record says card links need Stripe. A
  read-only demo refuses a link and ignores payment events. ADR 0004 gains an amendment
  for this use of Stripe. `invoiceAdmin` binds `TICKETING_API_TOKEN` when the provider is
  Stripe; no new function and no new webhook event type.
- Saved announcement messages (#496, #203). On the Announcements page, staff save a
  subject, a message and a button under a name, then load one into a new, unsent email.
  The audience stays as set, and any preview goes away. A draft with unsaved changes asks
  before a load replaces it. Staff can update, rename and remove a saved message. Two
  messages can share a name; each has its own id. The server checks a saved message with
  the composer's own draft check, and keeps it in a new private store,
  `announcement_messages`, through the staff endpoint `announcementMessages`. Browsers
  cannot read or write the store. A saved message keeps no audience and no address. It
  stays until staff remove it, at most 100. A historical demo refuses changes. Each change
  writes an `admin_logs` row without the name or the message.
- Announcement send history details (#497, #203). The history pages 20 sends at a time
  and shows no recipient address and no message. **Show details** opens the message as the
  send started it and the failed addresses, through the new staff endpoint
  `getAnnouncementSend`, which writes an `admin_logs` row for each read. Each recipient's
  email log row now holds the send id, and `listSentEmails` takes a `sendId` filter, so the
  details link to that send's rows in the email log. When the email log cannot record a
  message, `sendBatch` reports it on that result, and the history says how many messages
  have no row. Maintenance removes the content of a send record after 90 days, as it
  removes email log rows. It keeps the unsubscribe key, so old unsubscribe links still
  work.
- Invoices, part 4 (#208). Staff email an issued or paid invoice with its PDF attached.
  **Email invoice** on the invoice record sends it to the billing email on the invoice; staff
  may add one copy address and a short note, and cannot choose another recipient. They
  preview the address, the subject, the file name and the text first, and the send must
  match the preview. The email goes on the transactional stream, never the announcement
  stream, with replies to the issuer email. Each send is recorded on the invoice (who, when,
  to which addresses, the outcome and the provider's message id) and in the audit log in the
  same transaction; the audit row holds no address and no note. A repeat of the same send
  sends nothing, and a second send to an address that got the invoice less than 15 minutes
  ago needs **Send it again anyway**. One invoice goes at most five times an hour. Drafts, void invoices, an invoice with no billing
  email, a read-only demo and an email provider that cannot send attachments are refused.
  The email core gains a copy address and attachments for providers that declare them:
  Postmark and the console provider do, the webhook relay does not. The event data package
  lists each invoice's email sends without the staff account.

- Sessions that need no slides (#332). The session editor has a new **Speaker materials**
  panel with one box: **This session needs no slides or other materials**. Speakers on a
  marked session are not asked for materials. The speaker's **Your next steps** list, the
  staff and scheduled speaker reminders, the **Materials missing** group and its CSV export,
  and the Materials **Coverage** panel all leave the session out. A speaker whose sessions all
  carry the mark owes no materials. The server refuses any value for the mark but true or false. The
  session import reads it from a `materials_not_needed` column (yes or no), and the sessions
  spreadsheet and the event package carry it.
- Materials waiting for review (#332). The Speaker reminders page lists a session with a
  pending material and no approved one as **Waiting for review** on the speaker's row. A new
  **Show** group, **Materials waiting for review**, lists those speakers, and the readiness
  CSV has a new column, "Sessions with materials waiting for review". A pending material
  still counts as sent, so no reminder names it.
- Scheduled attendee reminders (#518). A new **Attendees** panel on the **Scheduled
  reminders** page emails registered attendees before the event starts (7 and 1 days by
  default, at a send time on the event's clock). Staff write the subject and message in plain
  text with one placeholder, `{{days_until}}`. The server adds the start, the venue and the
  ticket link: `/tickets/mine` when tickets are sold through Stripe, `/dashboard` otherwise.
  Staff preview one sample per reminder day, then approve the wording, the settings and the
  facts together. It is off by default. Once an hour, `runScheduledReminders` sends it through
  the announcement send path, so it goes on the announcement stream with the unsubscribe link,
  leaves out every address that unsubscribed, and shows in the Announcements send history.
  Each address gets each reminder day once. Quiet hours, a schedule change and the end of a
  reminder day stop a send between groups of 200. A change to the wording, the settings, the
  event start, the venue or the ticket link pauses the schedule until staff approve again.
  Staff cannot continue a scheduled send from the Announcements page, and a send the schedule
  will not finish shows **Stopped**.
- Scheduled speaker reminders (#518). On the new **Scheduled reminders** page, staff set a
  due date for the speaker items, the days before it to send (14, 7 and 2 by default), a send
  time on the event's clock, and the items to name. They preview one sample per reminder day,
  then approve and turn the schedule on. It is off by default. Once an hour,
  `runScheduledReminders` sends the approved wording to each accepted speaker who still owes a
  chosen item, at most once per reminder day, through the same send path as a staff reminder.
  The 24-hour limit applies in both directions between scheduled and staff reminders. Nothing
  sends from 20:00 to 08:00 on the event's clock, on a historical demo, or after the event.
  New wording, or a settings change while the schedule is on, pauses it until staff approve it
  again. The page states whether the schedule is on, off or paused, when the next reminder
  goes, who it would reach, who waits on the 24-hour limit, and what the last run did. The
  reminder wording gains two optional tokens, `{{due_date}}` and `{{days_left}}`, set only by
  the schedule. Every run that emails anyone writes one admin log entry.
- Invoices, part 3 (#209). Staff issue a saved draft after a confirmation that names the
  next number. Issue gives it the next number (`INV-0001`, with no gaps, in one transaction
  with the counter), the issue date on the event's clock, and a copy of the issuer block from
  the settings, and freezes the totals; later edits do not reach it. **Download PDF** saves
  the invoice as `<number>.pdf` from the new `invoicePdf` endpoint, built with the shared PDF
  kit; a paid invoice says when and how, and a void one says VOID and why. Staff mark an
  issued invoice paid with a date, a method and a note. Only an operator voids, with a reason;
  the number stays used. Only an operator reopens a paid invoice, with a reason, after a
  payment that did not hold; the payment is kept in the invoice's payment history. **Duplicate as a new draft** copies any invoice into a new draft
  with no number. Data export gains an invoices spreadsheet for staff, the event data package
  a `billing/` part, and the repeat-event template leaves invoices behind so a new event
  starts at `0001`. Every write refuses on a read-only demo and records an audit row in the
  same transaction.
- Invoices, part 1 (#208). Staff write and save sponsor invoice drafts under
  **Invoices**. Choosing an organization fills the name to bill and, when its tier names a
  sponsor package, the first line. The totals change as staff type, in a live region, and
  the server computes them again in minor units on every save; a total below zero is
  refused. A save over a newer revision is refused. A draft has no number. Numbers come
  with issue in a later release. **Invoice settings** hold the issuer, tax ID, payment
  instructions and number prefix; staff read them and only an operator changes them. The
  `invoices`, `invoice_counters` and `invoice_settings` collections are server-only, every
  write refuses on a read-only demo, and each write records an audit row. ADR 0001 §4.2 is
  amended to restore invoicing.

- Staff edit the wording of the speaker invitation and the acceptance confirmation
  (#204). **Edit email wording** on the Speakers list opens one editor per message, with
  the subject, the HTML body and the plain text body. The server checks each save: an
  unknown token, a broken placeholder, or a body without its fixed link is refused with the
  field named, and nothing is stored. Preview shows the exact subject, HTML and text, with
  the legal footer and sample values, for the words in the form, saved or not. **Use the
  shipped wording** deletes the saved wording. Saves and resets write an admin log entry
  and are refused on a historical demo. The next invitation or acceptance email reads the
  saved wording fresh, so an edit applies at once (#505). The new staff endpoint is
  `speakerMailTemplates`.

- Event settings has familiar controls for the time zone, the days, and the tracks. Staff
  search for the time zone by city, region, zone name, or UTC offset and choose it from a
  list on the WAI-ARIA combobox pattern. The list shows each zone's current offset, and
  the field states the offset on the event days, including a clock change during the
  event. The stored value is still the IANA name. Each day and track has its own labelled
  remove control, and one compact add control sits in each panel heading. A new day gets a
  `day-N` id that no day or session uses, so staff no longer type ids, and saved ids do not
  change. Removing a day or track that sessions use first states what happens to those
  sessions. The design guidance and the shape test now allow a listed compact chip, held
  to a semantic contract, in place of a blanket ban (#475).

- Live updates have a category and an audience: everyone, approved attendees and speakers,
  or speakers only. The Firestore rules enforce the audience. A signed-out reader and an
  approved attendee cannot get or list a speaker-only entry, and the card's queries carry the
  matching audience filter. Each save writes the new and the previous audience to
  `admin_logs`. The card also lists the event's milestones as key dates, in date order, and
  shows them when the feed is empty (#200).

- The admin rail groups its sections into Content, Program, Registration and tickets,
  Communications, Operations and Settings. Each group opens and closes from a button on its
  name. The group of the current page opens by itself, and a closed one names the current page.
  On a wide screen **Hide menu** narrows the rail, and **Show menu** brings it back. On
  Branding, a bar between the controls and the preview, and one between the light and dark
  frames, changes how much room each side has, by pointer or by the arrow keys. The frame still
  renders at the width picked. The browser remembers each choice, and the admin works without
  browser storage (#477).

- Staff set the pitch call deadline and the ticket catalog's sale windows as a date and a
  time on the event's clock. The fields name the event's time zone and state the result in
  words, with the UTC offset for the chosen date. A time that daylight saving time skips is
  refused, and a time it repeats asks which one is meant. The stored RFC3339 values do not
  change (#476).

- A pitch call can have no deadline. Under **When intake closes**, an operator chooses
  **Open until I close it**. The call stays open until an operator clears **Accept session
  pitches** and saves. `updatePitchCall` takes `"closesAt": null` for this; a missing or
  blank value is still refused. `/pitch` shows no deadline and no countdown for such a
  call. The same rule applies with an external form, such as Airtable (#476).

- A new event can start from a past event's template. `scripts/export-event-template.cjs`
  reads an allowlist from the past project: branding, page templates, their content blocks and
  selected static settings. A dry run prints the inventory, with every excluded collection.
  `init-event.cjs --template` applies the file only to a new, empty project. It needs dates
  later than the past event and a named owner who is an operator. An apply that stops part way
  resumes when the same command runs again. Accounts, tickets, pitches, credentials, the admin
  allowlist, email logs and other records stay in the past project. Each content block in the
  file must meet the content editor's rules, and its rich text is cleaned the same way.
  `--check` adds a **Template reuse** row (#328).

- Session pitch emails (#324). A person who pitches through this site's form gets a
  receipt after the pitch is stored; a failed receipt does not fail the submission.
  Staff send acceptance and decline emails from each pitch, after a preview and a
  confirmation, with an optional note to the submitter. Saving a decision still sends
  nothing, imported pitches never get an automatic email, and private review notes are
  never sent. The preview says when an imported address was not verified and when the
  other decision email was already sent. Each pitch shows a sending, sent, not sent, or
  may-have-been-sent record for each email. Send-once keys stop a retry or a repeated
  decision from sending an email twice. A refused email can be retried; an email whose
  delivery is unknown is retried only after staff confirm that they checked the Email log.
  Operators choose automatic or manual receipts and edit the wording of all three
  emails. A send is refused if the wording changed after its preview, and a settings
  save is refused if another operator saved first.

- Session pitches can refresh from one approved Airtable table. An operator saves the base,
  table, optional view, field names and an optional automatic refresh (every 15 or 60
  minutes, off by default). Staff choose **Refresh from Airtable**. New records with a ticked
  consent box become private pitches; unchanged records change nothing; a changed record
  updates the proposal text, keeps its decision, notes and drafts, and shows **Updated in
  Airtable**. Removed records are flagged, never deleted. Each run shows its counts, skip
  reasons and last error to staff and writes an audit row. The token is the
  `AIRTABLE_API_TOKEN` managed secret, bound only with `EVENT_AIRTABLE_ENABLED=true`. ADR 0005
  brings Airtable into scope for pitch intake only.

- Staff can import speakers, sessions and organizations from a CSV file on the new
  **Import records** page. Staff map the file's columns, read a preview that lists each
  row as new, update, no change or error, and confirm the import. The confirm carries the
  preview's digest, so a changed file is refused. Every new record is written as a draft:
  a speaker in draft status, a session or organization that shows once staff publish it. A
  change to a published speaker is queued for review on the Speakers page and does not go
  live until staff apply it. The import sends no email or invitation. A stable reference
  per row, or without one the name or the title and day, makes a re-import idempotent, and
  a three-way merge per mapped field keeps staff edits and never writes an unmapped field.
  A row with no earlier import is matched to a record that already has its slug or session
  ID, so an import does not make a second copy of a record typed in an editor. Rows go
  through the editors' own validators, sessions link speakers by external ID or slug, and
  each import writes an `admin_logs` row before its first record write. New endpoint
  `importRecordsCsv`; new server-only collection `record_imports`, which keeps a digest of
  each imported value, not the value.

- Announcement email. On the Announcements page, staff write a subject, a plain-text message,
  and an optional button, pick registered attendees, approved attendees, or speakers, preview
  the branded email with the recipient count, send a test to themselves, and confirm the count
  to send. The server picks the audience from account records, refuses a send that no longer
  matches the preview, and sends 200 recipients per provider batch call with a send-once key
  each, so a continued send never mails anyone twice. A send history lists counts and failed
  addresses, and a past send can be loaded as a new draft (#201, #202, #203).
- Announcements use their own Postmark broadcast stream, checked through the Postmark API
  before every chunk, never the transactional stream. Every announcement has a one-click
  unsubscribe link in one of two modes: Postmark-managed, the default, or Custom, the site's
  signed link with `List-Unsubscribe` headers, for clients on another email provider. An opt-out is honored by every later send, and staff can restore an address on
  request. The webhook relay is refused until it has a batch and unsubscribe contract (#490).
- Staff can retry the addresses an announcement send could not reach because the email
  provider was down or busy. The retry is a new send, previewed and confirmed, and each send
  can be retried once. The history says when its failed address list is cut short. A send
  continued after a lost progress save still counts and offers the addresses that failed
  before (#202).
- A correctly signed unsubscribe is never rate limited, so one-click opt-outs that mail
  providers and link scanners send from shared addresses are all recorded. The email log
  stores each announcement with an inert unsubscribe link in place of the recipient's live
  one (#490).

- Speaker reminders. Staff select accepted speakers, alone or as a group such as
  **Materials missing**, preview the exact email each one gets, confirm the recipient
  count, and send through the event's email provider. A message names only what the
  speaker still owes (biography, headshot, session description, materials), by the same
  rule as the speaker's own next steps list. A double click or a retry sends nothing more,
  a speaker gets at most one reminder in 24 hours, each row shows when the speaker was
  last reminded, and each send is in the admin log. Staff can edit the reminder wording,
  and the server refuses an unknown token at save and a send whose wording, recipients or
  messages changed after the preview. A reminder the provider may have accepted counts for
  the 24-hour limit and is reported as unconfirmed. The readiness list exports as CSV for an organizer's own mailing tool
  (#332). A historical demo refuses the send.

- A **Data export** page in the admin panel (System group). Staff export sessions,
  speakers, and organizations as CSV files; operators also export ticket orders and
  admissions, and download the event data package: one zip with a JSON file per record
  type, CSV files, a versioned `manifest.json` with record counts and checksums, and a
  README on formats, links between files, and personal data. The package holds live
  records only, with hidden ones marked, and leaves out the admin allowlist,
  credentials, drafts, the audit log, and raw provider records,
  and staff notes on pitches go only when the operator includes them. Every export
  writes its admin log entry before the file is sent. `scripts/export-event-package.cjs`
  builds the same package for a large event and checks a saved one with `--verify`.
  The new runbook `docs/operator/archive-handoff.md` covers the handoff, a Firebase
  managed export, Storage files, retention, and a read-only past site (#329).

- A call for sessions can use an external form, such as Airtable, instead of this site's
  form. Operators save its https address with the call. `/pitch` then links to it while the
  call is open, and native submission is refused so one call has one queue. The home page
  lead shows a **Pitch a session** action while any call is open. The CSV import reads
  Airtable exports: a ticked checkbox counts as consent, and extra view columns are ignored.

- Native Stripe ticket commerce, default closed until an operator publishes a
  reviewed catalog. Verified purchasers receive server-priced, atomic reservations
  with recoverable hosted Checkout; free and comp orders create one admission per
  attendee. The existing webhook/sync queue reconciles merchant-scoped payments,
  refunds, expiry, and disputes without duplicating seats or restoring cancelled
  admission. ADR 0004 records the merchant, capacity, access, retention, and separate
  launch decisions (#483, #325).

- Native Stripe ticket selection, verified purchaser checkout recovery/status, and claimed-attendee
  printable tickets. Header and home registration actions select `/tickets` from the public Stripe
  catalog while preserving other providers' configured external registration. Unknown responses,
  reloads, cross-device recovery, and declined cards reuse the existing purchase; return redirects
  never grant admission (#483).
- Organizer Stripe catalog, sales pause/reopen, paginated order and admission filters, attendee
  correction, complimentary admission, cancellation, check-in/correction, confirmation resend,
  reconciliation, refund admission allocation, disputes, and audit views. Review dialogs state the
  affected tickets, reason, money, and admission consequences. Money refunds remain in the
  organizer's Stripe Dashboard, and cancelled/refunded seats are not restocked (#483).
- A Stripe launch and support runbook covering merchant ownership, scoped credentials and rotation,
  snapshot webhook verification, test/live readiness, incident rollback, support, and separate
  retention decisions. Synthetic unit/browser evidence is distinguished from the separately
  authorized, unrun real Stripe rehearsal. Embedded payment collection (#325) and limited-access
  pass entitlements (#326) remain follow-on work.
- Account view switching for users with multiple attendee, speaker or admin roles. The selected
  view stays in the browser session, and multi-role admins can open Manage event from their
  attendee or speaker dashboard. Phone controls support browsers without native dialogs (#340).
- A branded `/pitch` form with live deadline, verified sign-in, review consent, preserved entries,
  and safe retries. The private staff queue supports notes, decisions, review conflicts,
  reviewed external-form CSV import and filtered export without private notes. A separate
  confirmed action converts accepted proposals into hidden session drafts and unapproved
  speakers, once only. Decisions and conversion send no notifications (#323).

- Private session pitch APIs for verified accounts, without a ticket requirement. Operators open
  or close intake through `config/pitch_call`; staff review proposals with status and revision
  checks. Account-scoped retry keys and atomic rate limits prevent duplicate or excessive writes.
  Firestore rules keep pitches and notes private, and rate-limit records are server-only. Reviews
  are audited but do not publish sessions, grant roles or send mail. Pitches retain the captured
  uid and email after account deletion; deployments must define retention before opening intake
  (#322).
- Site-wide announcements for staff and operators. Each record has plain-text content, a notice or
  urgent level, a required start and end time, and an optional safe web link. Saving is live at
  once. The public shell shows every active announcement on every route, rechecks the window while
  the page stays open, and remembers each dismissal in that browser. The server sanitizes text and
  links before writing, the browser sanitizes them again before rendering, and only the audited
  `saveAnnouncement` and `deleteAnnouncement` endpoints can change the public store (#199).
- Change requests, off by default behind the `changeRequests` feature flag. With the flag on, a
  signed-in visitor can select **Request a change** in the footer, and staff can send one from the
  new Change requests page under Operations. Both reach one store through `submitChangeRequest`,
  which takes the sender from the ID token, refuses every request while the flag is off, and
  allows 5 requests per account in 15 minutes. The page lists the requests newest first with a
  status filter kept in the address, moves each one through New, In progress, Done, or Declined,
  and removes a request and its text outright. Every request, status change, and removal commits
  with its admin log row, which never holds the text. Only admins read the store, and deleting an
  account deletes its change requests (#188).
- Bulk material download and coverage on the Materials page, for staff and operators. One ruled table lists
  the materials for every session, hidden sessions included, up to 2,000 (past that it says so), with session
  and review filters and sortable columns that state their order in words. Each file row has **Download** and
  a checkbox; **Download as archive** saves the selected files as `session-materials.zip`, one folder per
  session, at most 50 files and 9 MB (the platform stops a streamed response at 10 MB). The archive is not a
  signed URL, which the issue named: Signing needs an IAM grant a fresh client project lacks, so the new
  staff-tier `downloadSessionMaterialsArchive` endpoint builds a stored zip with `yazl` and streams it through
  the function, as the single-file download already does. No link to a file is written anywhere. The server
  writes one admin log entry per file before the first byte and refuses the archive without them, and a
  transfer that fails part way saves nothing. A **Coverage** panel names the sessions and speakers with no
  materials, from the same list the table shows: A pending or approved material counts, and only published
  sessions with a speaker who is not removed are counted. The new `listAllSessionMaterials` endpoint reads the
  list (#189).
- The timeline editor, under Content, for staff and operators, and the past editions on the home
  page. Each timeline entry is a year, a title, and an optional description. The list shows the
  entries oldest first with each state in words, and the editor saves a draft or saves and
  publishes through `cmsPublish`. The home page's History section draws its own blocks, then the
  published entries as an ordered list, oldest first, with the year beside each title and no
  counter. The site subscribes to `cmsTimeline` at runtime, so an entry published from the admin
  appears on an open home page with no rebuild, and a new `timelineData.js` snapshot draws the
  list on first paint, before any listener answers. The content save checks each field: a year that is not a whole
  number from 1900 to 2100, a title that is not text on one line, a description longer than 600
  characters, or a field the entry does not store is refused with the field named, and nothing is
  written. The demo carries two fictional past editions (#194).
- A page for each sponsor at `/sponsors/<slug>`, with the logo, the name, the description as the
  standfirst, the tier as a term and its description, and the link to the sponsor's website. The
  slug is the organization's document id, set once from its name in the editor, so the address
  is unique by construction: a second organization claiming the same slug is refused with a 409
  that names it when it is saved, not when it is published, and deleting an organization frees
  it. The tier line above the name is gone, and the About section draws only when there is a
  biography, so the description no longer prints twice. A new `sponsor_package` block type
  (name, price, limit, and what the package includes) draws on the Sponsors page, in a
  Sponsorship packages section the seed adds after the logo wall and leaves empty until an
  operator adds a package. The demo carries three illustrative packages (#193).
- The organizations editor, under Content, for staff and operators: a table of the organizations in
  the order the Sponsors page draws them, with each state in words, and an editor for the name,
  tier, order, logo, website, and description. Publishing goes through `cmsPublish`, as every
  other editor does. The content save now checks each organization field's type and length: a
  name that is not text, an order that is not a number, a website that does not start with
  `http://` or `https://`, or a logo path that leaves the site's own files (a web address, a
  leading `/`, or `..`) is refused with the field named, and nothing is written. The server does
  not check that the logo file exists. The public site still drops a malformed organization that
  reaches the collection another way (#192).
- The updates editor, under Content, for staff and operators: a list of every update on the site's
  Updates page with its state in the admin's three words, its date on the event's clock, and
  whether it is pinned or hidden, and an editor for the title, the text, the date, the pin, and
  whether the update shows. Save writes a draft through `cmsSaveUpdate`, and **Save and publish**
  then calls `cmsPublish`, as every other editor does. The date is display scheduling only: a date
  in the future never holds a publish back. A new update's id is made in the browser once per
  form, so a retry after a failed publish rewrites the same draft. An update's picture and content
  blocks are kept as they are on every save (#190).
- An update category and a featured flag. `cmsSaveUpdate` takes `category` (null, or one line of
  1 to 24 characters once trimmed, stored trimmed) and `featured` (a boolean), and refuses a bad
  value by field name; both are optional on the wire and always stored. The rule lives in
  `shared/update` (`validUpdateCategory`, `UPDATE_CATEGORY_MAX`), which the server and the Updates
  page both read. The editor has a Category field that suggests the categories in use and a
  Feature checkbox, and the list shows both. The Updates page sets a category as a plain tag
  beside the title and opens with the first featured update in the feed's order under its own
  Featured head, with a dateline and a standfirst. The demo updates carry four categories and one
  featured update (#191).
- Version history, under Content, for staff and operators. Pick a collection and a record to read
  every version the record has had, newest first: the time of the publish on the event's clock,
  the account that published it, and a table of each field that changed, with its value before
  and after. Versions cannot be changed or restored. Every stored value shows as text.
  `cmsGetVersionHistory` now sends named fields only. Each entry holds `id`, `docPath`,
  `revision`, `visible`, `publishedAt` in milliseconds, `publishedBy`, `publishedByUid`,
  `previousRevision`, and `changes`: each changed field path with its value before and after, a
  time as milliseconds, at most 50, with `moreChanges` counting the rest. The server compares
  each version with the one before it at no extra read. The stored field snapshot is no longer
  sent (#195).
- An editor tour in the admin panel. On a first visit a short tour opens above the page: a
  welcome that names the three record words, one step for each rail group the account's tier can
  open, and a step on the public edit links. **Next**, **Back**, **End tour** and the Escape key
  work at every step, and each step's heading takes the focus. It is a panel, not an overlay, so
  the page stays usable. The browser remembers the end per account; **Take the tour** at the foot
  of the rail opens it again. The tour is its own lazy chunk (#198).
- Section edit links on the public site. While an admin is signed in, each section a page draws
  shows **Edit section** beside its heading (after the content where the heading is for screen
  readers only), and the link opens that section's blocks in the admin panel. Visitors and
  signed-in accounts that are not admins see nothing. The link reads the admin probe only and
  imports nothing from the admin, and a bundle test holds that line. No endpoint, rule or stored
  field changed (#198).
- Unpublished changes, under Content, for staff and operators: every page, content block, session,
  organization, update, and timeline entry that is saved and not yet on the site, in one ruled
  table per collection with its state, when it was saved, and by whom. **Publish all** and a
  publish per table call `cmsPublish`; a table's button waits while the list cannot be refreshed,
  so a stale row is never published twice. Under the tables, **Recent publishes** lists the last 10
  publish runs and the 20 newest runs still marked Failed, with **Resume publish** on a failed
  run. A banner above every other admin page states the same count in one sentence and links to
  the page. The banner and the page read one live source, the dirty drafts of each collection,
  never the publish run rows, so they always agree. No endpoint or rule changed; one composite
  index on `cmsPublishQueue` (`status`, `requestedAt` descending) orders the failed runs (#196).
- The email log, under Operations, for staff and operators: every message the site sent, newest
  first, in a ruled table with the recipient, the subject, the kind of message, and its state as a
  word. Search looks in the recipient and the subject across the 500 most recent messages at a
  time; the source and status filters stay in the page address, and the search text never does.
  A preview opens the stored body in an empty sandboxed frame under a content policy that blocks
  script, remote images, and every other fetch, with every link shown as its words only, so opening
  a message or clicking in it sends nothing to any other site. HTML that cannot be shown safely is
  replaced by the plain text version. Sign-in codes and speaker invitations still store no body. Two staff-tier endpoints,
  `listSentEmails` and `getSentEmail`, are the only readers of `sent_emails`, whose rules stay
  closed to every browser; each preview read is recorded in the admin log by account and record
  only (#183).
- `docs/adr/0003-optional-google-calendar-sync.md`, the proposed decision record for the optional
  Google Calendar sync of saved sessions (#177). It supersedes the one row of ADR 0001 §9 that
  removed the feature, names the client's own Google Cloud project as the owner of the consent
  screen and the OAuth client, picks the `calendar.app.created` scope, adds no secret, and says
  how the `calendarSync` flag behaves when a client has not finished the Google setup: the `.ics`
  download stays and nothing is written. The record is proposed, not accepted, and the flag stays
  off. The documentation site lists it under Decisions.
- Two admin tiers. An admin account is an operator or a staff member. Operators keep branding,
  feature flags, access, and the deployment settings; staff run content, the schedule, speakers,
  attendees, media, materials, and the operations pages. `config/bootstrap.adminEmails` keeps
  its meaning as the operator list, so every existing deployment keeps full access with no
  migration, and `config/bootstrap.staffEmails` is the new staff list. The database rules, the
  server's admin gate (`requireAdmin` takes a `tier` option and defaults to operator), and the
  admin rail all read the same two lists: the rail shows only the sections the signed-in tier can
  open and refuses the route of any other. Event settings admit staff; the sender block and the
  social sharing image are shown read-only to staff, and a staff save that would change either is
  refused by name. Branding is the operator's in the media library too: an upload into
  `branding/`, and a delete or relabel of a branding asset or of any asset a theme slot or the
  social sharing image uses, is refused for staff, and the Branding drawer is read-only for them. `init-event.cjs` takes
  `--staff` beside `--admin`; a re-run never removes a grant made in the admin and never puts back
  an address removed there, because only `--admin` and `--staff` add on a re-run.
- The Access page, under System, for operators: a ruled table of every admin account with its tier
  word. An operator grants staff or operator access to a new address, changes a tier, or removes
  access, and every change asks for a confirmation first, is written by the server with the
  address lowercased, and is recorded in the admin log. The server refuses a change that would
  leave the deployment with no operator, including an operator removing their own last grant.
- `getEventStats`, a staff-tier endpoint for the admin overview (#178). It answers the event's
  figures as server aggregates: accounts by registration status and completed profiles, ticket
  records by status, speakers by pipeline status, records on the site and records with unpublished
  changes for each content collection, and unresolved errors. Every figure is a Firestore
  `count()`, so no document leaves the database. A caller who is not an admin is refused.
- The admin overview (#179). `/admin` now opens on **Overview**, the first item on the rail, above
  the four groups and with no folio. It prints the endpoint's figures as sentences, each number in
  the data face beside the words that say what it counts, with the time they were read on the
  event's clock. **Refresh figures** counts again; while it runs it says so and ignores another
  press. A failed first read shows the server's words and no figures; a failed refresh keeps the
  figures and says when they were read. Staff and operators both open it.
- Milestones and a registration goal in the event settings (#180). `config/event.milestones` holds
  up to 20 named dates and `config/event.registration.goal` a whole number of approved attendees;
  the shared schema refuses anything else by field, and staff can save both. The Event page edits
  them in a **Milestones** panel and a **Registration goal** field, and says that anyone can read
  them. The overview lists the milestones in date order with the days left, sets the approved
  count against the goal as a sentence and a bar, and shows nothing when neither is set.
- The registration funnel and content readiness panels on the overview (#181). The funnel states
  accounts, then ticketed or approved, then approved, each as a number of all accounts beside a
  native progress bar, with revoked accounts named beside it; `getEventStats` sums the stages on the
  server. The readiness table lists, for pages, content blocks, sessions, organizations, the
  timeline, and updates, the records on the site and the records with unpublished changes. Both
  state zero in words: "No one has signed up yet." and "Nothing is on the site yet."
- A **Most saved** panel on the admin Sessions page (#182). It ranks sessions by the public
  bookmark counts, most saved first, in a scrolling ruled table with the session (a link to its
  editor), its day heading, and the count. It says how many sessions on the site have no saves,
  says "No session has been saved yet." when none has, says so when saving sessions is switched
  off, and keeps the last counts under a notice if the listener fails. `useBookmarkCounts` now
  also answers `ready` and `error`.
- Attendee export (#184). The Attendees page saves the rows on screen as a CSV file through the
  staff-tier `exportAttendees` endpoint. The file carries exactly the approved field set: name,
  email, organization, role, registration status, badges, past attendance, social handles, and
  profile visibility. A cell that a spreadsheet would run as a formula starts with an apostrophe.
  Every export writes an `admin_logs` row with the actor, the row count, the status filter, and
  whether a search was used, never the search text; the server refuses the file when that row
  cannot be written, and keeps no copy of it.
- Attendee records and a guarded account delete (#185). **Edit record** on an Attendees row opens
  the organizer-owned past attendance list, saved through the staff-tier `updateAttendee`
  endpoint; the rules deny the field to every client, its owner included. The same panel deletes
  an account through `deleteAttendee`: one transaction checks that the account is not the
  caller's, not an admin's, and not linked to a speaker, then removes the account, its directory
  profile, and its schedule share, releases its ticket claims, and writes the audit row. The
  sign-in, saved sessions, notes, and profile photos are cleared after it, and a part-way delete
  keeps a "Try the delete again" action that resumes it. Approve and revoke are unchanged.

- A `fact` block for a fact that is not a number (#234): The term, the fact itself, and one
  optional line under it. It renders through the new definition list device, a real `<dl>` ruled
  between pairs, and it asks for none of the evidence parts a statistic must carry. The home page's
  key facts now seed as three facts (when, where, who) with the dates and the venue taken from the
  event settings; the stat block's six-part contract is unchanged, and a statistic can still open a
  card. A `quote` block renders a quoted sentence and its attribution through the new pull quote
  device, whose sentence is Zine's handwritten callout in every style and whose frame each style
  remaps. Both blocks are in the admin palette with a hint under each field.
- Four more devices of the design vocabulary's second wave, each with a tier 3 contract every
  site style remaps and a figure in the specimen book: a timeline (an ordered list on the same
  spine the updates feed draws, dated by real dates), a ruled table (a real table with row rules,
  tabular figures, a horizontal scroll region at narrow widths, and a sortable head whose button
  sorts while the column carries `aria-sort`), a progress device (a
  native `<progress>` with "3 of 5 tasks done" stated beside it, never a ring), and a notice bar (a
  ruled band with a level as a word and a rule weight, `status` or `alert`, with a dismiss control
  remembered per browser).
- The rest of the second wave's devices: a dropzone (a ruled region around a real file input, with a
  stated progress line and a sent list with a state word per file), a repeater (rows a person adds
  and removes, each field labelled, focus following the change), an avatar (square on the brand
  radius, the initial in the heading face; the attendee photo now draws through it), a count and a
  figure sentence (figures in tabular numerals with their label, in place of a badge or a tile), a
  legend (one line at the head of a list), a session state marker (a word with an ink change and a
  rule; a finished session takes the back-issue ink), a standfirst, a byline and a dateline, and the
  long read opening (a drop cap, a standfirst, or plain, on the first paragraph of a Long read page).
  Each has a tier 3 contract, a rule set, a specimen, and a remap in the styles whose story differs.
- Five option groups on every site style, under Advanced: Long read opening, Quote device,
  Directory style, Section boundary and Table rules. A group remaps tokens the style already
  declares, and a choice may now move a component face too, which is how Zine's toner-block quote
  drops the script face. The updates feed's spine and the speaker shelf's rule read the new
  `timeline` and `directory` contracts, so the option reaches them.
- The tabs and the segmented control take an unavailable state. An unavailable tab or segment stays
  in its row with `aria-disabled`, so the arrow keys can land on it and a reader hears why; it opens
  nothing and is never chosen, and the tests prove it.
- A specimen book at `/specimen`: every device the system has, drawn in the site style and display
  mode the page is set to, with the component file and the tier 3 contract beside each one.
  Thirteen sections cover type, colour, rules and spacing, layout, headers, editorial devices,
  illustrations, sessions and schedule, directories, controls, inputs, feedback and print. The
  event content on the page — names, days, rooms, sessions, speakers — comes from the committed
  synthetic snapshot; the words inside the control examples are written for the book. The route
  ships in the demo build and in a development server and never in a client production build, it
  is `noindex`, and the sitemap builder refuses to list it. `scripts/dev/capture-specimen.mjs` writes one full-page capture per
  style, mode and width. The record is `docs/plans/2026-09-10-design-vocabulary-expansion.md` §7.
- The specimen book's layout section: the two page widths with the value each one resolves to in
  the style on screen, the margin column, and the composed first screen the home page opens on.
- Every shared control has an entry in the specimen book, and each one accounts for all ten
  interaction states — it draws the states it has and says which ones it does not have, and why.
  A state that is missing looks the same as a state somebody decided against, and only one of
  those is a defect.
- Event settings has a Social accounts panel. An operator adds, edits, and removes the event's own
  accounts there: A service name, an optional handle, and a link. The site footer lists them, and
  so does the footer of every built-in email: A link per service in the formatted copy, and one
  "Service: address" line per account in the plain-text copy. An event with no account gets no
  row and no blank line. The form and the server both refuse a link that is not an absolute
  `http://` or `https://` address, and each names the field; the event settings form no longer
  lets the browser's own check stop a save before the form can mark the field. `init-event` asks
  for the accounts as `service=link` pairs and asks again for a pair the schema would refuse. The
  shared event schema now validates the `legal` and `social` blocks and refuses an unknown field
  in either by name. The email footer drops a stored link that fails the same check, as the site
  footer already did (#231).
- The web manifest lists two raster app icons, 192 and 512 pixels square, so Chrome and Android can
  install the site. When the square icon slot holds an uploaded square PNG of 512 to 4096 pixels,
  the site publisher and the deploy build resample it to both sizes. Any other slot value ships
  neutral placeholder icons drawn from the default mark, and the job log names the reason. The
  placeholders are listed as `any maskable`; an uploaded icon is listed as `any`, because its safe
  zone is unknown. The manifest no longer lists the SVG mark or favicon. The deploy build reads the
  upload over its public download URL (`--storage-bucket`), so it needs no credentials. A PNG
  decoder and resampler in `scripts/lib/png.cjs` use only `node:zlib`, so no new dependency ships.
  The Branding page hint for the square icon states the rule: a square PNG from 512 to 4096 pixels
  on a side also becomes the app icon. An end-to-end test asks Chromium whether the default site is
  installable (#218).

### Fixed

- Pages can read image display-size manifests from Storage. Each client deploy sets the Storage bucket's
  CORS rule to the site's allowed origins, so the browser uses the smaller copies in place of the
  full original (#1128).
- Homepage hero-image edits keep save and publish feedback visible when the draft listener updates.
  Branding edits the visible image used by Home, and local URL/alt changes warn before navigation
  or reload. A failed save keeps edits dirty until the draft is confirmed (#726).
- Attendee email addresses, speaker invitation details and version record names stay readable
  in full, including unpublished or removed records without an editor link (#855).
- Clients see confirmed build progress with a step count and native progress bar, a clear
  explanation when a build starts again, and slow-step wording. Finished builds stop refreshing;
  failed builds refresh every 30 seconds to notice recovery. Operator-only details stay private (#617).
- Ticket order actions name their record, and ticket settings and promo-code saves have distinct
  screen-reader names. Console review hides the active form's opener and names result refreshes
  separately from the page refresh; Cancel returns focus to the opener (#737).
- Function deploys recover from a successful Firebase exit that leaves quota-limited creates
  unfinished. Three guarded attempts use fresh complete inventories and wait 105 seconds between
  attempts. Partial bootstraps cannot reuse full-deploy force; other errors still stop (#827).
- Email event dates use readable calendar dates, such as March 12, 2027,
  and keep the configured day regardless of the server's timezone (#818).
- Deployment smoke requests have a 10-second deadline and retry a transient
  GET/OPTIONS failure once. Persistent and deterministic failures still stop
  the workflow (#817).
- Function deployment logs record each deployed function's runtime account and
  secret binding names from the complete inventory, without secret values or
  extra cloud reads (#816).
- A completed site reaches ready when an Owner email cannot be delivered.
  The build records the notice failure and does not repeat the attempt (#820).
- Both Auth lifecycle triggers run as the compute service account, with per-secret
  access prepared before deployment. Automated deploys set
  `EVENT_COMPUTE_SERVICE_ACCOUNT`; manual deploys must set it in the target
  Functions env file. The deploy identity keeps App Engine actAs for Firebase's
  permission check (#805).
- Function deployments accept retry upgrades through targeted deploys while
  retaining safeguards against deletion, trigger changes and selector collisions.

- External self-service ticket lookups share persistent limits of five attempts per
  account per fixed minute and 100 attempts per deployment per fixed hour. Refusals
  return a retry time, and an unavailable budget stops the lookup before contacting
  the provider. Manual ticket lookups, webhooks and reconciliation keep their existing
  paths (#574).

- Speaker photo uploads reserve a non-expiring budget before storage and stop after
  100 attempts per speaker, including administrator uploads. Failed or ambiguous saves
  consume reservations, and deleting photos leaves the budget in place. Operators
  must audit abandoned objects before resetting a budget (#573).

- Ticket-based grants read the live automatic-approval setting in the same transaction
  as the grant. Turning automatic approval off reconciles existing ticket-derived
  approvals back to `ticketed` for staff review, preserving valid tickets, explicit
  admin approvals, and terminal revocations. The new `onApprovalPolicyWritten` trigger
  handles retries and delayed policy events (#570).

- Public schedule PDFs share one build and reuse it for up to 60 seconds, including
  concurrent requests. A failed speaker read now rejects the build; failed builds use
  the same refresh cooldown. Builds read only referenced speakers and refuse more than
  1,000 visible sessions or 2,000 referenced speakers. Schedule and speaker edits can
  take up to 60 seconds to appear (#568).

- Eventbrite reconciles every authenticated notification, including repeated bodies
  that accompany a later refund or cancellation. Notifications for an order still
  share one pending queue row, while each receipt gets its own identifier (#567).

- Public Stripe checkouts cap cumulative free tickets per event and verified purchaser
  email at the smaller of 20 and the catalog's per-order limit. Free recipient addresses
  receive one allocation per event across public orders. Mixed paid orders use the same
  budget, which persists across hourly resets, refunds, and account recreation. Retries
  and audited organizer comps keep their existing behavior (#566).

- Reduced motion now disables transitions, so hiding the admin menu changes its
  width immediately instead of starting a short width transition.

- Refunded and cancelled tickets keep their stored status when a delayed order lookup,
  provider sync or CSV import reports them as valid or awaiting information (#563).
  A concurrent refund also survives a transaction retry.

- Public profile updates retry after transient failures. Deleting an Auth account
  directly removes its public profile and shared schedule, including when a previous
  cleanup attempt already removed the account document (#562).

- Firebase Hosting pages deny iframe embedding to protect admin actions from
  clickjacking, including entry through `/index.html` and later navigation to admin
  routes. The framing policy also applies to public pages (#561).

- The event hero no longer puts its title, intro or buttons on the photograph. From 640px
  up, the copy has its own column and the photograph fills the rest, in every site style.
  The column is at least 22rem or half the hero, so a style that asks for a wide
  photograph gets a narrower one instead. From 640px up the title size is capped at a share
  of the column's width, so a long word such as "Neighborhood" fits its line instead of
  breaking at a letter. The veil now softens only the photograph's
  leading edge. The NC Local composition keeps its half-and-half layout (#345).

- The event hero's title, dateline, intro and buttons no longer start at the hero band's
  coloured left edge. A new `--hero-inset-inline` token insets the copy from 0.75rem on
  phones to 2.5rem on wide screens, on Home and the Program page, with or without a
  photograph. On phones the copy also keeps that inset from the right edge. An audit of the
  public pages in all six styles found no other coloured section whose text touches its
  edge (#478).

- The speaker reminder wording version now names the wording that is actually sent. Saved
  wording that fails its token check is sent as the shipped copy, so its version is now the
  shipped version, not the digest of the saved text. A saved field left blank takes the
  shipped field, and the version now covers that field too (#518).

- A speaker reminder send now refuses shipped wording that changed after its preview. When no
  wording is saved, the preview's wording version is `shipped:` and a digest of the shipped
  subject and bodies. It used to be the fixed value `shipped`, so a deploy that changed the
  shipped copy between a preview and a send could send wording nobody read (#518).

- The Functions deploy step now fails when a Function is not deployed. After a quota error
  (HTTP 429) on a create, `firebase-tools` 15.22.4 can exit 0 before the create is done, with
  no summary. Run 39329645906 reported success while `downloadEventPackage` did not exist.
  `scripts/deploy-functions.cjs` now reads the complete inventory after the full deploy and
  names each local Function that is not there in each of its regions. The deploy runbook says
  what to do on a quota error: run the deploy again; unchanged Functions are skipped.

- A delivery, bounce or opt-out event that reaches the email webhook before the site has
  recorded the message is no longer lost. For 15 minutes after the event the webhook
  answers 503, so Postmark sends it again; an older event for an unknown message is
  acknowledged and dropped.
- A Functions deploy no longer stops when a change adds a retry-enabled event handler to an
  existing client deployment. The deploy script reads the complete Functions inventory, finds
  the local retry handlers that it does not hold, and creates only those with a targeted
  `--force` deploy. The full deploy then runs without `--force`. The script deploys nothing when
  the inventory or local discovery fails, or when a targeted selector would reach any other
  Function (demo deploy run 39318358467, `onTicketOrderConfirmation`).

- The documentation site's page description decodes each entity once, so a
  paragraph that shows "&lt;b&gt;" no longer gets "<b>" in its description.
  An HTML comment that forms again when an inner comment is removed is also
  removed, instead of showing on the page as text.

- The plain-text body of an email decodes each entity in the postal address
  once. Before, "&amp;lt;" became "<" instead of "&lt;". Tag removal is now
  one linear scan, so a long run of unclosed `<` no longer takes seconds.

- The required rich-text check now scans a value once. An unclosed `<hr`
  or `<` repeated through a long value made the old tag patterns rescan to
  the end from every bracket; 50,000 characters took most of a second in
  the editor and in the CMS publish check.

- Every email address check now uses one shared pattern that does not
  backtrack. The old pattern took seconds on a long, dot-heavy value, and the
  OTP sign-in endpoint accepts that value from anyone. Config, speaker,
  ticket, and admin checks accept the same addresses as before.

- Eventbrite deliveries are no longer refused for a missing HMAC header. Eventbrite does not
  sign webhooks, so every real delivery got a 401. The webhook URL now carries the shared secret
  (`?token=`), compared in constant time; a missing or wrong secret still gets a 401.
  `TICKETING_WEBHOOK_SECRET` must be at least 32 random characters. A shorter or missing secret
  refuses every delivery and stops registration; claim, verify, sync, and status keep working. The
  function reads only an order id from an `api_url` on Eventbrite's own API host, in the order,
  event-order, or attendee form, and fetches the order from the API, so a delivery body cannot
  supply ticket data. An authenticated delivery it cannot read gets 200 and is ignored. An attendee
  delivery whose attendee the API cannot return yet gets 500, so Eventbrite retries it. Errors and script output never print the secret. Run
  `scripts/register-ticketing-webhook.cjs` again after deploy and delete the old webhook it names.
  Sandbox confirmation is still open under #79 (#356).

- Eventbrite refunds now reach the sync queue. The webhook registration sends every action the
  Eventbrite adapter handles, `order.refunded` included. The adapter now publishes that list, and
  the operator script reads it instead of keeping its own shorter list. An existing subscription
  that lacks an action is not reused. The script reads every page of the webhook list, creates a
  complete subscription when none exists, and names every other subscription at the endpoint so
  the operator can delete it (#357).

- A hero button or link group item that leads to a section switched off on Settings → Features
  (schedule, speakers, sponsors, attendees, updates) is no longer shown on the public site. It led
  to a "doesn't have a public schedule" page. The Content editor warns under the destination when
  a link leads to a section that is off; the save still succeeds, and the link returns when the
  feature is switched on. The warning is announced to screen readers as it appears.
- A hero button or link group item that leads to a hidden page, or to an address no page has, is no
  longer shown on the public site. It led to the 404 page, and a fresh site now seeds three pages
  hidden. The Content editor warns the same way.
- The home page body no longer draws the seeded **Footer links** section under its own heading.
  The site footer now shows those links on every page, one list per group.
- **Call settings saved.** now appears after an operator saves the call for sessions, and the
  save button keeps focus. The panel used to remount when the saved values came back, which
  dropped the message. The panel description no longer wraps one word onto a second line, and
  the filter and search fields on **Session pitches** share one input baseline at wide widths
  (#476).

- With the Stripe provider, the header and the home lead show **Get tickets** only after an
  operator publishes the catalog. Before that, the action led to "Ticket sales are not
  configured". A published catalog keeps the action while sales are paused or closed, so a
  visitor can read when sales open. The header checks again on a page change and when the tab
  becomes visible, at most every 30 seconds. Eventbrite, manual and none are unchanged.
- After **Reopen new sales** or a sales pause, an unedited catalog editor loads the new saved
  catalog. It no longer warns about unsaved edits that do not exist, and its next save keeps
  the new sales state. A status line says the editor now shows the current saved catalog.
  Real unsaved edits still keep the warning and the reload.
- With no tickets chosen, `/tickets` asks for a ticket choice and its submit reads
  **Continue**. It no longer says "No payment is required" or offers **Reserve tickets**.
  Choosing a ticket clears the empty-cart error.
- The client onboarding guide lists the native Stripe provider. Its ticketing step points at
  the Stripe operator runbook and the setup checklist.
- Sent-email audit rows now expire 90 days after they were sent. The existing scheduled maintenance
  function deletes older `sent_emails` rows in bounded batches, and the Email log and onboarding
  guide state the period before an operator or client relies on the log (#268).
- The speaker and session editors now return to their own list after a delete or **Cancel**, and
  a new speaker opens its own editor. They went to the admin index, which is now the Overview,
  because a relative link from an editor resolved against the admin layout, not the list.
- The second wave's devices, after an adversarial review of the branch. The ruled table's scroll
  region carries its own overflow, so a wide table scrolls inside it and the page never scrolls
  sideways; the head no longer claims to stick, because a head pinned inside a region that scrolls
  only sideways pins to nothing. A notice bar keys its dismissal to the notice it is showing now, so
  a new or urgent notice in the same slot shows after an earlier one was dismissed, and it hands
  focus to the main landmark rather than the body. One pull quote per page is enforced at render:
  the first quote block in reading order is the pull quote and any later one is set as a plain
  quotation, and every site style draws quotation marks (the large opening mark or an inline pair).
  An unavailable tab or segment holds the row's one tab stop while it has focus, takes a dashed rule
  a sighted reader sees, and shows its reason under the row while it has focus or the pointer. The
  dropzone says it is busy while files go, announces its progress and its sent list through one
  status region, draws the strong rule in the danger ink on a refusal, and invites the drop in one
  sentence with the control's own label beside it. The repeater keeps its add control at the cap,
  unavailable and named with the limit. Zine's urgent notice doubles the rule and Zine's and Atlas's
  dropzone widens it while a file is held over it, so neither state is colour alone. An update's
  dateline is formatted on the event's clock, not the reader's. The home page's seeded When fact
  reads the dates live from the event settings for as long as it is still the seed's.
- Upgrading a launched site to the fact block (#234) no longer states the venue twice or publishes a
  new placeholder onto the home page: a seeded replacement is withheld while the blocks it replaces
  survive as the client's (and those blocks are kept whole), and a placeholder is not created in a
  section the client has already written. Both are reported by init as kept.

### Changed

- Every public site header uses one bar. The logo or name, the navigation, the sign-in
  control and the ticket button share one row from 1024px, with one rule under the header.
  Uploaded logos run taller so a small second line can be read, the dates and place use
  the body face, and header buttons share one height.

- Postmark acceptance instructions use an approved writable target and preserve
  the historical demo's console email and read-only policy (#91).
- `live_updates` is no longer readable by everyone. A row with no audience, which is every
  row saved before this release, is readable by admins only, so it leaves the public card.
  The Live updates page counts these rows and marks each one; edit and save a row to give it
  an audience. Deploy the two new `live_updates` indexes in `firestore.indexes.json` with the
  rules, or the card's queries fail until the indexes are built (#200).

- Groundwork for scheduled reminders (#518), with no change that users see.
  [ADR 0006](docs/adr/0006-scheduled-reminders.md) records why a reminder schedule is not a
  queue. The event-clock conversion the admin uses moved to `shared/eventDateTime`, so the
  server reads a local time the same way. `shared/reminderSchedule` works out which reminder
  is due from the settings and the clock. The speaker reminder internals moved to
  `functions/src/speakers/reminderCore.cjs`, and the announcement send record and chunks
  moved to `functions/src/announcements/sendRunner.cjs`, so a schedule can use the same send
  paths.

- The PDF helpers for theme colors, header text, text fitting and font-safe text moved from
  `functions/src/schedule/pdf.cjs` into `functions/src/pdf/kit.cjs`, so the invoice PDF can
  use them (#209). The schedule PDF does not change. A parity test compares its output with a
  snapshot made before the move. `functions/src/pdf/kit.cjs` joins the hex-literal allowlist
  because the fallback palette moved with the helpers.

- The public address of the Pages site is one value, in `scripts/lib/pages-site.cjs`. The
  documentation generator, the demo build, and the link checker read it, so the canonical and
  social card URLs, the root-relative links, the demo's base, and the link checker's path mapping
  change together. The committed default is still `https://centercoopmedia.github.io/eventrunner/`.
  The `PAGES_BASE_URL` repository variable sets another address for the Pages workflow, for
  example `https://docs.eventrunner.org/`, which serves from `/`. The workflow does not deploy
  when the address and the URL Pages reports are not the same. `docs/DEPLOY_RUNBOOK.md` §10 gives
  the order of the switch (#514).

- The static demo is no longer committed. `docs/demo/` is in `.gitignore`, and a new
  `Pages` workflow (`.github/workflows/pages.yml`) builds the demo on every push to `main` and
  deploys `docs/` with it to GitHub Pages. The demo URL stays `/eventrunner/demo/`. Feature pull
  requests no longer rebuild the demo, so they no longer conflict on its hashed chunk names, and
  code scanning no longer reads third-party code in a committed bundle. The `Demo build hygiene`
  CI job now builds the demo twice, fails when the two builds differ, and runs the demo bundle
  budget. The public demo screenshots in the E2E job compare a fresh build of the pull request's
  base with a fresh build of its head (`scripts/dev/build-demo-at.cjs`).

- The Firebase CLI (`firebase-tools`, a root devDependency) moves from 14.27.0 to 15.22.4. The
  upgrade brings `tar` 7.5.22 and removes the critical `tar` advisory from the root lockfile. The
  emulators need Java 21 or later, which CI and the docs already require. The CLI is held at
  `~15.22.4`: from 15.23.0, it sends emulator calls to `127.0.0.1` through `HTTPS_PROXY` and ignores
  `NO_PROXY`, so Storage rules that read Firestore deny valid writes on a machine with a proxy set.
  The `proxy-agent`, `basic-ftp`, `get-uri`, `pac-proxy-agent`, and `csv-parse` findings clear only
  on 15.34.0. The `chokidar`, `@google-cloud/pubsub`, `@opentelemetry/core`, `gaxios`, and `uuid`
  findings stay on every 15.x release. All are logged in `scripts/ci/audit-exceptions.json`. The
  hosting rollback command in `docs/DEPLOY_RUNBOOK.md` now uses the `<SITE_ID>@<VERSION_ID>` form
  that `hosting:clone` accepts.

- The web app uses React Router 7 (`react-router` 7.18) in place of `react-router-dom` 6. It
  stays a plain single-page app in declarative mode: `BrowserRouter` on a deployment and
  `HashRouter` in the demo, with no framework mode. Every import now names `react-router`. The
  v7 future flags were already on, so routing behaves as before, and the `future` props are
  gone. The upgrade clears two moderate advisories (GHSA-wrjc-x8rr-h8h6, GHSA-337j-9hxr-rhxg),
  and their audit exception is gone. The initial demo bundle grows by about 5 kB gzip, inside
  its budget.

- Cloud Functions run on firebase-admin 14 and firebase-functions 7. firebase-functions 6
  does not accept firebase-admin 14, so both moved together. Both need Node 22, which the
  functions already declare. The upgrade clears the moderate uuid advisory chain
  (GHSA-w5hq-g745-h8pq) from `functions/package-lock.json`, and its audit exception is gone.
  firebase-admin 14 no longer exposes `errorInfo` on its errors, so the attendee delete reads
  only `err.code`.

- The web toolchain moves to Vite 8, `@vitejs/plugin-react` 6 and Vitest 5 (from Vite 5,
  plugin-react 4 and Vitest 3). This clears the Dependabot alerts for `vitest` and `tinypool`
  (critical), `vite` (high), and `@vitest/mocker` and `esbuild` (moderate). The repository now
  needs Node 22.12 or later on Node 22, Node 24, or Node 26 and later, the range Vitest 5
  supports. Vite 8 bundles with Rolldown, so `vite.config.js` keeps the first
  paint in one chunk, and the specimen route reads its build switches beside its dynamic import
  so a client build still emits no specimen chunk.

- A fresh site seeds the **Recap**, **Guidelines** and **City guide** pages hidden, so a new
  site's navigation offers no empty page. A re-run of init keeps each page's stored visibility,
  so an existing deployment does not change. The admin Pages list now says **Visible** or
  **Hidden** on every row for the published page, names the feature that hides a built-in page,
  and says when a visibility change waits for a publish.
- The admin guide's early launch steps now say how to take a home section off the site (hide or
  delete its blocks, or remove the section in Pages), that "[Replace]" text and seeded statistics
  show until edited, and that **Pitch a session** appears in the home page lead only.

- **Upgrade behavior:** session pitch receipts (#324) are on by default. After the upgrade, each
  new pitch from this site's form gets a receipt email, with no further step. To turn this off,
  an operator chooses **Staff send each receipt** under **Session pitches → Manage pitch emails**
  and saves it before deploying this version.
- **Breaking:** `submitSessionPitch` now requires `consent: true`. Callers must record agreement
  to organizer review before submitting; requests without it return 400. Stored proposals
  record the consent version and time (#323).

- The admin loads the Branding page and the block editor when someone opens them, not with the
  rest of the admin. Together with the tiers work, the wave 2 block forms had pushed the admin
  entry chunk past its 50,000-byte gzip ceiling; it is now about 35,000.
- The preset catalog is split by who needs it. `shared/presetCatalog` carries the palettes, the
  type maps and every option group's default and choice ids; `shared/presetRemaps` carries what a
  style moves (its own token remaps, what each choice moves, and the component defaults a style
  change resets), and only a path that resolves a style at runtime loads it: the web app fetches it
  as a lazy chunk when a live theme overlay, the demo style switcher, the admin or the specimen book
  asks, and a Node caller requires it once. The chunk every visitor downloads for first paint no
  longer carries the remaps of every style, and the resolver refuses to resolve a style's tokens or
  picks until the remaps are loaded rather than dropping a choice silently.
- Every control on the public site now answers the same ten interaction states: rest, hover, focus,
  press, selected, disabled, busy, error, success and empty. The hover, press and selected tints
  come from a new `state` family in the design tokens, so a site style retunes every control at
  once and dark mode carries its own share. A colour change no longer fades — a state a reader
  caused has to land at once — and the only things that animate are transform and opacity.
- Hover states are behind `@media (hover: hover)`. A touch screen reports a tap as a hover and
  holds it, so a tapped control on a phone used to stay lit as though it had been selected.
- The site has two motion moves and no third: an enter at 160ms and an exit at 120ms, both fading
  over at most 8px, both switched off entirely for a reader who asks for less motion. The admin
  takes neither: a state change there is instant.
- A toast now states its tone in a word and a rule weight rather than in colour, and a toast that
  only repeats a result the page already states no longer announces it a second time.
- A loading state holds the space the content will take, with a block of hairline rules. The page
  no longer jumps when the content lands. Nothing pulses and nothing spins.
- The public site is now built on two widths instead of one column. The stage is the frame — the
  header, the navigation, the schedule, the speaker shelf, the sponsor wall, the footer and every
  section heading run to it — and the measure is running text, which never exceeds it. At wide
  screen sizes a margin opens beside the measure for a label, a picture or a line of detail. The
  home page opens on the masthead, then the lead sentence at the measure, then one ruled row of
  three: the dates, the key facts and the clock, side by side and separated by hairlines. The
  speaker shelf runs three portraits across at large screen sizes and four at extra large, each
  portrait square. The sponsor wall runs about four marks across in its first tier and six in its
  third. Both widths are tokens a site style retunes.
- The public site no longer scrolls sideways on a phone. The title block's corner mark is drawn
  outside the block and the page gutter is now wide enough to hold it, which was the 4px every
  style scrolled by; and the event name in the header and the title block now takes the room that
  is left and breaks a word too long for it, which was another 8px on Field Guide. Measured on a
  built demo at 320px and at 390px: six styles across six routes, none of them scrolling sideways.
- Clearing a search or a filter keeps a keyboard reader where they were working. The clear control
  removes itself once there is nothing left to clear, and an element removed while it holds focus
  drops focus to the top of the document; the search field now takes focus on its input and the
  filter group on the first box in the group.
- A refused feedback submit now marks the field that refused, states the message under it, and
  moves focus there, instead of putting one sentence at the head of the form and leaving the reader
  on the submit control. The submit control stays enabled, as it does everywhere else.
- The admin's "Preview draft" link says that it opens a new tab, in the same words every other
  link on the site uses.
- The demo band's content lines up with the header, the page and the footer. It ran to its own
  width before, ending 60px inside the frame at either end.
- The demo band is now the showcase's own device: the style's name in the heading face, the line
  that describes it under the name, a hairline, and the four controls on one row at the shared
  control height. The `style` and `mode` values still round-trip through the query string.
- The admin CMS takes the editorial desk: a dark navigation rail against a cool-grey canvas, a
  white title band that holds the page's name and its save actions while the page scrolls, white
  panels, one action colour for every primary control and focus ring, a record's state as a
  word in a tinted badge, 2.75rem controls, and the admin's own six-step type scale. Source Sans 3
  and IBM Plex Mono stay the two faces. The client accent keeps one slot, the mark beside the page
  title, and its legibility floor is measured against the title band. Every admin token pair is
  measured in both modes. The record is `docs/plans/2026-09-10-admin-editorial-desk.md`.
- The landing page and the documentation site now use the product's own design language: the same
  token names the app ships, the editorial type scale, rules and folios instead of cards, and a
  complete dark palette that follows the reader's system setting. The page content, links, and
  social-card metadata are unchanged (design brief §5.3).
- Admin documentation now uses the words staff see rather than the names the code uses: site style,
  header, illustrations, page preview, and advanced color settings. The interface guidelines
  keep the internal names and mark them as internal.
- The product documentation is now two depths. `docs/ADMIN_GUIDE.md` is the operator path — a
  six-step visual setup, then every admin screen in the order the work happens — and the new
  `docs/design-reference.md` is the complete engine: all six site styles as first-class
  capabilities with a recommended configuration each, the four header treatments, the page
  templates and the axes under them, site-level navigation, the illustration sets, the three token
  tiers, the composition rules, print behaviour, the fixed admin identity, and the extension points.
- The Pages site's scale and palette are generated from `design/tokens/` into `docs/tokens.css`
  rather than hand-copied into `docs/styles.css`; `build-pages --check` fails on a stale copy.
- The Pages site has a mark again — a stem and the system's three rule weights — carried by the
  masthead, the favicon, and both regenerated social cards. Section boundaries now vary by weight
  instead of drawing one identical rule each, and the folio floor is caption size.
- Updated canonical repository and GitHub Pages paths to `CenterCoopMedia/eventrunner` (#97).
- Whether a page is public — visible, with its route's feature on — is one predicate in the shared
  package, read by the header navigation, the sitemap and robots builders, and the server-rendered
  route metadata. The contract is the strict `visible === true` the sitemap and the server already
  applied; the navigation now reads the field the same way. No generated output changed.
- The admin guide now covers the Places, Movements, and Venue map panels in event settings: What a
  place is, how a session names one, how a one-way movement is entered and where the site shows
  it, how the map lists and marks places, and every rule the save checks. It also covers the new
  Social accounts panel (#226).
- The profile and speaker photo fields, and the shared avatar and missing-asset components, now
  read the same tier 2 role tokens (`--color-*`, `--rule-*`) every other public component reads,
  instead of the retired brand-* utility names. Rendered colour is pixel-identical in every site
  style and mode (#247).

### Fixed

- Shared schedules no longer survive account deletion or regain public visibility after a
  concurrent privacy change. Owners can revoke sharing after losing attendee access (#172).
- Custom badges now have profile, directory, and moderation controls. Disabling the feature
  removes badges from public projections without blocking other profile edits (#176).
- Private notes save in order and flush pending edits when the attendee leaves the field or page
  (#170). Desktop popularity sorting preserves rank, stale filters clear, and plain-text export
  omits an unknown end time (#164, #166).
- Optional calendar sync uses a dedicated-calendar grant, reuses its calendar after a reload,
  reads all event pages, and retries incomplete writes. It remains off pending client setup and
  verification (#177).
- Pull requests now have a connector completion check for the current commit and unresolved
  review threads. The main branch requires this check and CI, including for administrators.
- In event settings, a new place's id kept only the first letter of the name typed into it, and a
  change to a place, movement, or map marker field moved keyboard focus out of the row. The id now
  follows the whole name until you type in the id field, and focus stays in the field. Until the
  save, a movement or map marker that already picked a new place follows its id when it changes.

- Pressing Save in an admin editor with an invalid field did nothing and said nothing, because the
  control was disabled. Save now stays enabled until the request starts, sends nothing while a
  field is wrong, and moves the operator to the first field that refused.
- The feedback form was an overlay, so Tab walked out of it and into the page behind. It is now a
  real dialog: focus stays inside it, the page behind is inert, Escape closes it, and focus goes
  back to the control that opened it.
- A link that opens a new tab now says so, so a reader using a screen reader is not moved to a tab
  with no history and no way back. Every outbound link carries it, the sponsor wall included —
  the wall is the one place on the site where outbound links run one after another, which is
  where a silent change of context costs a reader the most.
- The profile page's visibility choices and badge picks were painted by the operating system, so a
  client's palette and dark mode both stopped at their edge. They are drawn from the design tokens
  now, and the control under the paint is unchanged.

- A site restyled after deployment printed the palette it shipped with, not the one on screen —
  and only from a dark screen, because the generated print block outranked the runtime one. The
  runtime theme element now emits its own print block from the live resolved light palette at the
  same specificity, and the generated block stays as the no-JavaScript fallback.
- A heading containing a long identifier scrolled a whole documentation page sideways at 320px.

### Added

- Eight shared controls the site had no answer for: a switch, a segmented control, tabs, a drawn
  checkbox and radio, a search field with a spoken result count, a sort control, and a filter group
  with an active count and one clear control. Each holds one place in the tab order and moves
  inside itself with the arrow keys.
- A motion contract test. It reads the stylesheet and every class string the app ships and fails
  the build on a transition over every property, a spinner, a pulse, a looping animation, a raw
  duration, a hover rule outside the hover query, a shadow, a blurred panel, or a shading gradient.

- `config/theme.adminScheme` and the **Admin colours** control on Settings → Branding. The admin's
  rail, buttons, links and focus ring follow the main brand colour by default, worked into a
  contrast-safe family for both modes, or take one of six house schemes: navy, graphite, forest,
  oxblood, teal or plum. The public site never uses it.
- Public repository under the Center for Cooperative Media, Apache-2.0.
- Shared workspace package: deploy-env validation, event config schema, lifecycle clock, event-timezone time helpers, registration state machine, badge validation, slug and URL-safety utilities.
- Day-one legal and community files: LICENSE, NOTICE, SECURITY.md, CODE_OF_CONDUCT.md, CONTRIBUTING.md, issue and pull request templates.
- Credential-free CI for the shared-package test suite.
- Product site on GitHub Pages.
- Three-workspace layout: `apps/web` and `functions` join `packages/shared` as npm workspaces (spec §1.1–1.2).
- ESLint flat config with the hex-literal ban and its three-path allowlist (spec §7.6) plus `react-hooks/rules-of-hooks`.
- Firestore and Storage security-rules tests running on the Firebase emulators, and CI lint + rules jobs — still credential-free and fork-runnable (spec §8.1).
- CMS content endpoints under the two-revision publish model: draft-only create/update/delete, version history reads, and the chunked resumable publish pipeline over the six publishable collections and their `_drafts` siblings (spec §8.4, #12).
- Pages-as-data and live-updates admin endpoints: `cmsSavePage`/`cmsDeletePage` against the block-type registry, `cmsSaveUpdate`/`cmsDeleteUpdate`, all writing drafts only (spec §5.2, #13).
- Validated `config/*` writers — `updateEventConfig`, `updateFeatures`, `updateTheme`, `updateBadges` — gated by the server-only admin list, rejecting deploy-mirrored read-only fields, with audit rows on every write (spec §1.3, #14).
- `apps/web` foundation: Vite 5 + React 18 + Tailwind 3 attendee site with a committed synthetic snapshot (`src/generated/`) for zero-network first paint, an `EventConfigProvider` → `AuthProvider` → `ContentProvider` → `ToastProvider` provider chain overlaying live `config/*` and published CMS collections (`?preview=1` for drafts, gated by `firestore.rules`), and the runtime theming chain — `theme.css` RGB-triple custom properties overridden live by a `<style id="event-theme-runtime">` tag from `config/theme` (spec §2.4, §7.2–7.5, #11, #12, #13, #16).
- Pages, Schedule, Speakers, and Sponsors surfaces, plus a block-type renderer registry covering all eight CMS block types, config-driven event-timezone schedule times, sanitized rich text/URLs, and a Google-popup + emailed-code sign-in page.
- Attendee accounts and profiles: server-owned `users/{uid}` documents seeded at sign-in (`registrationStatus` from the four-value §3.4 vocabulary, `speakerId` replacing `isSpeaker`/`sessionIds`), a `users_public` projection trigger that publishes only public-safe fields and rewrites badges to the intersection with `config/badges`, and a self-update rule that denies every server-owned field (spec §3.4, §4.1, §4.5, #17).
- Directory privacy enforced in `firestore.rules`, not the UI: `attendees_only` profiles are readable only by a requester whose own account shows approved, speaker, or admin — previously any authenticated pending account could enumerate the directory — with emulator tests pinning each branch.
- Attendee-facing profile surfaces: first-sign-in profile setup, profile editing, the attendee directory, individual profile pages, and a profile sidebar, all behind `config/features.attendeeDirectory` / `publicAttendeeProfiles`.
- One canonical `speakers/{speakerId}` store replacing the name-joined tri-sync: admin `createSpeaker`/`updateSpeaker`/`deleteSpeaker` endpoints, a one-way `speakers_public` projection trigger, and referential integrity enforced at the three write seams — session saves reject a `speakerIds` entry naming a missing speaker, `deleteSpeaker` unlinks every session, draft, and account link in one transaction (refusing above the transaction limit and naming the `status: 'removed'` soft delete as the fallback), and the `users.speakerId` ↔ `speakers.uid` pair is set or cleared in a single commit. No reverse trigger, no `sessionInfo` map, no periodic reconciliation (spec §4.3, #20).
- Admin speakers list and create/edit/delete form; the public speaker directory and the generated content snapshot now render the `speakers_public` projection, so speaker email addresses and invite tokens cannot reach the browser bundle.
- Three self-hosted open-license (SIL OFL 1.1) font sets under `apps/web/public/fonts/` and neutral placeholder branding assets under `apps/web/public/branding/` — no font CDN or product-identity leakage at runtime.
- Media library and the hardened Storage rules (spec §8.5, §9, #24): `profile-photos/{uid}/**` is the only client-writable namespace — owner-bound, image-only, under 2 MiB — while `cms-images/`, `branding/`, and `speaker-photos/` accept writes only from admin-verified server endpoints, `session-materials/` stays closed on both verbs, and everything else is denied. `mediaUpload`, `mediaDelete`, `mediaUpdateMetadata`, and `scanMediaUsage` index every upload in `media_assets` and report which content documents reference an asset, so a delete warns instead of blanking a live page.
- Admin Media tab: a browsable library per namespace with upload, alt-text editing, and delete-with-usage-warning, plus a reusable `ImagePicker` that now backs the Branding tab's five logo slots (closing its upload TODO) and an owner-bound photo field on the attendee profile.
- `scripts/dev/login-smoke.mjs`: a Playwright-driven, credential-free live smoke test for the emailed-code sign-in flow against the Firebase emulators.
- `functions` emulator wired into `firebase.json` alongside `firestore`/`auth`/`storage` for the local dev loop.
- Ticketing provider core (spec §3.3–§3.4, #29): a provider registry dispatching on `EVENT_TICKETING_PROVIDER` with contract-checking of whatever adapter it constructs, a `none` provider, atomic webhook-dedup-and-enqueue (`ticketingWebhook` commits the delivery claim and the `ticket_sync_queue` row in one transaction) and a `processTicketSyncQueue` drain with a six-attempt bound and an operator alert on exhaustion, `ticketingVerifyOrder`/`createUserFromTicket` claim paths ending in a single-document transaction on `tickets/{externalId}`, deny-all `firestore.rules` on all three ticketing collections, and `recomputeEntitlement` — the first caller of the shared registration state machine's `isValidTransition`/`computeEntitlement` — wired as an `onTicketWritten` trigger so a refund or a new claim re-evaluates a user's whole claimed-ticket set (#32).
- Eventbrite ticketing adapter (`functions/src/ticketing/providers/eventbrite.cjs`, spec §3.3, §3.5, #30): HMAC-SHA256 webhook signature verification, `fetchOrder`/`listTickets`/`lookupByOrderNumber`, an idempotent `registerWebhook`, and `getRegistrationPrompt`; covered by a webhook→claim→entitlement end-to-end test running the real adapter against synthetic fixtures for the placed/refunded/wrong-event/unsigned cases.
- Manual/CSV ticketing adapter (`functions/src/ticketing/providers/manual.cjs`, spec §3.3, §3.5, #31) reading `tickets/{externalId}` directly, with `ticketingImportCsv` (admin-gated, dependency-free RFC 4180 parser, flexible column mapping, shared validate → normalize → dedupe → classify pipeline behind a dry-run preview) and `ticketingListTickets` admin endpoints, and an `/admin/ticketing` tab exposing provider status, the CSV import flow, and an exact-match ticket search.
- Admin registration approval (#32): `approveUser`/`revokeUser` endpoints for the two §3.4 edges no ticket can produce — admin approval pins `approvalSource: 'admin'` so it survives a later ticket refund, and revocation clears it — each checked against the shared transition table, audit-logged, and backed by an Attendees tab with per-row Approve/Revoke; `firestore.rules` pins `registrationStatus` and `approvalSource` as server-owned, denying even the account owner's own write.
- `scripts/register-ticketing-webhook.cjs` (#30): an operator command wrapping `TicketingProvider.registerWebhook()`, capability-gated so a provider without one (manual, none) exits 0 with an explanation instead of failing a checklist item; the admin ticketing-status card surfaces the resulting webhook registration state.
- Registration-prompt email flow (#33): `ticket.get_ticket`/`ticket.claim_prompt` templates (spec §6.2) driven by `TicketingProvider.getRegistrationPrompt()`'s cta_label/cta_url/provider_note, `sendRegistrationPrompt` sending them via an `onUserRegistrationPromptCreated` trigger on new-account creation across the eventbrite/manual/none matrix, and a self-service `/ticket/claim` page whose `ticketingVerifyOrder` call collapses every failure (unknown order, wrong event, address mismatch, already claimed) to the same generic 404. `init-event.cjs` seeds `email_templates` overrides for both client-visible templates (spec §5.1 step f).
- On-demand static-snapshot refresh after a CMS publish (spec §8.4 phase 5, §10 Q7, #36): a `site-publisher` Cloud Run job in the client's own project — `generate-content.cjs` → vite build → `firebase deploy --only hosting`, under the job's own service account with no GitHub coupling and no cross-project credential — provisioned by a `publisher` job in `deploy-client.yml` (per-client Artifact Registry, create-or-update of the job, and `run.invoker` on that one job for the functions runtime identity). `cmsPublish` invokes it fail-soft after the revision copy commits and tracks the outcome on the same `cmsPublishQueue` row; a `cleanupStrandedPublishRows` sweep times out rows neither party reported on. Off unless a client sets `EVENT_SITE_PUBLISHER_ENABLED`; setup, verification, rollback interaction, and cost are `docs/DEPLOY_RUNBOOK.md` §9.
- `docs/CLIENT_ONBOARDING.md`: the operator's start-to-finish checklist for standing up one client event, cross-linking `docs/DEPLOY_RUNBOOK.md` rather than repeating it (spec §5.6, #34).
- `docs/ADMIN_GUIDE.md`: staff-facing task reference for every admin surface, cross-linking the wiki handbook's narrative version (#34).
- `docs/DEPLOY_RUNBOOK.md`: a rollback section — hosting, functions, rules/indexes, content-snapshot implications, and when not to roll back (#34).
- Custom-domain naming in the operator-facing readiness output: `init-event.cjs`'s printed §5.6 Auth checklist and `scripts/lib/checklist.cjs` now name the client's custom domain when `EVENT_PUBLIC_URL` is configured, and `docs/DEPLOY_RUNBOOK.md` gets a short custom-domain/readiness note pointing at the fuller flow issue (#66 sliver).
- DCO enforcement: `CONTRIBUTING.md` documents `git commit -s` and what the sign-off attests; a credential-free `dco` CI job (`scripts/check-dco.cjs`) fails a pull request carrying an unsigned commit, fork PRs included (spec §1.5, #37).
- `RELEASING.md`: version scheme, CHANGELOG hygiene, and the tag-cutting process for this Keep a Changelog project (#37).
- Credential-free secret scanning: a `secrets` CI job runs the gitleaks CLI (checksum-verified download, no marketplace action, no license secret) over the pull request range and, on push to `main`, the full history; `.gitleaks.toml` allowlists two known-synthetic test fixture values by exact string match (#39 sliver).
- Playwright end-to-end suite on the Firebase emulators (#38): four critical journeys — OTP sign-in, CMS publish/isolation, the speaker invite pipeline, and ticket-claim-to-bookmark — seeded once per run via the same `init-event.cjs`/`seed-demo-event.cjs` operator scripts a real deployment uses, driven through `scripts/dev/run-e2e.sh` (`firebase emulators:exec` wrapping `vite`) and a new `e2e` CI job that clones the rules job's emulator/Java setup. OTP and invite-token capture reads a dedicated `E2E_MAIL_FILE` sink the console email provider appends to, replacing an unreliable scrape of colorized emulator stdout.
- `docs/POSTMARK_PROVISIONING.md`: an end-to-end Postmark account/server/stream provisioning runbook plus the missing `EMAIL_ACCOUNT_API_KEY` secret documentation in `.env.example` and the ADR/deploy-runbook secret tables (#4).
- M7, public site completeness (CJS parity plan): a visitor can now reach and read every page the
  seed creates, and the site presents itself correctly to search engines and link unfurlers.
  - The header navigation is built from the page documents, ordered by each page's `order`, with
    system pages still gated on their own feature flags (#147).
  - One account control ends the navigation on every page: sign in when signed out, your profile
    when signed in (#148).
  - The footer lists the same pages under the same rules, and names the operator, the support
    address, and any social accounts the event configuration records (#149).
  - Every public route is served with its own title, description, canonical URL, Open Graph tags,
    and Event structured data, injected server-side so a crawler that never runs the app still
    reads them (#150).
  - A publish writes `sitemap.xml`, `robots.txt`, and a web manifest, listing only routes a
    stranger can actually reach and disallowing the rest (#151).
  - Navigation resets the scroll position to the top, and a back-to-top control appears after a
    scroll threshold. Both respect reduced motion (#152).
  - The home lead follows the event's lifecycle phase: it counts down before the event, says the
    event is running during it, and states that it has finished afterwards (#153).
  - A registration action is configuration, not content: set a destination and a label in
    `config/event.registration` and the control appears on the home lead and in the header. Leave
    it unset and nothing is rendered — never a dead button (#154).
  - The home page seeds a card group for the event's own facts, built from the existing `stat` and
    `list_item` blocks rather than a new block type (#155).
  - The home page seeds a sponsor strip drawing the same tiered logo wall the sponsors page does,
    and rendering nothing when there are no published organizations (#156).
  - The seed ships a recap page and a speaker guidelines page, both empty sections and placeholder
    descriptions, with no event-specific copy (#157).
  - The seed ships a city guide page for places to eat, things to see, and getting around — empty
    lists, and no copy about any city (#158).
  - An operator can upload a venue map through the media library and attach it to the travel page;
    the rooms it shows are listed as text beside it, so a reader with images off learns every room
    name (#159).
  - A long content page shows a keyword filter and a same-page section index once it has at least
    three populated sections, or two sections carrying eight or more blocks between them. The
    filter narrows the page to matching blocks and says so plainly when nothing matches; the index
    marks the section in view and moves focus to a chosen section. Generic to any long content
    page, not specific to FAQ (#160).
  - A session can carry an optional recording URL, validated as a safe link and shown on the
    session row and the session detail page as a plain labelled link (#161).
- Seeded page labels are short — Home, Travel, FAQ, Conduct, Privacy, Terms, Recap, Guidelines —
  so fifteen of them fit the header navigation and the footer page list. A page may now state a
  `title` beside its `label`, which is what heads the page, titles the browser tab, and titles a
  shared link; the four whose short label reads oddly as a heading state one.

### Fixed

- Firebase deployment validation no longer requires `VITE_FIREBASE_MEASUREMENT_ID` when Google Analytics is disabled (#101).
- The admin sessions list showed a day's raw document id ("day-2") as its heading whenever the day
  had no label, or whenever a session pointed at a day no longer in the event's configured list. A
  heading now falls back to the day's own date, then to its position ("Day 2") when it has no date,
  and to a plain "Not on a configured day" line when the day itself is missing — never to the id
  (#248).
- The venue editor's payload helper sent a blank walking-minutes field as `0`, a real distance an
  operator can mean, instead of failing to save. It now sends `null` (#227).

### Security

- Update `body-parser` to 2.4.0 for Functions and 1.20.9 for the Firebase CLI,
  `sanitize-html` to 2.18.1, and `@fastify/busboy` to 3.2.4 in both lockfiles.
  These updates fix compressed-request denial of service, nested iframe stack
  overflow, and multipart-header injection. Update the CLI's `fast-uri` to 3.1.9
  for its URI parsing security fixes. Existing dependency ranges accept all
  transitive updates; no override or Firebase CLI upgrade is required.

- The CI gate and DCO jobs now load their verifier scripts from the pull request's
  base commit, as the path classifier already did, so a pull request cannot replace
  the scripts that decide those required checks. A pull request can still edit the
  workflow file itself; an independent check producer remains #259 (#354).
- `scripts/ci/audit-exceptions.json` now records each open audit finding we cannot fix
  yet, with its reason: three stream-json advisories under the pinned Firebase CLI, braces
  under Tailwind CSS 3 (no fixed release), Quill 2.0.3's HTML export advisory (no fixed
  release; the editor does not load the affected blots and cleans every export), and
  GHSA-rj75-hqrm-r3gf on postcss-selector-parser, which the installed 6.1.5 already fixes
  but the advisory still lists. The deploy runbook now says to run `firebase auth:import`
  only on files you exported from your own project.
- An audit exception now covers an advisory only up to the severity recorded for it. If an
  advisory is later raised above that severity, the audit policy check fails again.

The feature set itself is specified in [docs/adr/0001-event-platform-v1.md](docs/adr/0001-event-platform-v1.md). Ticketing (Eventbrite and manual/CSV adapters, registration approval, and the end-to-end test suite) has landed; release packaging and operator-documentation work is in progress.
