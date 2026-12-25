# ADR 0004: Organizer-owned Stripe ticket commerce

## Decision

- One event deployment sells through one organizer-owned Stripe account, in one explicit test or
  live mode and one currency. The organizer owns receipts, refunds, disputes, payouts and payment
  support. Event Runner takes no platform fee and routes no funds.
- Buyers pay on Stripe-hosted Checkout with a fixed set of payment methods: cards, including card
  wallets such as Apple Pay and Google Pay, Link and ACH Direct Debit. Checkout offers
  a method from that set only when the organizer's account has it on. No card or bank data enters
  Event Runner.
- An ACH payment settles days after Checkout completes. Its seats stay held until it settles and
  are released if the bank refuses it. Ticket Checkout leaves ACH out when the first remaining
  day that the tickets admit is within five business days of the hold's expiry. An invoice stays
  unpaid and takes no second link until the bank payment settles.
- The server is the only pricing authority. It prices tickets, add-ons and Event Runner promo
  codes from its private catalog inside the reservation transaction. Stripe's adaptive pricing,
  automatic tax and promotion codes stay off, and no client amount or Price ID is trusted.
- Payment state comes only from signed webhooks and fresh reads of the Stripe objects, converging
  through the existing ticket sync queue. Redirects, cancellations and local clocks never grant
  admission or release inventory.
- Money goes back only through the Stripe Dashboard. Event Runner reads refunds and disputes and
  decides admission from them; it has no refund API.
- The same account may take one other kind of payment: a fixed-amount Checkout Session against an
  issued sponsor invoice. It reserves no inventory and grants no admission.
- An organizer connects Stripe through Connect OAuth. Each event project holds only that account's
  access token, never the platform key.
- Live Connect webhooks arrive at one trusted Console receiver, which forwards each event to the
  one site that owns the account, re-signed with that site's secret. The site's own verification
  and deduplication stay unchanged.
- An add-on rides on one seat and is never admission on its own.

## Why

The organizer is the merchant of record, so the money, its liability and its support stay in the
organizer's account. Hosted Checkout keeps card data and most compliance scope at Stripe. One
pricing authority avoids two systems disagreeing about what a buyer owes, and reconciliation can
compare Stripe's totals against a single expected amount. Browser signals are unreliable and
forgeable; only signed provider state can move money-backed records. Keeping refunds in Stripe
leaves refund decisions with the party that holds the funds.

Each event runs in its own project. A platform key in every project would let one compromised
project act on every connected account; a per-account token limits a leak to one organizer.
Stripe sends all Connect events to platform endpoints, so one receiver must route them, and an
unrouted or retired site must not cause failures that disable delivery for every account.

## Options considered

- **Platform key with a `Stripe-Account` header:** rejected because one leaked project key would
  reach every organizer. A move to it would need a separate service that only the hosting team
  controls.
- **Stripe Invoices, Payment Links, subscriptions, destination charges or application fees:**
  rejected. They add a second billing system or put Event Runner in the flow of funds. Invoice
  payments use a plain Checkout Session for this reason.
- **Stripe promotion codes:** rejected so that only one place sets a price.
- **Every method the organizer's account has on:** rejected. Some accounts turn on
  buy-now-pay-later methods such as Klarna and Affirm, and the organizer does not want them for event
  tickets, so the site names the methods it accepts.
- **In-app refunds:** rejected; the organizer refunds in Stripe and Event Runner follows the result.
- **Embedded Checkout:** deferred. Hosted Checkout shipped first; embedding remains follow-on work.
- **Restocking capacity after cancellation or refund:** not done. An audited comp within remaining
  capacity covers corrections without reopening oversell risk.
- **Migrating historical Eventbrite sales:** not supported. Changing merchant, currency or event
  identity after sales needs a fresh event project.
