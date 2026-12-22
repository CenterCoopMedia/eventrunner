### Added

- The server can store an organizer profile (`config/organizer`: name, logo, summary, description, website, links and contact email) and answer an event list, `listEvents`, with upcoming and past events. The list holds small events and events with a page elsewhere, such as a conference on its own site, and it names the current flagship event. Shared links to `/events` and to each event carry their own title, picture and structured data, and the sitemap lists them.
- A **Small events** switch in Features, off on every site. While it is off, `/events` stays an ordinary page address. A site that already has a page there must move it before the switch can turn on.
