// Calendar export helpers (issue #16).
// Direct Google Calendar OAuth sync is REMOVED by design — a
// per-client OAuth consent-screen verification does not scale under
// deploy-per-client. This module is
// the replacement: an .ics file the attendee downloads, plus Google/Outlook
// "add to calendar" URL builders that need no OAuth at all.
//
// Event-neutral: everything here reads from `eventConfig`/`session`
// arguments, never a literal event name, city, or date (ADR 0001, decision 4).
// Timezone resolution reuses lib/eventTime.js's `resolveSessionInstants`,
// so the DST/midnight-rollover handling pinned there (fail-soft on an
// unresolvable wall clock) is not re-implemented here.
import { escapeIcsText, icsDocument, toIcsUtc } from 'shared/ics';
import { resolveSessionInstants } from '../lib/sessionTime.js';

/**
 * One VEVENT block's lines (unfolded: icsDocument folds the whole
 * document). Null when the session's start time cannot be resolved to a
 * real instant (fail soft, matches eventTime.js — no VEVENT for a "time to
 * be announced" session rather than a bogus one).
 *
 * @param {object} eventConfig
 * @param {object} session
 * @param {Date} [now]
 * @returns {string[] | null}
 */
function buildIcsEventLines(eventConfig, session, now = new Date()) {
  const { start, end } = resolveSessionInstants(eventConfig, session);
  if (!start) return null;

  const venue = eventConfig?.venue;
  const location = [session?.location, venue?.name, venue?.city].filter(Boolean).join(', ');
  const uid = `${session.id}@${escapeIcsText(eventConfig?.shortName || 'schedule').toLowerCase().replace(/[^a-z0-9-]/g, '-')}.ics`;

  const lines = [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${toIcsUtc(now)}`,
    `DTSTART:${toIcsUtc(start)}`,
  ];
  // An unresolvable end time is dropped rather than defaulted — a fabricated
  // end would misrepresent a session the CMS never gave a real duration.
  if (end) lines.push(`DTEND:${toIcsUtc(end)}`);
  // PublicLanguageRuntime supplies the resolved unit and its actual language.
  const language = session.publicLanguage === 'es' || session.publicLanguage === 'en'
    ? `;LANGUAGE=${session.publicLanguage}` : '';
  lines.push(`SUMMARY${language}:${escapeIcsText(session.title)}`);
  if (session.description) lines.push(`DESCRIPTION${language}:${escapeIcsText(session.description)}`);
  if (location) lines.push(`LOCATION:${escapeIcsText(location)}`);
  lines.push('END:VEVENT');
  return lines;
}

/**
 * A complete .ics calendar document for one or more sessions. Sessions
 * whose time cannot be resolved are silently skipped (fail soft); the
 * caller decides whether "nothing exported" merits its own message. CRLF
 * line endings and 75-octet folding per RFC 5545.
 *
 * @param {object} eventConfig
 * @param {object[]} sessions
 * @param {{ now?: Date }} [opts]
 * @returns {string}
 */
export function buildIcsCalendar(eventConfig, sessions, { now = new Date() } = {}) {
  return icsDocument(eventConfig?.shortName || eventConfig?.name || 'Event schedule', (Array.isArray(sessions) ? sessions : [])
    .flatMap((session) => buildIcsEventLines(eventConfig, session, now) ?? []));
}

/**
 * Trigger a browser download of an .ics file. No-ops outside a DOM (SSR /
 * test environments without `document`) instead of throwing.
 *
 * @param {string} filename
 * @param {string} icsText
 */
export function downloadIcs(filename, icsText) {
  if (typeof document === 'undefined') return;
  const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Deferred, as saveBlobAs (lib/materialsSource.js) does: revoking at once
  // can race the browser's own read of the blob URL in some engines.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * A filesystem-safe .ics filename from free text, e.g. a session title or
 * the event's short name. Falls back to "schedule" when nothing usable
 * remains (event-neutral: never a hardcoded literal).
 *
 * @param {string} text
 * @returns {string}
 */
export function icsFileName(text) {
  const slug = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'schedule'}.ics`;
}

/**
 * Google Calendar "add to calendar" deep link — no OAuth, no calendar.events
 * scope, just a prefilled compose URL (the replacement for direct
 * sync). Null when the session's time cannot be resolved.
 *
 * @param {object} eventConfig
 * @param {object} session
 * @returns {string | null}
 */
export function buildGoogleCalendarUrl(eventConfig, session) {
  const { start, end } = resolveSessionInstants(eventConfig, session);
  if (!start) return null;
  const venue = eventConfig?.venue;
  const location = [session?.location, venue?.name, venue?.city].filter(Boolean).join(', ');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: session.title || '',
    dates: `${toIcsUtc(start)}/${toIcsUtc(end || start)}`,
  });
  if (session.description) params.set('details', session.description);
  if (location) params.set('location', location);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * Outlook (outlook.live.com) "add to calendar" deep link, same no-OAuth
 * replacement as the Google builder above.
 *
 * @param {object} eventConfig
 * @param {object} session
 * @returns {string | null}
 */
export function buildOutlookCalendarUrl(eventConfig, session) {
  const { start, end } = resolveSessionInstants(eventConfig, session);
  if (!start) return null;
  const venue = eventConfig?.venue;
  const location = [session?.location, venue?.name, venue?.city].filter(Boolean).join(', ');
  const params = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: session.title || '',
    startdt: start.toISOString(),
    enddt: (end || start).toISOString(),
  });
  if (session.description) params.set('body', session.description);
  if (location) params.set('location', location);
  return `https://outlook.live.com/calendar/0/deeplink/compose?${params.toString()}`;
}
