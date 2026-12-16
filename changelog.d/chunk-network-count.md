### Changed

- When a page file fails twice on the build the site still serves, the visitor's connection failed and nobody can act on that one report. Such failures are now counted in `system_error_counts/chunk-network` instead of opening an error alert each time. Once five different visitors hit one since the last alert, a single alert opens, so a real rise still reaches the operator.
