# ADR 0010: Event paths under one client host

## Decision

A client can serve successive conferences at paths on one host, such as
`https://<client>.eventrunner.org/<event-slug>/`, while each one keeps its own build, deployment
environment and Firebase project ([ADR 0012](0012-organization-sites.md)). In this record, an event
is one such site.

- **An edge router in front of separate deployments.** A small router for the client host maps
  one complete event mount to that event's fixed Hosting origin and strips the mount once before
  forwarding. Only routes in an operator-controlled routing record can be served; request headers,
  query values and URLs never choose the project or upstream. An unknown mount returns 404 and an
  unavailable origin returns 503; neither falls through to another event.
- **A narrow forwarding surface.** The router forwards GET and HEAD, plus POST only to an event's
  unsubscribe path. Other writes and provider webhooks keep their explicit event endpoints. It
  follows only redirects that stay on an enrolled destination, and it stores no attendee data,
  tickets or credentials.
- **Event data and provider boundaries stay per event.** Firestore, Storage, Auth, service
  accounts, secrets, ticketing and retirement stay in each event project.
- **Explicit enrollment.** An operator groups existing applications under a client host only with
  authenticated consent from an Owner of each event's organization. Common ownership is never
  inferred from an email domain, organization name or the same person signing in.
- **Separate sign-in per event.** Accounts, approval and roles stay in each event project. The
  shared host is authorized in each event's Auth, CORS and App Check settings, and the shared root
  auth handler is never routed to a project picked by a query or cookie.
- **One validated public-base contract.** One shared parser derives the public base, origin,
  mount and asset base. Every build, deploy, link and metadata path uses it. Mounts are immutable
  once published and match on exact segment boundaries; host-level paths are reserved for the
  router. Browser storage and caches are namespaced by event project.
- **One host registration per client.** Each client host is registered and its certificate
  verified explicitly. Event paths need no DNS records.
- **A public event list at the client root**, showing only explicitly published events.

## Why

Clients want one stable address for successive events. Changing the address must not change
event data, access, ticketing, or the ability to transfer or retire one event on its own. A
router keeps the per-event isolation model and adds only addressing.

Paths on one host share a browser origin, so separate projects and namespaced keys do not isolate
browser storage between events. This is acceptable only because all event code is
operator-controlled. A need to run untrusted code or isolate browser storage requires separate
hosts instead.

A shared host is a new availability dependency for every event on it, which is why routes are
explicit, fail closed and change independently of event data.

## Options considered

- **One runtime and project for every client event.** Rejected: it needs event-aware
  authorization, data paths, secrets, exports and lifecycle work, and changes the isolation model.
- **Separate subdomains only.** Keeps browser-origin separation but does not give one host. It
  stays the supported choice when browser isolation is required.
- **A DNS or Hosting catch-all, or rewriting every request to `index.html`.** Rejected: it cannot
  select an isolated origin per event and loses the metadata, unsubscribe and account routing.
- **A wildcard DNS record.** Deferred: it does not establish client ownership, select an event or
  finish certificate setup. Revisit only when provisioning volume warrants it.
- **Redirect sign-in through the shared root.** Rejected for now; the event's popup flow with the
  emailed-code fallback is used. Redirect sign-in needs its own event-specific helper-origin design.
