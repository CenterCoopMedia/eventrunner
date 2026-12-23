### Added

- The Provision client workflow has a `publisher_cleanup` mode for one client per run. `check` reports the cleanup mode, the number of publisher images and the image in use. `prepare` sets the dry run and turns on its log. `apply` turns the cleanup on only when the image in use is among the newest four and the dry-run log agrees (Deploy Runbook §9.4, #1536).
