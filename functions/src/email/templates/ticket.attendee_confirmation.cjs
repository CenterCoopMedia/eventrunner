'use strict';

const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

module.exports = {
  id: 'ticket.attendee_confirmation',
  subject: 'A ticket is ready for you at {{event_name}}',
  tokens: [...GLOBAL_TOKEN_NAMES, 'first_name', 'order_reference', 'ticket_count', 'add_ons', 'ticket_days', 'cta_url', 'profile_url'],
  requiredTokens: ['order_reference', 'ticket_count', 'cta_url'],
  storeRendered: false,
  html: wrap([
    '<p>Hi {{first_name}},</p>',
    '<p>{{ticket_count}} ticket(s) for {{event_name}} are assigned to this email address.{{#if add_ons}} Add-ons: {{add_ons}}.{{/if}}</p>',
    '{{#if ticket_days}}<p>{{ticket_days}}</p>{{/if}}',
    '<p><a href="{{cta_url}}">Sign in and claim your ticket</a></p>',
    '<p>Your order reference is {{order_reference}}. Use this email address to sign in. The reference alone does not give anyone access to your ticket.</p>',
    '<p>After claiming, open My tickets to view or print your admission information.</p>',
    '{{#if profile_url}}<p>Then set up your profile so other attendees know who you are. <a href="{{profile_url}}">Set up your attendee profile</a></p>{{/if}}',
  ].join('\n')),
  text: [
    'Hi {{first_name}},', '', '{{ticket_count}} ticket(s) for {{event_name}} are assigned to this email address.{{#if add_ons}} Add-ons: {{add_ons}}.{{/if}}{{#if ticket_days}}\n\n{{ticket_days}}{{/if}}', '',
    'Sign in and claim your ticket: {{cta_url}}', '',
    'Order reference: {{order_reference}}',
    'Use this email address to sign in. The reference alone does not give anyone access to your ticket.',
    'After claiming, open My tickets to view or print your admission information.',
    '{{#if profile_url}}\nThen set up your profile so other attendees know who you are.\nSet up your attendee profile: {{profile_url}}{{/if}}',
    '', TEXT_FOOTER,
  ].join('\n'),
};
