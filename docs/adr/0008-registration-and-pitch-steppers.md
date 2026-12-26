# ADR 0008: Registration, session pitch and speaker steppers

## Decision

Every multi-step public intake in Event Runner is a stepper. The numbers below are the section
numbers that code comments, tests and the changelog cite.

1. **One stepper pattern.** One shared component serves the public site and the admin panel.
   Each step has its own address, **Next** checks only the current step, a later step cannot
   open before the earlier ones pass, and submit appears only on a final **Review** step. Drafts
   stay in the tab: the session pitch keeps its whole draft there, and registration and the
   speaker profile save each step to the server on **Next**.
2. **Session pitch.** The pitch form collects format, length, track, audience and up to four
   co-presenters, with choices that staff set on the pitch call. Co-presenters get no email
   at submit.
3. **From pitch to speakers.** Accepting a pitch makes or links one speaker per presenter and
   can invite them in the same action. Speakers then complete a profile stepper. A submitted
   profile sends its own acknowledgement; the session confirmation email stays a separate
   staff action, because it names a confirmed time and room. Logistics answers live in a
   staff-only record apart from the public speaker copy.
4. **Attendee questions.** A standard set plus at most 10 custom questions. Answers are private
   to staff and the attendee, kept per attendee rather than per buyer, and access and dietary
   answers are treated as sensitive.
5. **Checkout and registration.** The buyer answers inside the checkout stepper, per ticket.
   Checkout never asks photo consent or the attendee directory, because a buyer cannot consent
   for a guest. The signed-in ticket holder answers those after the claim.
   Eventbrite, imported and ticketless events use a short **Complete your registration**
   stepper instead. Answers always belong to an account.
6. **Promo codes.** Event Runner computes the discount on the server, inside the reservation
   transaction. Stripe's own promotion codes stay off.
7. **Ingest and exports.** Imports and exports carry the new pitch, presenter, answer and
   logistics fields.

## Why

- One pattern gives every intake the same keyboard path, error handling and save behaviour,
  so the next form costs less.
- Speakers enter through pitches and invites only, so every speaker has a staff decision
  behind them.
- Access, dietary and logistics answers are sensitive personal data. Keeping them in records
  separate from public profiles means a projection bug cannot publish them.
- One place decides a price. Reserving a promo use with the seat reservation keeps open
  checkouts from exceeding a code's limit.
- Answers tied to an account can be read by their holder and are deleted with the account.

## Options considered

- **Server drafts for signed-in readers, so a reader can resume on another device.** Rejected:
  a step saved on **Next** plus a tab-only copy of unsaved text covers reloads without storing
  half-finished answers on the server.
- **Send the session confirmation email when a speaker submits a profile.** Rejected: that email
  names a confirmed time and room, which a profile submission does not establish.
- **Stripe promotion codes.** Rejected: Stripe and Event Runner would both decide prices.
- **One long page per form.** Rejected for flows with three or more groups of fields.
- **Not in scope:** open speaker sign-up without a pitch; group or table registrations,
  waitlists and per-session capacity; a general form builder beyond 10 custom questions.
