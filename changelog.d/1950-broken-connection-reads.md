### Fixed

- A finished deploy no longer fails when a read after it loses its connection (ECONNRESET, EPIPE). A Google API read during a deploy, the functions inventory included, and each smoke-test check after hosting are sent again up to five times over 30 seconds. They then fail with the last cause. A write that loses its connection still fails at once, because it may have landed, and a real error answer from the smoke test is still final (#1950).
