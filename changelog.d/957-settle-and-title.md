### Fixed

- A page that ends on a way to sign in now says so after a wait (#957).
  Before, a screen reader heard "Checking your sign-in…" and then nothing.
  Pages with a sign-in form say "Sign-in options are ready.", and pages
  with a sign-in link say their own prompt, such as "Sign in to see your
  dashboard."
- The browser tab names an account page while it loads (#957). Before, it
  read "Event site", then the event's name until sign-in answered, and some
  pages never added their own name. The served page now carries the event's
  name and the page's name from the first byte.
