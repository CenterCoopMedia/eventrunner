### Fixed

- The header no longer offers "Sign in" to a signed-in reader while the
  site restores their session (#957). The account control holds an empty
  slot until sign-in answers. The slot is sized for the expected answer:
  "Dashboard" when the browser remembers a signed-in session, "Sign in"
  otherwise. When that guess is right, the header does not move as the
  answer arrives.
