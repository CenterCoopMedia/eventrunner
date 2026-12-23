### Added

- Decommission client has a `cancel-purge` mode for a `purge-now` that stopped because an empty site got a record of a person after it was taken off. Before the first deletion step it gives the archived site back with every record; after it, the database stays until an operator turns delete protection off by hand. A test now fails when a site gets a new collection that the counts do not know (Deploy Runbook §12.6, #686).
