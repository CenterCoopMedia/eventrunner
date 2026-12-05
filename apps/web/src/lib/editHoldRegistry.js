// The edit holds this tab owns (admin/editHold.jsx), so sign-out can end
// them while the session can still delete its own hold. It imports nothing
// from Firebase, so the signed-in shell can call it without loading admin code.
const releases = new Set();

/** Add a release; the returned function removes it again. */
export function registerEditHold(release) {
  releases.add(release);
  return () => releases.delete(release);
}

/** End every hold this tab owns. A failed release leaves that hold for Take over. */
export function releaseAllEditHolds() {
  return Promise.allSettled([...releases].map((release) => release()));
}
