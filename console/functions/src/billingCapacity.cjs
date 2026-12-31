'use strict';

const { CONSOLE_REQUEST_GROUPS } = require('shared/consoleRequest');
const { readConsoleSettings } = require('./consoleSettings.cjs');

const DEFAULT_BILLING_PROJECT_LIMIT = 5;

/**
 * How many billing slots the client sites use, from the Console's own records:
 * Google lists linked projects only to an account that can also read spending.
 * An accepted request counts before its project exists. An archived site does not count.
 */
async function readBillingSlots(db) {
  const [sites, { billingProjectLimit: limit = DEFAULT_BILLING_PROJECT_LIMIT }] = await Promise.all([
    db.collection('applications').where('status', 'in', [...CONSOLE_REQUEST_GROUPS.building, ...CONSOLE_REQUEST_GROUPS.built]).get(),
    readConsoleSettings(db),
  ]);
  return { used: sites.docs.length, limit };
}

module.exports = { readBillingSlots };
