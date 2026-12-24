import { useSyncExternalStore } from 'react';
import { getKeptSchedule, subscribeKeptSchedule } from '../lib/keptSchedule.js';

const none = () => null;

/** What this device keeps of My schedule (lib/keptSchedule.js), in every tab. */
export function useKeptSchedule() {
  return useSyncExternalStore(subscribeKeptSchedule, getKeptSchedule, none);
}
