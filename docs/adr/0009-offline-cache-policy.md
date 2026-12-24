# ADR 0009: Offline public pages and attendee data

## Decision

- A service worker saves one complete public build (neutral shell, public route chunks, CSS,
  fonts) and serves it immediately on a repeat visit to a published public route, checking for a
  new build in the background. First visits use the network. After a design change, a returning reader
  sees the old look for a moment, once: the browser learns of the change only from the network,
  and a page that waits for it would not open immediately.
- Admin, ticket, profile, speaker, attendee, pitch, registration, sign-in, dashboard and the
  light-view routes are network only. The worker caches no runtime responses, personal pages,
  function calls or non-GET requests.
- The saved set has a fixed size limit. A build over it is not installed; required public chunks
  are never silently dropped.
- A build is installed only as a complete, hash-checked set, and the previous set stays usable
  until open tabs leave it.
- A page from the saved copy says so, with the time of its information and the advice to check with
  event staff, when the device is offline or a dataset has had no current server read for fifteen
  seconds. A read that lost its live connection counts for five minutes. A page with current data has no label, because its data is the data of the live site.
  When a new build is ready, the page offers that first; it opens with no signal too. The notice
  lies over the end of the window, so it never moves the page.
- A device with Save-Data on saves nothing and drops the copy it has.
- A served policy file is the kill switch. It ships disabled, and a setting of each client turns it
  on. When it is disabled, the worker deletes its own caches and unregisters.
- My schedule opens with no signal for a signed-in attendee from a list on the device: their saved
  session ids, the time of the server's answer, and a hash of the account id to refuse the list of
  another account. Session titles, times and rooms come from the saved public build. The list holds no
  name, email, ticket, code, registration answer or note.
- The list starts only after the reader says yes on My schedule, where the site has a saved copy. It
  goes at a sign-out, at an account change, when the access ends, with a "no", and when the saved
  copy is switched off, in every open tab. The page shows it, to read only, while the account cannot
  answer, and says how old it is.
- My tickets keeps the tickets it read in the memory of the open tab, and shows them with their time
  when there is no signal. Firestore keeps its memory-only cache (`apps/web/src/firebase.js`).

## Why

Venue networks fail when attendees most need the schedule. Serving a saved shell without a
network-first timeout avoids a blank or stale page while the network stalls. The size limit
bounds a venue download. A partial set could mix chunks from different builds, so only complete
sets count as saved. A saved build proves neither current logistics nor a consistent publication,
so readers must see when it may be out of date; five minutes is a conservative product choice for
changing logistics. The kill switch stops a bad build or a privacy fault for every device that can
still reach the site.

Attendees need their own saved sessions at a venue with no network. The saved build already holds
the program, so the ids are enough, and they are the least personal data that does the job. Browser
storage is not reliably erasable on shared devices, so the reader is asked first. The memory of a
tab goes away with the tab, so a ticket there leaves nothing on a shared device.

## Options considered

- **No offline mode:** rejected; the public site must remain readable at the venue.
- **Network first with a timeout:** rejected because it holds a usable copy behind a blank or old
  page.
- **Precache everything:** rejected because it would include privileged chunks and compete with
  the foreground visit.
- **Persistence on the main Firestore client:** rejected; it would put every document the app
  reads, including privileged ones, into durable browser storage.
- **A second Firestore client with a persistent cache for the account and its bookmarks:** rejected.
  Firestore stores whole documents, so the name and email would go with the ids, and it needs its own
  sign-in state and its own clean-up in every tab.
- **Tickets stored on the device:** rejected, because other people may use it. A closed tab needs a
  signal to show a ticket again.
- **Light view as the offline copy:** rejected because the light view requires live logistics.
- **Retention guarantees:** browsers, especially Safari, may evict saved storage. A saved copy is
  a convenience, not a durable ticket or emergency plan.
- **A label on every saved page:** rejected. Each repeat visit opens from the saved copy, so the
  label also stood above current data and moved the page.
- **A button that asks for a copy with Save-Data on:** left out. The worker would need its own
  approval step, and each new build another one. Such a device reads the site from the network.
