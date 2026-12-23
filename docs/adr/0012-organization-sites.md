# ADR 0012: An organization site for the profile and small events

## Decision

1. **An organization site is one Firebase project that belongs to one organization.** It holds the
   organization's public profile and any number of small events (webinars, workshops, trainings).
2. **A conference is its own site**, with its own project, as today. On the organization site it is
   an event record with a link to that site. [ADR 0010](0010-events-under-one-client-host.md) can
   serve both under the same host.
3. **`/` on an organization site is the profile**, with a featured event and the upcoming events.
   The full event list is `/events` and a small event is `/events/<slug>`. `/` on a conference site
   stays the conference home.
4. **The `events` feature makes a site an organization site.** It is off by default, so an existing
   site changes only when it is moved on purpose.
5. **Small events are one publishable collection, `cmsEvents`**, under the draft, publish, history
   and restore model of [ADR 0001](0001-event-platform-v1.md), decision 4.
6. **Private facts live outside the event document.** The meeting link and the sign-ups have their
   own collections.
7. **The organization is the "organizer"** in code, admin copy and public copy. "Organization"
   keeps its two present meanings: a sponsor or partner on the event site, and the client account
   in the console.
8. **People on a small event are stored on that event.** They are not records in `speakers`.
9. **An event run with other organizations still belongs to one site.** The others are a public
   credit on the event, its "co-organizers". They get no role and no part of the money or sign-ups.
   A conference site keeps the same list in its settings, and only the operator sends its emails,
   so the email footer carries the operator's postal address alone.

## Why

A one-hour webinar cannot carry the cost of a conference site: a Google project, a mail server,
two deploys, a signup link and an access list of its own. As a document in a project that already
exists, it costs a save and a publish.

The main address of an organization is about the organization. A conference is there for a few days
of the year, and a visitor who comes for a workshop should not land on its home page. The profile
stays, and each conference passes through it as the featured event, with its own colors.

The conference is where the coupling is. The event settings, schedule, speakers, registration
status, reminders and announcements all assume one event, and its home page assumes `/`. On its own
site none of that moves, and one rule says what `/` shows.

The boundary that matters is between clients, and it does not move. Each client keeps its own
data, billing, access list and failure domain.

Publishing copies every field of a draft to a document that anyone can read. A private field on
the event would be one mistake from being public, so the meeting link is never on it.

"Organizer" is the word visitors and staff already read for the people who run the event, and it is
the matching term in the structured data that search engines read.

Reusing `speakers` would list a workshop instructor in the conference's speaker directory and
structured data, and bring approval, invitations and a portal that a small event does not need.

One organization has to answer for the money, the sign-ups and the address in the email footer, and
the site's own already does. Partners asked to be named, which needs no access.

## Options considered

- **The conference and the small events on one site.** Rejected. It saves an organization with one
  conference a second project and a second sign-in. But both want `/`, so the profile would have no
  address of its own, or the conference home would have to move.
- **Many conferences in one project.** Rejected. Orders and tickets already carry an event id, but
  the ticket catalog and its inventory are one document each. The event settings, sessions,
  speakers, pages and publishing have no event scope at all, and no rule or index names one. In
  December 2026, 209 source files read the event settings, 43 name the session collection, 32 the
  speaker collections and 34 the page collection.
- **One project per event, grouped only by ADR 0010.** Rejected for small events: it keeps the
  full project cost and a separate sign-in for each webinar.
- **One shared site for many organizations.** Rejected: it gives up the boundary between clients.
- **Small events as pages.** Rejected: a page has no start time, so it cannot move from upcoming
  to past, close its sign-up or send a reminder.
- **A role for each event.** Rejected: the events of one organization share their staff, so a
  boundary between them protects nobody and adds a second access list to keep.
