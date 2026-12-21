import { useSyncExternalStore } from 'react';
import { Notice } from './formControls.jsx';
import { useReadsUnconfirmed } from '../../lib/serverReads.js';
import { NOT_FROM_SERVER } from '../../lib/authedWrite.js';

function subscribe(onChange) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

const OFFLINE = 'You’re offline. Reconnect to load saved content or submit changes. Content already loaded stays visible.';

/**
 * Connection feedback does not grant permission to adopt a cached revision.
 * Online, a read the server answered can still fall back to the local cache;
 * the page says so until the server answers it again (lib/serverReads.js).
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
