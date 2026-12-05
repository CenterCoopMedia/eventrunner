// The edit holds this tab owns (admin/editHold.jsx), so sign-out can start
// ending them while the session can still delete its own hold. It imports nothing
// from Firebase, so the signed-in shell can call it without loading admin code.
const releases = new Set();

/** Add a release; the returned function removes it again. */
export function registerEditHold(release) {
  releases.add(release);
  return () => releases.delete(release);
}

/**
 * Start ending every hold this tab owns. Sign-out does not wait for them: a
 * hold left behind is for someone to ask for or take over.
 */
export function releaseAllEditHolds() {
  for (const release of releases) release().catch(() => {});
}
