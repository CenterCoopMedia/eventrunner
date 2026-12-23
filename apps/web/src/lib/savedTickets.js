// The tickets this open tab last read, for a venue with no signal (#2433).
// Memory only: a ticket never goes to the storage of a device that other
// people may use (ADR 0009). One account at a time.
import { useSyncExternalStore } from 'react';

let saved = null;
const readers = new Set();

/** @param {string} uid @param {{ tickets: object[], nextCursor?: string|null }} page */
export function saveTickets(uid, { tickets, nextCursor }) {
  saved = { uid, tickets, nextCursor, at: Date.now() };
  readers.forEach((changed) => changed());
  return saved;
}

/** Null for another account, and for an account with no tickets: that answer can change. */
export const savedTicketsFor = (uid) => (uid && saved?.uid === uid && saved.tickets.length ? saved : null);

function subscribe(changed) {
  readers.add(changed);
  return () => readers.delete(changed);
}

/** The same for a page that is open when an early read ends (venueData.js). */
export const useSavedTickets = (uid) => useSyncExternalStore(subscribe, () => savedTicketsFor(uid));
