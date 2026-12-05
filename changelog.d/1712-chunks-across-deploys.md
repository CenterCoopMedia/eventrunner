### Fixed

- Keep page files loading in tabs that were open before a deploy: each Hosting deploy ships the previous release's files again for 48 hours, and the automatic recovery reload loads the page from the network instead of a cached copy (#1712).
