'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isSiteReadCall } = require('./siteReadCalls.cjs');

test('a site call with no action is a read where its endpoint defaults to a read', () => {
  assert.equal(isSiteReadCall('invoiceAdmin', {}), true);
  assert.equal(isSiteReadCall('invoiceAdmin', undefined), true);
  assert.equal(isSiteReadCall('ticketingCommerceAdmin', { action: '' }), true);
  assert.equal(isSiteReadCall('invoiceAdmin', { action: 'send' }), false);
  assert.equal(isSiteReadCall('ticketingCommerceAdmin', { action: 'resendConfirmation' }), false);
  assert.equal(isSiteReadCall('ticketingCheckIn', { action: 'today' }), true);
  assert.equal(isSiteReadCall('ticketingCommerceAdmin', { action: 'dayTickets' }), true);
  assert.equal(isSiteReadCall('ticketingCheckIn', { action: 'checkIn' }), false);
  assert.equal(isSiteReadCall('countFailedEmails', {}), true);
  assert.equal(isSiteReadCall('saveLiveUpdate', {}), false);
  assert.equal(isSiteReadCall('constructor', {}), false);
});
