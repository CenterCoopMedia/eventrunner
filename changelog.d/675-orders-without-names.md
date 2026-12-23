### Added

- A ticket order can lose its names and keep its amounts, refunds, disputes and Stripe ids. A refund or a dispute that arrives later updates the order, and brings back no ticket and sends no email. Nothing uses this yet (#675).
