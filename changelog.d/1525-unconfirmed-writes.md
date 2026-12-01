### Fixed

- A save whose answer is lost (a dropped connection, a gateway timeout, or a
  server error with no specific code) no longer shows "not saved", "no
  change" or a refusal. The page now says the change could not be confirmed
  and how to check it (#1525).
- Profile saves, including custom badges, re-read the stored account after
  an unconfirmed save. A stored change shows as saved, and the photo upload
  is kept while the answer is unknown (#1524).
- Admin saves, bookmarks, reactions, schedule sharing, ticket claims, speaker
  answers, post reports, notification read states, change requests and
  private notes use the same three outcomes: confirmed, refused or
  unconfirmed (#1525, #1527).
