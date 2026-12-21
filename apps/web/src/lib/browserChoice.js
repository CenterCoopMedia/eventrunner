// One reader's choice about how a page reads, kept in this browser: the
// schedule view, for example. It is a preference, not part of what a link
// shows, so it stays out of the URL and a shared link never changes how the
// next reader's page is drawn.
//
// Browser storage can be missing or refuse a write. The choice then lasts
// until the page is reloaded.
import { useCallback, useSyncExternalStore } from 'react';
import { eventStorageKey } from './eventBrowserState.js';

const unsaved = new Map();
const listeners = new Set();

function read(key) {
  if (unsaved.has(key)) return unsaved.get(key);
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    globalThis.localStorage.setItem(key, value);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, value);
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
  const key = eventStorageKey(`eventrunner:${name}`);
  const stored = useSyncExternalStore(subscribe, () => read(key), noChoice);
  const choose = useCallback((next) => write(key, next), [key]);
  return [allowed.includes(stored) ? stored : null, choose];
}
