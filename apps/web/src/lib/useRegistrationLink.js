import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { resolveTicketButtonStyle } from 'shared/buttonStyle';
import { getEventPhase } from 'shared/config/lifecycle';
import { DEFAULT_TICKET_BUTTON_LABEL, homeTicketPrice, registersOnSite, resolveRegistrationAction } from 'shared/registration';
import { ticketing } from '@generated/eventConfig.js';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';
import { isReadOnlyDemo } from './readOnlyDemo.js';
import { ticketButtonCopy } from './ticketButtonCopy.js';
import { requestTicketing } from './ticketingOnDemand.js';
import { registrationEnded } from './registrationAvailability.js';

export const DEFAULT_REGISTRATION_LABEL = 'Register';

/**
 * Whether an account is how people register here. A site that sells tickets
 * through Stripe registers by ticket, and an organization site registers for
 * each event (ADR 0012), also when the choice is still stored.
 */
export function takesSiteRegistrations(eventConfig, features) {
  return registersOnSite(eventConfig) && !isReadOnlyDemo(eventConfig) && ticketing?.provider !== 'stripe'
    && features?.events !== true;
}

/**
 * Whether the site takes registrations with an account now: from the opening
 * date to the closing date, and never after the event starts. The dates count
 * on a site with no announced date too: visitors can see such a site.
 */
export function siteRegistrationOpen(eventConfig, now, features) {
  return takesSiteRegistrations(eventConfig, features)
    && getEventPhase({ ...eventConfig, announcedAt: '1970-01-01T00:00' }, now) === 'registration_open';
}

/** The external destination remains shared with registration emails. */
export function resolveRegistrationLink(eventConfig, now, features) {
  if (registersOnSite(eventConfig)) {
    return siteRegistrationOpen(eventConfig, now, features)
      ? { label: eventConfig.registration.actionLabel?.trim() || DEFAULT_REGISTRATION_LABEL, url: '/signin', native: true } : null;
  }
  if (registrationEnded(eventConfig, now)) return null;
  const action = resolveRegistrationAction(eventConfig);
  return action ? { label: action.label ?? DEFAULT_REGISTRATION_LABEL, url: action.url } : null;
}

// Header and home lead share one credential-free provider lookup. The purchase
// page still fetches fresh inventory when it opens and after a capacity refusal.
const providerRequests = new Map();
function providerEntry(key, since = 0) {
  let entry = providerRequests.get(key);
  if (!entry || entry.at < since || Date.now() - entry.at > 30_000) {
    entry = { at: Date.now(), promise: requestTicketing('ticketingCatalog') };
    providerRequests.set(key, entry);
  }
  return entry;
}
function readProvider(key) {
  return providerEntry(key).promise;
}

/** One cache key per functions endpoint and event, for both readers below. */
function catalogKey(eventConfigId) {
  const endpoint = import.meta.env.VITE_FUNCTIONS_ORIGIN || import.meta.env.VITE_FIREBASE_PROJECT_ID;
  return `${endpoint || ''}:${eventConfigId || ''}`;
}

/**
 * The same cached catalog read, for pages that need only the provider (the
 * registration answers page asks whether the event sells tickets).
 */
export function readTicketingCatalog(eventConfigId) {
  return readProvider(catalogKey(eventConfigId));
}

// The public catalog read answers a catalog revision only for a published
// catalog; the /tickets page reads the same field before it accepts terms.
function isPublishedCatalog(catalog) {
  return Number.isSafeInteger(catalog?.catalogRevision) && catalog.catalogRevision >= 0;
}

// The live price beside the home page's button, or null while the organizer
// has it off or nothing with a price is on sale (#1739).
function livePrice(catalog) {
  const price = catalog?.showHomePrice ? homeTicketPrice(catalog.ticketTypes.filter((type) => type.available)) : null;
  return price && { ...price, currency: catalog.currency };
}

// When a sale last opened or closed, in milliseconds, or 0. An answer older
// than this may name a price that is no longer on sale, so an open tab asks
// again and swaps the price when the new answer arrives.
function lastSaleChange(catalog, now) {
  if (!catalog?.showHomePrice) return 0;
  return Math.max(0, ...[catalog, ...catalog.ticketTypes]
    .flatMap(({ salesStartAt, salesEndAt }) => [Date.parse(salesStartAt), Date.parse(salesEndAt)])
    .filter((at) => at <= now.getTime()));
}

const LEGACY_PROVIDERS = ['eventbrite', 'manual', 'none'];

/** How long the ticket action waits for the catalog lookup before showing. */
export const CATALOG_WAIT_MS = 10_000;
/**
 * When the deploy found no published catalog, the action waits for the
 * lookup's own answer or failure, not for CATALOG_WAIT_MS: on a slow phone
 * the lookup can outlast that wait, and the fallback would draw
 * a button that the "not published" answer then removes (#1580). This is a
 * backstop for a lookup that hangs with neither, so a catalog published since
 * the deploy keeps a route to /tickets (#1591); it is not a wait. Measured on
 * rehearsal-nov4 (7f07c17d, 400 ms and 400 kbps, cold cache): 32 lookups
 * answered 21.1 to 23.1 s after navigation, median 22.0 s.
 */
export const CATALOG_HANG_BACKSTOP_MS = 30_000;

function nativeAction(eventConfig) {
  const registration = eventConfig?.registration;
  const label = typeof registration?.ticketButtonLabel === 'string' ? registration.ticketButtonLabel.trim() : '';
  return {
    label: label || DEFAULT_TICKET_BUTTON_LABEL,
    button: resolveTicketButtonStyle(registration),
    url: '/tickets',
    native: true,
  };
}

export function useRegistrationLink() {
  const { eventConfig, features } = useEventConfig();
  const now = useEventClock();
  const endpoint = import.meta.env.VITE_FUNCTIONS_ORIGIN || import.meta.env.VITE_FIREBASE_PROJECT_ID;
  // The deploy and the site publisher write the functions' ticketing provider
  // into the snapshot, so the action is drawn on the first paint instead of
  // appearing (and pushing the page down) when the catalog request returns.
  // A legacy provider needs no request at all.
  const deployedProvider = ticketing?.provider ?? null;
  const [{ catalogPublished, homePrice }] = useState(ticketButtonCopy);
  const ended = registrationEnded(eventConfig, now);
  const enabled = !ended && Boolean(endpoint) && !isReadOnlyDemo(eventConfig) && !LEGACY_PROVIDERS.includes(deployedProvider);
  const key = catalogKey(eventConfig?.id);
  const [resolved, setResolved] = useState(null);
  // The header stays mounted across routes. A route change, or the tab
  // becoming visible, asks again; readProvider answers from its cache until
  // the answer is 30 seconds old, so a navigation costs no request.
  const { pathname } = useLocation();
  const [visits, setVisits] = useState(0);
  const saleChange = lastSaleChange(resolved?.catalog, now);

  useEffect(() => {
    if (!enabled) return undefined;
    const onVisibility = () => { if (document.visibilityState === 'visible') setVisits((value) => value + 1); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    // A lookup that has not answered by CATALOG_WAIT_MS (a silent function or
    // a stalled App Check token) is treated as an outage, which shows the
    // native action; its page carries the catalog error and the retry. Only
    // this display waits; the shared lookup is unchanged for other readers.
    // The deadline counts from the lookup's start, so route changes and
    // visibility events while it is pending do not extend it.
    const lookup = providerEntry(key, saleChange);
    // A page that says no catalog is published waits for the answer or a
    // failure; only CATALOG_HANG_BACKSTOP_MS ends a hang. A failure draws the
    // fallback at once (the catch below), so a client that opened sales after
    // its last deploy keeps the button in an outage (coordinator ruling on
    // #1580, Dec. 12, 2026).
    const wait = setTimeout(() => {
      // An earlier answer stands, except a Stripe "no published catalog":
      // staff may have published since, and only this stalled lookup could
      // say so. A confirmed legacy provider has no catalog revision, so its
      // published is false too, and it keeps its external link.
      if (active) {
        setResolved((current) => (current?.key === key
          && (current.published !== false || LEGACY_PROVIDERS.includes(current.provider))
          ? current : { key, provider: null, published: null }));
      }
    }, Math.max(0, lookup.at + (catalogPublished === false ? CATALOG_HANG_BACKSTOP_MS : CATALOG_WAIT_MS) - Date.now()));
    // An answer ends the wait, so the timer never overrides it; an answer
    // after the wait still replaces the outage state.
    lookup.promise.then((catalog) => {
      clearTimeout(wait);
      if (active) setResolved({ key, provider: catalog?.provider, published: isPublishedCatalog(catalog), catalog });
    }).catch(() => {
      clearTimeout(wait);
      if (active) setResolved({ key, provider: null, published: null });
    });
    return () => { active = false; clearTimeout(wait); };
  }, [enabled, key, pathname, visits, saleChange, catalogPublished]);

  // A Stripe site keeps its action's place while the published-catalog check
  // runs: a pending action reserves the button's box and offers no link until
  // the check confirms a published catalog. The place goes only when the check
  // finds none, which happens before staff publish one. The server puts the
  // present state in each page (lib/ticketButtonCopy.js), so a site before its
  // sales holds no place that the check would take away, and one that opened
  // sales after its last deploy holds it from the first paint (#2076). A
  // signed-in page has the state of the deploy: there the button draws late
  // until the next one. At 390 px the button cannot share the logo and Menu
  // row without shrinking the logo.
  if (ended) return null;
  if (enabled && resolved?.key !== key) {
    return deployedProvider === 'stripe' && catalogPublished !== false
      ? { ...nativeAction(eventConfig), pending: true, price: homePrice ?? null } : null;
  }
  // Only a confirmed legacy provider may use its external destination.
  // An outage must not send a Stripe purchaser to an older checkout source;
  // the native page presents the catalog error and its retry control.
  if (enabled && !LEGACY_PROVIDERS.includes(resolved?.provider)) {
    // A native action needs a published catalog. Until staff publish one, the
    // page could only say that tickets are not on sale yet, so no action shows.
    // A published catalog keeps the action while sales are paused or every
    // window is closed, so a visitor can read when sales open. An outage
    // (published is null) keeps it too: the page carries the retry control.
    if (resolved?.published === false) return null;
    return { ...nativeAction(eventConfig), price: livePrice(resolved?.catalog) };
  }
  const external = resolveRegistrationLink(eventConfig, now, features);
  return external && { ...external, button: resolveTicketButtonStyle(eventConfig?.registration) };
}
