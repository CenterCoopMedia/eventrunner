### Removed

- A finished build, an archive, a purge and a restore no longer add a site to or remove it from the `AUTO_DEPLOY_ENVIRONMENTS` list, and archive and purge no longer wait for that removal. A merge to `main` deploys no client site, so nothing reads the list as a deploy list. The security rollout still reads it as the list of sites that predate the console (#1808).
- The Provision client workflow no longer has its own 15-minute schedule. The console's Cloud Scheduler job already starts the team sync (#1808).
