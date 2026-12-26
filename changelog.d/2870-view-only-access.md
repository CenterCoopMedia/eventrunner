### Added

- Give an address a view-only right with `viewAccess` on `config/bootstrap`. A viewer reads the
  admin pages and changes nothing: the server refuses every function that is not named as a read,
  and the Firestore rules refuse every write that an Owner or Editor can make. The right can end at
  a set time (#2870).
