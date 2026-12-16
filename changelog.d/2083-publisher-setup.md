### Added

- The Provision client workflow has a `sync_publisher` mode. For one client the site builder made, it creates the site publisher's account, grants, image repository and job (Deploy Runbook §9.1), reads each grant back, and then turns the publisher on in the client's GitHub Environment. A refused grant leaves the publisher off, and a second run changes nothing. Deploy the client afterwards (#2083).
