### Changed

- The check after a deploy reads from Google that every function is ready and open to the public, and calls only four of them. Before, it called all of them at once, which took a site close to its CPU limit for about 15 minutes, so visitors could get errors (#2294).
