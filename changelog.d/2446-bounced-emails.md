### Fixed

- The count of failed emails on the **Overview**, and the **Failed or bounced** choice in the **Email log**, now include emails that bounced after the mail service took them. A bounce no longer turns into "Suppressed" when the address is blocked because of it, and an out-of-office reply no longer shows as a bounce. (#2446)
- For operators: this release adds four `sent_emails` indexes to `firestore.indexes.json`. They must be built on a site before its new functions go live. Until then the Overview says that the failed emails could not be counted, and the **Failed or bounced** choice shows an error. (#2446)
