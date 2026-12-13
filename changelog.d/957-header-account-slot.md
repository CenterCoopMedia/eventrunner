### Fixed

- The header no longer offers "Sign in" to a signed-in reader while the
  site restores their session (#957). The account control holds an empty
  slot of its own size until sign-in answers, then shows "Sign in" or
  "Dashboard" in the same box, so nothing in the header moves.
