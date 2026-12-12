import { plannerError } from '../plannerErrors.js';
// One attendee's record (issue #185), the body of the side panel that a row
// on the Attendees page opens: contact facts, custom badges, registration
// answers, the fields an organizer owns and the attendee cannot change, and
// the account delete.
//
// Both go through server endpoints (functions/src/users/records.cjs). The
// rules give an admin no client write on `users` at all, and deny
// `pastAttendance` to its own owner, so there is no other path.
//
// The delete is the one destructive moment on the page. It states what goes
// and what stays before it acts, and a speaker-linked account cannot start
// it: the speaker record owns that link and is deleted first. What happens
// after a delete lives on the PAGE, not here — the row, and this panel with
// it, leaves the list the moment the account document is gone, which is
// often before the call answers. So the panel reports every outcome up, and
// the page decides where it shows: a refusal made before anything was
// deleted comes back here as `deleteError`; everything else, including a
// failure the server never shaped, stays on the page with a retry.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAdminApi } from '../adminApi.js';
import { useToast } from '../../contexts/ToastContext.jsx';
import { plannerMessage } from '../plannerErrors.js';
import { StatusBadge } from './adminChrome.jsx';
import {
  DestructiveConfirm,
  Notice,
  SaveStatus,
  ServerErrorSummary,
  AddOneListField,
  fieldHintClass,
  primaryButtonClass,
} from './formControls.jsx';
import { AttendeeAnswers } from './RegistrationAnswers.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';

/** The name a person reads for a row: display name, then address, then id. */
export function attendeeName(row) {
  return row?.displayName?.trim() || row?.ticketHolderName || row?.email || 'Unnamed attendee';
}

/** The stored list as the text area's lines. */
function toLines(pastAttendance) {
  return Array.isArray(pastAttendance)
    ? pastAttendance.filter((entry) => typeof entry === 'string').join('\n')
    : '';
}

/** The text area's lines as the list the server takes: trimmed, no blanks. */
function toList(lines) {
  return lines.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export const ENTITLEMENT_LOST_NOTE = 'A valid ticket restores ticket access. Revoke access to keep this account blocked.';

export const SPEAKER_LINKED_REASON = 'This account is linked to a speaker. Delete the speaker record first.';

/** The 409 codes deleteAttendee answers before its transaction commits. */
const REFUSED_BEFORE_DELETE_CODES = Object.freeze(['own-account', 'admin-account', 'speaker-linked', 'too-many-claims']);

/**
 * Whether a failed delete was refused before the server removed anything:
 * a refusal (409) the delete names, a request the gate or the validation
 * turned away (400, 401, 403), or one of the server's own 500 answers
 * (`internal`), which it sends only before the directory commit or on a
 * resumed delete. Anything else — `delete-incomplete`, a gateway timeout,
 * a dropped connection, a body that is not the server's — may have come
 * after the commit, so the page keeps a retry for it.
 *
 * @param {{ code?: string, status?: number } | null | undefined} error
 * @returns {boolean}
 */
export function refusedBeforeDelete(error) {
  const status = error?.status;
  if (status === 400 || status === 401 || status === 403) return true;
  if (status === 409) return REFUSED_BEFORE_DELETE_CODES.includes(error.code);
  return status === 500 && error.code === 'internal';
}

/**
 * @param {object} props
 * @param {object} props.row the account, as the page's `users` listener delivers it
 * @param {Error|null} [props.deleteError] a refusal the page hands back to this row
 * @param {(busy: boolean) => void} [props.onBusyChange] whether a write is in flight, so Close waits
 * @param {(uid: string) => void} [props.onDeleteStart]
 * @param {(result: { uid: string, name: string }) => void} props.onDeleted
 * @param {(result: { uid: string, name: string, error: Error }) => void} props.onDeleteFailed
 *   every failure, whatever its shape; the page decides where it shows
 */
export default function AttendeeRecordPanel({
  row, registrationForm = null, answers = [], deleteError = null, draft = null, onDraftChange, onBusyChange, onDeleteStart, onDeleted, onDeleteFailed,
}) {
  const call = useAdminApi({ warm: ['updateAttendee', 'removeUserCustomBadge', 'deleteAttendee'] });
  const { showToast } = useToast();
  const name = attendeeName(row);
  const badges = Array.isArray(row.customBadges)
    ? row.customBadges.filter((badge) => typeof badge === 'string' && badge.trim())
    : [];
  const [removingBadges, setRemovingBadges] = useState([]);
  const [badgeResult, setBadgeResult] = useState(null);

  // An unsaved list lives with the page (`draft`), so closing the side
  // panel by Escape or the dimmed page does not lose it.
  const [lines, setLines] = useState(() => draft ?? toLines(row.pastAttendance));
  const changeLines = (next) => { setLines(next); onDraftChange?.(next); };
  // An edition still typed in the field is not in `lines` yet. However the
  // panel closes (Escape, Close, the dimmed page), and whether or not the
  // field lost focus first, it goes to the draft before the field unmounts.
  const formRef = useRef(null);
  const latest = useRef({ lines, onDraftChange });
  useEffect(() => { latest.current = { lines, onDraftChange }; });
  useLayoutEffect(() => () => {
    const typed = formRef.current?.querySelector('input[type="text"]')?.value ?? '';
    // As the field's own Add does: one edition a line, none listed twice.
    const items = toList(latest.current.lines);
    const next = [...items];
    for (const item of toList(typed)) if (!next.includes(item)) next.push(item);
    if (next.length !== items.length) latest.current.onDraftChange?.(next.join('\n'));
  }, []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('');
  const errorRef = useRef(null);

  const [deleting, setDeleting] = useState(false);
  const deleteErrorRef = useRef(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    if (deleteError) deleteErrorRef.current?.focus();
  }, [deleteError]);

  const busy = saving || deleting || removingBadges.length > 0;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  async function removeCustomBadge(badge) {
    setRemovingBadges((current) => [...current, badge]);
    setBadgeResult(null);
    try {
      await call('removeUserCustomBadge', { uid: row.id, badge });
      setBadgeResult({ tone: 'ok', message: `“${badge}” was removed.` });
      showToast('Custom badge removed.');
    } catch (err) {
      setBadgeResult({ tone: 'error', message: plannerMessage(err.message) });
      showToast(plannerMessage(err.message), { tone: 'error' });
    } finally {
      setRemovingBadges((current) => current.filter((key) => key !== badge));
    }
  }

  const fieldError = (error?.fieldErrors ?? []).find((segment) =>
    segment.field?.startsWith('pastAttendance'),
  )?.message;

  async function save(event) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setStatus('');
    const pastAttendance = toList(lines);
    try {
      const result = await call('updateAttendee', { uid: row.id, pastAttendance });
      setLines(toLines(Array.isArray(result?.pastAttendance) ? result.pastAttendance : pastAttendance));
      onDraftChange?.(null);
      setStatus('Past attendance saved.');
    } catch (err) {
      setError(plannerError(err));
    } finally {
      setSaving(false);
    }
  }

  async function deleteAccount() {
    setDeleting(true);
    onDeleteStart?.(row.id);
    try {
      await call('deleteAttendee', { uid: row.id });
      onDeleted?.({ uid: row.id, name });
    } catch (err) {
      onDeleteFailed?.({ uid: row.id, name, error: err });
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section aria-label={`Record for ${name}`} className="flex flex-col gap-lg">
      <dl className="grid grid-cols-[auto_1fr] gap-x-md gap-y-xs text-admin-base">
        <dt className="text-admin-ink-secondary">Email</dt>
        <dd className="min-w-0 break-all">{row.email || 'Not given'}</dd>
        <dt className="text-admin-ink-secondary">Organization</dt>
        <dd className="min-w-0">{row.organization || 'Not given'}</dd>
        {row.speakerId ? (
          <>
            <dt className="text-admin-ink-secondary">Speaker</dt>
            <dd className="min-w-0"><StatusBadge tone="info">Speaker</StatusBadge></dd>
          </>
        ) : null}
        {row.registrationStatus === 'revoked' && row.revocationReason === 'entitlement_lost' ? (
          <>
            <dt className="text-admin-ink-secondary">Access</dt>
            <dd className="min-w-0">{ENTITLEMENT_LOST_NOTE}</dd>
          </>
        ) : null}
      </dl>

      {badges.length ? (
        <div className="flex flex-col gap-xs">
          <h3 className="text-admin-base font-bold">Custom badges</h3>
          <ul className="flex flex-wrap gap-xs">
            {badges.map((badge, index) => (
              <li key={`${badge}-${index}`} className="flex items-center gap-2xs">
                <StatusBadge>{badge}</StatusBadge>
                <DestructiveConfirm
                  trigger={`Remove “${badge}”`}
                  title={`Remove “${badge}”`}
                  confirmLabel={`Remove “${badge}”`}
                  busyLabel="Removing…"
                  busy={removingBadges.includes(badge)}
                  disabled={removingBadges.includes(badge)}
                  consequence="This custom badge disappears from the attendee’s profile, and the attendee cannot add it again unless an operator reverses the removal."
                  onConfirm={() => removeCustomBadge(badge)}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {/* Outside the list: removing the last badge removes the list, not its result. */}
      {badgeResult ? <Notice tone={badgeResult.tone} message={badgeResult.message} /> : null}

      <AttendeeAnswers form={registrationForm} records={answers} />
      <form
        className="flex flex-col gap-sm"
        onSubmit={save}
        ref={formRef}
      >
        <ServerErrorSummary error={error} errorRef={errorRef} />
        <AddOneListField help="Add past events this person attended, such as 2024."
          label="Past attendance"
          itemName="edition"
          
          items={toList(lines)}
          onChange={(items) => changeLines(items.join('\n'))}
          error={fieldError}
        />
        <div className="flex flex-wrap items-center gap-sm">
          <button
            type="submit"
            className={primaryButtonClass}
            aria-disabled={saving ? 'true' : undefined}
            aria-busy={saving ? 'true' : undefined}
          >
            <BusyLabel busy={saving} pending="Saving the attendee record…">Save</BusyLabel>
          </button>
          {status ? <SaveStatus message={status} /> : null}
        </div>
      </form>

      <div className="flex flex-col gap-xs">
        {row.speakerId ? <p className={fieldHintClass}>{SPEAKER_LINKED_REASON}</p> : null}
        <div>
          <DestructiveConfirm
            trigger="Delete account"
            title={`Delete the account for ${name}`}
            confirmLabel="Delete this account"
            busyLabel="Deleting…"
            busy={deleting}
            disabled={Boolean(row.speakerId) || deleting}
            consequence="This removes the account, its directory profile, its shared schedule, its sign-in, its saved sessions, its private notes, its profile photo, its change requests, its organization representative access and any edit it sent for review, its registration answers, its session pitches, and its ticket claim. The ticket record, sent email records, feedback, session reactions, and the admin log stay."
            permanence="This cannot be undone."
            onConfirm={deleteAccount}
          />
        </div>
        {deleteError ? (
          <div ref={deleteErrorRef} tabIndex={-1}>
            <Notice tone="error" message={deleteError.message} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
