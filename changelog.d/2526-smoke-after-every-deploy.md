### Fixed

- Every client deploy checks the live site again. A deploy that did not change the Firestore indexes skipped the check, and a site build from the Console then reported a failed deploy that had worked (#2526).
