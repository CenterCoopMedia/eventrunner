### Added

- Let a client deploy wait for the rehearsal site's deploy (`after_run`). It starts only if that run succeeds at the same commit, so one commit can go to every site while `main` moves on (#1532).

### Changed

- Every deploy now checks that the live site serves the commit it deployed and that its main pages load (#1532).
