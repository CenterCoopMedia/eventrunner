### Fixed

- For operators: a deploy with a new or changed Firestore index now waits until the index is ready before the new functions go live. A failed index build stops the deploy and names the index. A deploy with no index change takes the same time as before. (#2480)
