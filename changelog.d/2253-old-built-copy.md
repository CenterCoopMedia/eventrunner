### Fixed

- A page no longer draws old content and then jumps when an organizer
  published a change after the site was last built. It keeps its loading
  frame until the current content arrives. A page whose built-in content is
  current opens as before, and with no connection the page shows the content
  it has (#2253).
- On a site with the site publisher, a change to a public speaker now rebuilds
  the site, as a content publish does (#2253).
