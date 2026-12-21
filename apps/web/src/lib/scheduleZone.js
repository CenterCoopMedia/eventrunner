// Schedule times in the reader's own zone (issue #1733). The event's zone
// stays the default, and a reader in another zone gets a switch.
//
// The choice changes only how times read. `eventConfig.timezone` still
// decides the days, their order, what is running and every file a reader
// downloads, so those keep using the event's own config.
import { useMemo, useSyncExternalStore } from 'react';
import { useBrowserChoice } from './browserChoice.js';
import { clocksDiffer, DISPLAY_LOCALE, readerZone, zoneLabel, zonedDateTime } from './eventTime.js';

const CHOICES = ['event', 'yours'];
const EVENT_ONLY = ['event'];
const subscribe = () => () => {};
const unknownZone = () => null;

/**
 * "ET" where a zone has such a name. Otherwise its offset ("GMT+5:30"),
 * unless that changes between the event's days: then its long name holds.
 */
function shortZoneName(timeZone, noons) {
  const generic = new Intl.DateTimeFormat(DISPLAY_LOCALE, { timeZone, timeZoneName: 'shortGeneric' })
    .formatToParts(noons[0]).find((part) => part.type === 'timeZoneName')?.value;
  const labels = new Set(noons.map((noon) => zoneLabel(timeZone, noon)));
  return /^[A-Z]{2,4}$/.test(generic ?? '') || labels.size > 1 ? generic : [...labels][0];
}

/** The zones a reader can choose between, or null where the clocks agree. */
export function zoneChoices(eventConfig, timeZone) {
  if (!clocksDiffer(eventConfig, timeZone)) return null;
  const noons = eventConfig.days.map((day) => zonedDateTime(day?.date, '12:00', eventConfig.timezone)).filter(Boolean);
  return { event: shortZoneName(eventConfig.timezone, noons), yours: shortZoneName(timeZone, noons) };
}

/**
 * @param {object} eventConfig
 * @returns {{ timeConfig: object, zoneSwitch: null | {
 *   names: { event: string, yours: string }, value: string,
 *   onChange: (next: string) => void } }}
 *   `timeConfig` is the config to hand to anything that draws a time. It is
 *   `eventConfig` itself until the reader picks their own time.
 */
export function useScheduleZone(eventConfig) {
  const timeZone = useSyncExternalStore(subscribe, readerZone, unknownZone);
  const names = useMemo(() => zoneChoices(eventConfig, timeZone), [eventConfig, timeZone]);
  const [picked, onChange] = useBrowserChoice('schedule-time', names ? CHOICES : EVENT_ONLY);
  const value = picked ?? 'event';
  const timeConfig = useMemo(
    () => (value === 'yours' ? { ...eventConfig, displayTimezone: timeZone } : eventConfig),
    [eventConfig, timeZone, value],
  );
  return { timeConfig, zoneSwitch: names ? { names, value, onChange } : null };
}
