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
 * End every hold this tab owns. Each release is a Firestore transaction,
 * which fails rather than waits when Firestore cannot be reached, so
 * sign-out waits for all of them to settle and then goes on. A hold left
 * behind is for someone to ask for or take over.
 */
export function releaseAllEditHolds() {
  return Promise.allSettled([...releases].map((release) => release()));
}
