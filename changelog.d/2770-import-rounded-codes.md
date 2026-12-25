### Fixed

- Refuse a new ticket whose reference a spreadsheet rounded, such as `2.09877E+24`, and say how to
  keep the code. Before, the import made a ticket that its old QR code could not match (#2770).
