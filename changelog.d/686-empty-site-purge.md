### Changed

- Decommission client `purge-now` turns off database delete protection by itself for a site with 0 attendees, 0 sign-ups and 0 orders, after the exact site name is confirmed. It counts right before the change and stops on any other count or a failed read. The scheduled deletion and every site with people keep the manual step (Deploy Runbook §12.6, #686).
