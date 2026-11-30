### Added

- Operator scripts accept `EVENT_GCLOUD_TOKEN` to read Firestore with
  short-lived tokens from a saved `gcloud` login, so an operator can run the
  ticket grant inventory without a service account key file.
