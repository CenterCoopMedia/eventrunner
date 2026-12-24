### Added

- After a built site's Stripe account is connected again, the provisioning
  workflow moves the new key to the site, registers its payment route and
  gives the running functions the key. The site keeps its version. Paid sales
  stay closed until the ended mark on the site is cleared. A run that stops leaves a note for the site and alerts the operators (#676).
