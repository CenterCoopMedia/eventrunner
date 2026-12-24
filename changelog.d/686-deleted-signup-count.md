### Fixed

- **Decommission client** no longer counts a sign-up that staff deleted. The
  record that stays has no name and no address, but it stopped `purge-now` on a
  site with no people (#686).
