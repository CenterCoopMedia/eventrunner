### Fixed

- A search for an order or an admission ticket now reads every record. On an event with more than 250 tickets or orders it could say that none was found for a person who has one (#2788).
- After a CSV import, the ticket list shows every ticket. It left out some tickets that were made at the same moment (#2788).
- The ticket import names every row that it does not import, with the email address and the reason. After row 50 it showed only a count. When two different tickets in the file have one ticket reference, it says so (#2788).
- A CSV file that Excel saved on Windows keeps its accents, and the page asks you to check the names. If some letters in a file are damaged, the page tells you to look for them. In both cases the ticket preview lists every row with its name. A file that cannot be read is refused, with the format to save it in. This applies to tickets, complimentary tickets, records and session pitches (#2788).
- On the complimentary ticket and session pitch imports, you can choose the same file again after you correct it (#2788).
