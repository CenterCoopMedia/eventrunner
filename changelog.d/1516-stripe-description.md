### Added

- Ticket settings have a **Stripe description** for each ticket payment, defaulting to the event name. Checkout Sessions and PaymentIntents also carry event name, site, ticket type and order ID metadata, with no attendee details, so organizers can find ticket sales in their own Stripe account (#1516).
