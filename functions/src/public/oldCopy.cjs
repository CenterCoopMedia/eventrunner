'use strict';

/**
 * Whether the built-in copy in the served HTML is older than the site (#2253).
 *
 * The app paints the copy its build carries, then the live documents replace
 * it. When something was published after that build, the first paint is wrong
 * and the page jumps. The served HTML names that case, and the app keeps its
 * loading frame until the live documents answer (apps/web/src/lib/oldCopy.js).
 * A current copy gets no mark, so it paints as fast as before.
 */

const { publicPitchCall } = require('shared/pitch');
const { ticketButtonCopy } = require('shared/ticketCommerce');

const COPY_STAMP_RE = /<meta name="eventrunner-copy" content="([^"]+)">/;
// The settings documents the build carries (scripts/generate-content.cjs).
const COPIED_SETTINGS = ['event', 'features', 'theme', 'launch'];

function toMillis(value) {
  if (value instanceof Date) return value.getTime();
  return typeof value?.toMillis === 'function' ? value.toMillis() : 0;
}

/**
 * 'settings' when the header, colors or page set may be wrong, 'content' when
 * only a page's own records may be, null when the copy is current, carries no
 * stamp, or the reads fail: the old copy is better than no page.
 *
 * @param {{ db: object, template: string, log?: { error: Function } }} deps
 * @returns {Promise<'settings'|'content'|null>}
 */
async function readOldCopy({ db, template, log = console }) {
  const copiedAt = Date.parse(template.match(COPY_STAMP_RE)?.[1] ?? '');
  if (!Number.isFinite(copiedAt)) return null;
  try {
    // By last write, not by request: a resumed publish finishes after newer ones.
    const newest = (name) => db.collection(name).orderBy('updatedAt', 'desc').limit(1).get();
    const [settings, publishes, speakers] = await Promise.all([
      db.getAll(...COPIED_SETTINGS.map((id) => db.collection('config').doc(id))),
      newest('cmsPublishQueue'),
      newest('speakers_public'),
    ]);
    if (settings.some((snap) => snap.exists && toMillis(snap.updateTime) > copiedAt)) return 'settings';
    return [publishes, speakers].some(({ docs }) => toMillis(docs[0]?.data().updatedAt) > copiedAt) ? 'content' : null;
  } catch (err) {
    log.error('could not compare the built-in copy with the site', err);
    return null;
  }
}

/**
 * The call for sessions as it is now, when it changed after the copy was
 * built, or null (#2320). No page waits for it: the page draws its pitch
 * button from this value instead of the built-in one
 * (apps/web/src/lib/pitchCallCopy.js).
 *
 * @param {{ db: object, template: string, log?: { error: Function } }} deps
 */
async function readNewerPitchCall({ db, template, log = console }) {
  const copiedAt = Date.parse(template.match(COPY_STAMP_RE)?.[1] ?? '');
  if (!Number.isFinite(copiedAt)) return null;
  try {
    const [snap] = await db.getAll(db.collection('config').doc('pitch_call'));
    return snap.exists && toMillis(snap.updateTime) > copiedAt ? publicPitchCall(snap.data()) : null;
  } catch (err) {
    log.error('could not compare the built-in call for sessions with the site', err);
    return null;
  }
}

/**
 * The ticket button as it is now, or null for a site that does not sell with
 * Stripe (#2076). A catalog save rebuilds nothing, and a sales window opens
 * with no save at all, so every page carries the present state.
 *
 * @param {{ db: object, config: object|null, now?: () => number, log?: { error: Function } }} deps
 */
async function readTicketButton({ db, config, now = Date.now, log = console }) {
  if (config?.tierA?.ticketingProvider !== 'stripe') return null;
  try {
    const snap = await db.collection('ticket_catalog').doc('current').get();
    return ticketButtonCopy(snap.data(), new Date(now()));
  } catch (err) {
    log.error('could not read the ticket button', err);
    return null;
  }
}

/** The mark for the served head, or '' for none. */
const oldCopyTag = (oldCopy) => (oldCopy ? `<meta name="eventrunner-old-copy" content="${oldCopy}">` : '');

/** The current call for the served head, or '' for none. `escape` makes an attribute value. */
const pitchCallTag = (call, escape) => (call
  ? `<meta name="eventrunner-pitch-call" content="${escape(JSON.stringify(call))}">` : '');

/** The present ticket button for the served head, or '' for none. */
const ticketButtonTag = (button, escape) => (button
  ? `<meta name="eventrunner-tickets" content="${escape(JSON.stringify(button))}">` : '');

module.exports = { readOldCopy, oldCopyTag, readNewerPitchCall, pitchCallTag, readTicketButton, ticketButtonTag };
