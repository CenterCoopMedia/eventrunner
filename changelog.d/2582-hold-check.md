### Changed

- When someone's browser closes without letting go of a record in the admin,
  the next person to open the record no longer has to take it over. Their
  editor checks whether the other tab is still open, and if it does not
  answer they can edit. If that tab comes back before they change anything,
  it gets the record back (#2582).
