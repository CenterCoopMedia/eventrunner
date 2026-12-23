'use strict';

/**
 * Shared body builder for the emails about a small event: the sign-up
 * confirmation (events/signup.cjs), the reminder, and the notices of changed
 * details and of a cancelled event (events/notices.cjs). Rendered without an
 * override. An organizer can write the words of the sign-up confirmation
 * (../words.cjs); the others are fixed.
 *
 * The bodies carry the meeting link and the reader's cancel link, so the
 * email log never stores them. They do not repeat the name that the visitor
 * typed: anyone can type an address that is not theirs, and the name would
 * let them put their own words in a stranger's inbox.
 */

const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

const TITLE = '{{event_title}}';
const TITLE_LINK = `<a href="{{event_url}}">${TITLE}</a>`;

/**
 * `lead` holds TITLE once. `cancel` is the words before the cancel link.
 * `notice` is the words of a designed email (designs.cjs), which shows the
 * title, the time and the place on their own. An organizer's own words come in
 * as `opening` and `closing`.
 */
const WORDING = Object.freeze({
  'event.signup_confirmation': {
    subject: `You are signed up: ${TITLE}`,
    lead: `You are signed up for ${TITLE}.`,
    cancel: 'If you cannot come, or if you did not sign up,',
    notice: { kicker: 'You have a place at', lead: 'You have a place.' },
  },
  'event.reminder': {
    subject: `Reminder: ${TITLE}`,
    lead: `${TITLE} starts {{event_start}}.`,
    cancel: 'If you cannot come,',
    notice: { kicker: 'Starts {{event_start}}', lead: 'Starts {{event_start}}.' },
  },
  'event.changed': {
    subject: `Changed: ${TITLE}`,
    lead: `The details of ${TITLE} changed. This email has the current ones, and the calendar file replaces the earlier one.`,
    cancel: 'If you can no longer come,',
    notice: {
      kicker: 'The details changed',
      lead: 'The details changed. This email has the current ones, and the calendar file replaces the earlier one.',
      leadInTicket: true,
    },
  },
});

function eventNoticeTemplate(id) {
  const { subject, lead, cancel, notice } = WORDING[id];
  const leadHtml = `<p>${lead.replace(TITLE, TITLE_LINK)}</p>`;
  const cancelHtml = `<p>${cancel} <a href="{{cancel_url}}">cancel this sign-up</a>.</p>`;
  const cancelText = `${cancel} cancel this sign-up: {{cancel_url}}`;
  return {
    id,
    subject,
    tokens: [...GLOBAL_TOKEN_NAMES, 'event_title', 'event_when', 'event_start', 'event_where', 'event_organizers', 'event_url', 'event_month', 'event_day', 'event_line', 'event_date', 'event_hours', 'join_url', 'join_notes', 'cancel_url'],
    requiredTokens: ['event_title', 'event_when', 'cancel_url'],
    storeRendered: false,
    slots: {
      // The html names the event page only in its lead; the text has a line for it.
      opening: { html: leadHtml, text: lead, rest: { html: '<p><a href="{{event_url}}">Event page</a></p>' } },
      closing: { html: cancelHtml, text: cancelText, rest: { html: cancelHtml, text: cancelText } },
    },
    notice: { join: 'Join online', page: 'Event page', cancel: 'Cancel my sign-up', ...notice },
    html: wrap([
      leadHtml,
      '<p><strong>When:</strong> {{event_when}}{{#if event_where}}<br><strong>Where:</strong> {{event_where}}{{/if}}{{#if event_organizers}}<br>{{event_organizers}}{{/if}}</p>',
      '{{#if join_url}}<p><a href="{{join_url}}">Join the event online</a></p><p>If the link does not work, copy this address into your browser:<br>{{join_url}}</p>{{/if}}',
      '{{#if join_notes}}<p style="white-space:pre-line;">{{join_notes}}</p>{{/if}}',
      cancelHtml,
    ].join('\n')),
    text: [
      lead, '',
      'When: {{event_when}}{{#if event_where}}\nWhere: {{event_where}}{{/if}}{{#if event_organizers}}\n{{event_organizers}}{{/if}}',
      'Event page: {{event_url}}', '',
      `{{#if join_url}}Join the event online: {{join_url}}\n\n{{/if}}{{#if join_notes}}{{join_notes}}\n\n{{/if}}${cancelText}`,
      '', TEXT_FOOTER,
    ].join('\n'),
  };
}

module.exports = { eventNoticeTemplate };
