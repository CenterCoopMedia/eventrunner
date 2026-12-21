// Asks for a hold whose editor is in a part of the page the person cannot
// see (#1910), so the admin shell can show them (editHoldAsks.jsx).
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
