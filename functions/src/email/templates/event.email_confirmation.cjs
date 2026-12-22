'use strict';

/**
 * event.email_confirmation: somebody asked for event emails at this address
 * (events/subscribers.cjs). Fixed wording. The body carries the confirm link,
 * so the email log never stores it.
 */

const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

const LEAD = 'Somebody asked {{event_name}} to send emails about its events to this address.';
const NOTE = 'The link works for 7 days. If you did not ask for this, do nothing: you will not be on the list.';

module.exports = {
  id: 'event.email_confirmation',
  subject: 'Confirm your email: events from {{event_name}}',
  tokens: [...GLOBAL_TOKEN_NAMES, 'confirm_url'],
  requiredTokens: ['confirm_url'],
  storeRendered: false,
  html: wrap([
    `<p>${LEAD}</p>`,
    '<p><a href="{{confirm_url}}">Confirm my email address</a></p>',
    '<p>If the link does not work, copy this address into your browser:<br>{{confirm_url}}</p>',
    `<p>${NOTE}</p>`,
  ].join('\n')),
  text: [LEAD, '', 'Confirm my email address: {{confirm_url}}', '', NOTE, '', TEXT_FOOTER].join('\n'),
};
