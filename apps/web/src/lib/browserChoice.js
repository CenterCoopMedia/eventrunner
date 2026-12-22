// One reader's choice about how a page reads, kept in this browser: the
// schedule view, for example. It is a preference, not part of what a link
// shows, so it stays out of the URL and a shared link never changes how the
// next reader's page is drawn.
//
// Browser storage can be missing or refuse a write. The choice then lasts
// until the page is reloaded.
import { useCallback, useSyncExternalStore } from 'react';
import { choiceKey, savedChoice } from './eventBrowserState.js';

const unsaved = new Map();
const listeners = new Set();

const read = (name) => unsaved.get(name) ?? savedChoice(name);

function write(name, value) {
  try {
    globalThis.localStorage.setItem(choiceKey(name), value);
    unsaved.delete(name);
  } catch {
    unsaved.set(name, value);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener) {
  listeners.add(listener);
  globalThis.addEventListener?.('storage', listener);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.('storage', listener);
  };
}

const noChoice = () => null;

/**
 * @param {string} name the choice's own storage name
 * @param {string[]} allowed the values the page offers now
 * @returns {[string|null, (next: string) => void]} null until the reader
 *   chooses, and again while the page does not offer what they chose
 */
export function useBrowserChoice(name, allowed) {
  const stored = useSyncExternalStore(subscribe, () => read(name), noChoice);
  const choose = useCallback((next) => write(name, next), [name]);
  return [allowed.includes(stored) ? stored : null, choose];
}
