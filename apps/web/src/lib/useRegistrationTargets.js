// Everything the "Complete your registration" page and its dashboard card
// need (ADR 0008 §5): the live question form, what the attendee answers for
// (each valid ticket, or the account when no tickets are sold), and what
// each already has saved.
import { useCallback, useEffect, useState } from 'react';
import { activeQuestions } from 'shared/registrationForm';
import { ticketing } from '@generated/eventConfig.js';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { answerTargets, readOwnAnswers } from './registrationAnswersApi.js';
import { subscribeRegistrationForm } from './registrationFormSource.js';
import { ticketingRequest } from './ticketingCommerce.js';
import { readTicketingCatalog } from './useRegistrationLink.js';

// Enough pages for any one person's tickets; stops a bad cursor looping.
const MAX_TICKET_PAGES = 10;

async function readAllTickets(user) {
  // Tickets are claimed by a verified email, so an unverified account holds none.
  if (!user.emailVerified) return [];
  const tickets = [];
  let cursor = null;
  for (let page = 0; page < MAX_TICKET_PAGES; page += 1) {
    const result = await ticketingRequest('ticketingMyTickets', { user, body: cursor ? { cursor } : {} });
    tickets.push(...(result?.tickets ?? []));
    cursor = result?.nextCursor;
    if (!cursor) break;
  }
  return tickets;
}

/**
 * `form` is undefined until the first read, and null when no form is stored.
 * `unanswered` says that the server cannot be reached for that read.
 * `incomplete` says that the read after the sign-in claim failed: `targets`
 * holds the tickets of the first read, and some may be missing. It stays until
 * a retry succeeds. `error` is null while the retry runs.
 *
 * @returns {{ status: 'loading'|'ready'|'error', form: object|null|undefined, questionCount: number,
 *   targets: object[], saved: Record<string, object|null>, setSaved: Function, retry: Function, error: string|null, incomplete: boolean, unanswered: boolean }}
 */
export function useRegistrationTargets(user) {
  const { eventConfig } = useEventConfig();
  const claiming = useAuth().accountLinks?.pending === true;
  const [form, setForm] = useState(undefined);
  // `asked` says whether this load ran for a form that asks something.
  // `claiming` holds the account whose sign-in still claimed tickets then.
  const [load, setLoad] = useState({ status: 'loading', targets: [], saved: {}, error: null, asked: false });
  const [claimRead, setClaimRead] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [formRead, setFormRead] = useState(0);
  const uid = user?.uid ?? null;

  const [unanswered, setUnanswered] = useState(false);
  useEffect(() => subscribeRegistrationForm(setForm, () => setForm(null), () => setUnanswered(true)), [formRead]);

  // Tickets and saved answers are read only when the form asks something,
  // so a dashboard visit at an event with no questions costs nothing.
  const asks = form ? activeQuestions(form).length > 0 : false;

  useEffect(() => {
    if (!user || !asks) {
      setLoad({ status: 'ready', targets: [], saved: {}, error: null, asked: false });
      return undefined;
    }
    let active = true;
    // A read repeated after the claim leaves the tickets it already shows, and
    // so does a retry of that read.
    const shown = (previous) => (previous.claiming === uid || previous.partial === uid) && previous.targets.length > 0;
    setLoad((previous) => (shown(previous) ? { ...previous, error: null } : { status: 'loading', targets: [], saved: {}, error: null, asked: true }));
    (async () => {
      // The tickets are read beside the catalog, not after it.
      const ticketRead = ticketing?.provider === 'none' ? null : readAllTickets(user);
      ticketRead?.catch(() => {}); // Awaited below, unless the catalog read fails first.
      const catalog = await (attempt ? ticketingRequest('ticketingCatalog') : readTicketingCatalog(eventConfig?.id));
      const provider = catalog?.provider;
      const tickets = provider === 'none' ? [] : await (ticketRead ?? readAllTickets(user));
      const targets = answerTargets({ provider, tickets, uid: user.uid });
      const records = await Promise.all(targets.map((target) => (target.account
        ? readOwnAnswers({ uid: user.uid })
        : readOwnAnswers({ ticketId: target.ticketId }))));
      return { targets, saved: Object.fromEntries(targets.map((target, i) => [target.id, records[i]])) };
    })().then(({ targets, saved }) => {
      if (!active) return;
      setLoad((previous) => ({
        status: 'ready', targets, error: null, asked: true, claiming: claiming ? uid : null,
        // An answer saved while the read repeated is newer than what it read.
        saved: shown(previous) ? { ...saved, ...Object.fromEntries(Object.entries(previous.saved).filter(([, record]) => record)) } : saved,
      }));
    }).catch((error) => {
      if (!active) return;
      const message = error?.message || 'Your registration could not be loaded.';
      setLoad((previous) => {
        if (!shown(previous)) return { status: 'error', targets: [], saved: {}, error: message, asked: true };
        // An event without tickets has one target, the account, so none is missing.
        if (previous.targets[0].account) return { ...previous, claiming: null };
        return { ...previous, claiming: null, partial: uid, error: message };
      });
    });
    return () => { active = false; };
    // The uid, not the user object: a token refresh must not reload the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, eventConfig?.id, attempt, asks, claimRead]);

  // A sign-in claims the tickets sent to that address, one by one. A read
  // during the claim can miss some of them, so it repeats when the claim ends,
  // and until then no ticket is not an answer.
  const beforeClaim = load.status === 'ready' && load.claiming === uid && uid !== null;
  useEffect(() => {
    if (beforeClaim && !claiming) setClaimRead((value) => value + 1);
  }, [beforeClaim, claiming]);

  const setSaved = useCallback((id, record) => {
    setLoad((previous) => ({ ...previous, saved: { ...previous.saved, [id]: record } }));
  }, []);
  const retry = useCallback(() => {
    if (form === undefined) setFormRead((value) => value + 1);
    else setAttempt((value) => value + 1);
  }, [form]);

  return {
    // Loading until the form is read, and, when it asks something, until the
    // tickets and answers for it are read: no "you need a ticket" flash.
    status: (form === undefined || (beforeClaim && load.targets.length === 0) || (asks && !load.asked)) && load.status !== 'error' ? 'loading' : load.status,
    form,
    questionCount: form ? activeQuestions(form).length : 0,
    targets: load.targets,
    saved: load.saved,
    setSaved,
    retry,
    error: load.error,
    incomplete: load.partial === uid && uid !== null,
    unanswered: form === undefined && unanswered,
  };
}
