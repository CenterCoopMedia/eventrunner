### Fixed

- For operators: a deploy no longer stops at **Wait until every index is ready** with HTTP 400 from the Firestore index list. When Google refuses that list, the error now gives Google's reason. (#2480)
