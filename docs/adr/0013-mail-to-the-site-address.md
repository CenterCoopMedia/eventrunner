# ADR 0013: Mail to a site's own address goes through Postmark

## Decision

1. **`hello@<name>.eventrunner.org` receives mail through the site's own Postmark server.** The
   site's name has an MX record to Postmark, and Postmark hands each email to a function on that
   site.
2. **The function sends a new email to the people whom the site names**, with the sender as
   Reply-To. The people answer from their own mailboxes, straight to the sender. The site is not a
   mailbox and stores no email text.
3. **An empty list means the Owners.** Nothing is copied to the list at the build, so a new Owner
   gets the mail and a former Owner does not.
4. **The list is private.** It is in `config/mail`, because `config/event` is public.
5. **The site's name has an A record, not a CNAME.** A name with a CNAME cannot hold an MX record.

## Why

People reply to the address that wrote to them. A client who starts with Event Runner has no
mailbox there, and mail to the address was lost without a word. An Owner proved an address when
signing in, so nobody has to confirm anything, and nobody has to change DNS.

## Options considered

- **Cloudflare Email Routing.** Rejected: it forwards only to an address whose owner selected a link
  in an email from Cloudflare, and one zone holds at most 30 domains with email.
- **One Postmark server for all sites.** Rejected: one site's failure or spam would touch the mail
  of every site, and a server has one inbound domain.
- **Copy the Owners to the list at the build.** Rejected: the list would keep a person who left.
