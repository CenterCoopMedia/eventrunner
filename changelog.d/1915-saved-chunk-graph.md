### Changed

- A saved public copy of the site now carries all the code its pages can
  load, except pages that always need the network and the admin. The list
  comes from the build itself, so code moved to load on demand is no longer
  missing from saved copies. CI fails when a saved page could load code that
  the saved copy does not carry (#1915).
