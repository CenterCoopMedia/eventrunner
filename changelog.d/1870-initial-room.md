### Changed

- An open site's first page load no longer downloads the coming-soon page or
  the ticket request code. The coming-soon page arrives as its own file. A
  site built while coming soon starts that file with the first page, and
  the ticket requests load with their first use. This frees about 1.7 KB of
  compressed JavaScript under the first-load budget (#1870).
- Public pages also load about 1.4 KB less compressed JavaScript before
  their first paint (#1870). The sign-in requests and the live-updates
  listener and feed now load with the code that uses them.
- Public pages load about 2 KB less compressed JavaScript before their first
  paint (#1870). The upload checks, the stepper draft forms, a session's time
  formatting and the client error sender now load with the code that uses
  them. First paint keeps the error listeners and the cleanup of another
  account's drafts.
