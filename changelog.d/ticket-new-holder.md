### Fixed

- A ticket that gets a new holder's email in a CSV import waits for that person
  to claim it. The import preview marks each row that takes a ticket from an
  account or removes answers waiting with a ticket, and the line beside the
  import button says how many accounts lose their ticket.
- The same applies when an attendee's email changes in Eventbrite, and the sync
  result gives the number of accounts. A change of only capital letters, spaces
  or characters that nobody sees is not a new holder.
- When two rows of a CSV name different emails for one ticket, the import leaves
  that ticket unchanged and says why. A cell with more than one plain address is
  refused.
- The CSV import chooses a column named Email before a column such as Buyer
  Email.
