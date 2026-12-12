### Fixed

- Opening an admin section starts its server functions as soon as the address is read, before the admin finishes loading, so the first delete or save no longer waits about 3 seconds for a cold start. Each function is started at most once in 10 minutes. A write request now checks the sign-in token once instead of twice (#1749).
