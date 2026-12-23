// The organizer site's reads: the profile with its event list (listEvents)
// and one small event's page.
import { subscribeToFirebase } from './firebaseLoader.js';
import { SERVER_CONFIRMATION, subscribeWithRetry } from './retrySubscription.js';
import { resolveFunctionsOrigin } from './errorReporting.js';
import { withTimeLimit } from './timeLimit.js';
import { SMALL_EVENTS_COLLECTION } from 'shared/smallEvent';

/**
 * One answer of listEvents. With no `query` it holds the profile, the
 * flagship and the first page of both lists.
 *
 * @param {{ upcoming?: string, past?: string }} [query] a `nextUpcoming` or `nextPast` value
 * @param {AbortSignal} [signal]
 * @param {{ getIdToken: () => Promise<string> }|null} [team] a signed-in team member, who may read the list
 *   while visitors see the coming-soon page
 */
export async function fetchEventList(query = {}, signal, team = null) {
  const search = new URLSearchParams(query).toString();
  const headers = team ? { Authorization: `Bearer ${await team.getIdToken()}` } : undefined;
  return withTimeLimit(async (limited) => {
    const response = await fetch(`${resolveFunctionsOrigin()}/listEvents${search ? `?${search}` : ''}`, { signal: limited, headers });
    if (!response.ok) throw new Error(`listEvents answered ${response.status}`);
    return response.json();
  }, signal);
}

/** Whether people can sign up for an event now: 'open', 'full' or 'closed'. */
export async function fetchSignupState(eventId, signal) {
  const response = await fetch(`${resolveFunctionsOrigin()}/getEventSignupStatus?${new URLSearchParams({ eventId })}`, { signal });
  if (!response.ok) throw new Error(`getEventSignupStatus answered ${response.status}`);
  return (await response.json()).state;
}

// With no signal the SDK answers from its cache, and an event that this
// browser never read is "missing" there. Only the server can say that there
// is no event, so that answer reports a failed read; the listener goes on and
// gives the event when the signal is back.
const fromServer = (onData, onError) => (snapshot) => {
  if (snapshot.exists()) onData(snapshot.data());
  else if (snapshot.metadata?.fromCache) onError(new Error('The event is not in this browser, and the server did not answer.'));
  else onData(null);
};

/**
 * Follow one published event. `onNext(null)` means there is no such page:
 * the rules refuse a hidden event and a missing one alike.
 */
export function subscribeSmallEvent(id, onNext, onError) {
  // The retry is outside, so it also covers an SDK that did not load.
  return subscribeWithRetry(
    (failed) => subscribeToFirebase(({ db, doc, onSnapshot }) => (
      onSnapshot(doc(db, SMALL_EVENTS_COLLECTION, id), SERVER_CONFIRMATION, fromServer(onNext, onError), failed)
    ), failed),
    (error) => (error?.code === 'permission-denied' ? onNext(null) : onError(error)),
  );
}

/** Follow the saved draft of an event, or the live event when no draft waits. The rules let only the site team read one. */
export function subscribeSmallEventDraft(id, onNext, onError) {
  return subscribeWithRetry(
    (failed) => subscribeToFirebase(({ db, doc, onSnapshot }) => {
      const found = {};
      const stops = [];
      const stop = () => stops.splice(0).forEach((end) => end());
      // The retry attaches both again, so the one that still runs must end first.
      const fail = (error) => { stop(); failed(error); };
      [`${SMALL_EVENTS_COLLECTION}_drafts`, SMALL_EVENTS_COLLECTION].forEach((name, index) => {
        stops.push(onSnapshot(doc(db, name, id), SERVER_CONFIRMATION, fromServer((data) => {
          found[index] = data;
          // A draft shows without the live event; no draft falls back once both have answered.
          if (found[0] || (0 in found && 1 in found)) onNext(found[0] ?? found[1]);
        }, onError), fail));
      });
      return stop;
    }, failed),
    (error) => (error?.code === 'permission-denied' ? onNext(null) : onError(error)),
  );
}
