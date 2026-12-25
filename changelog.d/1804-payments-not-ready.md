### Changed

- After a first Stripe account is connected, the site sells no paid ticket until Stripe allows payments on the account. The Ticketing page names the connected account and what Stripe still needs, and each Owner gets an email when details are missing and when Stripe allows payments (#1804).

### Fixed

- While the site waits for Stripe, the Ticketing page no longer empties the lists of orders and tickets every 30 seconds. When Stripe refuses the key during that wait, the page offers **Connect Stripe again** (#1804).
