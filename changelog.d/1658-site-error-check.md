### Added

- Each site answers `siteErrorCheck` with the number of its open errors, their
  kinds and the shape of the page they came from. Only the email-reconcile
  workflow can call it, and it returns no message, address or id (#1658).
