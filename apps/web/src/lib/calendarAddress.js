// The private calendar address (issue #2273): the client half of
// functions/src/schedule/calendarAddress.cjs, and the links that hand an
// address to each calendar app.
import { functionsOrigin } from './firebaseSettings.js';
import { postAuthedOrThrow } from './authedWrite.js';

export class CalendarAddressError extends Error {
  constructor({ message, status, code = 'unknown' }) {
    super(message);
    this.name = 'CalendarAddressError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Change the signed-in attendee's address and resolve to the one that works
 * now, or null. Every action is safe to repeat: `create` returns the address
 * that exists, and `replace` changes only the address named in `replaces`.
 *
 * @param {{ user: import('firebase/auth').User, action: 'create'|'replace'|'stop', replaces?: string }} args
 * @returns {Promise<string|null>}
 */
export async function changeCalendarAddress({ user, action, replaces }) {
  const { address } = await postAuthedOrThrow(`${functionsOrigin()}/calendarAddress`, {
    token: await user.getIdToken(),
    body: { action, ...(replaces ? { replaces } : {}) },
    toError: (fields) => new CalendarAddressError(fields),
    refusal: 'The calendar address could not be changed. Try again.',
    unconfirmed: 'We did not hear back, so the change may or may not have gone through. Try again; a second try is safe.',
    alreadyDone: 'resend',
  });
  return address;
}

/**
 * Where each app adds a calendar by its address.
 *
 * @param {string} address
 * @param {string} name what Outlook calls the calendar
 */
export function calendarAppLinks(address, name) {
  const webcal = address.replace(/^https?:/, 'webcal:');
  const outlook = new URLSearchParams({ url: address, name });
  return {
    apple: webcal,
    google: `https://calendar.google.com/calendar/render?${new URLSearchParams({ cid: webcal })}`,
    outlook: `https://outlook.live.com/calendar/0/addfromweb?${outlook}`,
    microsoft365: `https://outlook.office.com/calendar/0/addfromweb?${outlook}`,
  };
}
