import { Link, useLocation } from 'react-router';
import { useLayoutEffect, useRef, useState } from 'react';
import { useBusyLate } from '../../components/BusyLabel.jsx';
import { Notice, linkButtonClass } from './formControls.jsx';
import { isUnconfirmedError } from '../../lib/authedWrite.js';

/** True when a write can have reached the server although its reply is lost. */
export function isReplyLost(error) {
  return !error?.queueId && (isUnconfirmedError(error) || [408, 502, 504].includes(error?.status));
}

/** True when a save may be stored although this page has no confirmed answer: the answer was lost, or a repeat was told that the first try ran. */
export function mayBeStored(error) {
  return isReplyLost(error) || error?.code === 'already-done';
}

/** True when the server looked at a save and did not take it, so the same save has nothing to settle. */
export function isRefused(error) {
  return !mayBeStored(error) && [400, 403, 409, 413].includes(error?.status);
}

/**
 * Keep a write locked while awaiting its reply. After a lost reply the next
 * write may start, and starting it clears `unconfirmed`. An action that could
 * then store a second record must check `unconfirmed` itself.
 */
export function useAdminSaveState(idle, recordId) {
  const [saves, setSaves] = useState(() => new Map());
  const current = useRef(saves);
  const active = useRef(null);
  const { action = idle, unconfirmed = false, offline = false } = saves.get(recordId) ?? {};

  useLayoutEffect(() => {
    active.current = { recordId };
    return () => { active.current = null; };
  }, [recordId]);

  function isCurrentRecord() {
    return active.current !== null && active.current.recordId === recordId;
  }

  function update(changes) {
    const saves = new Map(current.current);
    const next = { action: idle, ...saves.get(recordId), ...changes };
    if (next.action === idle && !next.unconfirmed && !next.offline) saves.delete(recordId);
    else saves.set(recordId, next);
    current.current = saves;
    setSaves(saves);
  }

  function set(next) {
    update({ action: next });
  }

  function begin(next) {
    const save = current.current.get(recordId);
    if (save && save.action !== idle) return false;
    if (navigator.onLine === false) {
      update({ offline: true });
      return false;
    }
    update({ action: next, offline: false, unconfirmed: false });
    return true;
  }

  function capture(error) {
    if (!isReplyLost(error)) return false;
    update({ unconfirmed: true });
    return true;
  }

  /** The person discarded the draft, so there is no save left to settle. */
  function dismiss() {
    update({ unconfirmed: false, offline: false });
  }

  return { action, set, begin, capture, dismiss, unconfirmed, offline, isCurrentRecord };
}

/** Check the server in a fresh view while the submitting editor stays intact. */
function SavedChangesLink({ to }) {
  const { pathname, search } = useLocation();
  return (
    <Link to={to && to !== '.' ? to : pathname + search} target="_blank" rel="noopener noreferrer" className={linkButtonClass}>
      Check saved changes (opens in a new tab)
    </Link>
  );
}

/** `startOver` says how to leave a form that must not save again after a lost reply. */
export default function AdminPendingSave({ busy, to, unconfirmed = false, offline = false, startOver }) {
  const late = useBusyLate(busy);
  if (offline) return <Notice tone="caution" message="The save was held while you were offline. Reconnect and submit your changes again." />;
  if (!late && !unconfirmed) return null;
  return (
    <Notice tone="caution" message={!unconfirmed
      ? 'We have not heard back about this save yet. Keep this tab open. '
      : startOver
        ? `We could not tell if this was saved. Check in a new tab before you save it again. If it is not there, copy your text, then ${startOver} and start again. `
        : 'We could not tell if this was saved. Save again, or check the saved version in a new tab first. '}>
      <SavedChangesLink to={to} />
    </Notice>
  );
}
