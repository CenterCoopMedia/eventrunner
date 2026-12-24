### Fixed

- A ticket order no longer says "Payment failed" while the buyer's payment is
  still under way. The site took Stripe's first payment state as a refusal. If
  it read that state on a finished checkout, it also released the seats and
  asked the buyer to pay again. Now only an attempt that Stripe reports as
  failed, or a cancelled payment, counts as failed (#2601).
