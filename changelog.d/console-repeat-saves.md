### Fixed

- In the Console, the hosting team can no longer send a client a second signup
  link by filling in the form again after a reload, or from a second person's
  form. While a link for that address and organization is open, a new one is
  refused, with a note to revoke the open link first. A used, revoked or
  expired link no longer counts (#2413).
- Console settings and agreement saves made from a page opened before someone
  else's save are refused, with a message to reload. The typed values stay on
  the page, so an older page can no longer put back old settings or an old
  agreement text as a new version. Saving the same values again changes
  nothing. No saved agreement version is changed (#2414).
