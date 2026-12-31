// Warm a section's write endpoints when the section opens (#1749).
//
// Every endpoint runs as its own Cloud Run service, and an idle one stops.
// The first write to a stopped one waited about 3 s for a cold start. A
// warm-up (functions core/onRequest.cjs) starts the endpoint without doing
// any work, so starting it when the section opens, before a record is even
// chosen, gives it the seconds it needs.
//
// An endpoint is warmed at most once per idle window: a warm-up or a call
// within the window means its instance is still running. Nothing keeps an
// endpoint alive; a section that stays open sends nothing more.

import { functionsOrigin } from '../lib/firebaseSettings.js';

/** Cloud Run stops an idle instance after about 15 minutes. */
export const IDLE_WINDOW_MS = 10 * 60 * 1000;

const CONTENT_WRITES = ['cmsCreateContent', 'cmsUpdateContent', 'cmsPublish', 'cmsDeleteContent'];

/**
 * The writes each section can make, by its first path segment under /admin.
 * A test walks each section's routes and their imports and checks that
 * every write it finds is listed here.
 */
export const SECTION_WRITES = new Map([
  ['speakers', ['createSpeaker', 'updateSpeaker', 'deleteSpeaker', 'sendSessionConfirmation', 'speakerReminders', 'updateFeatures']],
  ['updates', ['cmsSaveUpdate', 'cmsPublish', 'cmsDeleteUpdate', 'updateFeatures']],
  ['organizations', [...CONTENT_WRITES, 'updateFeatures']],
  ['sessions', [...CONTENT_WRITES, 'updateFeatures']],
  ['timeline', CONTENT_WRITES],
  ['events', [...CONTENT_WRITES, 'updateOrganizer', 'saveEventMeeting', 'deleteEventSignup', 'resendEventNotice', 'mediaUpload']],
  ['email-log', ['resendFailedEmail']],
  ['email-design', ['updateEmailDesign', 'emailDesignSample']],
  ['event-emails', ['deleteEventEmailPerson']],
  ['pages', ['cmsSavePage', 'cmsDeletePage', ...CONTENT_WRITES, 'updateEventConfig']],
  ['announcements', ['saveAnnouncement', 'deleteAnnouncement', 'announcementMessages', 'emailDesignSample', 'sendAnnouncementTest', 'sendAnnouncementEmail', 'removeEmailSuppression']],
  ['import', ['importRecordsCsv']],
  ['live-updates', ['saveLiveUpdate', 'deleteLiveUpdate', 'updateFeatures']],
  ['attendees', ['updateAttendee', 'resendApprovalEmail', 'removeUserCustomBadge', 'reverseUserCustomBadgeRemoval', 'deleteAttendee', 'undoApproval']],
  ['change-requests', ['submitChangeRequest', 'updateChangeRequestStatus', 'saveChangeRequestOutcome', 'deleteChangeRequest', 'retryChangeRequestNotice', 'saveChangeRequestNoticeSettings', 'updateFeatures']],
]);

const lastContact = new Map();

/** Record that `name` was just called, so its instance is running. */
export function noteEndpointContact(name, now = Date.now()) {
  lastContact.set(name, now);
}

/**
 * Warm each named endpoint not reached within the idle window. A beacon
 * carries no token and no data, needs no preflight, and its answer is not
 * read; one that cannot be sent leaves only the cold start.
 *
 * @param {string[]} names deployed function names
 */
export function warmAdminEndpoints(names, {
  now = Date.now(),
  sendBeacon = globalThis.navigator?.sendBeacon?.bind(globalThis.navigator),
} = {}) {
  if (typeof sendBeacon !== 'function') return;
  for (const name of names) {
    const last = lastContact.get(name);
    if (last !== undefined && now - last < IDLE_WINDOW_MS) continue;
    try {
      // A beacon the browser did not queue is tried again next time.
      if (sendBeacon(`${functionsOrigin(name)}/${name}?warmup=1`)) lastContact.set(name, now);
    } catch {
      // Nothing to show: the write still works, only cold.
    }
  }
}

/** Warm the writes of the section `section` (a path segment under /admin). */
export function warmAdminSection(section, options) {
  if (SECTION_WRITES.has(section)) warmAdminEndpoints(SECTION_WRITES.get(section), options);
}

/**
 * Warm the section named by the page URL, read under the event's mount as
 * the router reads it. The admin calls this when its code loads, before
 * sign-in and before the layout: a beacon needs no token, and this start
 * gains the time those take. The layout asks again on each navigation; the
 * idle window keeps the first screen from sending twice. Any other URL warms
 * nothing, so a prefetch of the admin from a public page sends nothing.
 *
 * @param {string} pathname
 */
export function warmAdminUrl(pathname, options, base = import.meta.env.BASE_URL) {
  const path = String(pathname ?? '');
  if (!path.startsWith(base)) return;
  const [root, section] = path.slice(base.length).split('/');
  if (root === 'admin' && section) warmAdminSection(section.toLowerCase(), options);
}
