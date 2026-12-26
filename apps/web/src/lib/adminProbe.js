// The admin probes for AuthProvider (see the module comment in
// contexts/AuthContext.jsx). They run only for a signed-in reader, so they
// load outside the initial chunk (#1933).
import { loadFirebase } from './firebaseLoader.js';

// Only the server's answer counts (issue #1318): with the server unreachable,
// getDocs resolves from the local cache, and an empty cache answer looks like
// an allowed read, so a cache answer is a failed check.
const ask = (read) => loadFirebase().then(read).then(
  (snapshot) => (snapshot?.metadata?.fromCache === false ? 'ok' : 'error'),
  (err) => (err?.code === 'permission-denied' ? 'denied' : 'error'),
);
const probe = (name) => ask(({ db, getDocs, query, collection, limit }) => getDocs(query(collection(db, name), limit(1))));

// A viewer reads all that an operator reads, so both probes pass for a viewer
// and every page opens. Only a viewer may read cmsMeta/viewOnly.
const operatorOrViewer = async () => {
  const answer = await ask(({ db, doc, getDocFromServer }) => getDocFromServer(doc(db, 'cmsMeta', 'viewOnly')));
  return answer === 'ok' ? 'view' : answer === 'denied' ? 'operator' : null;
};

/**
 * Resolves { status: 'admin' | 'denied', tier, role }, or null when the check
 * failed. A permission-denied answer on cmsContent_drafts means "not an
 * admin"; on admin_logs "an admin, but not an operator". Any other failure
 * of the second leaves the tier 'unknown'. `role` is what the admin menu
 * calls the person: 'operator', 'staff' or 'view', or null when not known.
 */
export async function probeAdmin() {
  const [drafts, logs] = await Promise.all([probe('cmsContent_drafts'), probe('admin_logs')]);
  if (drafts === 'error') return null;
  if (drafts === 'denied') return { status: 'denied', tier: null, role: null };
  if (logs === 'ok') return { status: 'admin', tier: 'operator', role: await operatorOrViewer() };
  return logs === 'denied' ? { status: 'admin', tier: 'staff', role: 'staff' } : { status: 'admin', tier: 'unknown', role: null };
}
