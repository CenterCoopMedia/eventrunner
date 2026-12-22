import { Link, useLocation } from 'react-router';
import { useLayoutEffect, useRef, useState } from 'react';
import { useBusyLate } from '../../components/BusyLabel.jsx';
import { Notice, linkButtonClass } from './formControls.jsx';
import { isUnconfirmedError } from '../../lib/authedWrite.js';

/** True when a write can have reached the server although its reply is lost. */
export function isReplyLost(error) {
  return !error?.queueId && (isUnconfirmedError(error) || [408, 502, 504].includes(error?.status));
}

/** Keep a write locked while awaiting its reply or after losing its reply. */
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
    if (save && (save.action !== idle || save.unconfirmed)) return false;
    if (navigator.onLine === false) {
      update({ offline: true });
      return false;
    }
    update({ action: next, offline: false });
    return true;
  }

  function capture(error) {
    if (!isReplyLost(error)) return false;
    update({ unconfirmed: true });
    return true;
  }

  return { action, set, begin, capture, unconfirmed, offline, isCurrentRecord };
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

export default function AdminPendingSave({ busy, to, unconfirmed = false, offline = false }) {
  const late = useBusyLate(busy);
  if (offline) return <Notice tone="caution" message="The save was held while you were offline. Reconnect and submit your changes again." />;
  if (!late && !unconfirmed) return null;
  return (
    <Notice tone="caution" message={unconfirmed
      ? 'We could not tell if this was saved. Your changes are still on this screen. Check the saved version in a new tab before you save again. '
      : 'We have not heard back about this save yet. Keep this tab open. '}>
      <SavedChangesLink to={to} />
    </Notice>
  );
}
