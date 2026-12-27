### Added

- A new site's own `hello@` address receives mail. It goes to the Event Runner inbox until an Owner
  confirms forwarding with the link that Cloudflare emails to the reply address. Then it goes to
  the Owner.
- If that setup fails, the site still finishes, the operators get an alert, and the daily team sync
  tries again.
