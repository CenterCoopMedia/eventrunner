// ProfileProvider's listener on the signed-in reader's own account document.
// It runs only after Firebase reports a signed-in user, which is after first
// paint, so it loads with that read (#1933).
import { isProfileComplete } from 'shared/profile';
import { subscribeOwnProfile } from './profileSource.js';

/**
 * `update` receives a state updater for each snapshot and each server
 * answer. A new document is not confirmed until the server says so; `ready`
 * holds once this uid has a server-confirmed document. `failed` holds from a
 * failed read until the next snapshot. Returns the unsubscribe.
 */
export function watchOwnAccount(uid, update) {
  return subscribeOwnProfile(
    uid,
    (next) => update((prev) => ({ uid, profile: next, seeded: next != null, confirmed: false, failed: false,
      ready: next != null && prev.uid === uid && prev.ready, complete: isProfileComplete(next) })),
    (confirmed) => update((prev) => {
      if (prev.uid !== uid) return prev;
      const ready = prev.ready || (confirmed && prev.seeded);
      return prev.confirmed !== confirmed || prev.ready !== ready ? { ...prev, confirmed, ready } : prev;
    }),
    () => update((prev) => ({ ...prev, uid, failed: true })),
  );
}
