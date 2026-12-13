### Changed

- An open site's first page load no longer downloads the coming-soon page or
  the ticket request code. The coming-soon page arrives as its own file. A
  site built while coming soon starts that file with the first page, and
  the ticket requests load with their first use. This frees about 1.7 KB of
  compressed JavaScript under the first-load budget (#1870).
- Public pages also load about 2 KB less compressed JavaScript and 4 KB less
  CSS before their first paint (#1870). The sign-in requests, the
  live-updates listener and feed, the cleanup of saved form drafts, and the
  styles for session blocks, calling points, route marks, transfer lines and
  specimen labels now load with the code that uses them.
