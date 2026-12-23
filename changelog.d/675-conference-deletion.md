### Added

- The hourly job can delete the attendee and order data of a conference 365 days after its last day, after two emails to every Owner. Speakers, the program and the amounts on each order stay. An order with an open payment, refund or dispute keeps its names until that is settled. **Data export** shows the date, why a deletion waits, and what it did. It is off on every site until an operator runs `scripts/set-data-retention.cjs --conference --on` (#675).
