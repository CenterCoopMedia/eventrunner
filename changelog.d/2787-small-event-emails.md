### Fixed

- Typing a new start date over an event keeps its length. While the year was typed, the end could move to the year 3852 (#2787).
- One publish of a new meeting link and a new date asks once and sends one email, with the new link and the new date. Before, it sent two, and the first had the old date. If the publish stops after the link is saved, the email about the link waits at least 15 minutes for you to press **Publish** again (#2787).
- The sign-up form says that each person needs their own email address. It refuses an address that the page just used with another name. Before, the second person got no place and no notice of it (#2787).
- A change to "How to join", such as a new passcode, asks whether to email the people who signed up. The box starts clear (#2787).
- A later change with no email no longer clears the mark of a person who missed an earlier one (#2787).
- When the server refuses a name or an email address at sign-up, the form marks that field. Before, it told the visitor to check the connection (#2787).
