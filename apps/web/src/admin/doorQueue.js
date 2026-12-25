// Check-ins a door phone could not send yet (issue #2687). Each one keeps the
// id of its first try, and the server counts one id once, so it is safe to
// send again when an answer was lost. The list stays on this phone, for this
// account, through a reload. It holds ticket codes and no names.
import { useCallback, useEffect, useRef, useState } from 'react';
import { newKey } from 'shared/requestIntent';
import { refusalWords } from './plannerErrors.js';
import { eventStorageKey } from '../lib/eventBrowserState.js';
import { withTimeLimit } from '../lib/timeLimit.js';

/** A person waits at the door, so a try ends sooner than on other pages. */
const DOOR_LIMIT_MS = 8_000;
const RETRY_MS = 10_000;

const keyOf = (uid) => eventStorageKey(`eventrunner:door-queue:${uid}`);

function read(uid) {
  try {
    const list = JSON.parse(localStorage.getItem(keyOf(uid)));
    return Array.isArray(list) ? list.filter((entry) => entry?.id && entry.body?.ticketId && Number.isFinite(entry.at)) : [];
  } catch { return []; }
}

/** Whether the server gave no decision, so the same check-in is sent again. */
export function isUnsent(error) {
  return error?.code === 'request-in-progress' || error?.code === 'already-done'
    || ['unconfirmed', 'unreachable', 'offline'].includes(error?.code) || error?.status === 429 || error?.status >= 500;
}

/** One call for a person who waits at the door. With no answer in time it fails as `unconfirmed`. */
export function askInTime(call, body, options) {
  return withTimeLimit((signal) => Promise.race([
    call('ticketingCheckIn', body, { ...options, signal }),
    // A sign-in token that is being renewed does not listen to the signal.
    new Promise((_, reject) => { signal.addEventListener('abort', () => reject(Object.assign(new Error('no answer'), { code: 'unconfirmed' }))); }),
  ]), undefined, DOOR_LIMIT_MS);
}

/**
 * @param {{ call: Function, uid: string }} options
 * `send` tries once and throws; `save` keeps an entry; `waiting` are the
 * entries without an answer; `problems` are the ones the server refused.
 */
export function useDoorQueue({ call, uid }) {
  const [entries, setEntries] = useState(() => read(uid));
  // False when the phone refuses to store: the list then lives only on this page.
  const [stored, setStored] = useState(true);
  const [blocked, setBlocked] = useState('');
  const listRef = useRef(entries);
  const storedRef = useRef(true);
  const sending = useRef(false);
  // The network came back while a try was failing: try once more now.
  const woken = useRef(false);

  // Another tab can hold the same list, so each change starts from the stored one,
  // unless the last change could not be stored.
  const change = useCallback((edit) => {
    const nameOf = (id) => listRef.current.find((entry) => entry.id === id)?.problem?.name;
    const known = (storedRef.current ? read(uid) : []).map((entry) => (entry.problem ? { ...entry, problem: { ...entry.problem, name: nameOf(entry.id) } } : entry));
    const next = edit(known.length ? known : listRef.current);
    listRef.current = next;
    setEntries(next);
    try {
      // The name on a refusal stays in memory: after a reload the notice shows the code.
      if (next.length) localStorage.setItem(keyOf(uid), JSON.stringify(next, (key, value) => (key === 'name' ? undefined : value)));
      else localStorage.removeItem(keyOf(uid));
      storedRef.current = true;
    } catch { storedRef.current = false; }
    setStored(storedRef.current);
  }, [uid]);

  const send = useCallback(({ id, at, body }) => {
    if (navigator.onLine === false) return Promise.reject(Object.assign(new Error('offline'), { code: 'offline' }));
    return askInTime(call, {
      ...body, action: 'checkIn', scanId: id, secondsAgo: Math.max(0, Math.round((Date.now() - at) / 1000)),
    }, { alreadyDone: 'report' });
  }, [call]);

  const flush = useCallback(async () => {
    if (sending.current) { woken.current = true; return; }
    sending.current = true;
    woken.current = false;
    try {
      for (;;) {
        const entry = listRef.current.find((item) => !item.problem);
        if (!entry) break;
        let problem = null;
        try {
          const answer = await send(entry);
          // A later scan that met this phone's own earlier one: staff were warned at the scan.
          const known = answer.result === 'already_checked_in' && entry.earlier?.includes(answer.arrivedScanId);
          if (answer.result !== 'checked_in' && !known) {
            const { firstName = '', lastName = '' } = answer.ticket ?? {};
            // The server says which arrival this scan met: a ticket for several days holds others too.
            problem = { result: answer.result, why: answer.why ?? null, name: `${firstName} ${lastName}`.trim(), arrivedAt: answer.arrivedAt ?? null };
          }
          setBlocked('');
        } catch (error) {
          if (isUnsent(error)) {
            if (!woken.current) break;
            woken.current = false;
            continue;
          }
          // The account, not the ticket, is refused: keep every check-in until it may send again.
          if (error.status === 401 || error.status === 403) { setBlocked(error.message); break; }
          problem = { result: 'refused', message: refusalWords(error) };
        }
        change((list) => (problem ? list.map((item) => (item.id === entry.id ? { ...item, problem } : item)) : list.filter((item) => item.id !== entry.id)));
      }
    } finally { sending.current = false; }
  }, [change, send]);

  const waiting = entries.filter((entry) => !entry.problem);
  const count = waiting.length;
  useEffect(() => {
    if (!count) return undefined;
    const wake = () => { if (document.visibilityState !== 'hidden') flush(); };
    wake();
    const timer = setInterval(wake, RETRY_MS);
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => { clearInterval(timer); window.removeEventListener('online', wake); document.removeEventListener('visibilitychange', wake); };
  }, [count, flush]);

  return {
    waiting, problems: entries.filter((entry) => entry.problem), stored, blocked, send, flush,
    start: (body) => ({ id: newKey(), at: Date.now(), body }),
    save: (entry) => change((list) => [...list, entry]),
    dismiss: (id) => change((list) => list.filter((item) => item.id !== id)),
  };
}
