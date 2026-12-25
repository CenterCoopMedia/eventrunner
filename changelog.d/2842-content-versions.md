### Changed

- A page reads one small record with the content versions, and reads a content collection only
  when it changed after the page was built. A home page load of the demo content reads 7
  documents instead of 114. Edits show on open pages as before (#2842).
- The schedule's format filters no longer change their order while the page loads (#2842).
