// Schedule times in the reader's own zone (issue #1733). The event's zone
// stays the default, and a reader in another zone gets a switch.
//
// The choice changes only how times read. `eventConfig.timezone` still
// decides the days, their order, what is running and every file a reader
// downloads, so those keep using the event's own config.
import { useMemo, useSyncExternalStore } from 'react';
import { useBrowserChoice } from './browserChoice.js';
import { DISPLAY_LOCALE, readerZone, wallClockAsUtcMs, zonedDateTime } from './eventTime.js';

const CHOICES = ['event', 'yours'];
const EVENT_ONLY = ['event'];
const subscribe = () => () => {};
const unknownZone = () => null;

/** Every hour of the event's days. Noon exists on each day; a midnight may not. */
const eventHours = (eventConfig) => (Array.isArray(eventConfig?.days) ? eventConfig.days : []).flatMap((day) => {
  const noon = zonedDateTime(day?.date, '12:00', eventConfig.timezone);
  return noon ? Array.from({ length: 25 }, (_, hour) => new Date(noon.getTime() + (hour - 12) * 3_600_000)) : [];
});

/**
 * "ET" where a zone has such a name. Otherwise its offset ("GMT+5:30"),
 * unless that changes during the event: then its long name holds.
 */
function shortZoneName(timeZone, hours) {
  const namer = (timeZoneName) => {
    const formatter = new Intl.DateTimeFormat(DISPLAY_LOCALE, { timeZone, timeZoneName });
    return (hour) => formatter.formatToParts(hour).find((part) => part.type === 'timeZoneName')?.value;
  };
  const generic = namer('shortGeneric')(hours[0]);
  if (/^[A-Z]{2,4}$/.test(generic ?? '')) return generic;
  const labels = new Set(hours.map(namer('short')));
  return labels.size > 1 ? generic : [...labels][0];
}

/** The event zone's short name, right on every one of its days, or null without a dated day. */
export function eventZoneName(eventConfig) {
  const hours = eventHours(eventConfig);
  return hours.length > 0 ? shortZoneName(eventConfig.timezone, hours) : null;
}

/**
 * The zones a reader can choose between, or null where the clocks agree at
 * every hour of the event's days. New York and Detroit do. New York and
 * Havana differ for one hour, on the night both change.
 */
export function zoneChoices(eventConfig, timeZone) {
  const hours = eventHours(eventConfig);
  // One zone at a time, because the formatter keeps only its last zone.
  const clocks = (zone) => hours.map((hour) => wallClockAsUtcMs(hour, zone)).join();
  if (!timeZone || clocks(eventConfig?.timezone) === clocks(timeZone)) return null;
  return { event: shortZoneName(eventConfig.timezone, hours), yours: shortZoneName(timeZone, hours) };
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
