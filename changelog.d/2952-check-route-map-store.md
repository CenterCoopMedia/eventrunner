### Fixed

- Archive and purge now stop before their first change when an event was published on a client host and `CONSOLE_CLIENT_ROUTE_MAP_BUCKET` is not set. The message names the variable and the host. Before, the archive marked the site as archived and left its Hosting on, and the purge ended the option to restore and then failed (#2952).
