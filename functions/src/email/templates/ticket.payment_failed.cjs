'use strict';

// Sent once when the bank refuses a bank payment (ACH Direct Debit) after
// Checkout completed (ticketing/commerceEmail.cjs). Its seats were released.
// One of sales_open and sales_closed has a value: a new order needs open registration.
const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

module.exports = {
  id: 'ticket.payment_failed',
  subject: 'Your bank payment for {{event_name}} did not go through',
  tokens: [...GLOBAL_TOKEN_NAMES, 'order_reference', 'total_amount', 'cta_url', 'sales_open', 'sales_closed'],
  requiredTokens: ['order_reference', 'total_amount', 'cta_url'],
  storeRendered: false,
  html: wrap([
    '<p>Your bank did not complete the payment of {{total_amount}} for order {{order_reference}} for {{event_name}}. No tickets were issued, and the seats held for this order were released.</p>',
    '{{#if sales_open}}<p>To attend, place a new order and pay by card, Link or bank account.</p>{{/if}}',
    '{{#if sales_closed}}<p>Registration has closed, so you cannot place a new order. To ask about a ticket, write to {{support_email}}.</p>{{/if}}',
    '<p><a href="{{cta_url}}">{{#if sales_open}}Choose tickets{{/if}}{{#if sales_closed}}View your order{{/if}}</a></p>',
  ].join('\n')),
  text: [
    'Your bank did not complete the payment of {{total_amount}} for order {{order_reference}} for {{event_name}}. No tickets were issued, and the seats held for this order were released.', '',
    '{{#if sales_open}}To attend, place a new order and pay by card, Link or bank account.{{/if}}{{#if sales_closed}}Registration has closed, so you cannot place a new order. To ask about a ticket, write to {{support_email}}.{{/if}}', '',
    '{{#if sales_open}}Choose tickets{{/if}}{{#if sales_closed}}View your order{{/if}}: {{cta_url}}',
    '', TEXT_FOOTER,
  ].join('\n'),
};
