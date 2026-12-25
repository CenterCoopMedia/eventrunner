### Fixed

- Keep Save available in admin editors when we could not tell if a save was stored. A second save stops if someone else changed the same fields. Forms where a second save could add a second record stay locked and say how to start again (#2781).
- Keep the page and its unsaved text when the answer to an upload, a save or a publish in an admin editor is lost (#2781).
- Say which draft stops Publish all, and what it needs, instead of only "Try again" (#2781).
- After a lost answer, the next save in an admin editor stores what the form shows. Before, the page could say "saved" while the site kept other text (#2781).
- Accept a settings, page, registration form or speaker status save that is sent again and is stored already. A change by someone else is still refused (#2781).
- Show what the site has when you discard after a lost answer in Features, Coming soon and Badges (#2781).
- Keep typed text when an event's new address was stored but its answer was lost (#2781).
