'use strict';

/**
 * event.cancelled: the organizers cancelled a small event
 * (events/notices.cjs). Fixed wording, rendered without an override. It has
 * no meeting link and no cancel link, because there is nothing left to join
 * or to give up.
 */

const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

module.exports = {
  id: 'event.cancelled',
  subject: 'Cancelled: {{event_title}}',
  tokens: [...GLOBAL_TOKEN_NAMES, 'event_title', 'event_when', 'event_where', 'event_organizers', 'event_url', 'join_url', 'join_notes', 'cancel_url'],
  requiredTokens: ['event_title', 'event_when'],
  storeRendered: false,
  html: wrap([
    '<p>{{event_title}} is cancelled. It was planned for {{event_when}}.{{#if event_organizers}}<br>{{event_organizers}}{{/if}}</p>',
    '<p>You do not need to do anything. Reply to this email if you have a question.</p>',
  ].join('\n')),
  text: [
    '{{event_title}} is cancelled. It was planned for {{event_when}}.{{#if event_organizers}}\n{{event_organizers}}{{/if}}', '',
    'You do not need to do anything. Reply to this email if you have a question.',
    '', TEXT_FOOTER,
  ].join('\n'),
};
