### Fixed

- A client's Functions deploy now recovers by itself from Google's write quota and from a new project's Eventarc and permission setup. It retries only the failed Functions, waiting between tries for up to 30 minutes, and every failed deploy ends its log with each failed Function and its cause (#1807).
