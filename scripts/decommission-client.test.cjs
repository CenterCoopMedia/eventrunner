'use strict';

const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { makeFakeDb, makeFakeSecrets } = require('../console/functions/src/fakes.cjs');
const { fakeRouteMap } = require('../console/functions/src/fakeRouteMap.cjs');
const { PEOPLE_RECORDS, RECOVERY_MS, STEPS, decommission, dueApplications, main, parseArgs, purgeDue } = require('./decommission-client.cjs');

const NOW = Date.parse('2026-11-05T12:00:00Z');
const DOMAIN = 'show.eventrunner.org';
const PROJECT = 'er-show-f55ff16f66f43360';
const BUCKET = `${PROJECT}.firebasestorage.app`;
const SITE = 'show-hosting';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const ENV = {
  CONSOLE_PROJECT_ID: 'console-project', GITHUB_REPOSITORY: 'owner/repo', GITHUB_RUN_ID: '1',
  PROVISIONER_APP_ID: '7', PROVISIONER_INSTALLATION_ID: '8', PROVISIONER_APP_PRIVATE_KEY: privateKey,
  POSTMARK_ACCOUNT_TOKEN: 'account-fixture', CLOUDFLARE_API_TOKEN: 'cf-fixture', CLOUDFLARE_ZONE_ID: 'zone-fixture',
};
const VERSION = `sites/${SITE}/versions/v1`;
const TICKET_URL = `https://us-central1-${PROJECT}.cloudfunctions.net/ticketingWebhook`;
const MAIL_URL = `https://us-central1-${PROJECT}.cloudfunctions.net/emailDeliveryWebhook`;
const RESOURCES = {
  projectId: PROJECT, gcpFolder: 'folders/123456', region: 'us-central1', environment: 'show', domain: DOMAIN,
  site: SITE, buckets: [BUCKET], postmarkServerId: 10, postmarkDomainId: 20,
  githubEnvironment: 'show',
  dnsRecords: [
    { id: 'address', type: 'A', name: DOMAIN, content: '192.0.2.1' },
    { type: 'TXT', name: `_acme-challenge.${DOMAIN}`, content: 'cert-proof' },
    { type: 'TXT', name: `fixture._domainkey.${DOMAIN}`, content: 'mail-proof' },
    { type: 'CNAME', name: `pm-bounces.${DOMAIN}`, content: 'pm.mtasv.net' },
  ],
};
const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
const done = () => answer({ name: 'operations/delete', done: true });

/**
 * A site database that only counts, in one read-only transaction. `records`
 * maps a collection to its number, to an error, or to a function of the pass.
 */
function peopleDb(records = {}) {
  let pass = 0;
  const read = (name) => {
    if (records[name] instanceof Error) throw records[name];
    return records[name];
  };
  const query = (name) => ({ count: () => ({ name, get: async () => ({ data: () => ({ count: read(name) ?? 0 }) }) }) });
  return {
    collection: (name) => ({
      ...query(name),
      doc: (id) => ({ get: async () => ({ data: () => read(`${name}/${id}`) }) }),
      where: (field, operator, value) => {
        const filtered = { 'users role == site_team': 'siteTeam', 'event_signups status == deleted': 'deletedSignups' }[[name, field, operator, value].join(' ')];
        assert.ok(filtered, `unexpected filter on ${name}`);
        return query(filtered);
      },
    }),
    runTransaction: async (run, options) => {
      assert.deepEqual(options, { readOnly: true });
      pass += 1;
      const now = pass;
      return run({ get: async ({ name }) => {
        const value = records[name] ?? 0;
        if (value instanceof Error) throw value;
        return { data: () => ({ count: typeof value === 'function' ? value(now) : value }) };
      } });
    },
  };
}

function setup(options = {}) {
  const app = {
    orgId: 'o1', status: 'ready', createdAt: new Date(NOW - 1000), history: [],
    answers: { webAddress: { name: 'show' }, tickets: { choice: options.provider || 'stripe' } },
    connections: {}, ...options.app,
  };
  const db = makeFakeDb({
    'applications/a1': app,
    ...(!options.noBuild ? { 'console_builds/a1': { state: 'done', resources: RESOURCES, stripeEndpointId: 'we_own', stripeEndpointOwner: 'platform', environmentClaim: 'show', ...options.build } } : {}),
    'console_connections/a1': { eventbrite: { eventOrganizationId: 'org-fixture' } },
    'console_connection_states/s1': { appId: 'a1' },
    'console_connection_states/s2': { appId: 'other' },
    'signup_links/l1': { appId: 'a1', usedEmail: 'person@example.org' },
    'signup_links/l2': { appId: 'other' },
    'console_token_deletions/a1': { connected: [] },
    'site_names/show': { appId: 'a1', orgId: 'o1' },
    'agreement_acceptances/legal': { appId: 'a1' },
    'organizations/o1': { name: 'Keep this organization' },
    ...options.seed,
  });
  const secrets = makeFakeSecrets({ 'connection-stripe-a1': 'stripe-fixture', 'connection-eventbrite-a1': 'eventbrite-fixture', unrelated: 'keep', CONSOLE_STRIPE_SECRET_KEY: 'platform-fixture' });
  const clientSecrets = makeFakeSecrets({ TICKETING_API_TOKEN: 'client-fixture', EMAIL_PROVIDER_API_KEY: 'mail-fixture' });
  const state = {
    clock: NOW, project: { name: 'projects/123', projectId: PROJECT, parent: 'folders/123456', state: 'ACTIVE', labels: { 'eventrunner-request': createHash('sha256').update('a1').digest('hex').slice(0, 32) } },
    release: { type: 'DEPLOY', version: { name: VERSION } },
    functions: [['submitEventSignup', 'GEN_2'], ['onUserCreate', 'GEN_1']].map(([id, environment]) => ({
      name: `projects/${PROJECT}/locations/us-central1/functions/${id}`, environment,
    })),
    site: true, database: true, customDomain: true, environment: true,
    buckets: new Map([[BUCKET, [{ name: 'folder/one ü.txt', generation: '1' }, { name: 'folder/one ü.txt', generation: '2' }]]]),
    dns: [
      ...RESOURCES.dnsRecords.map((r, i) => ({ id: `proof${i}`, ...r })),
      { id: 'other', type: 'A', name: 'other.eventrunner.org', content: '192.0.2.2' },
      { id: 'child', type: 'TXT', name: `unrelated.${DOMAIN}`, content: 'keep' },
      { id: 'other-proof', type: 'TXT', name: `_acme-challenge.${DOMAIN}`, content: 'not-our-proof' },
    ],
    server: { ID: 10, Name: 'show', ApiTokens: ['mail-fixture'] }, domain: { ID: 20, Name: DOMAIN },
    mailHooks: [{ ID: 1, Url: MAIL_URL, MessageStream: 'outbound' }, { ID: 2, Url: MAIL_URL, MessageStream: 'announcements' }],
    endpoints: [{ id: 'we_own', url: TICKET_URL }, { id: 'we_other', url: 'https://other.example.org/hook' }],
    ebHooks: [{ id: 'eb_own', endpoint_url: `${TICKET_URL}?token=never-log-this` }, { id: 'eb_other', endpoint_url: 'https://other.example.org/hook' }],
    variables: [{ name: 'EVENTRUNNER_REQUEST_ID', value: 'a1' }],
    ...options.state,
  };
  const calls = [];
  const logs = [];
  const failures = new Map();
  const deps = {
    env: ENV, db, consoleSecrets: secrets, clientSecrets: () => clientSecrets,
    routeMaps: options.routeMaps,
    now: () => state.clock, getAccessToken: async () => ({ access_token: 'google-fixture' }),
    sleep: async (ms) => { if (ms >= 540_000) calls.push({ host: 'clock', p: 'wait', method: 'GET' }); },
    clientDb: (projectId) => {
      assert.equal(projectId, PROJECT);
      calls.push({ host: 'client-database', p: 'count', method: 'GET', query: new URLSearchParams() });
      return options.clientDb ?? peopleDb();
    },
    log: { log: (line) => logs.push(line), error: (...args) => logs.push(args.join(' ')) },
    fetch: async (raw, init = {}) => {
      const url = new URL(raw);
      const p = decodeURIComponent(url.pathname);
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ host: url.host, p, method, query: url.searchParams, body });
      const key = `${method} ${url.host}${p}`;
      if (failures.has(key)) return answer({}, failures.get(key));
      if (url.host === 'cloudresourcemanager.googleapis.com') {
        assert.equal(p, `/v3/projects/${PROJECT}`);
        if (method === 'DELETE') {
          state.project.state = 'DELETE_REQUESTED';
          if (options.lateBucket) state.buckets.set('late-bucket', []);
          return done();
        }
        return state.project ? answer(state.project) : answer({}, 404);
      }
      if (url.host === 'firebasehosting.googleapis.com') {
        assert.equal(init.headers['x-goog-user-project'], PROJECT);
        assert.ok(p.startsWith(`/v1beta1/projects/${PROJECT}/sites`) || p === `/v1beta1/sites/${SITE}/releases`);
        if (p.endsWith('/sites')) return answer({ sites: state.site ? [{ name: `projects/${PROJECT}/sites/${SITE}`, type: 'DEFAULT_SITE' }] : [] });
        if (p.endsWith('/releases')) {
          assert.equal(p, `/v1beta1/sites/${SITE}/releases`);
          if (method === 'POST') {
            state.release = body.type === 'SITE_DISABLE' ? { type: 'SITE_DISABLE' } : { type: 'DEPLOY', version: { name: url.searchParams.get('versionName') } };
            return answer(state.release);
          }
          return answer({ releases: state.release ? [state.release, ...(state.oldReleases || [])].slice(0, Number(url.searchParams.get('pageSize') || 100)) : [] });
        }
        if (p.endsWith(`/customDomains/${DOMAIN}`)) {
          // Hosting soft-deletes: the domain stays readable with a deleteTime.
          if (method === 'DELETE') { state.customDomain = 'deleted'; return done(); }
          if (state.customDomain === 'deleted') return answer({ deleteTime: '2026-11-06T00:00:00Z', purgeTime: '2026-12-06T00:00:00Z' });
          return state.customDomain ? answer({ requiredDnsUpdates: { desired: [] } }) : answer({}, 404);
        }
      }
      if (url.host === 'storage.googleapis.com') {
        if (p === '/storage/v1/b') return answer({ items: [...state.buckets.keys()].map((name) => ({ name })) });
        const encoded = url.pathname.slice('/storage/v1/b/'.length).split('/o');
        const bucket = decodeURIComponent(encoded[0]);
        if (!state.buckets.has(bucket)) return answer({}, 404);
        if (p.endsWith('/o')) {
          assert.equal(url.searchParams.get('versions'), 'true');
          const objects = state.buckets.get(bucket);
          if (options.paginate) {
            const offset = Number(url.searchParams.get('pageToken') || 0);
            return answer({ items: objects.slice(offset, offset + 1), ...(offset + 1 < objects.length ? { nextPageToken: String(offset + 1) } : {}) });
          }
          return answer({ items: objects });
        }
        if (encoded.length > 1) {
          assert.equal(method, 'DELETE');
          const name = decodeURIComponent(encoded[1].slice(1));
          assert.equal(url.searchParams.get('ifGenerationMatch'), url.searchParams.get('generation'));
          state.buckets.set(bucket, state.buckets.get(bucket).filter((o) => o.name !== name || o.generation !== url.searchParams.get('generation')));
          return answer({});
        }
        if (method === 'DELETE') { assert.equal(state.buckets.get(bucket).length, 0); state.buckets.delete(bucket); return answer({}); }
        return answer({ name: bucket, projectNumber: options.bucketProjectNumber || '123' });
      }
      if (url.host === 'firestore.googleapis.com') {
        assert.equal(p, `/v1/projects/${PROJECT}/databases/(default)`);
        if (method === 'DELETE') { state.database = false; return done(); }
        if (method === 'PATCH') {
          assert.equal(url.searchParams.get('updateMask'), 'deleteProtectionState');
          if (!options.protectionStays) options.protectedDatabase = body.deleteProtectionState === 'DELETE_PROTECTION_ENABLED';
          return done();
        }
        return state.database ? answer({ deleteProtectionState: options.protectedDatabase ? 'DELETE_PROTECTION_ENABLED' : 'DELETE_PROTECTION_DISABLED' }) : answer({}, 404);
      }
      if (url.host === 'cloudfunctions.googleapis.com') {
        assert.equal(init.headers['x-goog-user-project'], PROJECT);
        const found = /^\/(v[12])\/projects\/[^/]+\/locations\/([^/]+)\/functions(?:\/(.+))?$/.exec(p);
        if (method === 'GET') {
          assert.equal(found[2], '-');
          return answer({ functions: state.functions, ...(state.unreachable ? { unreachable: ['us-east1'] } : {}) });
        }
        const fn = state.functions.find((item) => item.name.endsWith(`/${found[3]}`));
        assert.equal(found[1], fn.environment === 'GEN_1' ? 'v1' : 'v2');
        if (!state.functionsStay) state.functions = state.functions.filter((item) => item !== fn);
        return done();
      }
      if (url.host === 'secretmanager.googleapis.com') {
        const client = p.startsWith(`/v1/projects/${PROJECT}/`);
        const store = client ? clientSecrets : secrets;
        if (p.endsWith('/secrets')) return answer({ secrets: [...store.store.keys()].map((name) => ({ name })) });
        const id = p.split('/').pop();
        return store.store.has(id) ? answer({ name: p }) : answer({}, 404);
      }
      if (url.host === 'api.postmarkapp.com') {
        if (p === '/servers') return answer({ Servers: state.server ? [state.server] : [] });
        if (p === '/domains') return answer({ Domains: state.domain ? [state.domain] : [] });
        if (p === '/servers/10') {
          if (method === 'DELETE') { state.server = null; state.mailHooks = []; return answer({}); }
          return state.server ? answer(state.server) : answer({}, 404);
        }
        if (p === '/domains/20') {
          if (method === 'DELETE') { state.domain = null; return answer({}); }
          return state.domain ? answer(state.domain) : answer({}, 404);
        }
        if (p === '/webhooks') return answer({ Webhooks: state.mailHooks.filter((h) => h.MessageStream === url.searchParams.get('MessageStream')) });
        if (p.startsWith('/webhooks/') && method === 'DELETE') { state.mailHooks = state.mailHooks.filter((h) => String(h.ID) !== p.split('/').pop()); return answer({}); }
      }
      if (url.host === 'api.stripe.com') {
        if (p === '/v1/webhook_endpoints') {
          assert.equal(init.headers.Authorization, (options.build?.stripeEndpointOwner ?? 'platform') === 'platform' ? 'Bearer platform-fixture' : 'Bearer client-fixture', 'a platform-owned endpoint uses the platform key; an account-owned one the deployed token');
          const offset = url.searchParams.has('starting_after') ? state.endpoints.findIndex((h) => h.id === url.searchParams.get('starting_after')) + 1 : 0;
          const data = options.paginate ? state.endpoints.slice(offset, offset + 1) : state.endpoints;
          return answer({ data, has_more: options.paginate && offset + data.length < state.endpoints.length });
        }
        if (p.startsWith('/v1/webhook_endpoints/') && method === 'DELETE') { state.endpoints = state.endpoints.filter((e) => e.id !== p.split('/').pop()); return answer({}); }
        if (p.startsWith('/v1/webhook_endpoints/') && method === 'GET') {
          const hook = state.endpoints.find((h) => h.id === p.split('/').pop());
          return hook ? answer(hook) : answer({}, 404);
        }
      }
      if (url.host === 'www.eventbriteapi.com') {
        if (p === '/v3/organizations/org-fixture/webhooks/') return answer({ webhooks: state.ebHooks, pagination: { has_more_items: false } });
        if (p.startsWith('/v3/webhooks/') && method === 'DELETE') { state.ebHooks = state.ebHooks.filter((h) => h.id !== p.split('/').at(-2)); return answer({}); }
        if (p.startsWith('/v3/webhooks/') && method === 'GET') {
          const hook = state.ebHooks.find((h) => h.id === p.split('/').at(-2));
          return hook ? answer(hook) : answer({}, 404);
        }
      }
      if (url.host === 'api.cloudflare.com' && p.includes('/email/routing/')) {
        if (method === 'GET') return answer({ success: true, result: state.mailRules, result_info: { total_pages: 1 } });
        if (method === 'DELETE' && p.includes('/rules/')) { state.mailRules = state.mailRules.filter((r) => r.id !== p.split('/').pop()); return answer({ success: true }); }
        if (method === 'PATCH' && p.endsWith('/dns')) { state.unlocked = true; return answer({ success: true }); }
      }
      if (url.host === 'api.cloudflare.com') {
        if (method === 'GET') return answer({ success: true, result: state.dns, result_info: { total_pages: 1 } }); // Deliberately ignores filter.
        if (method === 'DELETE' && state.mailRules && !state.unlocked && state.dns.find((r) => p.endsWith(`/${r.id}`))?.type === 'MX') return answer({ success: false }, 400);
        if (method === 'DELETE') { state.dns = state.dns.filter((r) => r.id !== p.split('/').pop()); return answer({ success: true }); }
      }
      if (url.host === 'api.github.com') {
        if (p === '/app/installations/8/access_tokens') return answer({ token: 'installation-fixture', expires_at: new Date(NOW + 3600000).toISOString(), permissions: { administration: 'write', environments: 'write', actions: 'read', actions_variables: 'read' }, repository_selection: 'selected', repositories: [{ full_name: ENV.GITHUB_REPOSITORY }] });
        if (p.endsWith('/variables')) {
          const offset = (Number(url.searchParams.get('page') || 1) - 1) * 30;
          return answer({ variables: state.variables.slice(offset, offset + 30) });
        }
        if (p === '/repos/owner/repo/environments/show') {
          if (method === 'DELETE') { state.environment = false; return answer({}); }
          return state.environment ? answer({ name: 'show' }) : answer({}, 404);
        }
      }
      throw new Error(`Unexpected fake request: ${method} ${url.host}${p}`);
    },
  };
  const run = (mode, now = false, confirmSite = now ? 'show' : '') => decommission({ appId: 'a1', mode, now, confirmSite, deps });
  return { db, deps, state, calls, logs, failures, secrets, clientSecrets, run };
}

function archived(options = {}) {
  return setup({ ...options, app: { status: 'archived', archivedAt: new Date(NOW - RECOVERY_MS - 1000), purgeAfter: new Date(NOW - 1000), archive: { previousStatus: 'ready', versionName: VERSION, pending: false }, ...options.app }, state: { release: { type: 'SITE_DISABLE' }, ...options.state } });
}
const mutations = (s) => s.calls.filter((c) => c.method !== 'GET' && !c.p.endsWith('/access_tokens'));
const report = (s) => JSON.parse(s.logs.findLast((line) => line.startsWith('{')));

test('archive disables Hosting, preserves resources, and sets a seven-day deadline once', async () => {
  const s = setup();
  assert.equal(await s.run('archive'), 0);
  const app = s.db.read('applications/a1');
  assert.equal(app.status, 'archived');
  assert.equal(app.archivedAt.getTime(), NOW);
  assert.equal(app.purgeAfter.getTime(), NOW + RECOVERY_MS);
  assert.equal(app.archive.previousStatus, 'ready');
  assert.equal(app.archive.versionName, VERSION);
  assert.equal(app.history.at(-1).status, 'archived');
  assert.equal(s.state.release.type, 'SITE_DISABLE');
  assert.equal(s.db.read('console_builds/a1').decommission.state, 'done');
  assert.equal(mutations(s).length, 1);
  assert.equal(s.state.buckets.size, 1);
  assert.equal(s.secrets.store.size, 4);
  const writes = s.db.writes.length;
  s.state.clock += 1000;
  assert.equal(await s.run('archive'), 0);
  assert.equal(s.db.writes.length, writes);
  assert.equal(mutations(s).length, 1);
});

test('restore re-releases the saved version and restores the status', async () => {
  const s = setup({ app: { status: 'launched' } });
  assert.equal(await s.run('archive'), 0);
  assert.equal(await s.run('restore'), 0);
  assert.equal(s.db.read('applications/a1').status, 'launched');
  assert.equal(s.db.read('applications/a1').purgeAfter, null);
  assert.ok(s.db.read('team_sync/state').change, 'team changes made while the site was archived are owed');
  assert.equal(s.db.read('applications/a1').archive, null);
  assert.equal(s.state.release.type, 'DEPLOY');
  assert.equal(s.state.release.version.name, VERSION);
  const writes = s.db.writes.length;
  assert.equal(await s.run('restore'), 0);
  assert.equal(s.db.writes.length, writes);
});

test('purge scrubs one enrollment and retains its path reservation', async () => {
  const route = {
    appId: 'a1', host: 'client.example.test', mount: '/first', publicBase: 'https://client.example.test/first/',
    projectId: PROJECT, hostingOrigin: `https://${SITE}.web.app`, state: 'enrolled',
  };
  const sibling = { ...route, appId: 'a2', mount: '/second', publicBase: 'https://client.example.test/second/' };
  const s = archived({ seed: {
    'console_event_mounts/a1': { ...route, consent: { orgId: 'o1', by: 'owner' }, enrolledBy: 'operator' },
    'console_event_mounts/a2': sibling,
  } });
  assert.equal(await s.run('purge'), 0);
  assert.deepEqual(s.db.read('console_event_mounts/a1'), { ...route, state: 'removed' });
  assert.deepEqual(s.db.read('console_event_mounts/a2'), sibling);
});

test('archive, restore and purge change only the selected event’s route', async () => {
  const reservation = {
    host: DOMAIN, mount: '/first', appId: 'a1', publicBase: `https://${DOMAIN}/first/`, projectId: PROJECT,
    hostingOrigin: `https://${SITE}.web.app`,
  };
  const route = { ...reservation, state: 'published', publicTitle: 'First event', publishedAt: new Date(NOW),
    appliedPublicBase: reservation.publicBase };
  const sibling = { ...route, mount: '/second', appId: 'a2', publicBase: `https://${DOMAIN}/second/`,
    appliedPublicBase: `https://${DOMAIN}/second/`, projectId: 'er-second-fixture',
    hostingOrigin: 'https://second-fixture.web.app', publicTitle: 'Second event' };
  const { routeMaps, controls } = fakeRouteMap();
  const s = setup({ routeMaps, seed: {
    'console_event_mounts/a1': route,
    'console_event_mounts/a2': sibling,
    'console_builds/a2': { resources: { projectId: sibling.projectId, site: 'second-fixture', domain: DOMAIN } },
    [`console_client_hosts/${DOMAIN}`]: { host: DOMAIN, revision: 2 },
  } });
  controls.readFailure = true;
  assert.equal(await s.run('archive'), 1);
  assert.equal(s.state.release.type, 'DEPLOY');
  controls.readFailure = false;
  assert.equal(await s.run('archive'), 0);
  assert.deepEqual(s.db.read('console_event_mounts/a1'), { ...route, state: 'retired' });
  assert.deepEqual((await routeMaps.read(DOMAIN)).routes.map(({ mount }) => mount), ['/second']);
  controls.readFailure = true;
  assert.equal(await s.run('restore'), 1);
  controls.readFailure = false;
  assert.equal(await s.run('restore'), 0);
  assert.deepEqual(s.db.read('console_event_mounts/a1'), route);
  assert.deepEqual((await routeMaps.read(DOMAIN)).routes.map(({ mount }) => mount), ['/first', '/second']);
  assert.equal(await s.run('purge', true), 0);
  assert.deepEqual(s.db.read('console_event_mounts/a1'), { ...reservation, state: 'removed' });
  assert.deepEqual(s.db.read('console_event_mounts/a2'), sibling);
  assert.deepEqual(s.db.read(`console_client_hosts/${DOMAIN}`), { host: DOMAIN, revision: 5 });
  assert.deepEqual((await routeMaps.read(DOMAIN)).routes.map(({ mount }) => mount), ['/second']);
  assert.ok(s.state.dns.some(({ name }) => name === DOMAIN), 'the original address now serves the shared host');
  assert.ok(s.state.dns.some(({ name }) => name === `_acme-challenge.${DOMAIN}`), 'the shared host retains its certificate records');
  assert.ok(!s.state.dns.some(({ name }) => name === `fixture._domainkey.${DOMAIN}`), 'the retired event’s mail record is removed');
});

test('archive accepts failed builds and closed requests whose build began, and refuses active builds', async () => {
  const failed = setup({ app: { status: 'building', buildStart: { state: 'failed', at: new Date(NOW) } }, build: { state: 'failed' } });
  assert.equal(await failed.run('archive'), 0);
  assert.equal(failed.db.read('applications/a1').archive.previousStatus, 'building');
  // A request closed after its build began may own a project. Console
  // retention keeps it, and archive is the way to its 7-day purge.
  const closed = setup({ app: { status: 'declined' }, build: { state: 'failed', startedAt: new Date(NOW) } });
  assert.equal(await closed.run('archive'), 0);
  assert.equal(closed.db.read('applications/a1').status, 'archived');
  assert.equal(closed.db.read('applications/a1').archive.previousStatus, 'declined');
  for (const status of ['approved', 'building']) {
    const s = setup({ app: { status }, build: { state: 'running', startedAt: new Date(NOW) } });
    assert.equal(await s.run('archive'), 1);
    assert.equal(mutations(s).length, 0);
  }
});

test('purge refuses the recovery window without --now, and restore refuses after it', async () => {
  const s = archived({ app: { purgeAfter: new Date(NOW + 1) } });
  assert.equal(await s.run('purge'), 1);
  assert.equal(mutations(s).length, 0);
  assert.equal(s.db.read('console_deleted_sites/a1'), undefined);
  s.state.clock += 1;
  assert.equal(await s.run('restore'), 1);
  assert.equal(mutations(s).length, 0);
});

test('purge verifies steps in order, preserves unrelated resources, and a second run makes no changes', async () => {
  const s = archived();
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  const tomb = s.db.read('console_deleted_sites/a1');
  assert.deepEqual(tomb.stepsCompleted, STEPS.map((step) => step.id));
  const paths = mutations(s).map((c) => c.p);
  const ordered = ['/v1/webhook_endpoints/we_own', '/servers/10', `/storage/v1/b/${BUCKET}`, `/v1/projects/${PROJECT}/databases/(default)`, `/v1beta1/projects/${PROJECT}/sites/${SITE}/customDomains/${DOMAIN}`, '/client/v4/zones/zone-fixture/dns_records/address', '/repos/owner/repo/environments/show', `/v3/projects/${PROJECT}`];
  let last = -1;
  for (const path of ordered) {
    const i = paths.indexOf(path);
    assert.ok(i > last, `${path} must follow the previous step`);
    last = i;
  }
  assert.equal(s.calls.filter((c) => c.host === 'storage.googleapis.com' && c.method === 'DELETE' && c.p.includes('/o/')).length, 2, 'both object generations removed');
  assert.deepEqual(s.state.endpoints.map((e) => e.id), ['we_other']);
  assert.deepEqual(s.state.dns.map((r) => r.id), ['other', 'child', 'other-proof']);
  assert.equal(s.secrets.store.has('unrelated'), true);
  for (const path of ['applications/a1', 'console_builds/a1', 'signup_links/l1', 'console_connections/a1', 'console_connection_states/s1', 'console_token_deletions/a1']) assert.equal(s.db.read(path), undefined, path);
  assert.ok(s.db.read('signup_links/l2'));
  assert.ok(s.db.read('console_connection_states/s2'));
  assert.ok(s.db.read('organizations/o1'));
  assert.ok(s.db.read('agreement_acceptances/legal'));
  assert.deepEqual(s.db.read('site_names/show'), { appId: 'a1', deleted: true });
  assert.equal(s.state.project.state, 'DELETE_REQUESTED');
  assert.ok(tomb.verifiedAt);
  const text = JSON.stringify(tomb);
  for (const forbidden of ['person@', 'org-fixture', 'client-fixture', 'stripe-fixture', 'mail-fixture', 'ApiTokens']) assert.ok(!text.includes(forbidden));
  const writeCount = s.db.writes.length;
  const mutationCount = mutations(s).length;
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.equal(s.db.writes.length, writeCount);
  assert.equal(mutations(s).length, mutationCount);
});

test('purge of a shared Stripe site removes only its route and signing secret without a Stripe call', async () => {
  const s = setup({
    build: { stripeRouteAccountId: 'acct_own', stripeEndpointId: null, stripeEndpointOwner: null },
    seed: {
      'console_stripe_routes/acct_own': { appId: 'a1', projectId: PROJECT, region: 'us-central1' },
      'console_stripe_routes/acct_other': { appId: 'a2', projectId: 'er-other', region: 'us-central1' },
    },
  });
  await s.secrets.writeSecret('stripe-webhook-a1', 'whsec_site_fixture');
  await s.secrets.writeSecret('stripe-webhook-a2', 'whsec_other_fixture');
  assert.equal(await s.run('purge', true), 0);
  assert.equal(s.db.read('console_stripe_routes/acct_own'), undefined);
  assert.equal(s.secrets.store.has('stripe-webhook-a1'), false);
  assert.equal(s.db.read('console_stripe_routes/acct_other').appId, 'a2');
  assert.equal(s.secrets.store.has('stripe-webhook-a2'), true);
  assert.equal(s.calls.some((c) => c.host === 'api.stripe.com'), false);
  assert.equal(await s.run('verify'), 0);
});

test('immediate purge disables a live site and removes only its Eventbrite webhooks', async () => {
  const s = setup({ provider: 'eventbrite' });
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
  assert.deepEqual(s.state.ebHooks.map((h) => h.id), ['eb_other']);
  assert.equal(s.state.release.type, 'SITE_DISABLE');
  assert.ok(!s.logs.join('\n').includes('never-log-this'));
});

test('a 5xx repeats a GitHub delete but not a POST that may have run', async () => {
  const s = archived({ state: { release: { type: 'DEPLOY', version: { name: VERSION } } } });
  const fetch = s.deps.fetch;
  const failOnce = new Set(['DELETE api.github.com/repos/owner/repo/environments/show', `POST firebasehosting.googleapis.com/v1beta1/sites/${SITE}/releases`]);
  s.deps.fetch = (url, init = {}) => {
    const key = `${init.method || 'GET'} ${new URL(url).host}${new URL(url).pathname}`;
    return failOnce.delete(key) ? Promise.resolve(answer({}, 502)) : fetch(url, init);
  };
  const slept = [];
  s.deps.sleep = async (ms) => { slept.push(ms); };
  assert.equal(await s.run('purge'), 1);
  assert.match(s.logs.join('\n'), /HTTP 502/);
  assert.equal(s.calls.filter((c) => c.method === 'POST' && c.host === 'firebasehosting.googleapis.com').length, 0);
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.equal(failOnce.size, 0);
  assert.deepEqual(slept, [5000]);
  assert.equal(s.state.environment, false);
});

test('a partial purge resumes from verified checkpoints after a database failure', async () => {
  const s = archived();
  const key = `DELETE firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)`;
  s.failures.set(key, 500);
  assert.equal(await s.run('purge'), 1);
  assert.match(s.logs.at(-1), /database:.*HTTP 500/);
  assert.deepEqual(s.db.read('console_deleted_sites/a1').stepsCompleted, ['ticket-webhooks', 'mail', 'console-secrets', 'buckets']);
  const firstDeletes = mutations(s).length;
  s.failures.delete(key);
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.equal(mutations(s).filter((c) => c.p === '/v1/webhook_endpoints/we_own').length, 1);
  assert.ok(mutations(s).length > firstDeletes);
});

test('purge --now on a live site records the archive, so a failed run shows when and why', async () => {
  const s = setup({ app: { status: 'ready' } });
  const key = `DELETE firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)`;
  s.failures.set(key, 500);
  assert.equal(await s.run('purge', true), 1);
  const app = s.db.read('applications/a1');
  assert.equal(app.status, 'archived');
  assert.ok(app.archivedAt, 'archivedAt is set');
  assert.ok(app.purgeAfter && app.purgeAfter.getTime() <= app.archivedAt.getTime(), 'purge is due at once');
  assert.deepEqual([app.history.at(-1).status, app.history.at(-1).by], ['archived', 'decommission']);
  assert.equal(app.archive.previousStatus, 'ready');
  // A manual retry with the same id resumes from the tombstone.
  s.failures.delete(key);
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
});

test('a refused Postmark server deletion is reported and the rest of the purge continues', async () => {
  const s = archived();
  s.failures.set('DELETE api.postmarkapp.com/servers/10', 422);
  const code = await s.run('purge');
  const log = s.logs.join('\n');
  assert.match(log, /mail: Postmark refused to delete server 10 \(Postmark: HTTP 422\); delete it in Postmark/);
  assert.equal(s.state.project.state, 'DELETE_REQUESTED');
  assert.ok(s.state.server, 'the server is left for the operator');
  assert.equal(code, 1, 'the leftover server keeps the run from passing');
  assert.match(s.logs.at(-1), /resources remain or cannot be checked: mail:servers$/);
});

test('draft without a project deletes console data and tokens without client or provider calls', async () => {
  const s = setup({ noBuild: true, app: { status: 'draft' } });
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
  assert.equal(s.db.read('applications/a1'), undefined);
  assert.equal(s.db.read('site_names/show'), undefined);
  assert.equal(s.db.read('console_deleted_sites/a1').projectId, null);
  assert.ok(s.calls.every((c) => c.host === 'secretmanager.googleapis.com' && c.p.includes('/console-project/')));
  assert.equal(s.state.project.state, 'ACTIVE');
});

test('draft archive and restore do not create a client project', async () => {
  const s = setup({ noBuild: true, app: { status: 'draft' } });
  assert.equal(await s.run('archive'), 0);
  assert.equal(await s.run('restore'), 0);
  assert.equal(s.db.read('applications/a1').status, 'draft');
  assert.equal(s.calls.length, 0);
});

test('verify reports live resources and uses no database or provider writes', async () => {
  const s = setup();
  assert.equal(await s.run('verify'), 1);
  assert.ok(report(s).leftovers.includes('database'));
  assert.ok(report(s).leftovers.includes('hosting'));
  assert.equal(s.db.writes.length, 0);
  assert.equal(mutations(s).length, 0);
});

test('verify treats denied reads as unknown and remains read-only', async () => {
  const s = setup();
  s.failures.set(`GET cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`, 403);
  assert.equal(await s.run('verify'), 1);
  assert.equal(report(s).checks.project.state, 'unknown');
  assert.equal(s.db.writes.length, 0);
  assert.equal(mutations(s).length, 0);
});

test('purge reports all project resources as pending when project deletion starts', async () => {
  const s = archived({ lateBucket: true });
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  for (const id of [`bucket:${BUCKET}`, 'buckets', 'database', 'hosting', 'custom-domain', 'client-secrets']) {
    assert.equal(report(s).checks[id].state, 'pending-project-deletion', id);
  }
  assert.ok(s.db.read('console_deleted_sites/a1').verifiedAt);
  assert.equal(s.db.read('console_builds/a1'), undefined);
});

test('purge refuses a different project owner or environment owner', async () => {
  const wrongProject = archived();
  wrongProject.state.project.labels = {};
  assert.equal(await wrongProject.run('purge'), 1);
  assert.equal(mutations(wrongProject).length, 0);
  const wrongEnv = archived({ state: { variables: [{ name: 'EVENTRUNNER_REQUEST_ID', value: 'other' }] } });
  assert.equal(await wrongEnv.run('purge'), 1);
  assert.equal(wrongEnv.state.environment, true);
  assert.equal(wrongEnv.state.project.state, 'ACTIVE');
});

test('manual and scheduled purges refuse protected databases before any irreversible work', async () => {
  for (const mode of ['purge', 'purge-due', 'resumed']) {
    const tomb = { resources: RESOURCES, stepsCompleted: [], purgeStartedAt: new Date(NOW) };
    const options = { protectedDatabase: true, ...(mode === 'resumed' ? { seed: { 'console_deleted_sites/a1': tomb } } : {}) };
    const s = archived(options);
    const before = structuredClone(s.state);
    const app = s.db.read('applications/a1');
    const secrets = [...s.secrets.store];
    const clientSecrets = [...s.clientSecrets.store];
    assert.equal(mode === 'purge-due' ? await purgeDue({ deps: s.deps }) : await s.run('purge'), 1);
    assert.ok(s.logs.some((line) => line.includes('turn off database delete protection before purge')), mode);
    assert.equal(mutations(s).length, 0, mode);
    assert.deepEqual(s.db.read('console_deleted_sites/a1'), mode === 'resumed' ? tomb : undefined, mode);
    assert.deepEqual(s.db.read('applications/a1'), app, mode);
    assert.deepEqual(s.state, before, mode);
    assert.deepEqual([...s.secrets.store], secrets, mode);
    assert.deepEqual([...s.clientSecrets.store], clientSecrets, mode);
  }
});

test('purge-now turns delete protection off for a confirmed site with no people, and deletes it', async () => {
  // Two accounts, both of the site team: they do not attend. One sign-up that
  // staff deleted: its record no longer holds the person.
  const s = setup({ protectedDatabase: true, clientDb: peopleDb({ users: 2, siteTeam: 2, event_signups: 1, deletedSignups: 1 }) });
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
  const steps = s.calls.map((c) => {
    if (c.p === 'count' || c.p === 'wait') return c.p;
    if (c.host === 'firestore.googleapis.com') return `${c.method} database`;
    if (c.host === 'cloudfunctions.googleapis.com') return `${c.method} function`;
    return c.body?.type === 'SITE_DISABLE' ? 'stop site' : '';
  }).filter(Boolean);
  // The first count only prints the speakers and the team.
  assert.deepEqual(steps.slice(0, 16), [
    'GET database', 'count', 'count', 'stop site',
    'GET function', 'DELETE function', 'DELETE function', 'GET function', 'wait', 'count',
    'GET database', 'count', 'PATCH database', 'GET database', 'count', 'DELETE database',
  ]);
  assert.equal(s.state.database, false);
  assert.ok(s.logs.includes('database: no attendees, sign-ups, orders or messages; delete protection turned off'));
});

test('purge-now sleeps only for a function delete that still runs when its turn comes', async () => {
  const s = setup({ protectedDatabase: true, clientDb: peopleDb() });
  const fetch = s.deps.fetch;
  const looks = [];
  s.deps.fetch = async (url, init = {}) => {
    const { host, pathname } = new URL(url);
    if (host !== 'cloudfunctions.googleapis.com') return fetch(url, init);
    if (pathname.includes('/operations/')) {
      looks.push(pathname);
      // The first delete is done at the first look, the second at its second look.
      return answer({ name: pathname.slice(4), done: looks.length !== 2 });
    }
    const response = await fetch(url, init);
    return init.method === 'DELETE' ? answer({ name: `operations/${pathname.split('/').at(-1)}`, done: false }) : response;
  };
  const slept = [];
  s.deps.sleep = async (ms) => { slept.push(ms); };
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
  assert.equal(looks.length, 3);
  assert.deepEqual(slept.filter((ms) => ms === 5000), [5000]);
});

test('purge-now keeps a protected site that holds people, or that it cannot count, untouched', async () => {
  const failed = new Error('PERMISSION_DENIED');
  const cases = [
    [{ users: 3, siteTeam: 2 }, 'the site is not empty (attendees: 1)'],
    [{ tickets: 1 }, 'the site is not empty (attendees: 1)'],
    [{ event_signups: 1 }, 'the site is not empty (sign-ups: 1)'],
    [{ event_signups: 3, deletedSignups: 2 }, 'the site is not empty (sign-ups: 1)'],
    [{ event_email_subscribers: 2 }, 'the site is not empty (sign-ups: 2)'],
    [{ event_email_requests: 1 }, 'the site is not empty (sign-ups: 1)'],
    [{ ticket_sync_queue: 1 }, 'the site is not empty (orders: 1)'],
    [{ ticket_orders: 1 }, 'the site is not empty (orders: 1)'],
    [{ ticket_payment_attempts: 1 }, 'the site is not empty (orders: 1)'],
    ...['session_pitches', 'change_requests', 'contact_messages', 'feedback'].map((name) => [{ [name]: 1 }, 'the site is not empty (messages: 1)']),
    [{ invoices: 1, tickets: 4 }, 'the site is not empty (orders: 1, attendees: 4)'],
    ...['users', 'siteTeam', 'tickets', 'event_signups', 'deletedSignups', 'event_email_subscribers', 'event_email_requests',
      'ticket_sync_queue', 'ticket_orders', 'ticket_payment_attempts', 'invoices',
      'session_pitches', 'change_requests', 'contact_messages', 'feedback'].map((name) => [{ [name]: failed }, 'cannot count']),
    [{ ticket_orders: () => undefined }, 'cannot count ticket_orders'],
  ];
  for (const [records, reason] of cases) {
    const label = JSON.stringify(Object.keys(records));
    const s = setup({ protectedDatabase: true, clientDb: peopleDb(records) });
    const before = structuredClone(s.state);
    assert.equal(await s.run('purge', true), 1, label);
    assert.ok(s.logs.some((line) => line.includes(`database: delete protection stays on: ${reason}`)), `${label}: ${s.logs.join(' ')}`);
    assert.equal(mutations(s).length, 0, label);
    assert.ok(!s.logs.join(' ').includes('The site is off'), label);
    assert.equal(s.db.read('console_deleted_sites/a1'), undefined, label);
    assert.equal(s.db.read('applications/a1').status, 'ready', label);
    assert.deepEqual(s.state, before, label);
  }
});

test('purge-now and verify print the speakers and the team, and neither stops a purge', async () => {
  const records = { speakers: 12, users: 2, siteTeam: 2, 'config/bootstrap': { adminEmails: ['a@example.org', 'b@example.org'], staffEmails: ['b@example.org'] } };
  const line = 'site content (does not stop a purge): speakers: 12; team: 2 accounts, 2 addresses with access';
  const s = setup({ protectedDatabase: true, clientDb: peopleDb(records) });
  assert.equal(await s.run('verify'), 1);
  assert.deepEqual(s.logs.filter((item) => item.startsWith('site content')), [line]);
  assert.doesNotMatch(s.logs.join(' '), /@/, 'counts only, no address');
  s.logs.length = 0;
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
  assert.equal(s.logs[0], line, 'before anything is stopped');
  assert.equal(s.logs.filter((item) => item.startsWith('site content')).length, 1);

  const unread = setup({ protectedDatabase: true, clientDb: peopleDb({ speakers: new Error('PERMISSION_DENIED') }) });
  assert.equal(await unread.run('purge', true), 0, unread.logs.join('\n'));
  assert.equal(unread.logs[0], 'site content (does not stop a purge): cannot count the speakers and the team');
});

test('purge-now never counts or changes a protected site without the exact site name', async () => {
  const s = setup({ protectedDatabase: true });
  assert.equal(await s.run('purge', true, 'shows'), 1);
  assert.equal(s.calls.length, 0);
  assert.equal(s.state.database, true);
});

test('a person who arrives at any point of the purge keeps the database, and protection ends up on', async () => {
  for (const arrival of [2, 3, 4]) {
    const options = { protectedDatabase: true, clientDb: peopleDb({ event_signups: (pass) => (pass >= arrival ? 1 : 0) }) };
    const s = setup(options);
    assert.equal(await s.run('purge', true), 1, arrival);
    assert.ok(s.logs.some((line) => line.includes('delete protection stays on: the site is not empty (sign-ups: 1)')), arrival);
    assert.equal(s.calls.some((c) => c.host === 'firestore.googleapis.com' && c.method === 'DELETE'), false, arrival);
    assert.equal(options.protectedDatabase, true, arrival);
    if (arrival === 2) {
      assert.equal(s.state.buckets.size, 1, 'the files of a person who arrived before the site was off stay');
      assert.ok(s.state.server && s.state.endpoints.some((hook) => hook.id === 'we_own'));
    }
    assert.equal(s.state.project.state, 'ACTIVE', arrival);
  }
});

test('an error after the site is off says so, and names the next run', async () => {
  const off = /The site is off: .*Run Decommission client again with purge-now and the same confirm_site/;
  const s = setup({ protectedDatabase: true });
  const domain = `DELETE firebasehosting.googleapis.com/v1beta1/projects/${PROJECT}/sites/${SITE}/customDomains/${DOMAIN}`;
  s.failures.set(domain, 400);
  assert.equal(await s.run('purge', true), 1);
  assert.match(s.logs.at(-1), /custom-domain: .*HTTP 400/);
  assert.match(s.logs.at(-1), off);
  s.failures.clear();
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));

  const serving = setup({ protectedDatabase: true });
  serving.failures.set(`POST firebasehosting.googleapis.com/v1beta1/sites/${SITE}/releases`, 400);
  assert.equal(await serving.run('purge', true), 1);
  assert.match(serving.logs.at(-1), /disable Hosting: HTTP 400$/, 'a site that still serves is not called off');

  const lost = setup({ protectedDatabase: true });
  const { fetch: answered } = lost.deps;
  lost.deps.fetch = async (raw, init) => {
    const response = await answered(raw, init);
    if (init?.body?.includes('SITE_DISABLE')) throw new Error('socket closed');
    return response;
  };
  assert.equal(await lost.run('purge', true), 0, 'a lost answer is settled by the release');

  const stuck = setup({ protectedDatabase: true, state: { functionsStay: true } });
  assert.equal(await stuck.run('purge', true), 1);
  assert.match(stuck.logs.at(-1), off);
  // A retry that is refused before its first step says it too.
  assert.equal(await stuck.run('purge'), 1);
  assert.match(stuck.logs.at(-1), off);
});

test('cancel-purge gives back a site that got a person after it was off, with every record', async () => {
  const records = { event_signups: (pass) => (pass >= 2 ? 1 : 0) };
  const options = { protectedDatabase: true, clientDb: peopleDb(records), state: { oldReleases: [{ type: 'DEPLOY', version: { name: VERSION } }] } };
  const s = setup(options);
  assert.equal(await s.run('purge', true), 1);
  assert.match(s.logs.at(-1), /not empty \(sign-ups: 1\).*The site is off: .*with cancel-purge and the same confirm_site/);
  assert.doesNotMatch(s.logs.at(-1), /again with purge-now/, 'the same run cannot help');
  const kept = structuredClone(s.state);
  const since = s.calls.length;

  assert.equal(await s.run('cancel-purge', false, 'shows'), 1);
  assert.equal(s.calls.length, since, 'a wrong site name reads and changes nothing');
  assert.equal(await s.run('cancel-purge', false, 'show'), 0, s.logs.join('\n'));
  assert.deepEqual(s.state, kept, 'nothing is deleted');
  assert.equal(options.protectedDatabase, true);
  assert.equal(s.db.read('console_deleted_sites/a1'), undefined);
  const app = s.db.read('applications/a1');
  assert.equal(app.status, 'archived');
  assert.equal(app.archive.versionName, VERSION);
  assert.equal(app.purgeAfter.getTime(), NOW + RECOVERY_MS);

  assert.equal(await s.run('restore'), 0, s.logs.join('\n'));
  assert.equal(s.db.read('applications/a1').status, 'ready');
  assert.equal(s.state.release.type, 'DEPLOY');
});

test('cancel-purge deletes the functions that a stopped run left, so the next deploy brings all of them back', async () => {
  const s = setup({ protectedDatabase: true, state: { functionsStay: true } });
  assert.equal(await s.run('purge', true), 1);
  s.state.functions.pop();
  assert.equal(await s.run('cancel-purge', false, 'show'), 1);
  assert.ok(s.db.read('console_deleted_sites/a1'), 'the purge stays open while a function remains');
  s.state.functionsStay = false;
  assert.equal(await s.run('cancel-purge', false, 'show'), 0, s.logs.join('\n'));
  assert.equal(s.state.functions.length, 0);
});

test('cancel-purge after a deletion step keeps the purge, the database and the count rule', async () => {
  const records = { tickets: (pass) => (pass >= 3 ? 1 : 0) };
  const options = { protectedDatabase: true, clientDb: peopleDb(records) };
  const s = setup(options);
  assert.equal(await s.run('purge', true), 1);
  assert.match(s.logs.at(-1), /database: .*not empty \(attendees: 1\).*cancel-purge/);
  options.protectedDatabase = false;
  assert.equal(await s.run('cancel-purge', false, 'show'), 0, s.logs.join('\n'));
  assert.equal(options.protectedDatabase, true, 'protection ends up on');
  const tomb = s.db.read('console_deleted_sites/a1');
  assert.equal(tomb.emptySiteOnly, false);
  assert.ok(tomb.stepsCompleted.includes('buckets'));
  assert.equal(await s.run('restore'), 1);

  assert.equal(await s.run('purge', true), 1, 'purge-now still refuses the site while protection is on');
  assert.match(s.logs.at(-1), /the site is not empty \(attendees: 1\).*turn delete protection off by hand/);
  assert.doesNotMatch(s.logs.at(-1), /cancel-purge/, 'it would refuse');
  assert.equal(s.state.database, true);
  // The documented manual step for a site with people.
  options.protectedDatabase = false;
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
  assert.equal(s.state.database, false);
});

test('cancel-purge never restores from a deletion record that does not say whether a step has run', async () => {
  const tomb = { resources: RESOURCES, stepsCompleted: [], emptySiteOnly: true, siteOff: true, purgeStartedAt: new Date(NOW) };
  const s = archived({ protectedDatabase: true, seed: { 'console_deleted_sites/a1': tomb } });
  assert.equal(await s.run('cancel-purge', false, 'show'), 0, s.logs.join('\n'));
  assert.equal(s.db.read('console_deleted_sites/a1').emptySiteOnly, false);
  assert.equal(await s.run('restore'), 1);
});

test('cancel-purge refuses a site without an open purge of an empty site', async () => {
  const tomb = { resources: RESOURCES, stepsCompleted: [], purgeStartedAt: new Date(NOW) };
  for (const s of [setup(), archived(), archived({ seed: { 'console_deleted_sites/a1': tomb } })]) {
    assert.equal(await s.run('cancel-purge', false, 'show'), 1);
    assert.match(s.logs.at(-1), /no purge of an empty site is open/);
    assert.equal(mutations(s).length, 0);
  }
  const gone = setup({ protectedDatabase: true, state: { functionsStay: true } });
  assert.equal(await gone.run('purge', true), 1);
  gone.state.database = false;
  assert.equal(await gone.run('cancel-purge', false, 'show'), 1);
  assert.match(gone.logs.at(-1), /the database is already deleted/);
});

test('cancel-purge retires the route that the purge removed, and only such a route', async () => {
  for (const [before, after] of [['published', 'retired'], ['retired', 'retired'], ['removed', 'removed']]) {
    const { routeMaps } = fakeRouteMap();
    const s = setup({ protectedDatabase: true, clientDb: peopleDb({ tickets: (pass) => (pass >= 2 ? 1 : 0) }), routeMaps, seed: {
      'console_event_mounts/a1': { host: DOMAIN, mount: '/first', appId: 'a1', publicBase: `https://${DOMAIN}/first/`,
        projectId: PROJECT, hostingOrigin: `https://${SITE}.web.app`, state: before },
      [`console_client_hosts/${DOMAIN}`]: { host: DOMAIN, revision: 2 },
    } });
    assert.equal(await s.run('purge', true), 1, before);
    assert.equal(s.db.read('console_event_mounts/a1').state, 'removed', before);
    assert.equal(await s.run('cancel-purge', false, 'show'), 0, `${before}: ${s.logs.join('\n')}`);
    assert.equal(s.db.read('console_event_mounts/a1').state, after, before);
  }
});

// Collections that purge-now does not count. Before you add a name, ask: can a
// person outside the site team cause a record here without a record in a
// counted collection? If yes, add it to PEOPLE_RECORDS instead.
const NOT_COUNTED = {
  'content that the site team manages, and its history': `
    announcements announcements_public announcement_messages announcement_sends cmsContent cmsContentSectionLocks cmsContent_drafts
    cmsEvents cmsEvents_drafts cmsMeta cmsOrganizations cmsOrganizations_drafts cmsPages cmsPages_drafts cmsPublishQueue
    cmsSchedule cmsSchedule_drafts cmsTimeline cmsTimeline_drafts cmsUpdates cmsUpdates_deleted cmsUpdates_drafts
    cmsVersionHistory config edit_holds email_templates event_private live_updates media_assets media_captions
    record_imports reminder_schedules reminder_schedule_runs web_address change_request_settings session_pitch_settings
    invoice_settings ticket_catalog ticket_access_policies ticket_promo_codes`,
  'speakers, whom the site team adds or invites; the runbook says to read them first': `
    speakers speakers_public speaker_invites speaker_logistics speaker_reminders speaker_slugs session_confirmations
    session_materials session_materials_public`,
  'needs a signed-in account, which counts': `
    bookmarks sessionBookmarks sessionNotes sessionReactions calendar_addresses custom_badge_blocks custom_badge_decisions
    custom_badge_reports notifications organization_edit_requests organization_representatives profile_photo_uploads
    request_screenshots schedule_shares social_posts social_reports users_public`,
  'belongs to a ticket, an order, a sign-up or an invoice, which counts': `
    event_signup_totals invoice_counters ticket_access_grants ticket_answers ticket_answer_holds ticket_inventory
    ticket_webhook_deliveries`,
  'limits, logs and other service records': `
    admin_logs admin_mail_limits auth_challenges auth_rate_limits auth_send_ceiling change_request_rate_limits
    client_error_rate_limits contact_rate_limits custom_badge_report_rate_limits email_claims email_suppressions
    event_email_rate_limits event_signup_rate_limits feedback_rate_limits reminder_ledger request_replays
    retention_notices sent_emails session_pitch_rate_limits social_post_rate_limits speaker_photo_cleanup speaker_photo_upload_budgets
    system_errors system_error_counts ticketLookupBudgets unsubscribe_rate_limits web_vitals_daily`,
};

test('every collection of a site is counted before a purge, or has a reason not to be', () => {
  const read = (folder) => {
    const root = path.join(__dirname, '..', folder);
    return fs.readdirSync(root, { recursive: true })
      .filter((file) => file.endsWith('.cjs') && !/(test|fixtures?|fakes?)\.cjs$/i.test(file))
      .map((file) => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
  };
  const source = read('functions/src');
  const constants = `${source}\n${read('packages/shared/src')}`;
  const rules = fs.readFileSync(path.join(__dirname, '../firestore.rules'), 'utf8');
  const names = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);
  const used = new Set([
    ...names(rules, /match \/(\w+)\/\{/g),
    ...names(source, /\.collection(?:Group)?\(\s*['"`](\w+)['"`]/g),
    ...names(source, /\.doc\(\s*['"`](\w+)\//g),
  ]);
  used.delete('databases'); // The root of the rules file.
  // A collection can also be named by a constant, sometimes under a second name.
  const values = (constant, seen = new Set()) => {
    if (seen.has(constant)) return [];
    seen.add(constant);
    const following = (pattern) => names(constants, new RegExp(pattern, 'g')).flatMap((name) => values(name, seen));
    return [
      ...names(constants, new RegExp(`\\b${constant}\\s*[=:]\\s*['"\`](\\w+)['"\`]`, 'g')),
      ...following(`\\b${constant}\\s*[=:]\\s*(?:\\w+\\.)?([A-Z][A-Z_]+)\\b`), // X = OTHER, X: OTHER
      ...following(`\\b([A-Z][A-Z_]+):\\s*${constant}\\b`), // { OTHER: X } = require(...)
    ];
  };
  const unread = [];
  for (const constant of new Set(names(source, /\.collection(?:Group)?\(\s*(?:\w+\.)?([A-Z][A-Z_]+)\s*\)/g))) {
    const found = values(constant);
    // `${X}_drafts` holds the site team's drafts of X.
    if (!found.length && !new RegExp(`\\b${constant} = \`\\$\\{[A-Z_]+\\}_drafts\``).test(source)) unread.push(constant);
    for (const name of found) used.add(name);
  }
  const listed = [...Object.values(PEOPLE_RECORDS).flat(), ...Object.values(NOT_COUNTED).flatMap((text) => text.trim().split(/\s+/))];
  assert.deepEqual(unread, [], 'the test cannot read the name behind these constants');
  assert.deepEqual([...used].filter((name) => !listed.includes(name)), [], 'add each new collection to PEOPLE_RECORDS or to NOT_COUNTED');
  assert.deepEqual(listed.filter((name) => !used.has(name)), [], 'the site no longer uses these collections');
  assert.equal(new Set(listed).size, listed.length, 'a collection is on both lists');
});

test('no function of a site can run longer than the wait before the last count', () => {
  const root = path.join(__dirname, '../functions/src');
  const seconds = fs.readdirSync(root, { recursive: true }).filter((file) => file.endsWith('.cjs') && !file.endsWith('.test.cjs'))
    .flatMap((file) => {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      return [...source.matchAll(/timeoutSeconds:\s*([\w.]+)/g)].map(([, value]) => {
        const number = Number(value) || Number(source.match(new RegExp(`const ${value} = (\\d+);`))?.[1]);
        assert.ok(number, `${file}: cannot read timeoutSeconds ${value}`);
        return number;
      });
    });
  assert.equal(Math.max(...seconds), 540, 'change FUNCTION_DRAIN_MS with the longest timeout');
});

test('the database stays while a function of the site may still run', async () => {
  for (const [state, reason] of [[{ functionsStay: true }, 'a function of the site remains'], [{ unreachable: true }, 'the list is incomplete']]) {
    const options = { protectedDatabase: true, state };
    const s = setup(options);
    assert.equal(await s.run('purge', true), 1, reason);
    assert.ok(s.logs.some((line) => line.includes(reason)), reason);
    assert.equal(options.protectedDatabase, true, reason);
    assert.equal(s.state.database, true, reason);
  }
});

test('a failed database deletion turns protection on again, and every retry counts again', async () => {
  const records = {};
  const options = { protectedDatabase: true, clientDb: peopleDb(records) };
  const s = setup(options);
  const remove = `DELETE firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)`;
  s.failures.set(remove, 400);
  assert.equal(await s.run('purge', true), 1);
  assert.equal(options.protectedDatabase, true);
  assert.equal(s.db.read('console_deleted_sites/a1').emptySiteOnly, true);
  s.failures.clear();
  assert.equal(await s.run('purge'), 1, 'the scheduled purge still refuses a protected database');
  assert.equal(s.state.database, true);

  // Even with protection off, a purge that began on an empty site needs an empty site.
  options.protectedDatabase = false;
  records.tickets = 1;
  assert.equal(await s.run('purge'), 1);
  assert.ok(s.logs.at(-1).includes('the site is not empty (attendees: 1)'));
  assert.equal(s.state.database, true);
  records.tickets = 0;
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
  assert.equal(s.state.database, false);
});

test('the database stays when the delete protection change cannot be confirmed', async () => {
  const s = setup({ protectedDatabase: true, protectionStays: true });
  assert.equal(await s.run('purge', true), 1);
  assert.ok(s.logs.some((line) => line.includes('delete protection change is unconfirmed')));
  assert.equal(s.state.database, true);
});

test('a failed restore of delete protection is reported', async () => {
  const options = { protectedDatabase: true };
  const s = setup(options);
  const base = `firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)`;
  s.failures.set(`DELETE ${base}`, 400);
  const { fetch } = s.deps;
  s.deps.fetch = async (raw, init) => {
    const response = await fetch(raw, init);
    if (init?.method === 'DELETE') s.failures.set(`PATCH ${base}`, 403);
    return response;
  };
  assert.equal(await s.run('purge', true), 1);
  assert.ok(s.logs.some((line) => line.includes('delete protection may be off')));
});

test('purge-due selects only expired archives and continues after a failed application', async () => {
  const s = archived({ seed: {
    'applications/not-due': { status: 'archived', purgeAfter: new Date(NOW + 1000) },
    'applications/bad': { status: 'archived', purgeAfter: new Date(NOW - 1), answers: {} },
    'applications/draft': { status: 'draft', purgeAfter: new Date(NOW - 1) },
  } });
  assert.deepEqual((await dueApplications(s.deps)).sort(), ['a1', 'bad']);
  assert.equal(await purgeDue({ deps: s.deps }), 1);
  assert.equal(s.db.read('applications/a1'), undefined);
  assert.ok(s.db.read('applications/not-due'));
  assert.ok(s.db.read('applications/draft'));
});

test('CLI validates ids, exactly one mode, and the --now restriction before constructing dependencies', async () => {
  for (const argv of [[], ['--purge'], ['--application', '../x', '--purge'], ['--application', 'a1', '--archive', '--now'], ['--application', 'a1', '--archive', '--purge'], ['--verify', '--application', 'a1', '--list']]) {
    assert.equal(parseArgs(argv), null);
    assert.equal(await main(argv, ENV, () => { throw new Error('must not construct dependencies'); }), 2);
  }
  assert.equal(parseArgs(['--application', 'a1', '--purge', '--now']), null);
  assert.equal(parseArgs(['--application', 'a1', '--purge', '--now', '--confirm-site', 'show']).confirmSite, 'show');
  const s = archived();
  assert.equal(await main(['--purge-due', '--list'], ENV, () => s.deps), 0);
  assert.deepEqual(JSON.parse(s.logs.at(-1)), ['a1']);
  assert.equal(s.db.writes.length, 0);
});

test('archive resumes after a lost disable response without losing its recovery version or extending the deadline', async () => {
  const s = setup();
  const fetch = s.deps.fetch;
  let loseResponse = true;
  s.deps.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (loseResponse && init.method === 'POST' && new URL(url).pathname.endsWith('/releases')) { loseResponse = false; throw new Error('lost response'); }
    return response;
  };
  assert.equal(await s.run('archive'), 1);
  assert.equal(s.state.release.type, 'SITE_DISABLE');
  assert.equal(s.db.read('applications/a1').archive.pending, true);
  s.state.clock += 60000;
  assert.equal(await s.run('archive'), 0);
  assert.equal(s.db.read('applications/a1').purgeAfter.getTime(), NOW + RECOVERY_MS);
  assert.equal(s.db.read('applications/a1').archive.versionName, VERSION);
  assert.equal(mutations(s).length, 1);
  assert.equal(await s.run('restore'), 0);
  assert.equal(s.state.release.version.name, VERSION);
});

test('a restore started in time blocks purge and can finish after a lost response and the deadline', async () => {
  const s = archived({ app: { purgeAfter: new Date(NOW + 1000) } });
  const fetch = s.deps.fetch;
  let loseResponse = true;
  s.deps.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (loseResponse && init.method === 'POST' && new URL(url).pathname.endsWith('/releases')) { loseResponse = false; throw new Error('lost response'); }
    return response;
  };
  assert.equal(await s.run('restore'), 1);
  assert.equal(s.db.read('applications/a1').archive.restoring, true);
  s.state.clock += 2000;
  const count = mutations(s).length;
  assert.equal(await s.run('purge'), 1);
  assert.equal(mutations(s).length, count);
  assert.equal(await s.run('restore'), 0);
  assert.equal(s.db.read('applications/a1').status, 'ready');
  assert.equal(mutations(s).length, count);
});

test('archive finds the last serving version when the latest release already disabled Hosting', async () => {
  const s = setup({ state: { release: { type: 'SITE_DISABLE' }, oldReleases: [{ type: 'DEPLOY', version: { name: VERSION } }] } });
  assert.equal(await s.run('archive'), 0);
  assert.equal(s.db.read('applications/a1').archive.versionName, VERSION);
  assert.equal(await s.run('restore'), 0);
  assert.equal(s.state.release.version.name, VERSION);
});

test('a tombstone created after restore loads the application still blocks its Hosting call', async () => {
  const s = archived({ app: { purgeAfter: new Date(NOW + 1000) } });
  const transaction = s.db.runTransaction;
  s.db.runTransaction = async (work) => {
    await s.db.collection('console_deleted_sites').doc('a1').set({ resources: RESOURCES, stepsCompleted: [] });
    return transaction(work);
  };
  assert.equal(await s.run('restore'), 1);
  assert.equal(s.state.release.type, 'SITE_DISABLE');
  assert.equal(mutations(s).length, 0);
});

test('purge follows paginated object and Stripe lists and finds an environment owner on page two', async () => {
  const variables = Array.from({ length: 30 }, (_, i) => ({ name: `SETTING_${i}`, value: 'fixture' }));
  const s = archived({ paginate: true, state: { variables: [...variables, { name: 'EVENTRUNNER_REQUEST_ID', value: 'a1' }] } });
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.ok(s.calls.some((c) => c.query.get('pageToken') === '1'));
  assert.ok(s.calls.some((c) => c.query.get('starting_after') === 'we_own'));
  assert.ok(s.calls.some((c) => c.host === 'api.github.com' && c.query.get('page') === '2'));
  assert.deepEqual(s.state.endpoints.map((h) => h.id), ['we_other']);
});

test('purge refuses a saved bucket from another project', async () => {
  const s = archived({ bucketProjectNumber: '999' });
  assert.equal(await s.run('purge'), 1);
  assert.equal(s.state.buckets.size, 1);
  assert.ok(s.logs.some((line) => line.includes('bucket ownership')));
});

test('a failed secret deletion stops before data deletion and can be retried', async () => {
  const s = archived();
  s.secrets.failDelete = true;
  assert.equal(await s.run('purge'), 1);
  assert.equal(s.state.buckets.size, 1);
  assert.equal(s.state.database, true);
  assert.ok(s.db.read('applications/a1'));
  s.secrets.failDelete = false;
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
});

test('verification discovers old Postmark resources without writing an inventory', async () => {
  const s = setup({ build: { resources: undefined }, app: { review: { settings: { projectId: PROJECT, region: 'us-central1', environment: 'show', gcpFolder: 'folders/123456' } } } });
  assert.equal(await s.run('verify'), 1);
  assert.equal(report(s).checks['mail:servers'].state, 'present');
  assert.equal(report(s).checks['mail:domains'].state, 'present');
  assert.equal(report(s).checks.discovery.state, 'unknown', 'unknown legacy certificate proof is reported');
  assert.equal(s.db.writes.length, 0);
  assert.equal(mutations(s).length, 0);
});

test('an unproven old certificate record stops purge before any provider deletion and leaves the inventory repairable', async () => {
  const s = archived({ build: { resources: { ...RESOURCES, dnsRecords: [], dnsInventoryComplete: false } } });
  assert.equal(await s.run('purge'), 1);
  assert.equal(mutations(s).length, 0);
  assert.equal(s.db.read('console_deleted_sites/a1'), undefined);
  assert.ok(s.logs.some((line) => line.includes('DNS inventory')));
  await s.db.collection('console_builds').doc('a1').update({ resources: { ...RESOURCES, dnsInventoryComplete: true } });
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
});

test('scoped purge-due rechecks the selected application after waiting for its concurrency group', async () => {
  const s = archived();
  assert.equal(await purgeDue({ deps: s.deps, appId: 'other' }), 0);
  assert.equal(mutations(s).length, 0);
  await s.db.collection('applications').doc('a1').update({ purgeAfter: new Date(NOW + 1000) });
  assert.equal(await purgeDue({ deps: s.deps, appId: 'a1' }), 0);
  assert.equal(mutations(s).length, 0);
});

test('Eventbrite cleanup pairs the deployed token with its installed organization after a console reconnect', async () => {
  const s = archived({
    provider: 'eventbrite',
    build: { ticketsKey: JSON.stringify(['eventbrite', 'token-version', 'hook-version', {}, 'org-fixture']) },
    seed: { 'console_connections/a1': { eventbrite: { eventOrganizationId: 'new-org' } } },
  });
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.deepEqual(s.state.ebHooks.map((h) => h.id), ['eb_other']);
  assert.ok(!s.calls.some((c) => c.p.includes('/organizations/new-org/')));
  assert.equal(await s.run('verify'), 0, s.logs.join('\n'));
  assert.equal(report(s).checks['ticket-webhooks'].state, 'absent');
  assert.ok(!JSON.stringify(s.db.read('console_deleted_sites/a1')).includes('org-fixture'));
});

test('tombstone verification uses the completed ticket checkpoint after tokens are deleted', async () => {
  const s = archived();
  assert.equal(await s.run('purge'), 0);
  s.clientSecrets.store.clear();
  s.deps.clientSecrets = () => { throw new Error('deleted project cannot read secrets'); };
  const count = s.calls.length;
  const writes = s.db.writes.length;
  assert.equal(await s.run('verify'), 0, s.logs.join('\n'));
  assert.equal(report(s).checks['ticket-webhooks'].state, 'absent');
  assert.equal(report(s).checks['ticket-webhooks'].evidence, 'completed-step');
  assert.ok(!s.calls.slice(count).some((c) => c.host === 'api.stripe.com'));
  assert.equal(s.db.writes.length, writes);
});

test('legacy Postmark verification records need builder ownership proof before deletion', async () => {
  const s = archived({
    build: { resources: { ...RESOURCES, dnsRecords: [], dnsInventoryComplete: false } },
    state: { domain: { ID: 20, Name: DOMAIN, DKIMHost: `fixture._domainkey.${DOMAIN}`, ReturnPathDomain: `pm-bounces.${DOMAIN}` } },
  });
  s.state.dns = s.state.dns.filter((r) => !r.name.startsWith('_acme-challenge.'));
  assert.equal(await s.run('purge'), 1);
  assert.equal(mutations(s).length, 0);
  assert.equal(s.state.server.ID, 10);
  assert.ok(s.state.dns.some((r) => r.id === 'proof2'));
});

test('malformed successful provider responses do not expose their text in logs or records', async () => {
  const s = archived();
  const fetch = s.deps.fetch;
  s.deps.fetch = (url, init) => new URL(url).host === 'api.postmarkapp.com'
    ? Promise.resolve(new Response('private-response-fixture', { status: 200 })) : fetch(url, init);
  assert.equal(await s.run('purge'), 1);
  assert.ok(s.logs.some((line) => line.includes('invalid JSON answer')));
  assert.ok(!s.logs.join('\n').includes('private-response-fixture'));
  assert.ok(!JSON.stringify(s.db.read('console_builds/a1')).includes('private-response-fixture'));
});

test('purge-now requires the exact application site name on every status and on tombstone retries', async () => {
  for (const status of ['draft', 'ready', 'launched', 'archived', 'declined', 'withdrawn', 'building-failed']) {
    for (const confirmation of ['', 'other', 'Show', DOMAIN]) {
      const s = archived({ app: { status } });
      assert.equal(await s.run('purge', true, confirmation), 1, `${status}: ${confirmation}`);
      assert.match(s.logs.at(-1), /confirmation/);
      assert.equal(mutations(s).length, 0);
      assert.equal(s.db.read('console_deleted_sites/a1'), undefined);
    }
  }
  for (const status of ['approved', 'building']) {
    const s = setup({ app: { status }, build: { state: 'running', startedAt: new Date(NOW) } });
    assert.equal(await s.run('purge', true), 1);
    assert.equal(mutations(s).length, 0);
  }
  const s = archived();
  assert.equal(await s.run('purge'), 0);
  assert.equal(await s.run('purge', true, 'other'), 1);
  assert.equal(await s.run('purge', true), 0);
});

test('confirmed purge-now accepts a closed unbuilt application without touching a same-name hand-built site', async () => {
  for (const [noBuild, resources] of [[true, undefined], [false, undefined], [false, {}]]) {
    const s = setup({
      noBuild,
      app: { status: 'withdrawn', answers: { webAddress: { name: 'nclocal' } } },
      build: { state: 'failed', resources, stripeEndpointId: null, environmentClaim: null },
      seed: { 'console_config/settings': { region: 'us-central1', gcpFolder: 'folders/123456' } },
      state: { project: null, server: { ID: 10, Name: 'nclocal' }, domain: { ID: 20, Name: 'nclocal.eventrunner.org' } },
    });
    const fetch = s.deps.fetch;
    s.state.dns = s.state.dns.map((record) => ({ ...record, name: record.name.replace(DOMAIN, 'nclocal.eventrunner.org') }));
    s.deps.fetch = (url, init) => new URL(url).host === 'cloudresourcemanager.googleapis.com'
      ? Promise.resolve(answer({}, 404)) : fetch(url, init);
    assert.equal(await s.run('verify'), 1, 'only console records remain in scope');
    assert.equal(report(s).checks['mail:servers'].state, 'skipped');
    assert.equal(s.db.writes.length, 0);
    assert.equal(await s.run('purge', true, 'nclocal'), 0, s.logs.join('\n'));
    assert.equal(s.state.server.ID, 10);
    assert.equal(s.state.domain.ID, 20);
    assert.equal(s.state.environment, true);
    assert.equal(s.state.dns.length, 7);
    assert.ok(!s.calls.some((c) => ['api.postmarkapp.com', 'api.cloudflare.com', 'api.github.com'].includes(c.host)));
    for (const id of ['mail:servers', 'mail:domains', 'dns', 'environment']) {
      assert.equal(report(s).checks[id].state, 'skipped', id);
    }
    assert.ok(s.logs.some((line) => /skip.*ownership proof/.test(line)));
    assert.ok(s.db.read('console_deleted_sites/a1').verifiedAt);
    assert.equal(await s.run('purge'), 0, 'a retry must not promote a derived name into proof');
    assert.ok(!s.calls.some((c) => ['api.postmarkapp.com', 'api.cloudflare.com', 'api.github.com'].includes(c.host)));
  }
});

test('empty resources derive the site identity and require a matching project owner before adoption', async () => {
  for (const wrongOwner of [false, true]) {
    const s = archived({
      build: { resources: {} },
      seed: { 'console_config/settings': { region: 'us-central1', gcpFolder: 'folders/123456' } },
      state: { dns: [] },
    });
    if (wrongOwner) s.state.project.labels = {};
    assert.equal(await s.run('purge'), wrongOwner ? 1 : 0, s.logs.join('\n'));
    if (wrongOwner) {
      assert.match(s.logs.at(-1), /ownership/);
      assert.equal(mutations(s).length, 0);
    } else {
      assert.equal(s.state.server, null);
      assert.equal(s.state.domain, null);
      assert.equal(s.db.read('console_deleted_sites/a1').resources.projectId, PROJECT);
    }
  }
});

test('saved mail and Environment identities remain usable after the project is gone without adopting replacements', async () => {
  const s = archived({ state: { project: null, server: { ID: 11, Name: 'show' }, domain: { ID: 21, Name: DOMAIN } } });
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.equal(s.state.server.ID, 11);
  assert.equal(s.state.domain.ID, 21);
  assert.equal(s.state.environment, false);
  assert.ok(!mutations(s).some((c) => c.host === 'api.postmarkapp.com'));
});

test('a saved server id does not authorize a same-name sender domain or Environment', async () => {
  const s = archived({
    build: { environmentClaim: null, resources: { ...RESOURCES, postmarkDomainId: null, githubEnvironment: null, dnsRecords: [] } },
    state: { project: null },
  });
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.equal(s.state.server, null);
  assert.equal(s.state.domain.ID, 20);
  assert.equal(s.state.environment, true);
  assert.equal(s.state.dns.length, 7);
  assert.ok(!s.calls.some((c) => c.host === 'api.postmarkapp.com' && c.p.startsWith('/domains')));
  assert.ok(!s.calls.some((c) => ['api.github.com', 'api.cloudflare.com'].includes(c.host)));
});

test('DNS deletion matches saved id, type, name and content and preserves other records at the same name', async () => {
  const s = archived();
  s.state.dns.push(
    { id: 'extra-a', type: 'A', name: DOMAIN, content: '192.0.2.99' },
    { id: 'extra-mx', type: 'MX', name: DOMAIN, content: 'mail.example.org' },
    { id: 'replacement', type: 'A', name: DOMAIN, content: '192.0.2.1' },
    { id: 'other-type', type: 'TXT', name: DOMAIN, content: '192.0.2.1' },
  );
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.deepEqual(s.state.dns.map((r) => r.id), ['other', 'child', 'other-proof', 'extra-a', 'extra-mx', 'replacement', 'other-type']);
  assert.ok(!s.state.dns.some((r) => r.id === 'address'));
});

test('DNS deletion preserves a saved id when its name, type or content changed', async () => {
  for (const patch of [{ name: 'other.eventrunner.org' }, { type: 'TXT' }, { content: '192.0.2.99' }]) {
    const s = archived();
    Object.assign(s.state.dns.find((r) => r.id === 'address'), patch);
    assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
    assert.ok(s.state.dns.some((r) => r.id === 'address'));
  }
});

test('deleted-project verification accepts child API 400 and 403 without requiring a ticket token', async () => {
  for (const projectState of ['DELETE_REQUESTED', 'gone']) {
    for (const status of [400, 403]) {
      const s = archived();
      const fetch = s.deps.fetch;
      s.deps.fetch = async (url, init) => {
        const u = new URL(url);
        const deleting = !s.state.project || s.state.project.state === 'DELETE_REQUESTED';
        if (deleting && /^(?:firebasehosting|storage|firestore|secretmanager)\.googleapis\.com$/.test(u.host) && !u.pathname.includes('/console-project/')) return answer({}, status);
        const response = await fetch(url, init);
        if (u.host === 'cloudresourcemanager.googleapis.com' && init.method === 'DELETE') {
          s.clientSecrets.store.clear();
          s.deps.clientSecrets = () => { throw new Error('deleted project cannot read secrets'); };
          if (projectState === 'gone') s.state.project = null;
        }
        return response;
      };
      assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
      assert.ok(s.db.read('console_deleted_sites/a1').verifiedAt, 'the first purge finishes with denied child APIs and no token');
      assert.equal(await s.run('verify'), 0, s.logs.join('\n'));
      for (const id of [`bucket:${BUCKET}`, 'buckets', 'database', 'hosting', 'custom-domain', 'client-secrets']) {
        assert.equal(report(s).checks[id].state, 'pending-project-deletion', `${projectState} ${status} ${id}`);
      }
      assert.ok(s.db.read('console_deleted_sites/a1').verifiedAt);
    }
  }
});

test('active-project 400 and 403 reads remain unknown during verification', async () => {
  for (const status of [400, 403]) {
    const s = archived();
    s.failures.set(`GET firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)`, status);
    assert.equal(await s.run('verify'), 1);
    assert.equal(report(s).checks.database.state, 'unknown');
    assert.equal(s.db.writes.length, 0);
  }
});

test('a completed project delete permits 400 and 403 project reads and persists verifiedAt', async () => {
  for (const status of [400, 403]) {
    const s = archived();
    const fetch = s.deps.fetch;
    s.deps.fetch = (url, init) => new URL(url).host === 'cloudresourcemanager.googleapis.com'
      && init.method === 'GET' && s.state.project.state === 'DELETE_REQUESTED'
      ? Promise.resolve(answer({}, status)) : fetch(url, init);
    assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
    assert.ok(s.db.read('console_deleted_sites/a1').verifiedAt);
    assert.equal(report(s).checks.project.state, 'pending-project-deletion');
    assert.equal(await s.run('verify'), 0, s.logs.join('\n'));
    assert.equal(report(s).checks.buckets.state, 'pending-project-deletion');
  }
});

test('a denied project read without a completed deletion is unknown and blocks purge', async () => {
  for (const status of [400, 403]) {
    const s = archived();
    s.failures.set(`GET cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`, status);
    assert.equal(await s.run('verify'), 1);
    assert.equal(report(s).checks.project.state, 'unknown');
    assert.equal(await s.run('purge'), 1);
    assert.equal(s.db.read('console_deleted_sites/a1'), undefined);
    assert.equal(mutations(s).length, 0);
  }
});

test('an incomplete ticket checkpoint still requires its account token', async () => {
  const s = archived({
    build: { stripeEndpointId: null },
    seed: { 'console_deleted_sites/a1': { resources: { ...RESOURCES, ticketProvider: 'stripe', ticketWebhookIds: ['we_own'] }, stepsCompleted: [] } },
  });
  s.clientSecrets.store.clear();
  s.secrets.store.clear();
  assert.equal(await s.run('verify'), 1);
  assert.equal(report(s).checks['ticket-webhooks'].state, 'unknown');
});

test('cancel-restore clears the claim on an archived app without extending the deadline or calling providers', async () => {
  const s = archived({ app: { archive: { previousStatus: 'ready', versionName: VERSION, pending: false, restoring: true } } });
  const before = s.db.read('applications/a1');
  assert.equal(await s.run('cancel-restore'), 0, s.logs.join('\n'));
  const after = s.db.read('applications/a1');
  assert.equal(after.status, 'archived');
  assert.equal(after.archive.restoring, false);
  assert.equal(after.archive.versionName, VERSION);
  assert.equal(after.purgeAfter.getTime(), before.purgeAfter.getTime());
  assert.equal(s.calls.length, 0);
  assert.equal(await s.run('cancel-restore'), 0);
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
});

test('cancel-restore refuses non-archived applications and a purge claim made after load', async () => {
  const live = setup();
  assert.equal(await live.run('cancel-restore'), 1);
  assert.equal(live.calls.length, 0);
  const s = archived({ app: { archive: { restoring: true } } });
  const transaction = s.db.runTransaction;
  s.db.runTransaction = async (work) => {
    await s.db.collection('console_deleted_sites').doc('a1').set({ resources: RESOURCES, stepsCompleted: [] });
    return transaction(work);
  };
  assert.equal(await s.run('cancel-restore'), 1);
  assert.equal(s.db.read('applications/a1').archive.restoring, true);
  assert.equal(s.calls.length, 0);
});

test('confirmed purge-now clears a stuck restore while unconfirmed purge keeps it', async () => {
  const s = archived({ app: { purgeAfter: new Date(NOW + 1000), archive: { previousStatus: 'ready', versionName: VERSION, restoring: true } } });
  assert.equal(await s.run('purge'), 1);
  assert.equal(await s.run('purge', true, ''), 1);
  assert.equal(s.db.read('applications/a1').archive.restoring, true);
  const fetch = s.deps.fetch;
  s.deps.fetch = (url, init) => {
    if (init.method === 'DELETE') assert.equal(s.db.read('applications/a1').archive.restoring, false);
    return fetch(url, init);
  };
  assert.equal(await s.run('purge', true), 0, s.logs.join('\n'));
  assert.equal(s.db.read('applications/a1'), undefined);
});

test('CLI accepts cancel-restore and refuses missing or misplaced site confirmations', async () => {
  assert.equal(parseArgs(['--application', 'a1', '--cancel-restore']).mode, 'cancel-restore');
  for (const argv of [
    ['--application', 'a1', '--purge', '--now'],
    ['--application', 'a1', '--purge', '--now', '--confirm-site'],
    ['--application', 'a1', '--archive', '--confirm-site', 'show'],
    ['--application', 'a1', '--purge', '--confirm-site', 'show'],
    ['--application', 'a1', '--purge', '--now', '--confirm-site', 'show', '--confirm-site', 'show'],
  ]) {
    assert.equal(parseArgs(argv), null);
    assert.equal(await main(argv, ENV, () => { throw new Error('must not construct dependencies'); }), 2);
  }
});

test("a purge removes the forwarding rule and the mail records of the site's own address, and no other site's", async () => {
  const mx = { id: 'mx1', type: 'MX', name: DOMAIN, content: 'route1.mx.cloudflare.net' };
  const rule = (id, value) => ({ id, matchers: [{ type: 'literal', field: 'to', value }] });
  const s = archived({
    build: { resources: { ...RESOURCES, mailAddress: `hello@${DOMAIN}`, dnsRecords: [...RESOURCES.dnsRecords, mx] } },
    state: { mailRules: [rule('ours', `hello@${DOMAIN}`), rule('theirs', 'hello@other.eventrunner.org')] },
  });
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.deepEqual(s.state.mailRules.map(({ id }) => id), ['theirs']);
  assert.ok(!s.state.dns.some((record) => record.type === 'MX'));
  const routing = s.calls.filter((call) => call.p.includes('/email/routing/dns'));
  assert.deepEqual(routing.map((call) => call.method), ['PATCH'], 'Email Routing is never turned off for the zone');
});

test('a purge finds mail records that the build added but never recorded', async () => {
  const mx = { id: 'mx1', type: 'MX', name: DOMAIN, content: 'route1.mx.cloudflare.net' };
  const s = archived({ build: { resources: { ...RESOURCES, mailAddress: `hello@${DOMAIN}` } }, state: { mailRules: [] } });
  s.state.dns.push(mx);
  assert.equal(await s.run('purge'), 0, s.logs.join('\n'));
  assert.ok(!s.state.dns.includes(mx));
  assert.deepEqual(s.state.dns.map((record) => record.id), ['other', 'child', 'other-proof']);
});
