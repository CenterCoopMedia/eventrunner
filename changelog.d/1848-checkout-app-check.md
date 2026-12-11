### Security

- `EVENT_APP_CHECK_ENFORCED=true` now also requires an App Check token for public ticket checkout, paid and free. Staff comp orders and the ticket catalog are not gated (#1848).
- The App Check gate on email-code sign-in initializes Firebase before checking the token. Before, a fresh server instance refused every sign-in once enforcement was on (#1848).
