# ADR 0012: One site for an organization's small events and its conference

## Decision

1. **One Firebase project per site, and one organization per project.** A site holds the
   organization's public profile, any number of small events (webinars, workshops, trainings) and
   at most one conference. An organization needs one site until it runs a second conference.
2. **The conference is not re-keyed.** It stays in `config/event` and the collections that belong
   to it. A site can have a conference, small events or both.
3. **Small events are one publishable collection, `cmsEvents`**, under the draft, publish, history
   and restore model of [ADR 0001](0001-event-platform-v1.md), decision 4. The document id is the
   page address and never changes. The field set is closed, because a published document is public.
4. **Private facts live outside the event document.** The meeting link and the sign-ups have their
   own collections, which only server code writes and only Owners and Editors read.
5. **Each further conference is its own site**, with its own project, as today. The organization's event list links to it,
   and [ADR 0010](0010-events-under-one-client-host.md) can serve it under the same host.
6. **No conference address moves.** The event list is `/events` and a small event is
   `/events/<slug>`. While a site has a conference, `/` is the conference home. A site without one
   shows the event list there.
7. **The organization is the "organizer"** in code, admin copy and public copy. "Organization"
   keeps its two present meanings: a sponsor or partner on the event site, and the client account
   in the console.
8. **People on a small event are stored on that event.** They are not records in `speakers`.
9. **Owner and Editor cover the whole site.** There are no per-event roles.
10. **Small events are off until staff turn them on.** A site that never does stays as it is.

## Why

A one-hour webinar cannot carry the cost of a conference site: a Google project, a mail server,
two deploys, a signup link and an access list of its own. As a document in a project that already
exists, it costs a save and a publish.

The boundary that matters is between clients, and it does not move. Each client keeps its own
data, billing, access list and failure domain. Events of one organization already share staff, so
a boundary between them protects nobody and makes staff sign in to each one.

The conference is where the coupling is. Tickets, orders, registration status, the schedule,
speakers, reminders and announcements all assume one event. Small events use none of them, so
they fit beside a conference without touching it, and an existing site changes only when its staff
turn the feature on.

Publishing copies every field of a draft to a document that anyone can read. A private field on
the event would be one mistake from being public, so the meeting link is never on it.

"Organizer" is the word visitors and staff already read for the people who run the event, and it is
the matching term in the structured data that search engines read.

Reusing `speakers` would list a workshop instructor in the conference's speaker directory and
structured data, and bring approval, invitations and a portal that a small event does not need.

## Options considered

- **Many conferences in one project.** Rejected: every conference collection, rule, index, export
  and ticket record needs an event id, and every live client's orders need a migration. The gain
  is one sign-in for the few organizations that run two conferences at once. Reconsider when
  several clients need that.
- **One project per event, grouped only by ADR 0010.** Rejected for small events: it keeps the
  full project cost and a separate sign-in for each webinar. It stays the answer for a second
  conference.
- **A separate hub project for the profile and small events, with each conference in its own.**
  Rejected: a client with one conference and a few webinars would run two projects and two admins
  for nothing. A client that already has a conference site would need a second build.
- **One shared site for many organizations.** Rejected: it gives up the boundary between clients.
- **Small events as pages.** Rejected: a page has no start time, so it cannot move from upcoming
  to past, close its sign-up or send a reminder.
- **A generated id with the address as a field.** Rejected: uniqueness would need its own index
  document. An organization's address is already its document id.
