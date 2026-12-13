### Fixed

- A saved site opened offline no longer says "Sign-in could not load" when
  the sign-in code cannot start (#1921). Public pages need no sign-in, and a
  reload cannot help without a connection. Sign-in loads again when the
  connection returns. The alert and its reload button still show for a
  failure while the browser is online.
