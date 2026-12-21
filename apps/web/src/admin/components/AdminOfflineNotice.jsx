import { useSyncExternalStore } from 'react';
import { Notice } from './formControls.jsx';
import { useReadsUnconfirmed } from '../../lib/serverReads.js';

function subscribe(onChange) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

const OFFLINE = 'You’re offline. Reconnect to load saved content or submit changes. Content already loaded stays visible.';
// The new-tab check after an unconfirmed write (CHECK_IN_NEW_TAB) points here (#1821).
export const NOT_FROM_SERVER = 'This page has not reached the server yet. What you see may be out of date, so do not use it to check a change.';

/**
 * Connection feedback does not grant permission to adopt a cached revision.
 * Online, a read can still be answered from the local cache only; the page
 * says so while any live read on screen has not come from the server.
 */
export default function AdminOfflineNotice() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  const unconfirmed = useReadsUnconfirmed();
  if (online !== false && !unconfirmed) return null;
  return (
    <div className="px-md py-sm">
      <Notice tone="caution" message={online === false ? OFFLINE : NOT_FROM_SERVER} />
    </div>
  );
}
