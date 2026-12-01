# ADR 0009: Offline public pages

## Decision

- A service worker saves one complete public build (neutral shell, public route chunks, CSS,
  fonts) and serves it immediately on a repeat visit to a published public route, checking for a
  new build in the background. First visits use the network.
- Admin, ticket, profile, speaker, attendee, pitch, registration, sign-in, dashboard and the
  light-view routes are network only. The worker caches no runtime responses, personal pages,
  function calls or non-GET requests.
- The saved set has a fixed size limit. A build over it is not installed; required public chunks
  are never silently dropped.
- A build is installed only as a complete, hash-checked set, and the previous set stays usable
  until open tabs leave it.
- Saved content is always labeled as a saved copy, with its save and snapshot times. A warning to
  check with event staff appears when the device is offline or a dataset has no current server
  read for five minutes.
- A served policy file is the kill switch. It ships disabled; when disabled, the worker deletes
  its own caches and unregisters.
- Firestore keeps its memory-only cache. Signed-in data is not persisted for offline use.

## Why

Venue networks fail when attendees most need the schedule. Serving a saved shell without a
network-first timeout avoids a blank or stale page while the network stalls. The size limit
bounds a venue download. A partial set could mix chunks from different builds, so only complete
sets count as saved. A saved build proves neither current logistics nor a consistent publication,
so readers must see that it may be out of date; five minutes is a conservative product choice for
changing logistics. The kill switch stops a bad build or a privacy fault for every device that can
still reach the site.

Firestore persistence stores whole documents and cannot exclude fields, and browser storage is
not reliably erasable on shared devices. Ticket and account data therefore stay online only.

## Options considered

- **No offline mode:** rejected; the public site must remain readable at the venue.
- **Network first with a timeout:** rejected because it holds a usable copy behind a blank or old
  page.
- **Precache everything:** rejected because it would include privileged chunks and compete with
  the foreground visit.
- **Persistent Firestore cache for attendee data:** proposed with a separate read-only client and
  a trusted-device prompt, but not built. It would put personal records into durable browser
  storage that sign-out cannot securely erase.
- **Offline tickets:** rejected; ticket routes and data stay online only.
- **Light view as the offline copy:** rejected because the light view requires live logistics.
- **Retention guarantees:** browsers, especially Safari, may evict saved storage. A saved copy is
  a convenience, not a durable ticket or emergency plan.
