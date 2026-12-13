### Changed

- Live updates now wait for the hero image on every public page, including
  pages whose code loads separately, such as the schedule. The wait starts
  when the page's content is first shown.
- The public ticket lookup behind the header and home registration buttons
  no longer starts live updates. Any other request that asks for App Check
  before the reader acts waits for the hero in the same way (#625).
