### Fixed

- Run the PR attribution check on `pull_request`, since GitHub refuses `pull_request_target` on public repositories by default and every PR run had failed at startup. Fork and Dependabot PRs pass with clean text and get a plain message when the read-only token cannot remove a line (#1622).
