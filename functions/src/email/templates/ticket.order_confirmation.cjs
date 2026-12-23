'use strict';

const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');
const { paragraphSlots } = require('../words.cjs');

const OPENING = 'Your order for {{event_name}} is confirmed.';
const CLOSING = 'Each attendee needs to sign in with the email assigned to their ticket and claim it. Your payment receipt, when applicable, comes separately from Stripe.';

module.exports = {
  id: 'ticket.order_confirmation',
  subject: 'Your ticket order for {{event_name}}',
  title: 'Thank you for your order',
  slots: paragraphSlots(OPENING, CLOSING),
  tokens: [...GLOBAL_TOKEN_NAMES, 'order_reference', 'ticket_count', 'add_ons', 'ticket_days', 'total_amount', 'cta_url', 'profile_url'],
  requiredTokens: ['order_reference', 'ticket_count', 'total_amount', 'cta_url'],
  storeRendered: false,
  html: wrap([
    `<p>${OPENING}</p>`,
    '<p>Order: {{order_reference}}<br>Tickets: {{ticket_count}}{{#if add_ons}}<br>Add-ons: {{add_ons}}{{/if}}<br>Total: {{total_amount}}</p>',
    '{{#if ticket_days}}<p>{{ticket_days}}</p>{{/if}}',
    '<p><a href="{{cta_url}}">View your order and ticket information</a></p>',
    `<p>${CLOSING}</p>`,
    '{{#if profile_url}}<p>After claiming, each attendee can set up a profile so other attendees know who they are. <a href="{{profile_url}}">Set up your attendee profile</a></p>{{/if}}',
  ].join('\n')),
  text: [
    OPENING, '',
    'Order: {{order_reference}}', 'Tickets: {{ticket_count}}{{#if add_ons}}\nAdd-ons: {{add_ons}}{{/if}}', 'Total: {{total_amount}}{{#if ticket_days}}\n\n{{ticket_days}}{{/if}}', '',
    'View your order and ticket information: {{cta_url}}', '',
    CLOSING,
    '{{#if profile_url}}\nAfter claiming, each attendee can set up a profile so other attendees know who they are.\nSet up your attendee profile: {{profile_url}}{{/if}}',
    '', TEXT_FOOTER,
  ].join('\n'),
};
