### Added

- The console setup, Event settings and the organizer profile refuse a reply, help, conduct, contact
  form or public contact address whose domain cannot receive email, and say what to enter instead.
  An address that was saved earlier does not stop other changes.
- `scripts/check-mail-hosts.cjs` lists which of these settings cannot receive mail on each site,
  without printing an address.
