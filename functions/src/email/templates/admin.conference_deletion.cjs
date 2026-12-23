'use strict';

/**
 * admin.conference_deletion: tells an Owner that the attendee and order data
 * of a conference that ended will be deleted
 * (maintenance/conferenceRetention.cjs). It is sent twice. Fixed wording,
 * rendered without an override.
 */

const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

const GOES = 'On {{delete_date}}, the {{event_name}} site deletes its attendee accounts, tickets, registration answers, session pitches, feedback, and contact messages, and the travel and access needs of its speakers. This cannot be undone.';
const STAYS = 'Your public pages, sessions, and speakers stay. Orders keep their amounts, refunds, and payment IDs, without names.';
const COPIES = 'We do not delete files you downloaded, or anything in your own Stripe or Eventbrite account.';

module.exports = {
  id: 'admin.conference_deletion',
  subject: 'Attendee and order data for {{event_name}} will be deleted on {{delete_date}}',
  tokens: [...GLOBAL_TOKEN_NAMES, 'delete_date', 'export_url'],
  requiredTokens: ['delete_date', 'export_url'],
  storeRendered: true,
  html: wrap([
    `<p>${GOES}</p>`,
    '<p>If you need any of it, <a href="{{export_url}}">open Data export</a> and download it before that day: {{export_url}}</p>',
    `<p>${STAYS}</p>`,
    `<p>${COPIES} If you need nothing, you do not need to do anything.</p>`,
  ].join('\n')),
  text: [
    GOES, '',
    'If you need any of it, open Data export and download it before that day: {{export_url}}', '',
    STAYS, '',
    `${COPIES} If you need nothing, you do not need to do anything.`,
    '', TEXT_FOOTER,
  ].join('\n'),
};
