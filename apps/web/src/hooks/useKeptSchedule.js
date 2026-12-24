import { useSyncExternalStore } from 'react';
import { getKeptSchedule, keptScheduleStopped, subscribeKeptSchedule } from '../lib/keptSchedule.js';

const none = () => null;

/** What this device keeps of My schedule (lib/keptSchedule.js), in every tab. */
export function useKeptSchedule() {
  return useSyncExternalStore(subscribeKeptSchedule, getKeptSchedule, none);
}

/** True once the saved copy of the site is off, so this page keeps nothing. */
export function useKeptScheduleStopped() {
  return useSyncExternalStore(subscribeKeptSchedule, keptScheduleStopped, () => false);
}
