### Fixed

- Typing a new start date over an event keeps its length. While the year was typed, the end could move to the year 3852 (#2787).
- One publish of a new meeting link and a new date asks once and sends one email, with the new link and the new date. Before, it sent two, and the first had the old date (#2787).
- The sign-up form says that each person needs their own email address when somebody signs up another person, and refuses the address that the page just used. Before, the second person got no place and no notice of it (#2787).
- A change to "How to join", such as a new passcode, asks whether to email the people who signed up. The box starts clear (#2787).
- A later change with no email no longer clears the mark of a person who missed an earlier one (#2787).
- When the server refuses a name or an email address at sign-up, the form marks that field. Before, it told the visitor to check the connection (#2787).
