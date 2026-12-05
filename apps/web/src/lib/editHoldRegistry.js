// The edit holds this tab owns (admin/editHold.jsx), so sign-out can end
// them while the session can still delete its own hold. It imports nothing
// from Firebase, so the signed-in shell can call it without loading admin code.
const releases = new Set();

/** Add a release; the returned function removes it again. */
export function registerEditHold(release) {
  releases.add(release);
  return () => releases.delete(release);
}

/**
 * End every hold this tab owns. A release that fails, or that cannot finish
 * because the browser is offline, leaves that hold for someone to take over;
 * sign-out goes on either way.
 */
export function releaseAllEditHolds() {
  const settled = Promise.allSettled([...releases].map((release) => release()));
  if (typeof window === 'undefined') return settled;
  if (window.navigator?.onLine === false) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { window.removeEventListener('offline', done); resolve(); };
    window.addEventListener('offline', done);
    settled.then(done);
  });
}
