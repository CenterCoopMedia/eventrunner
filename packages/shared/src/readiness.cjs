'use strict';

const DEFAULT_SEEDED_THRESHOLD = 0;
const MIN_ADMINS = 2;

/** The neutral files a new site starts with (ADR 0001, decision 10). An upload never gets one of these paths. */
const PLACEHOLDER_LOGOS = Object.freeze({
  primary: 'branding/logo.svg',
  mark: 'branding/mark.svg',
  footer: 'branding/mark.svg',
  ogDefault: 'branding/og-default.svg',
  favicon: 'branding/favicon.svg',
});
const PLACEHOLDER_PATHS = new Set(Object.values(PLACEHOLDER_LOGOS));

/** Whether a logo slot holds one of those files. */
const isPlaceholderLogo = (path) => typeof path === 'string' && PLACEHOLDER_PATHS.has(path.trim());

/**
 * The starter pictures that people can still see. An empty slot counts: the
 * site then shows the starter file. The primary and footer logos never count,
 * because the public site shows the name in place of a starter file there.
 */
function starterPictures({ theme, event }) {
  const own = (path) => typeof path === 'string' && path.trim() !== '' && !isPlaceholderLogo(path);
  // Link previews skip an SVG and show the starter picture (public/og.cjs imageTypeFor).
  const ownCard = (path) => own(path) && /\.(png|jpe?g|webp|gif)$/i.test(path.trim());
  return [
    !own(theme?.logos?.mark) && 'square icon',
    !own(theme?.logos?.favicon) && 'favicon',
    !ownCard(theme?.logos?.ogDefault) && !ownCard(event?.seo?.defaultOgImagePath) && 'social sharing image',
  ].filter(Boolean);
}

function senderDomainVerified(sender) {
  const recordedDomain = typeof sender?.domainVerifiedDomain === 'string'
    ? sender.domainVerifiedDomain.trim().toLowerCase()
    : '';
  const senderEmail = typeof sender?.email === 'string' ? sender.email.trim().toLowerCase() : '';
  const at = senderEmail.lastIndexOf('@');
  const domain = at > 0 ? senderEmail.slice(at + 1) : '';
  return sender?.domainVerified === true && recordedDomain !== '' && recordedDomain === domain;
}

function evaluateReadiness({
  event,
  features,
  providers,
  theme,
  bootstrap,
  seededContentCount = 0,
  seededThreshold = DEFAULT_SEEDED_THRESHOLD,
}) {
  const rows = [];
  const row = (id, label, ok, detail, remedy) => rows.push({ id, label, ok, detail, remedy });

  const reviewRequired = event?.legal?.reviewRequired;
  row(
    'legal',
    'Legal review',
    reviewRequired === false,
    reviewRequired === false
      ? 'privacy and terms marked reviewed'
      : 'config/event.legal.reviewRequired is still true',
    'Have the client review the seeded privacy and terms pages, then clear the flag from admin Settings.',
  );

  const verified = senderDomainVerified(event?.sender);
  row(
    'sender',
    'Sender domain',
    verified,
    verified
      ? `verified ${event?.sender?.domainVerifiedAt || ''}`.trim()
      : `${event?.sender?.email || 'sender'} not verified`,
    'Publish SPF, DKIM, and DMARC for the sender domain, then run scripts/verify-sender-domain.cjs.',
  );

  row(
    'seeded',
    'Seeded content',
    seededContentCount <= seededThreshold,
    `${seededContentCount} seeded block${seededContentCount === 1 ? '' : 's'} remain ` +
      `(threshold ${seededThreshold})`,
    'Replace the remaining [Replace] blocks in the admin CMS; publishing an edited block clears its seeded flag.',
  );

  const placeholders = starterPictures({ theme, event });
  row(
    'branding',
    'Branding',
    placeholders.length === 0,
    placeholders.length === 0
      ? 'no placeholder branding assets remain'
      : `placeholder assets in: ${placeholders.join(', ')}`,
    'Upload the client square icon, favicon and social sharing image from admin Settings → Branding.',
  );

  // Operators only (issue #186): a staff account cannot restore anyone's
  // access. CCM support does not replace a second client organizer.
  const normalize = (list) => (Array.isArray(list) ? list : [])
    .filter((email) => typeof email === 'string').map((email) => email.trim().toLowerCase()).filter(Boolean);
  const support = new Set(normalize(bootstrap?.supportAdminEmails));
  const admins = [...new Set(normalize(bootstrap?.adminEmails))].filter((email) => !support.has(email));
  row(
    'admins',
    'First admin',
    admins.length >= MIN_ADMINS,
    `${admins.length} operator account${admins.length === 1 ? '' : 's'} configured${support.size ? ' (CCM support excluded)' : ''}`,
    `Grant a second operator (admin Settings → Access) so config/bootstrap is not a single point of failure (at least ${MIN_ADMINS}).`,
  );

  const ticketing = providers?.ticketing || {};
  const ticketingProvider = ticketing.provider || 'none';
  const needsWebhook = ticketingProvider !== 'none' && ticketingProvider !== 'manual';
  const ticketingOk = !needsWebhook || Boolean(ticketing.webhookRegisteredAt);
  // A site that runs only small events (ADR 0012) sells no tickets, so with no
  // provider there is nothing to check.
  if (features?.events !== true || needsWebhook) row(
    'ticketing',
    'Ticketing',
    ticketingOk,
    needsWebhook
      ? (ticketingOk
        ? `webhook registered ${ticketing.webhookRegisteredAt}`
        : `${ticketingProvider} webhook not registered`)
      : `provider is ${ticketingProvider} — no webhook to register`,
    'Run scripts/register-ticketing-webhook.cjs and confirm the delivery in getTicketingStatus.',
  );

  const auth = event?.auth || {};
  const authOk = auth.googleProviderEnabled === true && auth.authorizedDomainsConfigured === true;
  row(
    'auth',
    'Auth',
    authOk,
    authOk
      ? `attested ${auth.attestedAt || ''} by ${auth.attestedBy || 'operator'}`.trim()
      : 'Google provider / authorized domains not attested',
    'Complete the Firebase Auth console steps, then record them with: init-event.cjs --attest-auth.',
  );

  return rows;
}

function allReady(rows) {
  return rows.every((row) => row.ok);
}

function formatReadinessTable(rows) {
  const labelWidth = Math.max(...rows.map((row) => row.label.length), 5);
  const lines = [];
  lines.push(`${'Check'.padEnd(labelWidth)}  Status  Detail`);
  lines.push(`${'-'.repeat(labelWidth)}  ------  ${'-'.repeat(40)}`);
  for (const row of rows) {
    lines.push(`${row.label.padEnd(labelWidth)}  ${row.ok ? '  ok  ' : ' UNMET'}  ${row.detail}`);
    if (!row.ok) lines.push(`${' '.repeat(labelWidth)}          → ${row.remedy}`);
  }
  return lines.join('\n');
}

module.exports = {
  DEFAULT_SEEDED_THRESHOLD,
  MIN_ADMINS,
  PLACEHOLDER_LOGOS,
  isPlaceholderLogo,
  senderDomainVerified,
  evaluateReadiness,
  allReady,
  formatReadinessTable,
};
