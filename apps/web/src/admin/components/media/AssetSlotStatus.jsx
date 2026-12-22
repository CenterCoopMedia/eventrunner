// Status for one image slot. The sentence lives here, never inside the
// thumbnail: a 4rem frame wraps it into a one-word column. The first load has
// a mark in the thumbnail and its sentence takes no room, because a line that
// goes away when the picture is there moves the form under it (#2327).
import { secondaryButtonClass } from '../formControls.jsx';

export const ASSET_SLOT_STATUS = Object.freeze({
  loading: 'Loading this file.',
  unavailable: 'This image cannot be shown. Choose another file.',
  missing: 'This file is missing. Choose or upload a replacement, or try again.',
  denied: 'You do not have permission to view this file. Try again, or choose another file.',
  failed: 'This file could not be loaded. Try again, or choose another file.',
});

/** Map a readable HTTP status to a slot state. Any other code is a failed load. */
export function assetFailureKind(status) {
  if (status === 401 || status === 403) return 'denied';
  if (status === 404) return 'missing';
  return 'failed';
}

/**
 * @param {{ phase: string, id: string, onRetry: () => void, retrying?: boolean }} props
 */
export default function AssetSlotStatus({ phase, id, onRetry, retrying = false }) {
  const message = ASSET_SLOT_STATUS[phase];
  const busy = Boolean(retrying && phase === 'loading');
  const showRetry = busy || retrying || phase === 'missing' || phase === 'denied' || phase === 'failed';
  if (!message && !showRetry) return null;
  if (phase === 'loading' && !showRetry) return <p id={id} aria-live="polite" aria-atomic="true" className="sr-only">{message}</p>;
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-2xs">
      {message ? (
        <p id={id} aria-live="polite" aria-atomic="true" className="asset-slot-status m-0 w-full text-admin-sm text-admin-ink">
          {message}
        </p>
      ) : null}
      {showRetry ? (
        <button type="button" className={secondaryButtonClass} onClick={onRetry} disabled={busy}>
          {busy ? 'Trying again' : 'Try again'}
        </button>
      ) : null}
    </div>
  );
}
