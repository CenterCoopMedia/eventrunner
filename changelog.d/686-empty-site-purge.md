### Changed

- Decommission client `purge-now` turns off database delete protection by itself for a site with 0 attendees, 0 sign-ups, 0 orders and 0 messages from people, after the exact site name is confirmed. It stops the site and its functions, counts again, and stops on any other count or a failed read. The scheduled deletion and every site with people keep the manual step (Deploy Runbook §12.6, #686).
