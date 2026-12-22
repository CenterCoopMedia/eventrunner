// Optional calendar sync, scoped to the current signed-in account.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { UNCONFIRMED } from '../../lib/authedWrite.js';
import {
  CalendarScopeRefusedError,
  clearCalendarId,
  countSyncedSessions,
  disconnectCalendar,
  requestCalendarAccess,
  readCalendarId,
  saveCalendarId,
  syncBookmarksToCalendar,
} from '../../lib/calendarSync.js';
import ExternalLink from '../ExternalLink.jsx';
import { primaryActionClass, quietActionClass } from '../controlClasses.js';

const sessionCount = (count) => `${count} ${count === 1 ? 'session' : 'sessions'}`;

function disconnectText({ step, count }) {
  switch (step) {
    case 'counting': return 'Checking your Google Calendar…';
    case 'confirm': return count > 0
      ? `This removes ${sessionCount(count)} from your Google Calendar and disconnects it. Events you added yourself stay.`
      : 'There are no sessions to remove. This disconnects your Google Calendar.';
    case 'removing': return 'Disconnecting your Google Calendar…';
    case 'done': return 'Your Google Calendar is disconnected, and this site’s sessions are no longer in it. We asked Google to end access. The calendar itself stays until you delete it in Google Calendar.';
    case 'refused': return 'Calendar access wasn’t granted, so nothing was disconnected. Removing your sessions needs that access.';
    case 'partial': return `${sessionCount(count)} could not be removed, so your Google Calendar is still connected. Try again.`;
    default: return 'Your Google Calendar could not be disconnected. Some sessions may still be there. Try again.';
  }
}

/**
 * @param {{ sessions: object[], eventConfig: object }} props
 *   `sessions` is the attendee's current bookmarked sessions, full records.
 */
export default function CalendarSyncCard({ sessions, eventConfig }) {
  const { user } = useAuth();
  const tokenRef = useRef(null);
  const previousRef = useRef(null);
  const controllerRef = useRef(null);
  const busyRef = useRef(false);
  const requestedRef = useRef(false);
  const completedKeyRef = useRef(null);
  const [state, setState] = useState('idle');
  const [summary, setSummary] = useState('');
  // A calendar id saved here, or access granted on this page.
  const [connected, setConnected] = useState(() => Boolean(user && readCalendarId(user)));
  const [disconnect, setDisconnect] = useState(null);
  const leavingRef = useRef(null);
  const statusRef = useRef(null);
  const disconnectButtonRef = useRef(null);
  const inputKey = JSON.stringify({ sessions, days: eventConfig.days, timezone: eventConfig.timezone, places: eventConfig.venue?.places });
  const inputRef = useRef(null);
  inputRef.current = { sessions, eventConfig, key: inputKey };
  const syncRef = useRef(null);

  useEffect(() => () => {
    controllerRef.current?.abort();
    tokenRef.current = null;
    leavingRef.current = null;
  }, []);

  const sync = useCallback(async () => {
    if (busyRef.current) {
      requestedRef.current = true;
      return;
    }
    busyRef.current = true;
    requestedRef.current = false;
    const controller = new AbortController();
    controllerRef.current = controller;
    tokenRef.current ??= leavingRef.current;
    leavingRef.current = null;
    setDisconnect(null);
    setState('syncing');
    try {
      let token = tokenRef.current;
      if (!token) {
        token = await requestCalendarAccess(user);
        if (controller.signal.aborted) return;
        tokenRef.current = token;
        setConnected(true);
      }
      if (!previousRef.current) {
        previousRef.current = { calendarId: readCalendarId(user) };
      }
      const input = inputRef.current;
      const result = await syncBookmarksToCalendar({
        token,
        sessions: input.sessions,
        eventConfig: input.eventConfig,
        previous: previousRef.current,
        signal: controller.signal,
        onCalendarCreated: (calendarId) => {
          previousRef.current = { calendarId };
          saveCalendarId(user, calendarId);
        },
        onCalendarMissing: () => {
          previousRef.current = { calendarId: null };
          clearCalendarId(user);
        },
      });
      if (controller.signal.aborted) return;
      previousRef.current = { calendarId: result.calendarId, ownershipMigrated: result.ownershipMigrated };
      completedKeyRef.current = input.key;
      setSummary(
        `${result.created + result.updated} events written, ${result.deleted} removed${
          result.failed > 0 ? `, ${result.failed} could not be written this pass` : ''
        }.`,
      );
      setState(result.unconfirmed ? UNCONFIRMED : result.failed ? 'partial' : 'synced');
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof CalendarScopeRefusedError) {
        tokenRef.current = null;
        setState('refused');
      } else if (err.kind === UNCONFIRMED) {
        // An automatic retry could create another calendar if the first write landed.
        tokenRef.current = null;
        setSummary('');
        setState(UNCONFIRMED);
      } else if (err.kind === 'setup') {
        tokenRef.current = null;
        setState('setup');
      } else if (err.kind === 'scope') {
        tokenRef.current = null;
        setState('refused');
      } else if (err.kind === 'popup') {
        setState('popup');
      } else if (err.status === 401) {
        tokenRef.current = null;
        setState('expired');
      } else {
        setState('error');
      }
    } finally {
      busyRef.current = false;
      if (!controller.signal.aborted && requestedRef.current && tokenRef.current) {
        void syncRef.current();
      }
    }
  }, [user]);
  syncRef.current = sync;

  // Disconnect has two steps: count what would go, then remove it. The token
  // moves out of tokenRef first, so a bookmark change cannot write the
  // sessions back in between.
  const runDisconnect = async (step, work) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const controller = new AbortController();
    controllerRef.current = controller;
    setDisconnect({ step });
    let next;
    try {
      const token = leavingRef.current ?? tokenRef.current ?? await requestCalendarAccess(user);
      if (controller.signal.aborted) return;
      leavingRef.current = token;
      tokenRef.current = null;
      previousRef.current ??= { calendarId: readCalendarId(user) };
      next = await work({ token, eventConfig, previous: previousRef.current, signal: controller.signal });
    } catch (err) {
      const refused = err instanceof CalendarScopeRefusedError || err.kind === 'scope';
      if (refused || err.kind === 'expired') leavingRef.current = null;
      // Nothing was removed yet, so a page that was syncing keeps syncing.
      if (step === 'counting' && completedKeyRef.current) {
        tokenRef.current = leavingRef.current;
        leavingRef.current = null;
      }
      next = { step: refused ? 'refused' : 'failed' };
    } finally {
      busyRef.current = false;
    }
    if (controller.signal.aborted) return;
    setDisconnect(next);
    // A bookmark or session change that arrived during a failed count.
    if (tokenRef.current && completedKeyRef.current !== inputRef.current.key) void sync();
  };
  const askToDisconnect = () => runDisconnect('counting', async (access) => (
    { step: 'confirm', count: await countSyncedSessions(access) }));
  const confirmDisconnect = () => runDisconnect('removing', async (access) => {
    const left = await disconnectCalendar(access);
    if (left > 0) return { step: 'partial', count: left };
    clearCalendarId(user);
    leavingRef.current = null;
    previousRef.current = null;
    completedKeyRef.current = null;
    setConnected(false);
    setState('idle');
    return { step: 'done' };
  });
  const keepConnected = () => {
    const token = leavingRef.current;
    leavingRef.current = null;
    setDisconnect(null);
    // Only a page that was already syncing goes back to it.
    if (!completedKeyRef.current) return;
    tokenRef.current = token;
    void sync();
  };

  // The button that was pressed leaves the page at these steps.
  const step = disconnect?.step ?? null;
  const lastStepRef = useRef(null);
  useEffect(() => {
    if (step === 'confirm' || (step && lastStepRef.current === 'removing')) statusRef.current?.focus();
    else if (step === null && lastStepRef.current === 'confirm') disconnectButtonRef.current?.focus();
    lastStepRef.current = step;
  }, [step]);

  useEffect(() => {
    if (!tokenRef.current || completedKeyRef.current === inputKey) return;
    void sync();
  }, [inputKey, sync]);

  if (!user) return null;
  const leaving = step === 'counting' || step === 'removing';
  const asking = step === 'confirm' || step === 'removing';

  return (
    <section aria-labelledby="calendar-sync-heading" aria-busy={state === 'syncing' || leaving} className="mt-xl border-t-hairline border-t-rule-hairline pt-sm">
      <h2 id="calendar-sync-heading" className="font-heading text-h3 font-semibold text-text-primary">
        Google Calendar
      </h2>
      {disconnect ? (
        <p ref={statusRef} role="status" tabIndex={-1} className="mt-xs text-body text-text-secondary">
          {disconnectText(disconnect)}
          {['done', 'partial', 'failed'].includes(step) ? <>
            {' '}You can check this site’s access in{' '}
            <ExternalLink href="https://myaccount.google.com/connections" className="text-link underline">your Google account</ExternalLink>.
          </> : null}
        </p>
      ) : state === 'setup' ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          This event has not finished its calendar setup. Use the .ics download from your schedule.
        </p>
      ) : state === 'expired' ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          Calendar access expired or was revoked. The calendar could not be updated.
          Select sync to grant access again, or use the .ics download from your schedule.
        </p>
      ) : state === 'refused' ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          Calendar access wasn’t granted. You can still download the
          .ics file from your schedule — it never needs a Google account.
        </p>
      ) : state === 'popup' ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          Your browser blocked the Google window. Allow pop-ups for this site and
          try again, or use the .ics download from your schedule.
        </p>
      ) : state === 'error' ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          The calendar could not be updated just now. Try again, or use the .ics download from your schedule.
        </p>
      ) : state === UNCONFIRMED ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          Some calendar changes could not be confirmed. {summary} Check your Google Calendar before syncing again.
        </p>
      ) : state === 'partial' ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          Some events could not be updated. {summary} Try syncing again, or use the .ics download.
        </p>
      ) : state === 'synced' ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          Your calendar is up to date. {summary} It re-syncs when you change your bookmarks.
          The .ics download is also available.
        </p>
      ) : state === 'syncing' ? (
        <p role="status" className="mt-xs text-body text-text-secondary">
          Writing your sessions to your calendar… The .ics download is still available.
        </p>
      ) : (
        <p className="mt-xs text-body text-text-secondary">
          Keep your saved sessions on your own Google Calendar. You choose the account, and you
          can disconnect it here at any time. If you signed in by email,
          this connects the chosen Google account to your event sign-in. Sync runs while this page is open.
          You can also use the .ics download without granting access.
        </p>
      )}
      {state !== 'setup' && !asking ? <div className="mt-sm">
        {state === 'syncing' ? (
          <button type="button" className={primaryActionClass} disabled>
            Syncing your sessions…
          </button>
        ) : (
          <button type="button" aria-disabled={leaving || undefined} className={state === 'synced' ? quietActionClass : primaryActionClass} onClick={sync}>
            {state === 'synced' ? 'Sync now' : 'Sync my sessions to Google Calendar'}
          </button>
        )}
      </div> : null}
      {asking ? (
        <div className="mt-sm flex flex-wrap gap-sm">
          <button type="button" className={primaryActionClass} aria-disabled={leaving || undefined} onClick={confirmDisconnect}>
            {leaving ? 'Disconnecting your calendar…' : disconnect.count > 0
              ? `Remove ${sessionCount(disconnect.count)} from your Google Calendar and disconnect` : 'Disconnect'}
          </button>
          <button type="button" className={quietActionClass} aria-disabled={leaving || undefined}
            onClick={leaving ? undefined : keepConnected}>Stay connected</button>
        </div>
      ) : connected ? (
        <div className="mt-md">
          <button ref={disconnectButtonRef} type="button" className={quietActionClass} onClick={askToDisconnect}
            aria-disabled={state === 'syncing' || leaving || undefined} aria-describedby="calendar-disconnect-note">
            {leaving ? 'Checking your calendar…' : 'Disconnect Google Calendar'}
          </button>
          <p id="calendar-disconnect-note" className="mt-xs text-body text-text-secondary">
            If you disconnect, Google also forgets that you allowed sign-in here. You stay signed in, and Google
            asks you again the next time you sign in with it.
          </p>
        </div>
      ) : null}
    </section>
  );
}
