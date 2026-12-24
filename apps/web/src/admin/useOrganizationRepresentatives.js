import { useEffect, useMemo, useState } from 'react';
import { subscribeAdminCollection } from './adminSource.js';
import { isServerDelivery, readStamp } from './adminWriteClock.js';
import { combinedServerRead } from './useRevisionPair.js';

// When the server moves a waiting address to its account, the browser first
// hears of the new record and only then that the old one is gone. In between it
// reports both, as an unconfirmed answer (#2625). Nothing here writes these
// stores, so such an answer never replaces rows that are shown.
const rowsAfter = (docs, metadata) => (rows) => (rows === null || isServerDelivery(metadata) ? docs : rows);

/**
 * Organization representatives and their edits waiting for review (issue
 * #334), for every organization. Both stores are staff-readable and small:
 * one grant per account or waiting address and one edit per organization, so the listeners
 * read them whole and the callers pick their organization's rows.
 */
export function useOrganizationRepresentatives() {
  const [grants, setGrants] = useState(null);
  const [requests, setRequests] = useState(null);
  // One error and one catch-up state per store: a delivery from one says
  // nothing about the other's failure.
  const [grantsError, setGrantsError] = useState(null);
  const [requestsError, setRequestsError] = useState(null);
  const [grantsRead, setGrantsRead] = useState(undefined);
  const [requestsRead, setRequestsRead] = useState(undefined);
  const [grantsStale, setGrantsStale] = useState(false);
  const [requestsStale, setRequestsStale] = useState(false);

  useEffect(() => {
    const unsubscribers = [
      subscribeAdminCollection('organization_representatives', (docs, metadata) => {
        setGrants(rowsAfter(docs, metadata));
        setGrantsError(null);
        if (isServerDelivery(metadata)) {
          setGrantsRead(readStamp());
          setGrantsStale(false);
        }
      }, (error) => { setGrantsError(error); setGrantsStale(true); }),
      subscribeAdminCollection('organization_edit_requests', (docs, metadata) => {
        setRequests(rowsAfter(docs, metadata));
        setRequestsError(null);
        if (isServerDelivery(metadata)) {
          setRequestsRead(readStamp());
          setRequestsStale(false);
        }
      }, (error) => { setRequestsError(error); setRequestsStale(true); }),
    ];
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe?.();
    };
  }, []);

  const requestIds = useMemo(
    () => new Set((requests ?? []).filter((request) => Object.keys(request.fields ?? {}).length > 0).map((request) => request.id)),
    [requests],
  );

  return {
    ready: grants !== null && requests !== null,
    error: grantsError ?? requestsError ?? null,
    lastServerRead: combinedServerRead([[grantsRead, grantsStale], [requestsRead, requestsStale]]),
    stale: grantsStale || requestsStale,
    grantsFor: (organizationId) => (grants ?? [])
      .filter((grant) => grant.organizationId === organizationId)
      .sort((a, b) => String(a.email ?? '').localeCompare(String(b.email ?? ''))),
    requestFor: (organizationId) => (requestIds.has(organizationId)
      ? (requests ?? []).find((request) => request.id === organizationId) ?? null
      : null),
    hasRequest: (organizationId) => requestIds.has(organizationId),
  };
}
