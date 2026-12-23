'use strict';

// The HTTP functions whose own address holds a private code or secret (#2275).
// Google's request log keeps the full address, so scripts/provision-client.cjs
// keeps these functions out of it, and functions/src/core/onRequest.cjs writes
// one line per request without the address. A new function that is opened at
// an address with a code belongs here.
const PRIVATE_ADDRESS_FUNCTIONS = Object.freeze([
  'calendarFeed', // /calendar/<code>.ics
  'cancelEventSignup', // the cancel link in a sign-up email
  'confirmEventEmails', // the confirm link in an event email request
  'emailUnsubscribe', // the signed unsubscribe link
  'ticketingWebhook', // Eventbrite sends the shared secret in the query
]);

module.exports = { PRIVATE_ADDRESS_FUNCTIONS };
