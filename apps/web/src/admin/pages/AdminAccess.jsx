// Admin access (issue #187) — who may sign in to the admin panel, and at
// which tier. Operator-only: the docket entry declares it (AdminLayout.jsx),
// and the two endpoints behind it (functions/src/admin/access.cjs
// listAdminAccess / setAdminAccess) refuse anyone else.
//
// `config/bootstrap` is server-only in both directions, so there is no live
// listener here: a plain fetch on mount and after every accepted change. A first load
// that fails is an error state with one retry, never an empty list: an
// empty list would say "nobody has access", which is not what happened. The
// retry control stays mounted and busy while it runs, so the keyboard stays
// on it; when the list it asked for lands, focus moves to the table.
//
// THE GALLEY, AS A TABLE. One ruled table of accounts: the address in the
// data face, the tier as a word in a badge, and the row's quiet actions as
// link-coloured words at the trailing end. No tiles, no zebra, no row cards.
// The signed-in operator's own row says so in words, because an operator
// about to remove an account should be able to see at a glance that it is
// their own.
//
// EVERY CHANGE ASKS FIRST. A grant, a tier change, and a removal each open
// the same still surface under the grant form, above the table (the
// DestructiveConfirm device, drawn here so the row's trigger can stay a
// quiet word and so focus can be managed): a sentence naming what changes
// for whom, a confirm button that repeats the consequence, and Cancel. A
// removal sits on the alarm ground; a grant or a tier change on the proof
// ground, because widening or narrowing access is deliberate but not
// destructive. A grant to an address that already holds that tier is said
// in place and opens nothing.
//
// FOCUS FOLLOWS THE SURFACE. Onto it when it opens — and only then: a list
// that lands while it is open changes nothing about where the keyboard is.
// When it closes — after a confirmed change or a cancel — back to the
// control that opened it, or, if that control's row is gone, to the grant
// field. After a refusal, onto the refusal itself. Every move happens in an
// effect AFTER the render that mounts or unmounts the element, because a
// focus call made in the async continuation lands on a node React is about
// to remove and drops to the body.
//
// The server's refusal is shown verbatim and in place — "At least one
// operator must keep access." names the rule an operator just met — and it
// stays until the next attempt. Addresses are lowercased on write by the
// server; the form lowercases as it goes so the list and the field agree.
// Each tier's sections are named by tierScope, in the rail's own words,
// so the description, the confirmation sentences and the shell's refusal
// cannot drift apart.
//
// AN END TIME (issue #331). A staff grant may end at a set time, for a demo
// or a short engagement. The field shows for staff only, because operator
// access never ends. The browser reads the field in its own time zone and
// sends an ISO instant; the server checks it again and decides, by its own
// clock, whether each grant still works (`expiryState`). A sweep on the
// server takes an ended grant off the list within a minute, so an ended
// row says so and is simply absent from the next load. The page shows
// that answer in words and never works it out from the browser's clock. An
// end time does not make the account read-only: until it comes, staff
// edit and publish like any staff account, and the confirmation says so.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { readStamp } from '../adminWriteClock.js';
import BusyLabel, { useBusyLate } from '../../components/BusyLabel.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import { useAdminApi } from '../adminApi.js';
import { tierScope } from '../AdminLayout.jsx';
import {
  Notice,
  Panel,
  SelectField,
  TextField,
  dangerButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  IDENTIFIERS_PENDING,
} from '../components/adminChrome.jsx';
import { EMAIL_ADDRESS_RE as EMAIL_RE } from 'shared/email';
import { ticketing } from '@generated/eventConfig.js';
import { TIER_WORDS } from '../tierWords.js';
import AdminAccessList, { accessWord, canEnd, formatEndTime, isTemporary } from '../components/AdminAccessList.jsx';
import EventDateTimeField from '../components/EventDateTimeField.jsx';
import { isUnconfirmedError } from '../../lib/authedWrite.js';

const GRANT_TIERS = [
  { value: 'staff', label: 'Staff' },
  { value: 'operator', label: 'Operator' },
  { value: 'view', label: 'View only' },
  // The door screen works on Stripe ticketing only.
  ...(ticketing.provider === 'stripe' ? [{ value: 'door', label: 'Door' }] : []),
];

const DOOR_SCOPE = 'can only find people and check them in on the Door check-in page';
const VIEW_SCOPE = 'can open every admin page and cannot change anything';

/**
 * The server's refusal of the grant form's fields as `{ email, expiresAt }`
 * sentences, or null when it names anything else. "expiresAt: must be later
 * than now." → "Must be later than now."
 */
function grantFieldErrors(fieldErrors = []) {
  if (fieldErrors.length === 0 || !fieldErrors.every((segment) => segment.field === 'email' || segment.field === 'expiresAt')) return null;
  return Object.fromEntries(fieldErrors.map((segment) => {
    const words = segment.message.replace(/^[^:]*:\s*/, '');
    return [segment.field, words.charAt(0).toUpperCase() + words.slice(1)];
  }));
}

const sameGrantForm = (a, b) => a.email === b.email && a.tier === b.tier && a.endsAt === b.endsAt;

/** The longest a staff grant may run. The server holds the same limit. */
const MAX_STAFF_ACCESS_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The longest delay setTimeout honours; a longer one fires at once. */
const MAX_TIMER_DELAY = 2_147_483_647;
/** How long after an end time the page asks the server again. */
const END_RELOAD_GRACE_MS = 1000;
/** How long to wait before asking again when the server still says active. */
const STALE_END_RETRY_MS = 30_000;

/**
 * The delay until the page should reload for the nearest end time that has
 * not passed yet, or null when no grant has one. Capped at the timer's
 * maximum: a capped timer reloads early, and the reload arms the next one.
 *
 * @param {Array<{ expiryState?: string, expiresAt?: string|null }>|null} accounts
 * @param {number} nowMs
 * @returns {number|null}
 */
export function nextEndReloadDelay(accounts, nowMs) {
  let nearest = null;
  for (const account of accounts ?? []) {
    if (account?.expiryState !== 'active') continue;
    const ms = typeof account.expiresAt === 'string' ? Date.parse(account.expiresAt) : Number.NaN;
    if (Number.isFinite(ms) && (nearest === null || ms < nearest)) nearest = ms;
  }
  if (nearest === null) return null;
  // The server still called a passed end time active (its clock is a little
  // behind this one): ask again, but not every second.
  if (nearest <= nowMs) return STALE_END_RETRY_MS;
  return Math.min(nearest - nowMs + END_RELOAD_GRACE_MS, MAX_TIMER_DELAY);
}

/**
 * The words a pending change is stated in: the heading, the sentence
 * naming the consequence, and the confirm label that repeats it.
 *
 * `previousTier` is the account's standing now: a role, null
 * for an address not yet listed, or undefined when the list did not load
 * and the standing is unknown — then the sentence says only what will be
 * true afterwards, and claims nothing about what is lost.
 *
 * `expiresAt` is the end time a staff grant will have (an ISO string), or
 * null for none. `previousTemporary` says the account has an end time now.
 *
 * @param {{ email: string, tier: 'operator'|'staff'|'door'|'view'|'none',
 *           previousTier: 'operator'|'staff'|'door'|'view'|null|undefined,
 *           expiresAt?: string|null, previousTemporary?: boolean }} change
 */
export function describeChange({ email, tier, previousTier, expiresAt = null, previousTemporary = false, action }, timeZone, scope = tierScope()) {
  if (action === 'resend') {
    return {
      title: `Send sign-in instructions to ${email}`,
      consequence: `Email ${email} the event admin address, their current role and instructions to request an emailed sign-in code. Access stays the same. Check the Email log before sending again: an earlier email may already have been accepted.`,
      confirmLabel: 'Send sign-in instructions',
      destructive: false,
    };
  }
  if (tier === 'none') {
    return {
      title: `Remove access for ${email}`,
      consequence: `${email} loses access to the admin panel at once. Everything they published stays.`,
      confirmLabel: 'Remove access',
      destructive: true,
    };
  }
  const word = TIER_WORDS[tier].label.toLowerCase();
  const ends = canEnd(tier) && expiresAt ? formatEndTime(expiresAt, timeZone) : null;
  if (tier === 'door') {
    const until = ends ? ` Access ends ${ends}.` : ' Access has no end time. Remove it after the event.';
    return {
      title: previousTier === 'door' ? `Change when access ends for ${email}`
        : previousTier ? `Change ${email} to door` : `Give door access to ${email}`,
      consequence: previousTier && previousTier !== 'door'
        ? `${email} loses every other admin page and ${DOOR_SCOPE}.${until}`
        : `${email} ${DOOR_SCOPE}.${until}`,
      confirmLabel: previousTier === 'door' ? (ends ? 'Set the end time' : 'Remove the end time') : previousTier ? 'Change to door' : 'Give door access',
      destructive: false,
    };
  }
  if (tier === 'view') {
    if (previousTier === 'view') {
      return {
        title: `Change when access ends for ${email}`,
        consequence: `${email} keeps view-only access with no end time.`,
        confirmLabel: 'Remove the end time',
        destructive: false,
      };
    }
    return {
      title: previousTier ? `Change ${email} to view only` : `Give view-only access to ${email}`,
      consequence: `${email} ${VIEW_SCOPE}.${
        previousTemporary ? ' View-only access has no end time, so the end time is removed.' : ''
      }`,
      confirmLabel: previousTier ? 'Change to view only' : 'Give view-only access',
      destructive: false,
    };
  }
  // Said whenever a grant will end: when, and what it does not mean.
  const endSentence = ends
    ? ` Access ends ${ends}. Until then, staff can edit and publish content.`
    : '';
  if (tier === 'staff' && previousTier === 'staff') {
    return ends
      ? {
        title: `Change when access ends for ${email}`,
        consequence: `${email} keeps staff access until ${ends}, then loses it. Until then, staff can edit and publish content.`,
        confirmLabel: 'Set the end time',
        destructive: false,
      }
      : {
        title: `Change when access ends for ${email}`,
        consequence: `${email} keeps staff access with no end time.`,
        confirmLabel: 'Remove the end time',
        destructive: false,
      };
  }
  if (previousTier === undefined) {
    return {
      title: `Set ${word} access for ${email}`,
      consequence: tier === 'operator'
        ? `${email} will have operator access to the admin panel at once and can open every section, including ${scope.operatorOnly}.`
        : `${email} will have staff access to the admin panel at once and can run ${scope.staff}.${endSentence}`,
      confirmLabel: `Set ${word} access`,
      destructive: false,
    };
  }
  if (previousTier === null) {
    return tier === 'operator'
      ? {
        title: `Grant operator access to ${email}`,
        consequence: `${email} can sign in to the admin panel at once and open every section, including ${scope.operatorOnly}. An operator can change who has access, including yours.`,
        confirmLabel: 'Grant operator access',
        destructive: false,
      }
      : {
        title: ends ? `Grant staff access to ${email} until ${ends}` : `Grant staff access to ${email}`,
        consequence: `${email} can sign in to the admin panel at once and run ${scope.staff}.${endSentence} Staff cannot open ${scope.operatorOnly}.`,
        confirmLabel: 'Grant staff access',
        destructive: false,
      };
  }
  return tier === 'operator'
    ? {
      title: `Change ${email} to operator`,
      consequence: `${email} ${previousTier === 'view' ? 'can change every section, including' : 'gains'} ${scope.operatorOnly}. An operator can change who has access, including yours.${
        previousTemporary ? ' Operator access has no end time, so the end time is removed.' : ''
      }`,
      confirmLabel: 'Change to operator',
      destructive: false,
    }
    : {
      title: `Change ${email} to staff`,
      consequence: previousTier === 'door' ? `${email} can run ${scope.staff}.${endSentence}`
        : previousTier === 'view' ? `${email} loses ${scope.operatorOnly} and can run ${scope.staff}.${endSentence}`
          : `${email} loses ${scope.operatorOnly} and keeps ${scope.staff}.${endSentence}`,
      confirmLabel: 'Change to staff',
      destructive: false,
    };
}

/** The sentence a completed change is reported in. */
export function describeResult({ email, tier, previousTier, expiresAt = null }, timeZone) {
  if (tier === null || tier === 'none') return `Access removed for ${email}.`;
  const until = canEnd(tier) && expiresAt ? ` until ${formatEndTime(expiresAt, timeZone)}` : '';
  const word = accessWord(tier);
  if (tier !== 'operator' && previousTier === tier) {
    return until ? `${email} keeps ${word} access${until}.` : `${email} keeps ${word} access with no end time.`;
  }
  if (previousTier === null) return `${word.charAt(0).toUpperCase()}${word.slice(1)} access granted to ${email}${until}.`;
  return tier === 'door' ? `${email} now has door access only${until}.` : `${email} is now ${TIER_WORDS[tier].label.toLowerCase()}${until}.`;
}

function emailNotice(outcome, saved = false) {
  const prefix = saved ? 'Access saved. ' : '';
  if (outcome?.status === 'accepted') {
    return { tone: 'ok', message: `${prefix}The email provider accepted the sign-in instructions. This does not confirm delivery.` };
  }
  if (outcome?.status === 'failed') {
    const cause = {
      'event-address': 'The event admin address needs to be configured. ',
      'email-provider': 'The email provider needs to be configured. ',
      'transactional-stream': 'The transactional email stream needs to be corrected. ',
      'inactive-access': 'This account no longer has active access. ',
    }[outcome.reason] ?? '';
    return { tone: 'caution', message: `${prefix}Sign-in instructions could not be sent. ${cause}Check the email setup and Email log before choosing Send sign-in instructions again.` };
  }
  return { tone: 'caution', message: `${prefix}Email acceptance is uncertain. This attempt will not send another copy. Check the Email log before choosing a new send.` };
}

/** The work the confirm control names while it runs. */
function busyWords({ action, tier }) {
  if (action === 'resend') return 'Sending sign-in instructions…';
  if (tier === 'none') return 'Removing access…';
  return 'Saving the access change…';
}

/**
 * The still surface a pending change is confirmed on. The page owns the
 * focus moves; this only exposes the two elements they land on.
 */
function ChangeConfirm({ change, busy, error, onConfirm, onCancel, surfaceRef, errorRef, timeZone }) {
  const { features } = useEventConfig();
  const headingId = useId();
  const words = describeChange(change, timeZone, tierScope(features));
  const ground = words.destructive
    ? 'border-admin-rule-alarm bg-admin-ground-alarm'
    : 'border-admin-rule-strong bg-admin-ground-proof';
  const headingInk = words.destructive ? 'text-admin-state-error' : 'text-admin-ink';
  return (
    <section
      ref={surfaceRef}
      tabIndex={-1}
      aria-labelledby={headingId}
      className={`flex flex-col gap-xs rounded-admin-panel border-admin-alarm px-md py-sm ${ground}`}
    >
      <h2 id={headingId} className={`text-admin-base font-bold ${headingInk}`}>
        {words.title}
      </h2>
      <p className="text-admin-sm text-admin-ink">{words.consequence}</p>
      {error ? (
        <div ref={errorRef} tabIndex={-1}>
          <Notice tone="error" message={error} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-xs">
        <button
          type="button"
          className={words.destructive ? dangerButtonClass : primaryButtonClass}
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          onClick={onConfirm}
        >
          <BusyLabel busy={busy} pending={busyWords(change)}>{words.confirmLabel}</BusyLabel>
        </button>
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export default function AdminAccess() {
  const call = useAdminApi();
  const { showToast } = useToast();
  const { user, refreshAdminStatus } = useAuth();
  const { eventConfig: { timezone: timeZone }, features } = useEventConfig();
  const scope = tierScope(features);

  // null until the first load answers; then the list, even when a LATER
  // reload fails (those keep the last values).
  const [accounts, setAccounts] = useState(null);
  const [callerEmail, setCallerEmail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  // A failed refresh while the list shows is reported, not shown; a first load
  // that fails shows below. One after the organizer's own change is shown,
  // with a way to read again: this read does not retry by itself.
  const [lastServerRead, setLastServerRead] = useState(undefined);
  const listFailed = useListenerFailureReport('access-list-refresh', { error: loadError, hasRows: accounts !== null, lastServerRead });
  const [form, setForm] = useState({ email: '', tier: 'staff', endsAt: '' });
  // The grant form now, read when a confirmed change's answer arrives.
  const currentFormRef = useRef(form);
  currentFormRef.current = form;
  const [formError, setFormError] = useState(null);
  const [endsError, setEndsError] = useState(null);
  // Why the end-time field cannot name an instant yet (a missing part, a
  // skipped or repeated hour), or null.
  const [endsProblem, setEndsProblem] = useState(null);
  // The one change awaiting confirmation, or null.
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [changeError, setChangeError] = useState(null);
  const [result, setResult] = useState(null);
  const surfaceRef = useRef(null);
  const errorRef = useRef(null);
  const formRef = useRef(null);
  // Refused grants: each lists the marked fields above them.
  const [attempt, setAttempt] = useState(0);
  // The control that opened the surface, and whether the next close should
  // hand focus back to it. Both are read by the focus effect, never by the
  // async continuation that closes the surface.
  const triggerRef = useRef(null);
  const returnFocusRef = useRef(false);
  // Whether the next list to land should take focus: "Try again" asks for
  // it, because that control leaves the page the moment the list arrives.
  const focusListRef = useRef(false);
  const listRef = useRef(null);

  // Reads land in the order they started: the first answer shows at once,
  // and an older read that answers after a newer one has landed, with a list
  // or a failure (a retry past a read that hung), changes nothing.
  const loadRef = useRef({ started: 0, landed: 0 });
  const load = useCallback(async ({ focusList = false } = {}) => {
    const reads = loadRef.current;
    const attempt = ++reads.started;
    // Only a read that started after the organizer's own change shows it.
    const stamp = readStamp();
    setLoading(true);
    try {
      const response = await call('listAdminAccess', {});
      if (attempt < reads.landed) return;
      reads.landed = attempt;
      focusListRef.current = focusList;
      setAccounts(Array.isArray(response?.accounts) ? response.accounts : []);
      setCallerEmail(typeof response?.callerEmail === 'string' ? response.callerEmail : null);
      setLoadError(null);
      setLastServerRead((latest) => Math.max(latest ?? 0, stamp));
    } catch (err) {
      if (attempt < reads.landed) return;
      reads.landed = attempt;
      setLoadError(err);
    } finally {
      if (attempt === reads.started) setLoading(false);
    }
  }, [call]);
  const loadLate = useBusyLate(accounts === null && loading && Boolean(loadError));

  useEffect(() => {
    load();
  }, [load]);

  // Focus follows the surface (see the file comment). Runs after the render
  // that mounted or unmounted it, so the node it lands on exists — and only
  // when the pending change itself moves (opens, closes, or is replaced by
  // another), never because the list behind it reloaded.
  useEffect(() => {
    if (pending) {
      surfaceRef.current?.focus();
      return;
    }
    if (!returnFocusRef.current) return;
    returnFocusRef.current = false;
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (trigger && trigger.isConnected) trigger.focus();
    else formRef.current?.querySelector('input')?.focus();
  }, [pending]);

  // An end time passing while the page is open: ask the server again just
  // after it, so the row says Ended without a manual reload. The server's
  // clock decides; the timer only picks the moment to ask. Re-armed by every
  // list that lands, and cleared when the list changes or the page goes.
  useEffect(() => {
    const delay = nextEndReloadDelay(accounts, Date.now());
    if (delay === null) return undefined;
    const timer = window.setTimeout(() => { load(); }, delay);
    return () => window.clearTimeout(timer);
  }, [accounts, load]);

  // The list "Try again" asked for has landed: the keyboard was on that
  // control, which is gone now, so it goes to what was asked for.
  useEffect(() => {
    if (accounts === null || !focusListRef.current) return;
    focusListRef.current = false;
    listRef.current?.focus();
  }, [accounts]);

  // A refusal is read where it lands, not from wherever the disabled confirm
  // button dropped the keyboard.
  useEffect(() => {
    if (changeError) errorRef.current?.focus();
  }, [changeError]);

  function open(change, trigger) {
    if (busyRef.current) return;
    setResult(null);
    setChangeError(null);
    triggerRef.current = trigger ?? null;
    setPending(change.action === 'resend' ? { ...change, sendId: crypto.randomUUID() } : change);
  }

  function close() {
    returnFocusRef.current = true;
    setChangeError(null);
    setPending(null);
  }

  /**
   * The end time in the field as an ISO instant, null when the field is
   * empty or the tier has no end, or an error sentence. The field reads
   * the date and time on the event's clock (issue #1636). Comparing with
   * now only gives an early, friendly refusal; the server checks again.
   */
  function readEndsAt() {
    if (!canEnd(form.tier)) return { expiresAt: null };
    if (endsProblem) return { error: endsProblem };
    if (form.endsAt === '') return { expiresAt: null };
    const ms = Date.parse(form.endsAt);
    if (!Number.isFinite(ms)) return { error: 'Enter a date and time.' };
    const now = Date.now();
    if (ms <= now) return { error: 'Pick a time later than now.' };
    if (ms > now + MAX_STAFF_ACCESS_DAYS * DAY_MS) {
      return { error: `Pick a time at most ${MAX_STAFF_ACCESS_DAYS} days from now.` };
    }
    return { expiresAt: new Date(ms).toISOString() };
  }

  function submitGrant(event) {
    event.preventDefault();
    if (busyRef.current) return;
    const email = form.email.trim().toLowerCase();
    const emailBad = !EMAIL_RE.test(email);
    const ends = readEndsAt();
    setFormError(emailBad ? 'Enter an email address.' : null);
    setEndsError(ends.error ?? null);
    if (emailBad || ends.error) {
      // The summary lists the marked fields and takes the focus (#2616).
      setAttempt((count) => count + 1);
      return;
    }
    setAttempt(0);
    const { expiresAt } = ends;
    const existing = accounts ? accounts.find((account) => account.email === email) : undefined;
    if (existing && existing.tier === form.tier) {
      const sameEnd = expiresAt === null
        ? !isTemporary(existing)
        : isTemporary(existing) && Date.parse(existing.expiresAt) === Date.parse(expiresAt);
      if (sameEnd) {
        // Nothing would change, so nothing is asked.
        setResult({
          tone: 'info',
          message: expiresAt
            ? `${email} already has ${form.tier} access until ${formatEndTime(expiresAt, timeZone)}.`
            : `${email} already has ${accessWord(form.tier)} access.`,
        });
        return;
      }
    }
    open(
      {
        email,
        tier: form.tier,
        previousTier: accounts ? existing?.tier ?? null : undefined,
        expiresAt,
        previousTemporary: isTemporary(existing),
        previousExpiresAt: existing?.expiresAt ?? null,
        grantForm: { ...form },
      },
      event.currentTarget.querySelector('button[type="submit"]'),
    );
  }

  async function confirm() {
    if (!pending || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setChangeError(null);
    const { email, tier, previousTier, previousExpiresAt = null, expiresAt = null } = pending;
    try {
      if (pending.action === 'resend') {
        const response = await call('resendAdminAccessInstructions', { email, sendId: pending.sendId });
        const notice = emailNotice(response?.emailResult);
        setResult(notice);
        showToast(notice.message, { tone: notice.tone === 'ok' ? undefined : 'error', announce: false });
        await load();
        close();
        return;
      }
      // An end time is sent only when there is one, so a permanent grant
      // asks exactly what it asked before #331.
      const response = await call('setAdminAccess', {
        email, tier, expected: { tier: previousTier ?? null, expiresAt: previousExpiresAt }, ...(expiresAt ? { expiresAt } : {}),
      });
      const nextTier = response?.tier ?? (tier === 'none' ? null : tier);
      // The server read the stored standing inside its transaction; it wins
      // over what this page remembered when the two differ.
      const standing = response?.previousTier !== undefined
        ? response.previousTier
        : previousTier === undefined ? null : previousTier;
      // A write that only tidied the stored lists answers changed:true with
      // the tier standing and no end time stated; that is not a new tier and
      // is not said as one. A moved end time is stated (`expiresAt` in the
      // answer), and is said.
      const endStated = Boolean(response) && Object.prototype.hasOwnProperty.call(response, 'expiresAt');
      const sentence = response?.changed === false || (nextTier === standing && !endStated)
        ? `${email} already had this access.`
        : describeResult({
          email,
          tier: nextTier,
          previousTier: standing,
          expiresAt: endStated ? response.expiresAt : expiresAt,
        }, timeZone);
      // The line on the page is the record and it announces; the bar
      // repeats it silently.
      const mail = response?.emailResult ? emailNotice(response.emailResult, true) : null;
      const message = mail ? `${sentence} ${mail.message}` : sentence;
      setResult({ tone: mail?.tone ?? 'ok', message });
      showToast(message, { ...(mail && mail.tone !== 'ok' ? { tone: 'error' } : {}), announce: false });
      if (standing === null && tier !== 'none' && pending.grantForm) {
        const submitted = pending.grantForm;
        setForm((current) => (
          current.email === submitted.email
          && current.tier === submitted.tier
          && current.endsAt === submitted.endsAt
            ? { email: '', tier: 'staff', endsAt: '' }
            : current
        ));
      }
      // The operator's OWN standing changed: read the tier again so the
      // rail and the route refusal follow now (a demotion refuses this
      // page; a revocation shows the not-an-admin state), not on the next
      // sign-in. The list reload may then be refused, and the page may be
      // gone before it answers; both are the right outcome.
      const ownAddress = (user?.email ?? '').trim().toLowerCase();
      const isSelf = email === callerEmail || (ownAddress !== '' && email === ownAddress);
      await Promise.all([load(), isSelf && nextTier !== standing ? refreshAdminStatus() : undefined]);
      close();
    } catch (err) {
      // Keep the actionable access rule, without exposing server diagnostics.
      // A structured API refusal precedes the save/send. A transport failure
      // or an unknown proxy response cannot establish whether it happened.
      const refused = err?.status >= 400 && typeof err?.code === 'string'
        && err.code !== 'unknown' && !isUnconfirmedError(err);
      // A refused grant field (an end time that passed while the question
      // was open) goes back to the grant form, marked there (#2616).
      // Only while the form still holds what was submitted, so the refused
      // field is there (a role changed since hides the end time).
      const shown = pending.grantForm && sameGrantForm(currentFormRef.current, pending.grantForm);
      const marks = refused && err.status < 500 && shown ? grantFieldErrors(err.fieldErrors) : null;
      if (marks) {
        setFormError(marks.email ?? null);
        setEndsError(marks.expiresAt ?? null);
        setChangeError(null);
        setPending(null);
        setAttempt((count) => count + 1);
        return;
      }
      const message = pending.action === 'resend'
        ? err?.code === 'inactive-access'
          ? 'This account no longer has active access. No instructions were sent.'
          : refused
            ? 'No instructions were sent. Refresh the access list before trying again.'
            : 'Email acceptance could not be confirmed. Try again checks this attempt without sending a second copy.'
        : /at least one operator/i.test(err?.message ?? '')
          ? 'At least one operator must keep access.'
          : err?.code === 'stale-confirmation'
            ? err.message
            : refused
            ? 'Access could not be changed. Try again.'
            : 'The response could not be confirmed. Access may already be saved. Refresh the list before trying again.';
      setChangeError(message);
      showToast(message, { tone: 'error', announce: false });
      // The list behind the question shows the access stored now.
      if (err?.code === 'stale-confirmation') load();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const operatorCount = (accounts ?? []).filter((account) => account.tier === 'operator').length;

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Access"
        identifiers={
          accounts
            ? `${accounts.length} account${accounts.length === 1 ? '' : 's'}, ${operatorCount} operator${operatorCount === 1 ? '' : 's'}`
            : loading && !loadError ? IDENTIFIERS_PENDING : undefined
        }
        description={`Choose who can manage your ${features.events === true ? 'site' : 'event'}. Operators can open every section, including ${scope.operatorOnly}. Staff can open every other section.`}
      />

      <Panel
        title="Grant access"
        description={`Add a team member by email. Staff and door access can end within ${MAX_STAFF_ACCESS_DAYS} days. Leave the end time empty for ongoing access.`}
      >
        <details className="admin-access-roles mb-sm text-admin-sm text-admin-ink-secondary">
          <summary className="cursor-pointer font-semibold text-admin-ink">What each role can open</summary>
          <p className="mt-2xs">Operators can manage {scope.operatorOnly}. Staff can manage {scope.staff}. A person with View only access {VIEW_SCOPE}.{ticketing.provider === 'stripe' ? ' A person with Door access can only find people and check them in. Give it to volunteers.' : ''}</p>
        </details>
        <form ref={formRef} onSubmit={submitGrant} className="flex flex-col gap-sm" noValidate>
          <FormErrorSummary formRef={formRef} attempt={attempt} active={attempt > 0} action="granting access" />
          <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-end gap-sm">
            <div className="min-w-0 w-full sm:w-[22rem]">
              <TextField
                label="Email address"
                type="email"
                autoComplete="off"
                value={form.email}
                onChange={(value) => setForm((f) => ({ ...f, email: value.toLowerCase() }))}
                error={formError}
              />
            </div>
            <div className="w-full max-w-xs sm:w-auto">
              <SelectField
                label="Role"
                value={form.tier}
                onChange={(value) => {
                  setEndsError(null);
                  setForm((f) => ({ ...f, tier: value }));
                }}
                options={GRANT_TIERS}
              />
            </div>
            {canEnd(form.tier) ? (
              <div className="w-full min-w-0">
                {/* Its own row, at a width that fits a date and a time. */}
                <div className="sm:max-w-[36rem]">
                  <EventDateTimeField
                    label="Access ends (optional)"
                    value={form.endsAt}
                    timeZone={timeZone}
                    clearable
                    summaryPrefix="Access ends"
                    emptySummary="No end time. Access stays until you change it."
                    onChange={(value) => {
                      setEndsError(null);
                      setForm((f) => ({ ...f, endsAt: value ?? '' }));
                    }}
                    onProblemChange={setEndsProblem}
                    error={endsError}
                  />
                </div>
              </div>
            ) : null}
            <button type="submit" className={primaryButtonClass} disabled={busy}>
              Grant access
            </button>
          </fieldset>
        </form>
      </Panel>

      {pending ? (
        <ChangeConfirm
          change={pending}
          busy={busy}
          error={changeError}
          onConfirm={confirm}
          onCancel={close}
          surfaceRef={surfaceRef}
          errorRef={errorRef}
          timeZone={timeZone}
        />
      ) : null}

      {result ? <Notice tone={result.tone} message={result.message} /> : null}

      {accounts === null && loading && !loadError ? (
        <AdminLoadingState label="Loading access…" />
      ) : accounts === null ? (
        <div className="flex flex-col gap-xs">
          <Notice
            tone="error"
            message="The access list could not be loaded. Try again."
          />
          <div>
            {/* The same control through the retry: busy, not gone, so the
                keyboard stays on it whether the retry lands or fails. */}
            <button
              type="button"
              className={secondaryButtonClass}
              aria-busy={loading || undefined}
              onClick={() => {
                if (!loading) load({ focusList: true });
              }}
            >
              <BusyLabel busy={loading} pending="Loading the access list…">Try again</BusyLabel>
            </button>
            {/* A read is safe to repeat: past ten seconds a fresh one may
                replace the one that has not answered. */}
            {loadLate ? (
              <button
                type="button"
                className={`${secondaryButtonClass} ms-xs`}
                onClick={() => load({ focusList: true })}
              >
                Try again
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {listFailed === 'behind' ? (
            <div className="flex flex-col gap-xs">
              <Notice tone="caution" message={CATCH_UP_MESSAGE} />
              <div>
                {/* A read is safe to repeat and an older answer is ignored, so a
                    read that hangs never stops another; the list takes the
                    keyboard when one lands. */}
                <button type="button" className={secondaryButtonClass} aria-busy={loading || undefined}
                  onClick={() => load({ focusList: true })}>
                  <BusyLabel busy={loading} pending="Loading the access list…">Check again</BusyLabel>
                </button>
              </div>
            </div>
          ) : null}
          {accounts.length === 0 ? (
            <AdminEmptyState
              title="No admin accounts"
              description="Nobody is listed. Grant access above."
            />
          ) : (
            <AdminAccessList accounts={accounts} callerEmail={callerEmail} busy={busy} onOpen={open} listRef={listRef} timeZone={timeZone} />
          )}
        </>
      )}
    </div>
  );
}
