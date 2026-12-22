'use strict';

/**
 * event.signup_confirmation: a visitor signed up for a small event
 * (events/signup.cjs). Fixed wording, rendered without an override.
 *
 * The body carries the meeting link and the reader's cancel link, so the
 * email log never stores it. It does not repeat the name that the visitor
 * typed: anyone can type an address that is not theirs, and the name would
 * let them put their own words in a stranger's inbox.
 */

const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

module.exports = {
  id: 'event.signup_confirmation',
  subject: 'You are signed up: {{event_title}}',
  tokens: [...GLOBAL_TOKEN_NAMES, 'event_title', 'event_when', 'event_where', 'event_url', 'join_url', 'join_notes', 'cancel_url'],
  requiredTokens: ['event_title', 'event_when', 'cancel_url'],
  storeRendered: false,
  html: wrap([
    '<p>You are signed up for <a href="{{event_url}}">{{event_title}}</a>.</p>',
    '<p><strong>When:</strong> {{event_when}}{{#if event_where}}<br><strong>Where:</strong> {{event_where}}{{/if}}</p>',
    '{{#if join_url}}<p><a href="{{join_url}}">Join the event online</a></p><p>If the link does not work, copy this address into your browser:<br>{{join_url}}</p>{{/if}}',
    '{{#if join_notes}}<p style="white-space:pre-line;">{{join_notes}}</p>{{/if}}',
    '<p>If you cannot come, or if you did not sign up, <a href="{{cancel_url}}">cancel this sign-up</a>.</p>',
  ].join('\n')),
  text: [
    'You are signed up for {{event_title}}.', '',
    'When: {{event_when}}{{#if event_where}}\nWhere: {{event_where}}{{/if}}',
    'Event page: {{event_url}}', '',
    '{{#if join_url}}Join the event online: {{join_url}}\n\n{{/if}}{{#if join_notes}}{{join_notes}}\n\n{{/if}}If you cannot come, or if you did not sign up, cancel this sign-up: {{cancel_url}}',
    '', TEXT_FOOTER,
  ].join('\n'),
};
