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

// Asks for a hold whose editor is in a part of the page the person cannot
// see (#1910), so the admin shell can show them (admin/editHoldAsks.jsx).
const hiddenAsks = new Map();
const askListeners = new Set();
let askList = [];

function askChanged() {
  askList = [...hiddenAsks.values()];
  for (const listener of askListeners) listener();
}

/** Show `ask` until the returned function is called. */
export function showHiddenAsk(ask) {
  const id = Symbol('ask');
  hiddenAsks.set(id, ask);
  askChanged();
  return () => {
    hiddenAsks.delete(id);
    askChanged();
  };
}

/** For useSyncExternalStore: the asks to show now. */
export function subscribeHiddenAsks(listener) {
  askListeners.add(listener);
  return () => askListeners.delete(listener);
}

export function hiddenAsksNow() {
  return askList;
}
