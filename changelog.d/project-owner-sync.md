### Added

- The site builder makes the operators in `EVENT_PROJECT_OWNER_EMAILS` owners of each new client project. Where Google refuses Owner for a user, they get Project IAM Admin instead. A new `sync_owners` run of the Provision client workflow gives the same access on every built client project and logs which role each operator holds after readback (#2088).
