'use strict';

// Sent once when the bank refuses a bank payment (ACH Direct Debit) after
// Checkout completed (ticketing/commerceEmail.cjs). Its seats were released.
const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

module.exports = {
  id: 'ticket.payment_failed',
  subject: 'Your bank payment for {{event_name}} did not go through',
  tokens: [...GLOBAL_TOKEN_NAMES, 'order_reference', 'total_amount', 'cta_url'],
  requiredTokens: ['order_reference', 'total_amount', 'cta_url'],
  storeRendered: false,
  html: wrap([
    '<p>Your bank did not complete the payment of {{total_amount}} for order {{order_reference}} for {{event_name}}. No tickets were issued, and the seats held for this order were released.</p>',
    '<p>To attend, place a new order and pay by card, Link or bank account.</p>',
    '<p><a href="{{cta_url}}">Choose tickets</a></p>',
  ].join('\n')),
  text: [
    'Your bank did not complete the payment of {{total_amount}} for order {{order_reference}} for {{event_name}}. No tickets were issued, and the seats held for this order were released.', '',
    'To attend, place a new order and pay by card, Link or bank account.', '',
    'Choose tickets: {{cta_url}}',
    '', TEXT_FOOTER,
  ].join('\n'),
};
