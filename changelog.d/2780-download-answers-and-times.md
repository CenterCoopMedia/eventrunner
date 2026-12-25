### Fixed

- When one account holds several tickets, the attendee download has a row for
  each valid ticket with answers, under that ticket's holder. Before, it held
  the answers of one ticket only, under the account's name, so a guest's diet
  or access needs were missing or read as the account owner's. The account
  keeps a row of its own when no ticket row has its name. The page states the
  number of attendees and of rows (#2780).
- Times in the data export spreadsheets, in the CSV files of the event data
  package, in the speaker readiness file, in the sign-up file of an event and
  in the event email list are on the event's clock, and the column header names
  the time zone. An evening check-in no longer falls on the next day (#2780).
