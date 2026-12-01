### Fixed

- Mark an order for organizer review when Stripe refuses the site's key while checking its payment,
  instead of leaving it pending. A buyer who was already at Stripe Checkout when the connection
  ended may have paid. The order keeps its seats, nothing is refunded, and a check after a key
  replacement clears the mark (#676).
