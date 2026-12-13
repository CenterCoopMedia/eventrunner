### Changed

- An open site's first page load no longer downloads the coming-soon page or
  the ticket request code. The coming-soon page arrives as its own file. A
  site built while coming soon starts that file with the first page, and
  the ticket requests load with their first use. This frees about 1.7 KB of
  compressed JavaScript under the first-load budget (#1870).
