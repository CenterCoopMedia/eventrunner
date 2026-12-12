### Fixed

- Admin screens that save or delete start their server functions when they open, so the first delete or save no longer waits about 3 seconds for a cold start. A write request now checks the sign-in token once instead of twice (#1749).
