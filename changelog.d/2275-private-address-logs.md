### Fixed

- Google's request log no longer keeps the private codes in calendar addresses and in the cancel, confirm and unsubscribe links of emails, or the Eventbrite webhook secret. New sites get the log rule during setup, and an operator can check or set it on a finished site. The five functions write their own status and duration instead (#2275).
