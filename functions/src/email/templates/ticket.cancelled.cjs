'use strict';

// Sent once when a ticket that admitted its holder is cancelled or refunded,
// by staff or by a Stripe refund (ticketing/commerceEmail.cjs, #1051).
const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

module.exports = {
  id: 'ticket.cancelled',
  subject: 'Your ticket for {{event_name}} was canceled',
  tokens: [...GLOBAL_TOKEN_NAMES, 'first_name', 'order_reference', 'ticket_type', 'refunded', 'cta_url'],
  requiredTokens: ['order_reference', 'cta_url'],
  storeRendered: false,
  html: wrap([
    '<p>Hi{{#if first_name}} {{first_name}}{{/if}},</p>',
    '<p>Your {{#if ticket_type}}{{ticket_type}} {{/if}}ticket for {{event_name}} (order {{order_reference}}) was canceled. It no longer admits you to the event.</p>',
    '{{#if refunded}}<p>The payment for this ticket was refunded. Your bank may take a few days to show it.</p>{{/if}}',
    '<p>If you think this is a mistake, reply to this email.</p>',
    '<p><a href="{{cta_url}}">See your tickets</a></p>',
  ].join('\n')),
  text: [
    'Hi{{#if first_name}} {{first_name}}{{/if}},', '',
    'Your {{#if ticket_type}}{{ticket_type}} {{/if}}ticket for {{event_name}} (order {{order_reference}}) was canceled. It no longer admits you to the event.', '',
    '{{#if refunded}}The payment for this ticket was refunded. Your bank may take a few days to show it.\n\n{{/if}}If you think this is a mistake, reply to this email.', '',
    'See your tickets: {{cta_url}}',
    '', TEXT_FOOTER,
  ].join('\n'),
};
