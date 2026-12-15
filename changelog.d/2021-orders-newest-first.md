### Changed

- The Ticketing Orders list shows the newest orders first, and its Created column sorts every matching order by creation time in either direction across filters and pages (#2021). Deploy the new Firestore indexes and let them finish building before the functions that use them.
