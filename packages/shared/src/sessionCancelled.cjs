'use strict';

/**
 * A cancelled session (issue #2274) stays on the schedule and says so. Only
 * the stored value `true` cancels one, so a malformed value never does.
 */

/** @param {object | null | undefined} session */
function sessionCancelled(session) {
  return session?.cancelled === true;
}

/**
 * The title for a place that holds plain text only: a calendar entry, a link
 * preview, an option in a list. Pages draw a marker beside the title instead.
 *
 * @param {object} session
 * @param {{ title?: string, language?: string }} [shown] the title and
 *   language the caller resolved, if it did
 * @returns {string}
 */
function sessionPlainTitle(session, { title = session?.title, language = session?.publicLanguage } = {}) {
  const text = title == null ? '' : String(title);
  if (!text || !sessionCancelled(session)) return text;
  return `${language === 'es' ? 'Cancelada' : 'Cancelled'}: ${text}`;
}

module.exports = { sessionCancelled, sessionPlainTitle };
