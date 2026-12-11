### Security

- `EVENT_APP_CHECK_ENFORCED=true` now also requires an App Check token for public ticket checkout, paid and free. Staff comp orders and the ticket catalog are not gated (#1848).
- Limit sign-in code requests to 30 per 15 minutes per client IP, whether or not App Check is on (#1848).
