// The admin probes for AuthProvider (see the module comment in
// contexts/AuthContext.jsx). They run only for a signed-in reader, so they
// load outside the initial chunk (#1933).
import { loadFirebase } from './firebaseLoader.js';

// Only the server's answer counts (issue #1318): with the server unreachable,
// getDocs resolves from the local cache, and an empty cache answer looks like
// an allowed read, so a cache answer is a failed check.
const probe = (name) => loadFirebase().then(({ db, getDocs, query, collection, limit }) =>
  getDocs(query(collection(db, name), limit(1)))).then(
  (snapshot) => (snapshot?.metadata?.fromCache === false ? 'ok' : 'error'),
  (err) => (err?.code === 'permission-denied' ? 'denied' : 'error'),
);

/**
 * Resolves { status: 'admin' | 'denied', tier }, or null when the check
 * failed. A permission-denied answer on cmsContent_drafts means "not an
 * admin"; on admin_logs "an admin, but not an operator". Any other failure
 * of the second leaves the tier 'unknown'.
 */
export async function probeAdmin() {
  const [drafts, logs] = await Promise.all([probe('cmsContent_drafts'), probe('admin_logs')]);
  if (drafts === 'error') return null;
  if (drafts === 'denied') return { status: 'denied', tier: null };
  return { status: 'admin', tier: logs === 'ok' ? 'operator' : logs === 'denied' ? 'staff' : 'unknown' };
}
