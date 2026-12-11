'use strict';

// Sent once when a bank payment (ACH Direct Debit) completes Checkout but has
// not settled (ticketing/commerceEmail.cjs). The seats stay held meanwhile.
const { wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

module.exports = {
  id: 'ticket.payment_processing',
  subject: 'Your bank payment for {{event_name}} is processing',
  tokens: [...GLOBAL_TOKEN_NAMES, 'order_reference', 'ticket_count', 'total_amount', 'cta_url'],
  requiredTokens: ['order_reference', 'ticket_count', 'total_amount', 'cta_url'],
  storeRendered: false,
  html: wrap([
    '<p>We received your order for {{event_name}}. Your bank payment is processing, which can take up to four business days.</p>',
    '<p>Order: {{order_reference}}<br>Tickets: {{ticket_count}}<br>Total: {{total_amount}}</p>',
    '<p>Your seats are held while the payment clears. We email you again when your tickets are issued. If the bank refuses the payment, we email you so you can pay another way.</p>',
    '<p><a href="{{cta_url}}">View your order</a></p>',
  ].join('\n')),
  text: [
    'We received your order for {{event_name}}. Your bank payment is processing, which can take up to four business days.', '',
    'Order: {{order_reference}}', 'Tickets: {{ticket_count}}', 'Total: {{total_amount}}', '',
    'Your seats are held while the payment clears. We email you again when your tickets are issued. If the bank refuses the payment, we email you so you can pay another way.', '',
    'View your order: {{cta_url}}',
    '', TEXT_FOOTER,
  ].join('\n'),
};
