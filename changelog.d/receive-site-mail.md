### Added

- A site's own address, `hello@<name>.eventrunner.org`, receives mail. Each email goes to the people
  under **Mail to hello@… goes to** in Event settings, or to the Owners when that list is empty.
  An answer goes straight to the person who wrote. Spam, a sender that cannot be confirmed and files
  that are too large are named at the top of the email.
- `provision-client.cjs --site-mail check|apply` turns this on for a site from before this change,
  and puts the old DNS record back when the website stops working.
