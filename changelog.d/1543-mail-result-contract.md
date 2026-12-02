### Fixed

- Record Postmark's MessageID for every problem report email, fail the problem report trigger when the "received" email or the operator alert does not go out, and answer the report outcome workflow with HTTP 200 only when the reporter has the email (#1543).
