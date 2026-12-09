### Fixed

- Every valid ticket now joins the account whose verified email matches the
  ticket email, not only the buyer's own paid Stripe seat. Free, complimentary,
  promo-code and Eventbrite, manual or imported tickets, and seats bought for a
  colleague, link when the ticket is saved, when the account is created, or at
  sign-in. Holders no longer sit as empty pending accounts. Emails compare
  trimmed and lowercased everywhere (#1775).
- An Eventbrite attendee whose ticket someone else bought can claim it with the
  order number (#1775).
