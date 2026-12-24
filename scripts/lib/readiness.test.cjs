'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { evaluateReadiness, allReady, formatReadinessTable, senderDomainVerified } = require('./readiness.cjs');
const { PLACEHOLDER_LOGOS, defaultTheme } = require('./theme.cjs');

/** A deployment that passes every row; individual tests break one at a time. */
function readySnapshot(overrides = {}) {
  return {
    event: {
      legal: { reviewRequired: false },
      sender: {
        email: 'hello@example.org',
        domainVerified: true,
        domainVerifiedAt: '2027-01-01T00:00:00Z',
        domainVerifiedDomain: 'example.org',
      },
      auth: { googleProviderEnabled: true, authorizedDomainsConfigured: true, attestedAt: '2027-01-01', attestedBy: 'ops' },
    },
    providers: { ticketing: { provider: 'none' } },
    theme: { logos: { mark: 'branding/a1/mark.png', favicon: 'branding/a2/icon.png', ogDefault: 'branding/a3/card.png' } },
    bootstrap: { adminEmails: ['a@example.org', 'b@example.org'] },
    seededContentCount: 0,
    ...overrides,
  };
}

test('the table has exactly the seven §5.1.1 rows, in spec order', () => {
  const rows = evaluateReadiness(readySnapshot());
  assert.deepEqual(rows.map((r) => r.id), ['legal', 'sender', 'seeded', 'branding', 'admins', 'ticketing', 'auth']);
});

test('a site that runs only small events has no ticketing row unless it has a provider', () => {
  const ids = (overrides) => evaluateReadiness(readySnapshot({ features: { events: true }, ...overrides })).map((r) => r.id);
  assert.deepEqual(ids(), ['legal', 'sender', 'seeded', 'branding', 'admins', 'auth']);
  assert.ok(ids({ providers: { ticketing: { provider: 'stripe' } } }).includes('ticketing'));
});

test('a fully configured deployment passes every row', () => {
  assert.equal(allReady(evaluateReadiness(readySnapshot())), true);
});

test('a freshly initialized deployment fails exactly the rows init itself creates', () => {
  const fresh = evaluateReadiness({
    event: {
      legal: { reviewRequired: true },
      sender: { email: 'hello@example.org', domainVerified: false },
      auth: { googleProviderEnabled: false, authorizedDomainsConfigured: false },
    },
    providers: { ticketing: { provider: 'none' } },
    theme: defaultTheme(),
    bootstrap: { adminEmails: ['ops@example.org'] },
    seededContentCount: 24,
  });
  assert.deepEqual(
    fresh.filter((r) => !r.ok).map((r) => r.id),
    ['legal', 'sender', 'seeded', 'branding', 'admins', 'auth'],
  );
  // Ticketing is `none`: nothing to register, so the row passes rather
  // than being an item a CSV deployment could never complete (§5.6 item 5).
  assert.equal(fresh.find((r) => r.id === 'ticketing').ok, true);
});

test('the branding row is met only when visitors see no starter picture', () => {
  const branding = (logos, event = {}) => {
    const ready = readySnapshot();
    return evaluateReadiness({ ...ready, theme: { logos }, event: { ...ready.event, ...event } }).find((r) => r.id === 'branding');
  };
  const own = readySnapshot().theme.logos;
  // The Branding editor saves the whole theme, with no list of the slots that are still starters.
  assert.equal(branding(PLACEHOLDER_LOGOS).ok, false);
  assert.match(branding(PLACEHOLDER_LOGOS).detail, /square icon, favicon, social sharing image/);
  for (const slot of ['mark', 'favicon', 'ogDefault']) {
    assert.equal(branding({ ...own, [slot]: PLACEHOLDER_LOGOS[slot] }).ok, false, `${slot} is a starter`);
    assert.equal(branding({ ...own, [slot]: undefined }).ok, false, `${slot} was removed`);
  }
  // The site shows its name in place of a starter primary or footer logo.
  assert.equal(branding({ ...own, primary: PLACEHOLDER_LOGOS.primary, footer: PLACEHOLDER_LOGOS.footer }).ok, true);
  // The social image can also come from the event settings.
  assert.equal(branding({ ...own, ogDefault: PLACEHOLDER_LOGOS.ogDefault }, { seo: { defaultOgImagePath: 'branding/a4/card.png' } }).ok, true);
  assert.equal(branding({ ...own, ogDefault: undefined }, { seo: { defaultOgImagePath: PLACEHOLDER_LOGOS.ogDefault } }).ok, false);
  // Link previews cannot show an SVG, from either place.
  assert.equal(branding({ ...own, ogDefault: 'branding/a3/card.svg' }).ok, false);
  assert.equal(branding({ ...own, ogDefault: undefined }, { seo: { defaultOgImagePath: 'branding/a4/card.svg' } }).ok, false);
});

test('a webhook-capable ticketing provider needs a registration stamp', () => {
  const unregistered = evaluateReadiness(readySnapshot({ providers: { ticketing: { provider: 'eventbrite' } } }));
  assert.equal(unregistered.find((r) => r.id === 'ticketing').ok, false);
  const registered = evaluateReadiness(
    readySnapshot({ providers: { ticketing: { provider: 'eventbrite', webhookRegisteredAt: '2027-01-01' } } }),
  );
  assert.equal(registered.find((r) => r.id === 'ticketing').ok, true);
});

test('manual ticketing passes without a webhook', () => {
  const rows = evaluateReadiness(readySnapshot({ providers: { ticketing: { provider: 'manual' } } }));
  assert.equal(rows.find((r) => r.id === 'ticketing').ok, true);
});

test('the seeded-content row honors a configured threshold', () => {
  assert.equal(evaluateReadiness(readySnapshot({ seededContentCount: 3 })).find((r) => r.id === 'seeded').ok, false);
  assert.equal(
    evaluateReadiness(readySnapshot({ seededContentCount: 3, seededThreshold: 5 })).find((r) => r.id === 'seeded').ok,
    true,
  );
});

test('a verified flag for a different domain does not pass the sender row', () => {
  const rows = evaluateReadiness(readySnapshot({
    event: {
      legal: { reviewRequired: false },
      sender: {
        email: 'hello@example.org',
        domainVerified: true,
        domainVerifiedAt: '2027-01-01T00:00:00Z',
        domainVerifiedDomain: 'other.example',
      },
      auth: { googleProviderEnabled: true, authorizedDomainsConfigured: true, attestedAt: '2027-01-01', attestedBy: 'ops' },
    },
  }));
  assert.equal(rows.find((row) => row.id === 'sender').ok, false);
  assert.equal(senderDomainVerified(readySnapshot().event.sender), true);
  assert.equal(senderDomainVerified({ ...readySnapshot().event.sender, domainVerifiedDomain: 'other.example' }), false);
  assert.equal(senderDomainVerified({ ...readySnapshot().event.sender, domainVerifiedDomain: '' }), false);
});

test('one admin is not enough — config/bootstrap must not be a single point of failure', () => {
  const rows = evaluateReadiness(readySnapshot({ bootstrap: { adminEmails: ['only@example.org'] } }));
  assert.equal(rows.find((r) => r.id === 'admins').ok, false);
});

test('CCM support cannot replace a second client operator in the setup check', () => {
  const bootstrap = {
    adminEmails: ['owner@example.org', 'support@example.org', 'agent@example.org'],
    supportAdminEmails: ['Support@Example.org', 'agent@example.org'],
  };
  const row = () => evaluateReadiness(readySnapshot({ bootstrap })).find((r) => r.id === 'admins');
  assert.equal(row().ok, false);
  assert.match(row().detail, /1 operator account configured \(CCM support excluded\)/);
  bootstrap.adminEmails.push('second-owner@example.org');
  assert.equal(row().ok, true);
});

test('a half-attested auth step does not pass', () => {
  const rows = evaluateReadiness(readySnapshot({
    event: {
      ...readySnapshot().event,
      auth: { googleProviderEnabled: true, authorizedDomainsConfigured: false },
    },
  }));
  assert.equal(rows.find((r) => r.id === 'auth').ok, false);
});

test('an empty deployment evaluates without throwing — the table is total', () => {
  const rows = evaluateReadiness({ event: null, providers: null, theme: null, bootstrap: null, seededContentCount: 0 });
  assert.equal(rows.length, 7);
  assert.equal(allReady(rows), false);
});

test('every unmet row prints a remedy', () => {
  const rows = evaluateReadiness({ event: null, providers: null, theme: null, bootstrap: null, seededContentCount: 9 });
  const table = formatReadinessTable(rows);
  for (const row of rows.filter((r) => !r.ok)) {
    assert.ok(table.includes(row.remedy), `${row.id} printed no remedy`);
  }
  assert.match(table, /UNMET/);
});

test('staff accounts do not count toward the two-operator floor (issue 186)', () => {
  const rows = evaluateReadiness(readySnapshot({
    bootstrap: { adminEmails: ['only@example.org'], staffEmails: ['desk@example.org', 'desk-2@example.org'] },
  }));
  const row = rows.find((r) => r.id === 'admins');
  assert.equal(row.ok, false);
  assert.match(row.detail, /1 operator account/);
});
