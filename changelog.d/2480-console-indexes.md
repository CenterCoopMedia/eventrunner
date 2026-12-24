### Fixed

- For operators: a Console deploy with a new Firestore index now waits until the index is ready before the new functions go live, as a client site deploy does. A failed index build stops the deploy and names the index. (#2480)
