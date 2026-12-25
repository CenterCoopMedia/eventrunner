### Fixed

- After an operator publishes ticket limits, a ticket that was sold for certain
  event days opens sessions on those days only. Before, a one-day ticket opened
  every session that its ticket type opened. A site without ticket limits stays
  as it is (#557).
- Ticket limits can include the tickets that a site imported before it sold its
  own, also when the site had no event ID at that time. Before, those tickets
  opened nothing once limits were published, and no setting could change that
  (#557).
