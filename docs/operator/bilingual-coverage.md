# Bilingual coverage for public pages and email

This table lists each public page, form, export and transactional email, and
says whether Spanish text exists for it. It is the coverage record that the
acceptance for issue #554 asks for. Each row names the source text, the
approval path, how the reader or recipient language is chosen, the fallback
and the code and tests that show it.

Organizer content gets Spanish through the CMS. Staff save the English source
and the Spanish translation as one draft, and publishing approves both. Product
strings in code get Spanish through pull request review. This record adds no
other approver or queue. A row marked **OPEN** has no Spanish text yet, or its
language or mail-scope decision is still unmade.

## How the language is chosen

On public pages, `apps/web/src/contexts/PublicLanguageRuntime.jsx` picks the
language in this order: a valid `lang` URL parameter, the visitor's saved
choice on this site, then the event default. On a first visit with no saved
choice, a browser set to Spanish gets Spanish only when the event offers it and
some published content has a complete Spanish translation. Admin routes always
use English. The event's `contentLanguages` setting lists the offered languages
and the default (`packages/shared/src/contentLanguages.cjs`). An event without a
valid setting is English only.

For attendee email, `functions/src/email/attendeeLanguage.cjs` reads the saved
`registrationLanguage` on the user or order. When that is missing, it uses the
event default. Checkout, registration, ticket claims, registration answers and
profile saves record the language of the page the attendee used, once, if the
event offers it (`functions/src/ticketing/stripeCheckout.cjs`,
`functions/src/ticketing/registration.cjs`,
`functions/src/ticketing/ticketAnswers.cjs`). A saved Spanish choice still
applies if the event later stops offering Spanish.

The Spanish email text lives in `functions/src/email/attendeeTemplates.cjs`.
Staff can save an English override of a template through the template editor
(`functions/src/email/templateWording.cjs`). A saved English subject replaces
the Spanish subject. A saved English HTML or text body sends the whole English
body instead of the Spanish one. Staff cannot save a Spanish override. The
change-request notices never read a saved override and always send the
shipped wording.

## Public pages and forms

| Surface | Source text | Spanish variant | Approval path | Language source | Fallback | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Site frame, navigation, sign-in, contact form | Paired English and Spanish strings in components, read through `usePublicLanguage().text` | Yes | PR review | Public page order above | English when Spanish is not selected or not offered | `apps/web/src/contexts/PublicLanguageRuntime.jsx`, `apps/web/src/components/Layout.jsx`, `apps/web/src/components/SignInPanel.jsx`, `apps/web/src/components/ContactForm.jsx`; tests `apps/web/src/contexts/ContentLanguages.test.jsx`, `apps/web/src/components/Layout.test.jsx`, `apps/web/src/components/ContactForm.test.jsx` |
| Schedule page: labels, session controls, plain text copy, print version and the messages for a failed PDF download | Paired English and Spanish strings in components, read through `usePublicLanguage().text` | Yes | PR review | Public page order above | English when Spanish is not selected or not offered. Event records such as formats, tracks and rooms keep the text staff entered | `apps/web/src/pages/Schedule.jsx`, `apps/web/src/lib/scheduleText.js`, `apps/web/src/components/SchedulePrint.jsx`, `apps/web/src/components/session/`; tests `apps/web/src/pages/Schedule.test.jsx`, `apps/web/src/lib/schedulePdf.test.js` |
| **OPEN:** My schedule, private session notes and the session materials list | Some labels are paired strings; empty states, notes and materials are English strings | Partly | PR review | Public page order above for the paired strings | English | `apps/web/src/pages/MySchedule.jsx`, `apps/web/src/components/session/SessionNote.jsx`, `apps/web/src/components/SessionMaterialsList.jsx` |
| **OPEN:** Speakers, speaker detail, updates and sponsors page labels | Some headings and loading labels are paired strings read through `usePublicLanguage().text`; other labels are English strings in the components | Partly | PR review | Public page order above for the paired strings | English | `apps/web/src/pages/Speakers.jsx`, `apps/web/src/pages/SpeakerDetail.jsx`, `apps/web/src/pages/Updates.jsx`, `apps/web/src/pages/Sponsors.jsx`, `apps/web/src/pages/SponsorDetail.jsx` |
| Organizer pages, page sections, content blocks and sessions | CMS records; Spanish in `translations.es` on each record | Yes, for the fields in `variantFields` | CMS publish | Public page order above | Each page name, section heading, block or session falls back to English as a whole unit until every nonempty English field has Spanish text | `packages/shared/src/contentLanguages.cjs`, `apps/web/src/admin/components/ContentTranslations.jsx`, `functions/src/cms/publish.cjs`; tests `packages/shared/src/contentLanguages.test.cjs`, `functions/src/cms/contentLanguages.test.cjs` |
| **OPEN:** Update posts | CMS update records | No | CMS publish (English only) | Not used for the post text | English | `packages/shared/src/updateContent.cjs` has no translation fields |
| **OPEN:** Speaker profiles | Speaker records | No | Staff speaker editing (English only) | Not used for the profile text | English | `apps/web/src/pages/SpeakerDetail.jsx`; no Spanish profile fields exist |
| Ticket purchase (`/tickets`) | Paired strings in the page and its ticket components; server refusals and closed reasons in `apps/web/src/lib/ticketingSpanish.js` | Yes. Ticket names, descriptions, add-ons, the refund policy and the questions stay in the organizer's words | PR review | Public page order above. The page language is also sent to the server and saved as `registrationLanguage` | A refusal with no Spanish shows a general Spanish sentence | `apps/web/src/pages/Tickets.jsx`, `apps/web/src/components/tickets/`; tests `apps/web/src/pages/Tickets.test.jsx`, `apps/web/src/lib/ticketingSpanish.test.js`, `e2e/stripe-ticketing-ui.spec.js`, `functions/src/ticketing/stripeCheckout.test.cjs` |
| Registration completion (`/registration`) and ticket claim (`/ticket/claim`) | Paired strings in the page components, their loading frames and tab names | Yes. Ticket names and the questions stay in the organizer's words | PR review | Public page order above. The page language is also sent to the server and saved as `registrationLanguage` | A refusal with no Spanish shows a general Spanish sentence | `apps/web/src/pages/CompleteRegistration.jsx`, `apps/web/src/pages/TicketClaim.jsx`, `apps/web/src/lib/ticketingSpanish.js`; tests `apps/web/src/pages/CompleteRegistration.test.jsx`, `apps/web/src/pages/TicketClaim.spanish.test.jsx`, `e2e/attendee-forms-spanish.spec.js`, `functions/src/ticketing/registration.test.cjs`, `functions/src/ticketing/ticketAnswers.test.cjs` |
| **OPEN:** Profile form | English strings in the page component | No | PR review | The page language is sent to the server and saved as `registrationLanguage` | English | `apps/web/src/pages/Profile.jsx` |
| Standard registration questions in their default words, except the two below | Paired strings for organization, job title, phone, dietary needs and access needs | Yes. The answer and the stored question stay in English | PR review | Public page order above | Wording that staff wrote shows as written | `apps/web/src/lib/ticketingSpanish.js`; test `apps/web/src/lib/ticketingSpanish.test.js` |
| **OPEN:** Photo consent and attendee directory questions | Default words in `packages/shared/src/registrationForm.cjs` | No | The Spanish needs approval, because each answer is stored as a consent with the words the person saw | Not used | English | `packages/shared/src/registrationForm.cjs`; the stored record has no language field |
| **OPEN:** Registration questions in the organizer's own words | `config/registration_form` | No | Staff form editor (English only) | Not used | English | `packages/shared/src/registrationForm.cjs` has no translation fields |
| Page that cancels a sign-up for a small event | Paired English and Spanish strings in the function | Yes | PR review | The `lang` value that the email puts in its cancel link | English | `functions/src/events/signup.cjs`; test `functions/src/events/signup.test.cjs` |
| **OPEN:** Feedback form | English strings in the component | No | PR review | Not used | English | `apps/web/src/components/FeedbackModal.jsx` |
| **OPEN:** Session pitch form (`/pitch/`) | English strings in the page component | No | PR review | Not used | English | `apps/web/src/routes.jsx`, `apps/web/src/pages/SessionPitch.jsx` |
| Route metadata and crawler cards for the home page, organizer pages and sessions: `html lang`, title, description, canonical and language alternates | Published CMS records and hero blocks | Yes, from approved CMS variants | CMS publish for the text; PR review for the code | `lang` parameter on the direct request | An invalid or unoffered language uses the event default; an incomplete unit uses English. Checked on the deployed rehearsal site on December 21, 2026: repeated requests for the English and Spanish addresses of the schedule, two sessions and a page came from the Hosting CDN, each in its own language | `functions/src/public/og.cjs`, `packages/shared/src/homepageMetadata.mjs`; test `functions/src/public/og.test.cjs` |
| **OPEN:** Route metadata and crawler cards for the updates list and the update, speaker and sponsor detail routes | The raw event, update, speaker or sponsor record | No | CMS publish for updates and sponsors; speaker pipeline approval for speakers (English only) | `lang` parameter on the direct request | With `lang=es` the card is marked Spanish but carries the English text | `functions/src/public/og.cjs` (the updates list and update branches read records through `resolveMeta`, and the speaker and sponsor branches read raw records; speakers come from `speakers_public`) |
| Sitemap language alternates | Published CMS records | Yes | CMS publish | Not applicable | A route without approved Spanish lists English only | `scripts/lib/site-manifest.cjs`, `publicRouteUrls` in `packages/shared/src/contentLanguages.cjs`; test `scripts/lib/site-manifest.test.cjs` |
| Calendar exports for ICS, Google and Outlook | The session record the page resolved | Yes, from approved session variants | CMS publish | The resolved session's language; ICS marks it with `LANGUAGE` | The English session when the Spanish unit is incomplete | `apps/web/src/utils/calendar.js`; test `apps/web/src/utils/calendar.test.js` (no test pins the `LANGUAGE` parameter) |
| Public schedule PDF | Published sessions; PDF labels in code | Yes | CMS publish for sessions; PR review for labels | `lang` parameter on the download request | An invalid or unoffered language uses the event default; each session falls back to English as a unit | `functions/src/schedule/pdf.cjs`, `apps/web/src/lib/schedulePdf.js`; tests `functions/src/schedule/pdf.test.cjs`, `apps/web/src/lib/schedulePdf.test.js` |
| Personal schedule PDF | The attendee's sessions; PDF labels in code | Yes | CMS publish for sessions; PR review for labels | `lang` parameter on the download request | Same as the public schedule PDF | `apps/web/src/lib/schedulePdf.js`, `functions/src/schedule/pdf.cjs`; test `apps/web/src/lib/schedulePdf.test.js` |

## Transactional email

| Template | Source text | Spanish variant | Approval path | Recipient-language source | Fallback | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| `attendee.approved` | `functions/src/email/templates/attendee.approved.cjs` | Yes | PR review | The approved account's `registrationLanguage`, then the event default | English override rule above; Spanish links add `lang=es` | `functions/src/users/approval.cjs`, `functions/src/email/attendeeTemplates.cjs`; tests `functions/src/users/approval.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `event.signup_confirmation` | `functions/src/email/templates/eventNotice.cjs` | Yes | PR review | The language of the sign-up page, stored with the sign-up; the event default when none is stored or the event does not offer it | Fixed wording, so no override. The event's own title and notes stay in the language staff wrote | `functions/src/events/signup.cjs`, `functions/src/events/eventEmail.cjs`; tests `functions/src/events/signup.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `event.reminder` | `functions/src/email/templates/eventNotice.cjs` | Yes | PR review | The language of the sign-up page, stored with the sign-up; the event default when none is stored or the event does not offer it | Fixed wording, so no override. The event's own title and notes stay in the language staff wrote | `functions/src/events/notices.cjs`, `functions/src/events/eventEmail.cjs`; tests `functions/src/events/notices.test.cjs` |
| `event.changed` | `functions/src/email/templates/eventNotice.cjs` | Yes | PR review | The language of the sign-up page, stored with the sign-up; the event default when none is stored or the event does not offer it | Fixed wording, so no override. The event's own title and notes stay in the language staff wrote | `functions/src/events/notices.cjs`, `functions/src/events/eventEmail.cjs`; tests `functions/src/events/notices.test.cjs` |
| `event.cancelled` | `functions/src/email/templates/event.cancelled.cjs` | Yes | PR review | The language of the sign-up page, stored with the sign-up; the event default when none is stored or the event does not offer it | Fixed wording, so no override. The event's own title and notes stay in the language staff wrote | `functions/src/events/notices.cjs`, `functions/src/events/eventEmail.cjs`; tests `functions/src/events/notices.test.cjs` |
| `event.email_confirmation` | `functions/src/email/templates/event.email_confirmation.cjs` | Yes | PR review | The language the visitor read the form in, then the event default | Fixed wording, so no override. The page behind the link uses the same language | `functions/src/events/subscribers.cjs`; tests `functions/src/events/subscribers.test.cjs` |
| `ticket.order_confirmation` | `functions/src/email/templates/ticket.order_confirmation.cjs` | Yes | PR review | The order's `registrationLanguage`, then the event default. Complimentary orders store no language, so they use the event default | English override rule above | `functions/src/ticketing/commerceEmail.cjs`; tests `functions/src/ticketing/commerceEmail.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `ticket.attendee_confirmation` | `functions/src/email/templates/ticket.attendee_confirmation.cjs` | Yes | PR review | The purchaser gets the order language. Other attendees get their account's `registrationLanguage`, then the event default. An email that matches no account or more than one account uses the event default | English override rule above | `functions/src/ticketing/commerceEmail.cjs`; tests `functions/src/ticketing/commerceEmail.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `ticket.payment_processing` | `functions/src/email/templates/ticket.payment_processing.cjs` | Yes | PR review | The order's `registrationLanguage`, then the event default | English override rule above | `functions/src/ticketing/commerceEmail.cjs`; tests `functions/src/ticketing/commerceEmail.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `ticket.payment_failed` | `functions/src/email/templates/ticket.payment_failed.cjs` | Yes | PR review | The order's `registrationLanguage`, then the event default | English override rule above | `functions/src/ticketing/commerceEmail.cjs`; tests `functions/src/ticketing/commerceEmail.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `changeRequest.received` | `functions/src/email/templates/changeRequest.received.cjs` | Yes | PR review | The requester's `registrationLanguage`, then the event default | Shipped wording only; a saved override is never read | `functions/src/admin/changeRequestNotices.cjs`; tests `functions/src/admin/changeRequestNotices.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `changeRequest.done` | `functions/src/email/templates/changeRequest.done.cjs` | Yes | PR review | The requester's `registrationLanguage`, then the event default | Shipped wording only; a saved override is never read | `functions/src/admin/changeRequestNotices.cjs`; tests `functions/src/admin/changeRequestNotices.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `changeRequest.declined` | `functions/src/email/templates/changeRequest.declined.cjs` | Yes | PR review | The requester's `registrationLanguage`, then the event default | Shipped wording only; a saved override is never read | `functions/src/admin/changeRequestNotices.cjs`; tests `functions/src/admin/changeRequestNotices.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| Attendee event reminders (`announcement.email` frame) | Default reminder wording and the When and Where labels in `functions/src/reminders/attendeeSchedule.cjs` | Yes, for the default wording, frame, facts and button | PR review. **OPEN:** staff preview and approval of the revised reminder wording before the next release, as PR #1052 states | Each recipient's account `registrationLanguage`, then the language of a valid ticket's order, then the event default | Staff-written reminder wording has no Spanish version. Spanish recipients get it in English, marked `lang="en"`, inside the Spanish frame | `functions/src/reminders/attendeeSchedule.cjs`, `functions/src/announcements/compose.cjs`; tests `functions/src/reminders/attendeeSchedule.test.cjs`, `functions/src/announcements/compose.test.cjs` |
| Staff announcements (`announcement.email`) | Staff-written subject, message and button label, with an optional Spanish subject, message and button label | Yes, when staff write it. Both the Spanish subject and message are required together, plus the Spanish button label when the email has a button | Staff compose, preview and send; the preview shows both versions and how many recipients get Spanish | The recipient's account `registrationLanguage`, then the language of a valid ticket's order, then the event default; a retry keeps each address's earlier language | With no Spanish version, every recipient gets English | `functions/src/announcements/compose.cjs`, `functions/src/announcements/sends.cjs`, `functions/src/announcements/audience.cjs`, `apps/web/src/admin/components/AnnouncementEmailComposer.jsx`; tests `functions/src/announcements/sends.test.cjs`, `functions/src/announcements/messages.test.cjs`, `apps/web/src/admin/components/AnnouncementEmailComposer.test.jsx` |
| `ticket.cancelled` (attendee cancellation) | `functions/src/email/templates/ticket.cancelled.cjs` | Yes | PR review | The holder's account `registrationLanguage`, then the order's language when the holder bought the ticket, then the event default | English override rule above; the tickets link adds `lang=es` | `functions/src/ticketing/commerceEmail.cjs` (`sendCancellationNotice`, sent once per ticket when an admitting ticket is cancelled or refunded; a failed send adds an attention row to the order's audit trail); tests `functions/src/ticketing/commerceEmail.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `auth.otp` (sign-in code) | `functions/src/email/templates/auth.otp.cjs` | Yes | PR review | The language of the sign-in page that asked for the code, then the event default | English override rule above | `functions/src/auth/otp.cjs`, `apps/web/src/components/SignInPanel.jsx`; tests `functions/src/auth/otp.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `account.welcome` | `functions/src/email/templates/account.welcome.cjs` | Yes | PR review | The event default. A new account has saved no language yet | English override rule above; Spanish links add `lang=es` | `functions/src/users/lifecycle.cjs`; tests `functions/src/users/lifecycle.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `ticket.get_ticket` | `functions/src/email/templates/ticket.get_ticket.cjs` | Yes | PR review | The account's `registrationLanguage`, then the event default | English override rule above. A button label typed in the ticket settings is sent as written. A checkout link on another site is not changed | `functions/src/ticketing/registrationPrompt.cjs`; test `functions/src/ticketing/registrationPrompt.test.cjs` |
| `ticket.claim_prompt` | `functions/src/email/templates/ticket.claim_prompt.cjs` | Yes | PR review | The account's `registrationLanguage`, then the event default | English override rule above; the claim link adds `lang=es` | `functions/src/ticketing/registrationPrompt.cjs`, `functions/src/ticketing/providers/manual.cjs`; tests `functions/src/ticketing/providers/manual.test.cjs`, `functions/src/email/attendeeTemplates.test.cjs` |
| `feedback.confirmation` | `functions/src/email/templates/feedback.confirmation.cjs` | Yes | PR review | The language of the page the feedback form was sent from, then the event default | English override rule above | `functions/src/admin/feedback.cjs`, `apps/web/src/components/FeedbackModal.jsx`; test `functions/src/admin/feedback.test.cjs` |
| **OPEN:** Contact form message to the event inbox | Inline text in `functions/src/public/contact.cjs` | No | PR review | None. Staff receive it | English | `functions/src/public/contact.cjs`; test `functions/src/public/contact.test.cjs` |
| **OPEN:** `admin.access_granted` | `functions/src/email/templates/admin.access_granted.cjs` | No | PR review | None | English | `functions/src/admin/accessMail.cjs`; test `functions/src/admin/access.test.cjs` |
| **OPEN:** `admin.signup_deletion` | `functions/src/email/templates/admin.signup_deletion.cjs` | No | PR review | None. Owners receive it | Fixed wording, so no override | `functions/src/maintenance/signupRetention.cjs`; test `functions/src/maintenance/signupRetention.test.cjs` |
| **OPEN:** `invoice.send` | `functions/src/email/templates/invoice.send.cjs` | No | PR review | None | English | `functions/src/admin/invoiceEmail.cjs`; test `functions/src/admin/invoiceEmail.test.cjs` |
| **OPEN:** `speaker.invite` | `functions/src/email/templates/speaker.invite.cjs` | No | PR review; staff wording editor | None | English | `functions/src/speakers/invites.cjs`; tests `functions/src/speakers/invites.test.cjs`, `functions/src/speakers/mailTemplates.test.cjs` |
| **OPEN:** `speaker.accepted` | `functions/src/email/templates/speaker.accepted.cjs` | No | PR review; staff wording editor | None | English | `functions/src/speakers/mailTemplates.cjs`; test `functions/src/speakers/mailTemplates.test.cjs` |
| **OPEN:** `speaker.confirmation` | `functions/src/email/templates/speaker.confirmation.cjs` | No | PR review; staff wording editor | None | English | `functions/src/speakers/confirmation.cjs`; test `functions/src/speakers/confirmation.test.cjs` |
| **OPEN:** `speaker.discussion_points` | `functions/src/email/templates/speaker.discussion_points.cjs` | No | PR review; staff wording editor | None | English | `functions/src/speakers/discussionPoints.cjs`; test `functions/src/speakers/discussionPoints.test.cjs` |
| **OPEN:** `speaker.profile_received` | `functions/src/email/templates/speaker.profile_received.cjs` | No | PR review; staff wording editor | None | English | `functions/src/speakers/profileSteps.cjs`; test `functions/src/speakers/profileSteps.test.cjs` |
| **OPEN:** `speaker.reminder` | `functions/src/email/templates/speaker.reminder.cjs` | No | PR review; staff wording editor | None | English | `functions/src/speakers/reminderCore.cjs`; test `functions/src/speakers/reminders.test.cjs` |
| **OPEN:** `pitch.receipt` | `functions/src/email/templates/pitch.receipt.cjs` | No | PR review; staff wording editor | None | English | `functions/src/sessions/pitchNotices.cjs`; test `functions/src/email/pitchTemplates.test.cjs` |
| **OPEN:** `pitch.accepted` | `functions/src/email/templates/pitch.accepted.cjs` | No | PR review; staff wording editor | None | English | `functions/src/sessions/pitchNotices.cjs`; test `functions/src/email/pitchTemplates.test.cjs` |
| **OPEN:** `pitch.declined` | `functions/src/email/templates/pitch.declined.cjs` | No | PR review; staff wording editor | None | English | `functions/src/sessions/pitchNotices.cjs`; test `functions/src/email/pitchTemplates.test.cjs` |

## Open decisions

- Mail scope (Joe, Dec. 17, 2026): every attendee email has a Spanish
  version on a bilingual site. Staff and organizer email stays English.
  Speaker and pitch mail is not attendee mail and stays OPEN.
- Welcome email: `account.welcome` uses the event's default language, because a
  new account has saved no language yet. This is the accepted behavior, not an
  open row.
- Spanish attendee mail also shows the event dates in Spanish, and its sign-in
  and schedule links add `lang=es`.
- Staff announcements (Joe, Dec. 17, 2026): the Spanish version is optional.
  Empty Spanish fields send the English email to everyone.
- Attendee cancellation email (#1051): a Stripe ticket that admitted its
  holder and is then cancelled by staff, refunded by allocation or ended by a
  full refund sends one email to the ticket holder. There is no staff preview.
- The attendee profile form records the reader's language but shows English
  text. The session pitch form
  is English only.
- My schedule, private session notes, session materials and the speakers,
  speaker detail, updates and sponsors pages translate only some labels.
- Crawler cards for the updates list and the update, speaker and sponsor
  detail routes are marked Spanish under `lang=es` but carry English text.
- Update posts, speaker profiles and registration questions have no Spanish
  fields.
