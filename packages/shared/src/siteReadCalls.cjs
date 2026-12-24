'use strict';

// Which site calls only read (#1790): the site admin client and the site
// servers both use this, and a server never replays a read.

// Site calls that only read: the servers' own read sets in
// ticketing/commerceAdmin.cjs, admin/invoices.cjs, announcements/messages.cjs,
// reminders/schedules.cjs, speakers/mailTemplates.cjs, speakers/reminders.cjs,
// admin/webAddress.cjs and cms/organizationRepresentatives.cjs. webAddress
// `check` is not one: it can store the connection state.
const SITE_READ_ENDPOINT = /^(get|list|read|preview|scan|export|cmsGet|countFailedEmails|ticketingList|webMcpCheck)/;
const SITE_READ_ACTIONS = new Set([
  'catalog', 'export', 'findAtDoor', 'get', 'importedTicket', 'list', 'load', 'order', 'orders', 'preview', 'previewSend',
  'dayTickets', 'promoCodes', 'promoRedemptions', 'reviewCount', 'settings', 'status', 'stripeStart', 'template', 'templates', 'tickets', 'today',
]);

// The action an endpoint runs when the body names none (admin/invoices.cjs,
// ticketing/commerceAdmin.cjs). Both are reads.
const SITE_DEFAULT_ACTIONS = { invoiceAdmin: 'list', ticketingCommerceAdmin: 'catalog' };

/**
 * True for a site call that only reads. A preview or dry run of a write
 * endpoint (sessions/pitchNotices.cjs `preview`, imports/recordImport.cjs
 * `dryRun`) sends and stores nothing.
 */
function isSiteReadCall(name, body) {
  const endpoint = String(name || '');
  const action = body?.action || (Object.hasOwn(SITE_DEFAULT_ACTIONS, endpoint) ? SITE_DEFAULT_ACTIONS[endpoint] : undefined);
  return SITE_READ_ENDPOINT.test(endpoint) || SITE_READ_ACTIONS.has(action)
    || body?.preview === true || body?.dryRun === true;
}

module.exports = { isSiteReadCall };
