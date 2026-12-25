'use strict';

/**
 * speaker.confirmation sender — the per-SESSION confirmation naming what an
 * organizer has locked in for a speaker (ADR 0001, decision 9; phase 3, issue #22).
 *
 * Staff send it from the speaker editor with `sendSessionConfirmation`
 * (./sessionConfirmations.cjs), after a preview (owner decision,
 * 2026-11-08). That module owns the delivery record and the retry rule;
 * this one renders the email and sends one attempt.
 *
 * The send-once key is per attempt:
 * `speaker-confirmation:{speakerId}:{sessionId}:{attempt}`. It is per
 * session, not per speaker, so a speaker with three sessions gets three
 * independent confirmations. The attempt number lets a new confirmation go
 * when the session's title, time or room changed since the last one.
 */

const { isCalendarDate } = require('shared/eventDateTime');
const { clock24, getDay } = require('shared/time');
const { speakerDisplayName } = require('shared/speaker');
const { sessionRoom } = require('shared/venue');

// An old session can hold a full date and time. Its clock part is what the
// schedule shows; the assigned day names the date.
const clockText = (value) => {
  if (typeof value !== 'string') return '';
  return /^\d{4}-\d{2}-\d{2}T/.test(value) ? clock24(value) : value;
};

/**
 * The time a delivery record names: the day's date and the session's clock
 * range, as staff stored them. The email shows it through sessionTimeWords.
 *
 * @param {{ days?: Array<object> }} eventConfig
 * @param {{ dayId?: string, startTime?: string, endTime?: string }} session
 * @returns {string}
 */
function formatSessionTime(eventConfig, session) {
  const day = getDay(eventConfig, session?.dayId);
  const date = day && typeof day.date === 'string' ? day.date : '';
  const start = clockText(session?.startTime);
  const end = clockText(session?.endTime);
  const clock = start && end ? `${start}–${end}` : start;
  return [date, clock].filter(Boolean).join(' · ');
}

/**
 * The named time in the words of the email: "2026-12-01 · 09:00–10:00" becomes
 * "Tuesday, December 1, 2026 · 9:00 AM–10:00 AM". A clock that cannot be read
 * stays as staff wrote it. Spanish keeps a 24-hour clock, like the Spanish
 * schedule, and "10:00 AM" becomes "10:00 a. m.". The stored slot keeps its own
 * form, so a changed language is not a changed slot. It names no time zone: a
 * corrected zone is not a changed slot either, so no new confirmation could
 * correct the email.
 */
function sessionTimeWords(time, language) {
  const [date, clock = ''] = String(time ?? '').split(' · ');
  const words = (iso, options) => new Intl.DateTimeFormat(language === 'es' ? 'es-US' : 'en-US', { ...options, timeZone: 'UTC' }).format(new Date(iso));
  const day = isCalendarDate(date) ? words(`${date}T00:00Z`, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : date;
  const clocks = clock.split('–').map((value) => {
    if (language === 'es') return value.replace(/^(\d{1,2}(?::\d{2})?)\s*([AP])M$/i, (_whole, hour, half) => `${hour} ${half.toLowerCase()}. m.`);
    const read = clock24(value);
    return /^\d{2}:\d{2}$/.test(read) ? words(`2000-01-01T${read}Z`, { hour: 'numeric', minute: '2-digit' }) : value;
  });
  return [day, clocks.join('–')].filter(Boolean).join(' · ');
}

/**
 * Token values for speaker.confirmation, pure and independently testable.
 *
 * @param {{ eventConfig: object, speaker: object,
 *           session: { title?: string, location?: string } }} args
 * @returns {{ speaker_name: string, session_title: string,
 *             session_time: string, session_room: string }}
 */
function buildConfirmationTokenValues({ eventConfig, speaker, session }) {
  return {
    speaker_name: speakerDisplayName(speaker),
    session_title: typeof session?.title === 'string' ? session.title : '',
    session_time: formatSessionTime(eventConfig, session),
    session_room: sessionRoom(eventConfig, session),
  };
}

/**
 * The slot one confirmation names: what the speaker reads, and what decides
 * whether a second confirmation may go. Built from the same token values the
 * email renders, so the record and the email cannot disagree.
 *
 * @returns {{ title: string, time: string, room: string }}
 */
function namedSlotOf(eventConfig, session) {
  const values = buildConfirmationTokenValues({ eventConfig, speaker: null, session });
  return { title: values.session_title, time: values.session_time, room: values.session_room };
}

// A confirmation sent before the email dropped the date of an old full date
// and time still names it. The same slot must not count as a changed one.
const slotText = (value) => String(value ?? '').replace(/\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})[^–]*/g, '$1');

/** True when two named slots are the same title, time and room. */
function sameNamedSlot(a, b) {
  if (!a || !b) return false;
  return ['title', 'room'].every((key) => String(a[key] ?? '') === String(b[key] ?? ''))
    && slotText(a.time) === slotText(b.time);
}

/**
 * Render speaker.confirmation for one named slot, with the operator's
 * override when one is stored. Used by the preview and by the send, so
 * staff read exactly what goes.
 *
 * @param {{ db: object, config: object, speaker: object,
 *           named: { title: string, time: string, room: string } }} args
 */
async function renderConfirmation({ db, config, speaker, named }) {
  const { render } = require('../email/render.cjs');
  const { getDefaultTemplate, loadTemplate } = require('../email/templates.cjs');
  const { renderSpeakerEmail, speakerEmailLanguage } = require('../email/templates/speakerSpanish.cjs');
  const template = getDefaultTemplate('speaker.confirmation');
  const { override } = await loadTemplate({ db, id: 'speaker.confirmation' });
  const language = speakerEmailLanguage(speaker, config?.event);
  const rendered = renderSpeakerEmail({
    render,
    language,
    template,
    override,
    tokenValues: {
      speaker_name: speakerDisplayName(speaker),
      session_title: named.title,
      // Staff wording renders in English, so its date stays English too.
      session_time: sessionTimeWords(named.time, override ? 'en' : language),
      session_room: named.room,
      admin_contact_email: typeof config?.event?.legal?.supportEmail === 'string'
        ? config.event.legal.supportEmail
        : '',
    },
    config,
  });
  // A subject is one line, whatever the session title holds.
  const subject = rendered.subject.replace(/\s+/g, ' ').trim();
  return { ...rendered, subject, contentHash: contentHashOf({ to: speaker.email, subject, html: rendered.html, text: rendered.text }) };
}

/**
 * A fingerprint of the recipient and rendered email. The preview
 * returns it and a send must return it, so a wording change between the two
 * (an operator edit, or another function instance's template cache) is
 * refused rather than sent.
 */
function contentHashOf({ to, subject, html, text }) {
  const { createHash } = require('node:crypto');
  return createHash('sha256').update(JSON.stringify([to, subject, html, text])).digest('hex');
}

/**
 * Send one confirmation attempt through the central sender and return its
 * outcome. The caller (./sessionConfirmations.cjs) owns the delivery record
 * and passes the attempt's own send-once key,
 * `speaker-confirmation:{speakerId}:{sessionId}:{attempt}`, so a retried
 * request cannot send the same attempt twice and a changed slot can send a
 * new one.
 *
 * Never throws. The central sender throws only before it contacts the
 * provider, so a throw here is a definite `failed`. An `ambiguous` outcome
 * (the provider threw) is passed through for the caller to record as
 * `uncertain`.
 *
 * @param {{ db: object, sendEmail: Function, getConfig: () => Promise<object>,
 *           onceKey: string, speaker: object,
 *           named: { title: string, time: string, room: string },
 *           log?: Console }} args
 * @returns {Promise<{ status: string, error?: string, ambiguous?: boolean }>}
 */
async function sendSessionConfirmationEmail({ db, sendEmail, getConfig, onceKey, speaker, named, rendered: prepared = null, log = console }) {
  try {
    if (typeof sendEmail !== 'function' || typeof getConfig !== 'function') {
      throw new Error('Email sending is not configured.');
    }
    if (typeof onceKey !== 'string' || !onceKey) throw new Error('A send-once key is required.');
    const config = await getConfig();
    // The caller passes the email it checked against the preview, so that is what goes.
    const rendered = prepared || await renderConfirmation({ db, config, speaker, named });
    if (rendered.usedFallback) {
      log.warn('speaker.confirmation: stored wording failed its token checks; sent the shipped wording', rendered.overrideErrors);
    }
    const outcome = await sendEmail({
      to: speaker.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      tag: 'speaker.confirmation',
      source: 'speaker-confirmation',
      onceKey,
      storeRendered: rendered.storeRendered,
      hasLegalFooterHtml: rendered.hasLegalFooterHtml,
      hasLegalFooterText: rendered.hasLegalFooterText,
    });
    return outcome && typeof outcome === 'object' ? outcome : { status: 'failed', error: 'The email service gave no answer.' };
  } catch (err) {
    log.error('speaker.confirmation email failed', err);
    return { status: 'failed', error: String(err?.message || err) };
  }
}

module.exports = {
  formatSessionTime,
  buildConfirmationTokenValues,
  namedSlotOf,
  sameNamedSlot,
  renderConfirmation,
  sendSessionConfirmationEmail,
};
