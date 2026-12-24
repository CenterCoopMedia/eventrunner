### Added

- After a built site's Stripe account is connected again, the provisioning
  workflow moves the new key to the site, registers its payment route and
  deploys it. Paid sales stay closed until the site has checked the key. A run
  that stops leaves a note for the site and alerts the operators (#676).
