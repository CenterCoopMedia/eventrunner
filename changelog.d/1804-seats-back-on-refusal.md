### Fixed

- When Stripe refuses to open a payment page, the site puts the seats, the promo code uses and the free tickets of the order back at once, tells the buyer that nothing was charged, and lets them order again. Before, the seats stayed held for up to a day and the buyer could not start another order. If the account takes no payments, the site also closes paid ticket sales until Stripe allows them (#1804).
