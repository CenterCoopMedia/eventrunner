'use strict';

/**
 * admin.signup_deletion: tells an Owner that the sign-ups of an event that
 * ended will be deleted (maintenance/signupRetention.cjs). It is sent twice.
 * Fixed wording, rendered without an override.
 */

const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

module.exports = {
  id: 'admin.signup_deletion',
  subject: 'Sign-ups for {{event_title}} will be deleted on {{delete_date}}',
  tokens: [...GLOBAL_TOKEN_NAMES, 'event_title', 'delete_date', 'signups_url'],
  requiredTokens: ['event_title', 'delete_date', 'signups_url'],
  storeRendered: true,
  html: wrap([
    '<p>The names and email addresses of the people who signed up for {{event_title}} will be deleted on {{delete_date}}. This cannot be undone.</p>',
    '<p>If you need the list, <a href="{{signups_url}}">open the sign-ups</a> and download it before that day: {{signups_url}}</p>',
    '<p>The event page stays. If you do not need the list, you do not need to do anything.</p>',
  ].join('\n')),
  text: [
    'The names and email addresses of the people who signed up for {{event_title}} will be deleted on {{delete_date}}. This cannot be undone.', '',
    'If you need the list, open the sign-ups and download it before that day: {{signups_url}}', '',
    'The event page stays. If you do not need the list, you do not need to do anything.',
    '', TEXT_FOOTER,
  ].join('\n'),
};
