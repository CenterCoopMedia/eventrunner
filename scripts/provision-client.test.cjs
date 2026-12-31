'use strict';

/**
 * The site builder against a fake cloud at the fetch level. The fake answers
 * as the rehearsal saw each service answer, so a wrong address, API version or
 * missing header fails the way it would on a real run. docs/DEPLOY_RUNBOOK.md
 * §12 lists what only a live run can prove.
 */

const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync } = require('node:crypto');
const test = require('node:test');
const { makeFakeDb, makeFakeSecrets } = require('../console/functions/src/fakes.cjs');
const { fakeMailer, quietLog } = require('../console/functions/src/testData.cjs');
const { ana, application, ops, seeded, NOW } = require('../console/functions/src/fakeReview.cjs');
const { consentEventMount, manageEventMount } = require('../console/functions/src/clientHostEnrollment.cjs');
const { fakeRouteMap } = require('../console/functions/src/fakeRouteMap.cjs');
const { validateDeployEnv } = require('../packages/shared/src/config/deploy.cjs');
const { resolveAdminTier } = require('../functions/src/core/auth.cjs');
const { acceptInvite, inviteMember, withdrawInvite } = require('../console/functions/src/invites.cjs');
const { changeMemberRole, removeMember } = require('../console/functions/src/members.cjs');
const { getTeam } = require('../console/functions/src/organizations.cjs');
const { ADDRESS_LOG_RULE, COMPUTE_ROLES, PUBLISHER_ROLES, SERVICES, STEPS, addressLogRule, brandingProblem, checkProvisionCapacity, connectStripe, connectStripeStopped, editorRemoval, guardProvisionAttempt, main, markStopped, parseArgs, provision, publisherCleanup, siteMail, syncAccess, syncEventMount, syncOwners, syncPublisher, syncTeams } = require('./provision-client.cjs');
const { PUBLISHER_POLICIES } = require('./lib/release-retention.cjs');
const { STEPS: DECOMMISSION_STEPS } = require('./decommission-client.cjs');
const { buildPlan, resolvePublisherEnv } = require('./publish-site.cjs');
const { indexName } = require('./firestore-indexes.cjs');
const { indexes: INDEX_SPECS } = require('../firestore.indexes.json');

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const PROJECT = 'er-nclocal-f55ff16f66f43360';
const NUMBER = '555000111';
const DOMAIN = 'nclocal.eventrunner.org';
const ACME_CHALLENGE = `_acme-challenge.${DOMAIN}`;
const COMPUTE = `${NUMBER}-compute@developer.gserviceaccount.com`;
const DEPLOY = `eventrunner-deploy@${PROJECT}.iam.gserviceaccount.com`;
const STRIPE_TOKEN = 'rk_live_fixture';
const TEST_TOKEN = 'rk_test_fixture';
const EVENTBRITE_TOKEN = 'eventbrite-fixture';
const ENV = {
  EVENT_SUPPORT_ADMIN_EMAILS: 'support-one@example.org,support-two@example.org',
  EVENT_PROJECT_OWNER_EMAILS: 'owner@example.org',
  EVENT_ALERT_EMAIL: 'alerts@example.org',
  CONSOLE_MAIL_FROM: 'console@example.org',
  CONSOLE_POSTMARK_TOKEN: 'console-mail',
  CONSOLE_PROJECT_ID: 'console-project',
  CONSOLE_PUBLIC_URL: 'https://console.example.org',
  CLOUDFLARE_API_TOKEN: 'cf-token',
  CLOUDFLARE_ZONE_ID: 'zone1',
  POSTMARK_ACCOUNT_TOKEN: 'pm-account',
  PROVISIONER_APP_ID: '7',
  PROVISIONER_APP_PRIVATE_KEY: privateKey,
  PROVISIONER_INSTALLATION_ID: '8',
  GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_REPOSITORY_ID: '100',
  GITHUB_REPOSITORY_OWNER_ID: '200',
  GITHUB_TOKEN: 'gh-run-token',
  GITHUB_RUN_ID: '42',
  GITHUB_SHA: 'a'.repeat(40),
  GOOGLE_CLOUD_QUOTA_PROJECT: 'console-project',
  GOOGLE_CLOUD_PROJECT: 'console-project',
  GCLOUD_PROJECT: 'console-project',
};

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
const done = (response = {}) => answer({ name: 'operations/x', done: true, response });

/** One stateful fake of every service the builder calls. */
function fakeCloud(options = {}) {
  const state = {
    clock: NOW,
    project: null,
    billing: '',
    services: new Set(),
    batches: [],
    firebase: false,
    firestore: null,
    indexes: new Map(),
    bucket: null,
    hostingChannel: { retainedReleaseCount: 10, labels: { test: 'unchanged' } },
    webApp: null,
    auth: null,
    policies: {},
    identities: [],
    accounts: new Set([COMPUTE, ...(options.noAppspot ? [] : [`${PROJECT}@appspot.gserviceaccount.com`])]),
    role: null,
    pool: false,
    provider: null,
    repository: options.repository || null,
    customDomain: null,
    dns: [],
    servers: [],
    streams: [{ ID: 'outbound', MessageStreamType: 'Transactional' }],
    webhooks: [],
    nextWebhookId: 1,
    inbound: { InboundHookUrl: '', InboundDomain: '', InboundSpamThreshold: 0, RawEmailEnabled: false },
    inboundRefusals: [],
    website: 404,
    direct: null,
    functionStatus: 405,
    nextDnsId: 0,
    mailDomain: null,
    endpoints: [...(options.endpoints || [])],
    stripeToken: options.stripeToken ?? STRIPE_TOKEN,
    liveConnect: options.liveConnect ?? !/^(?:sk|rk)_test_/.test(options.stripeToken ?? STRIPE_TOKEN),
    stripeAccountId: 'acct_1',
    eventbriteToken: options.eventbriteToken ?? EVENTBRITE_TOKEN,
    environment: null,
    branchRules: [],
    variables: {},
    environmentSecrets: {},
    runs: [],
    sourceRevision: ENV.GITHUB_SHA,
    compareStatus: 'behind',
    deployFailures: options.deployFailures || 0,
    policyRefusals: options.policyRefusals || 0,
    projectPermissionReadbacks: [...(options.projectPermissionReadbacks || [])],
    certNever: options.certNever || false,
    certPropagating: options.certPropagating || false,
    certState: options.certState || null,
    hostState: options.hostState || null,
    ownershipState: options.ownershipState || null,
    domainIssues: options.domainIssues || [],
    httpsServing: options.httpsServing ?? true,
    jobs: {},
    publisherRepository: null,
    auditConfigs: {},
    publisherVersions: [],
    cleanupLog: [],
    logRules: {},
    iamRefused: options.iamRefused || null,
  };
  const calls = [];
  const hasDns = (type, name) => state.dns.some((r) => r.type === type && r.name === name);

  function domainView() {
    const address = { type: 'CNAME', domainName: `${DOMAIN}.`, rdata: `${PROJECT}.web.app.`, requiredAction: 'ADD' };
    const proofs = (options.certProofs || ['cert-proof']).map((proof) => ({
      type: 'TXT', domainName: `${ACME_CHALLENGE}.`, rdata: `"${proof}"`,
      requiredAction: state.dns.some(({ type, name, content }) => type === 'TXT' && name === ACME_CHALLENGE && content === proof)
        ? 'NONE' : 'ADD',
    }));
    const live = !state.certNever && (hasDns('A', DOMAIN) || hasDns('CNAME', DOMAIN))
      && proofs.every(({ requiredAction }) => requiredAction === 'NONE');
    return {
      hostState: state.hostState || (live ? 'HOST_ACTIVE' : 'HOST_UNHOSTED'),
      ownershipState: state.ownershipState || 'OWNERSHIP_ACTIVE',
      issues: state.domainIssues,
      cert: {
        state: state.certState || (!live ? 'CERT_VALIDATING' : state.certPropagating ? 'CERT_PROPAGATING' : 'CERT_ACTIVE'),
        verification: { dns: { desired: live ? [] : [{ records: proofs }] } },
      },
      requiredDnsUpdates: { desired: live ? [] : [{ records: [address] }] },
    };
  }

  function googleRoute(url, method, body, headers) {
    const { pathname: p } = url;
    if (url.host === 'cloudfunctions.googleapis.com') {
      if (method === 'GET') return answer({ functions: state.functions });
      assert.equal(url.searchParams.get('updateMask'), 'serviceConfig.secretEnvironmentVariables');
      if (state.functionsRefused) return answer({ error: { message: 'refused' } }, 403);
      const fn = state.functions.find(({ name }) => p === `/v2/${name}`);
      fn.serviceConfig = { ...fn.serviceConfig, ...body.serviceConfig };
      return done(fn);
    }
    if (url.host === 'secretmanager.googleapis.com' && p.endsWith('/versions/latest')) {
      const version = state.secretVersions?.[p.split('/').at(-3)];
      return version ? answer({ name: p.replace(/latest$/, version) }) : answer({}, 404);
    }
    if (p.endsWith(':getIamPolicy')) {
      if (url.host === 'iam.googleapis.com' && body?.options) {
        return answer({ error: { message: 'options belongs in the query' } }, 400);
      }
      return answer({ version: 3, etag: 'e', bindings: state.policies[`${url.host}${p.replace(':getIamPolicy', '')}`] || [],
        ...(state.auditConfigs[p.replace(':getIamPolicy', '')] ? { auditConfigs: state.auditConfigs[p.replace(':getIamPolicy', '')] } : {}) });
    }
    if (p.endsWith(':setIamPolicy')) {
      // A caller without setIamPolicy on the resource, as an Editor is.
      if (state.iamRefused && p.includes(state.iamRefused)) {
        return answer({ error: { message: 'Permission denied on resource', status: 'PERMISSION_DENIED' } }, 403);
      }
      // Google refuses Owner for a user through setIamPolicy; it needs an accepted invitation.
      const before = state.policies[`${url.host}${p.replace(':setIamPolicy', '')}`] || [];
      const newOwner = (body.policy.bindings || []).some((b) => b.role === 'roles/owner'
        && b.members.some((m) => m.startsWith('user:') && !holds(before, 'roles/owner', m)));
      if (options.ownerRefused && newOwner) {
        return answer({ error: { message: 'User must accept an invitation to become an owner.', status: 'FAILED_PRECONDITION' } }, 400);
      }
      if (state.policyRefusals > 0) {
        state.policyRefusals -= 1;
        return answer({ error: { message: 'Service account does not exist.' } }, 400);
      }
      // Google writes only the masked fields, and ignores auditConfigs without a mask.
      const mask = (body.updateMask || 'bindings,etag').split(',');
      if (mask.includes('auditConfigs')) state.auditConfigs[p.replace(':setIamPolicy', '')] = body.policy.auditConfigs;
      if (!mask.includes('bindings')) return answer(body.policy);
      state.policies[`${url.host}${p.replace(':setIamPolicy', '')}`] = body.policy.bindings;
      return answer(body.policy);
    }
    if (p.endsWith(':generateServiceIdentity')) {
      state.identities.push(p.split('/').at(-1).replace(':generateServiceIdentity', ''));
      return done();
    }
    if (url.host === 'cloudresourcemanager.googleapis.com') {
      if (p === `/v3/projects/${PROJECT}:testIamPermissions` && method === 'POST') {
        const permissions = state.projectPermissionReadbacks.shift() ?? options.projectPermissions ?? body.permissions;
        if (permissions === 403) return answer({ error: { message: 'quota project permission is still propagating' } }, 403);
        return answer({ permissions });
      }
      if (method === 'POST') {
        state.project = { name: `projects/${NUMBER}`, projectId: body.projectId, parent: body.parent, labels: body.labels, state: 'ACTIVE' };
        return done();
      }
      return state.project ? answer(state.project) : answer({ error: { message: 'denied' } }, 403);
    }
    if (url.host === 'cloudbilling.googleapis.com') {
      if (method === 'PUT') state.billing = body.billingAccountName;
      return answer({ billingAccountName: state.billing });
    }
    if (url.host === 'serviceusage.googleapis.com') {
      const one = /^\/v1\/projects\/[^/]+\/services\/([a-z.]+)(:enable)?$/.exec(p);
      if (one) {
        if (one[2]) {
          state.services.add(one[1]);
          return done();
        }
        return answer({ name: p, state: state.services.has(one[1]) ? 'ENABLED' : 'DISABLED' });
      }
      if (p.endsWith(':batchEnable')) {
        if (body.serviceIds.length > 20) return answer({ error: { message: 'SU_MAX_BATCH_SIZE_EXCEEDED' } }, 400);
        state.batches.push(body.serviceIds);
        for (const name of body.serviceIds) state.services.add(name);
        // Google gives the default compute account Editor when Compute is turned on.
        if (body.serviceIds.some((id) => id === 'compute.googleapis.com')) {
          const key = `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`;
          state.policies[key] = [...(state.policies[key] || []), { role: 'roles/editor', members: [`serviceAccount:${COMPUTE}`] }];
        }
        return done();
      }
      return answer({ services: [...state.services].map((name) => ({ name: `projects/${NUMBER}/services/${name}`, config: { name } })) });
    }
    if (url.host === 'firebase.googleapis.com') {
      if (p.endsWith(':addFirebase')) {
        state.firebase = true;
        return done();
      }
      if (p.endsWith('/config')) return answer({ apiKey: 'web-key', authDomain: `${PROJECT}.firebaseapp.com`, projectId: PROJECT, storageBucket: `${PROJECT}.firebasestorage.app`, messagingSenderId: '9', appId: 'web-1' });
      if (p.endsWith('/webApps')) {
        if (method === 'POST') {
          state.webApp = { appId: 'web-1' };
          return done(state.webApp);
        }
        return answer({ apps: state.webApp ? [state.webApp] : [] });
      }
      return state.firebase ? answer({ projectId: PROJECT }) : answer({}, 404);
    }
    if (url.host === 'firestore.googleapis.com') {
      if (p.endsWith('/indexes')) {
        if (!state.firestore) return answer({}, 404);
        if (method === 'GET') return answer({ indexes: [...state.indexes.values()] });
        const collectionGroup = decodeURIComponent(p.split('/').at(-2));
        const key = indexName({ ...body, collectionGroup });
        if (state.indexes.has(key)) return answer({}, 409);
        state.indexes.set(key, {
          ...body, name: `${p}/index-${state.indexes.size}`, state: options.indexState || 'READY',
        });
        return done();
      }
      if (method === 'POST') {
        state.firestore = body;
        return done();
      }
      if (method === 'PATCH') {
        assert.equal(p, `/v1/projects/${PROJECT}/databases/(default)`);
        assert.equal(url.searchParams.get('updateMask'), 'deleteProtectionState');
        assert.deepEqual(Object.keys(body).sort(), ['deleteProtectionState', ...(state.firestore.etag ? ['etag'] : [])].sort());
        if (state.firestore.etag) assert.equal(body.etag, state.firestore.etag);
        state.firestore = { ...state.firestore, deleteProtectionState: body.deleteProtectionState };
        return done(state.firestore);
      }
      return state.firestore ? answer(state.firestore) : answer({}, 404);
    }
    if (url.host === 'firebasestorage.googleapis.com') {
      if (method === 'POST') state.bucket = body.location;
      return state.bucket ? answer({ name: 'b', bucket: { name: `projects/x/buckets/${PROJECT}.firebasestorage.app` } }) : answer({}, 404);
    }
    if (url.host === 'firebasehosting.googleapis.com') {
      // v1beta1 only. The v1beta path answers 404, as it did in the rehearsal.
      if (!p.startsWith('/v1beta1/')) return answer({ error: { message: 'not found' } }, 404);
      if (p.endsWith('/sites')) return answer({ sites: [{ name: `projects/${PROJECT}/sites/${PROJECT}`, type: 'DEFAULT_SITE' }] });
      if (p === `/v1beta1/sites/${PROJECT}/channels/live`) {
        if (method === 'PATCH') {
          assert.equal(url.searchParams.get('updateMask'), 'retainedReleaseCount');
          assert.deepEqual(body, { retainedReleaseCount: 3 });
          state.hostingChannel.retainedReleaseCount = body.retainedReleaseCount;
        }
        return answer(state.hostingChannel);
      }
      if (method === 'POST') state.customDomain = true;
      if (method === 'POST') return done();
      return state.customDomain ? answer(domainView()) : answer({}, 404);
    }
    if (url.host === 'identitytoolkit.googleapis.com') {
      if (p.endsWith(':initializeAuth')) {
        state.auth = { authorizedDomains: ['localhost'] };
        return answer({});
      }
      if (!state.auth) return answer({ error: { message: 'CONFIGURATION_NOT_FOUND' } }, 404);
      if (method === 'PATCH') state.auth.authorizedDomains = body.authorizedDomains;
      return answer(state.auth);
    }
    if (url.host === 'iam.googleapis.com') {
      if (p.includes('/workloadIdentityPools')) {
        if (p.endsWith('/providers/github')) {
          if (method === 'PATCH') state.provider = body;
          if (method === 'PATCH') return done();
          return state.provider ? answer(state.provider) : answer({}, 404);
        }
        if (p.endsWith('/providers')) {
          state.provider = body;
          state.providerParent = p;
          return done();
        }
        if (p.endsWith('/github-actions')) return state.pool ? answer({ name: p }) : answer({}, 404);
        state.pool = true;
        return done();
      }
      if (p.includes('/roles')) {
        if (method === 'POST') state.role = { roleId: body.roleId, ...body.role };
        if (method === 'PATCH') state.role = { ...state.role, ...body };
        if (method === 'GET' && !state.role) return answer({}, 404);
        return answer(state.role);
      }
      if (method === 'POST') {
        state.accounts.add(`${body.accountId}@${PROJECT}.iam.gserviceaccount.com`);
        return answer({});
      }
      const email = p.split('/').at(-1);
      return state.accounts.has(email) ? answer({ name: p, projectId: PROJECT, email }) : answer({}, 404);
    }
    if (url.host === 'run.googleapis.com') {
      if (method === 'POST' && p.endsWith('/jobs')) {
        const name = `${p}/${url.searchParams.get('jobId')}`;
        state.jobs[name] = body;
        return done(body);
      }
      return state.jobs[p] ? answer(state.jobs[p]) : answer({}, 404);
    }
    if (url.host === 'artifactregistry.googleapis.com' && p.endsWith('/run-of-show/packages/site-publisher/versions')) {
      assert.equal(url.searchParams.get('view'), 'FULL', 'tags come only with the full view');
      // One version per page, so a caller that reads only the first page sees too little.
      const index = Number(url.searchParams.get('pageToken') || 0);
      return answer({
        versions: state.publisherVersions.slice(index, index + 1),
        ...(index + 1 < state.publisherVersions.length ? { nextPageToken: String(index + 1) } : {}),
      });
    }
    if (url.host === 'logging.googleapis.com') {
      if (!state.services.has('logging.googleapis.com')) return answer({ error: { message: 'not enabled' } }, 403);
      assert.equal(headers['x-goog-user-project'], PROJECT);
      const rules = `/v2/projects/${PROJECT}/exclusions`;
      if (p === rules && method === 'POST') {
        state.logRules[body.name] = body;
        return answer(body);
      }
      if (p.startsWith(`${rules}/`)) {
        const name = p.slice(rules.length + 1);
        if (!state.logRules[name]) return answer({}, 404);
        if (method === 'PATCH') {
          for (const field of url.searchParams.get('updateMask').split(',')) state.logRules[name][field] = body[field];
        }
        return answer(state.logRules[name]);
      }
      assert.equal(p, '/v2/entries:list');
      assert.deepEqual(body.resourceNames, [`projects/${PROJECT}`]);
      assert.match(body.filter, /validateOnly=true/);
      assert.match(body.filter, /repositories\/run-of-show\/packages\//);
      const since = Date.parse(body.filter.match(/timestamp>="([^"]+)"/)[1]);
      return answer({ entries: state.cleanupLog.filter((entry) => Date.parse(entry.timestamp) >= since) });
    }
    if (url.host === 'artifactregistry.googleapis.com' && (p.endsWith('/run-of-show') || url.searchParams.get('repositoryId') === 'run-of-show')) {
      if (method === 'GET') return state.publisherRepository ? answer(state.publisherRepository) : answer({}, 404);
      if (method === 'PATCH') {
        assert.equal(url.searchParams.get('updateMask'), 'cleanupPolicies,cleanupPolicyDryRun');
        state.publisherRepository = { ...state.publisherRepository, ...body };
        return answer(state.publisherRepository);
      }
      state.publisherRepository = { ...body, path: p };
      return done();
    }
    if (url.host === 'artifactregistry.googleapis.com') {
      if (method === 'GET') return state.repository ? answer(state.repository) : answer({}, 404);
      if (method === 'POST') {
        state.repository = body;
        state.repositoryRegion = p;
        return done();
      }
      state.repository = { ...state.repository, ...body };
      return answer(state.repository);
    }
    return null;
  }

  function cloudflareRoute(url, method, body, headers) {
    if (headers.Authorization !== `Bearer ${ENV.CLOUDFLARE_API_TOKEN}`) return answer({}, 403);
    if (method === 'GET') {
      if (url.pathname === `/client/v4/zones/${ENV.CLOUDFLARE_ZONE_ID}`) {
        return answer({ result: { name_servers: ['ns1.example.net', 'ns2.example.net'] } });
      }
      const type = url.searchParams.get('type');
      const name = url.searchParams.get('name');
      return answer({ result: state.dns.filter((r) => (!type || r.type === type) && r.name === name) });
    }
    // Cloudflare refuses a record beside a CNAME.
    const collides = (records) => records.some((r) => r.type === 'CNAME' && records.some((other) => other !== r && other.name === r.name));
    if (url.pathname.endsWith('/batch')) {
      const posts = body.posts.map((post) => ({ id: `r${state.nextDnsId++}`, ...post }));
      const next = state.dns.filter((r) => !body.deletes.some(({ id }) => id === r.id))
        .concat(posts);
      if (collides(next)) return answer({ errors: [{ message: 'a CNAME is in the way' }] }, 400);
      state.dns = next;
      return answer({ result: { posts } });
    }
    if (method === 'DELETE') {
      state.dns = state.dns.filter((r) => !url.pathname.endsWith(`/${r.id}`));
      return answer({ result: {} });
    }
    if (method === 'POST') {
      const record = { id: `r${state.nextDnsId++}`, ...body };
      if (collides([...state.dns, record])) return answer({ errors: [{ message: 'a CNAME is in the way' }] }, 400);
      state.dns.push(record);
      return answer({ result: record });
    }
    const record = state.dns.find((r) => url.pathname.endsWith(`/${r.id}`));
    Object.assign(record, body);
    return answer({ result: record });
  }

  function postmarkRoute(url, method, body, headers) {
    const p = url.pathname;
    if (p.startsWith('/message-streams') || p.startsWith('/webhooks')) {
      if (headers['X-Postmark-Server-Token'] !== 'server-token') return answer({ Message: 'bad server token' }, 401);
      if (p.startsWith('/webhooks')) {
        if (method === 'POST') {
          // Postmark tests the address and saves nothing if it does not answer.
          if (state.runs.length === 0) return answer({ Message: 'Webhook verification failed; nothing was saved.' }, 422);
          const hook = { ...body, ID: state.nextWebhookId++ };
          state.webhooks.push(hook);
          return answer(hook);
        }
        if (method === 'PUT') {
          const hook = state.webhooks.find((item) => item.ID === Number(p.split('/').at(-1)));
          if (!hook) return answer({ Message: 'Webhook not found' }, 404);
          if (state.runs.length === 0) return answer({ Message: 'Webhook verification failed; nothing was saved.' }, 422);
          if ('MessageStream' in body) return answer({ Message: 'An edit cannot move the webhook between streams.' }, 422);
          Object.assign(hook, body);
          return answer(hook);
        }
        return answer({ Webhooks: state.webhooks.filter((w) => w.MessageStream === url.searchParams.get('MessageStream')) });
      }
      if (method === 'POST') {
        state.streams.push(body);
        return answer({ ID: body.ID });
      }
      return answer({ MessageStreams: state.streams });
    }
    if (p === '/server') {
      if (headers['X-Postmark-Server-Token'] !== 'server-token') return answer({ Message: 'bad server token' }, 401);
      if (method === 'PUT') {
        const refused = state.inboundRefusals.shift();
        if (refused) return answer({ ErrorCode: refused, Message: `refused ${body.InboundHookUrl}` }, 422);
        if (!state.dns.some((r) => r.type === 'MX' && r.name === body.InboundDomain && r.content === 'inbound.postmarkapp.com' && r.priority === 10)) return answer({ ErrorCode: 610 }, 422);
        Object.assign(state.inbound, body);
      }
      return answer({ ID: 3, ...state.inbound });
    }
    if (headers['X-Postmark-Account-Token'] !== ENV.POSTMARK_ACCOUNT_TOKEN) return answer({ Message: 'bad account token' }, 401);
    if (p === '/servers') {
      if (method === 'POST') {
        const server = { ID: 3, Name: body.Name, ApiTokens: ['server-token'] };
        state.servers.push(server);
        return answer(server);
      }
      return answer({ Servers: state.servers });
    }
    if (p === '/domains') {
      if (method === 'POST') {
        state.mailDomain = { ID: 5, Name: body.Name, ReturnPathDomain: body.ReturnPathDomain };
        return answer(state.mailDomain);
      }
      return answer({ Domains: state.mailDomain ? [state.mailDomain] : [] });
    }
    const dkimHost = `pm._domainkey.${DOMAIN}`;
    return answer({
      ...state.mailDomain,
      DKIMVerified: hasDns('TXT', dkimHost),
      DKIMPendingHost: dkimHost,
      DKIMPendingTextValue: 'k=rsa; p=key',
      ReturnPathDomainVerified: hasDns('CNAME', `pm-bounces.${DOMAIN}`),
      ReturnPathDomainCNAMEValue: 'pm.mtasv.net',
    });
  }

  function stripeRoute(url, method, body, headers) {
    const p = url.pathname;
    // Stripe refuses webhook endpoint calls made with a Connect OAuth token.
    if (p.startsWith('/v1/webhook_endpoints') && state.liveConnect) {
      return answer({ error: { type: 'invalid_request_error', code: 'oauth_not_supported' } }, 403);
    }
    const key = state.stripeToken;
    if (headers.Authorization !== `Bearer ${key}`) return answer({ error: { message: `bad token ${headers.Authorization}` } }, 401);
    if (p === '/v1/account') return answer({ id: state.stripeAccountId });
    if (method === 'GET') return answer({ data: state.endpoints });
    if (method === 'DELETE') {
      state.endpoints = state.endpoints.filter((e) => !p.endsWith(`/${e.id}`));
      return answer({});
    }
    const params = new URLSearchParams(body);
    state.endpointsMade = (state.endpointsMade || 0) + 1;
    const created = { id: `we_${state.endpointsMade}`, url: params.get('url'), api_version: params.get('api_version'), status: 'enabled', enabled_events: params.getAll('enabled_events[]'), secret: 'whsec_fixture' };
    state.endpoints.push(created);
    return answer(created);
  }

  function githubRoute(url, method, body, headers) {
    const p = url.pathname;
    if (p.endsWith('/access_tokens')) return answer({ token: 'provisioner-token', asked: body }, 201);
    const fromApp = headers.Authorization === 'Bearer provisioner-token';
    if (p.includes('/actions/workflows/deploy.yml')) {
      if (headers.Authorization !== `Bearer ${ENV.GITHUB_TOKEN}`) return answer({}, 403);
      if (method === 'GET') return answer({ workflow_runs: [...state.runs].reverse().map((run) => ({
        run_attempt: 1, updated_at: run.created_at, ...run,
      })) });
      const failed = state.deployFailures > 0;
      if (failed) state.deployFailures -= 1;
      state.runs.push({
        id: state.runs.length + 1,
        head_sha: state.sourceRevision,
        display_title: `Deploy ${body.inputs.client}${body.inputs.bootstrap === 'true' ? ' (bootstrap)' : ''}${body.inputs.provision_run_id ? ` [build ${body.inputs.provision_run_id}]` : ''}${body.inputs.sha ? ` ${body.inputs.sha}` : ''}`,
        status: 'completed',
        conclusion: failed ? 'failure' : 'success',
        html_url: `https://github.example/run/${state.runs.length + 1}`,
        created_at: new Date(Math.floor(state.clock / 1000) * 1000).toISOString(),
        inputs: body.inputs,
      });
      return new Response(null, { status: 204 });
    }
    const deployJobs = /^\/repos\/owner\/repo\/actions\/runs\/(\d+)\/jobs$/.exec(p);
    if (method === 'GET' && deployJobs) {
      if (headers.Authorization !== `Bearer ${ENV.GITHUB_TOKEN}`) return answer({}, 403);
      const run = state.runs.find((item) => item.id === Number(deployJobs[1]));
      if (!run) return answer({}, 404);
      const environment = run.inputs?.client || /^Deploy ([\w-]+)/.exec(run.display_title)?.[1];
      const names = ['Deploy functions'];
      if (!run.display_title.includes('(bootstrap)')) {
        names.push('Deploy hosting');
        if (run.smoke !== false) names.push('Post-deploy smoke test');
      }
      const jobs = names.map((name, index) => ({
        id: run.id * 10 + index, run_id: run.id, run_attempt: run.run_attempt || 1, head_sha: run.head_sha,
        name: `Deploy (${environment}) / ${name}`, status: run.status, conclusion: run.conclusion,
        started_at: run.created_at,
      }));
      return answer({ jobs, total_count: jobs.length });
    }
    if (method === 'GET' && p.endsWith('/actions/runs/42')) {
      return answer({ id: 42, head_branch: 'main', head_sha: ENV.GITHUB_SHA, path: '.github/workflows/provision-client.yml' });
    }
    if (method === 'GET' && p.endsWith('/git/ref/heads/main')) {
      return answer({ object: { sha: state.sourceRevision } });
    }
    if (method === 'GET' && p.includes('/compare/')) {
      return answer({ status: state.compareStatus });
    }
    if (!fromApp) return answer({ message: 'needs the App' }, 403);
    if (p.endsWith('/secrets/public-key')) {
      return answer({ key_id: 'key-1', key: options.environmentPublicKey || Buffer.alloc(32, 7).toString('base64') });
    }
    if (p.endsWith('/secrets/EVENT_STRIPE_ACCOUNT_ID')) {
      if (method === 'PUT') {
        if (options.environmentSecretRefused) return answer({ message: 'refused acct_1' }, 403);
        state.environmentSecrets.EVENT_STRIPE_ACCOUNT_ID = body;
        return new Response(null, { status: 204 });
      }
      return state.environmentSecrets.EVENT_STRIPE_ACCOUNT_ID ? answer({ name: 'EVENT_STRIPE_ACCOUNT_ID' }) : answer({}, 404);
    }
    if (p.endsWith('/deployment-branch-policies')) {
      if (method === 'POST') state.branchRules.push(body);
      return answer({ branch_policies: state.branchRules });
    }
    if (p.endsWith('/variables')) {
      if (method === 'POST') {
        if (body.name === 'EVENTRUNNER_REQUEST_ID' && state.failOwnerWrite) return answer({ message: 'down' }, 500);
        if (body.name === 'EVENTRUNNER_REQUEST_ID' && state.ownerTaken) return answer({ message: 'taken' }, 409);
        state.variables[body.name] = body.value;
        return answer({}, 201);
      }
      const pageSize = Number(url.searchParams.get('per_page') || 30);
      const offset = (Number(url.searchParams.get('page') || 1) - 1) * pageSize;
      const variables = Object.entries(state.variables).slice(offset, offset + pageSize);
      return answer({ variables: variables.map(([name, value]) => ({ name, value })) });
    }
    if (p.includes('/variables/')) {
      state.variables[body.name] = body.value;
      return new Response(null, { status: 204 });
    }
    if (method === 'PUT') {
      state.environment = { ...body, name: p.split('/').at(-1) };
      if (state.loseCreateAnswer) throw new Error('no answer');
    }
    return state.environment ? answer(state.environment) : answer({}, 404);
  }

  const fetch = async (address, init = {}) => {
    const url = new URL(address);
    const headers = init.headers || {};
    const method = init.method || 'GET';
    let body = init.body;
    if (typeof body === 'string' && (headers['Content-Type'] || '').includes('json')) body = JSON.parse(body);
    calls.push({ url: address, method, headers, body });
    const needsClientQuota = /^(?:firebase|firebasehosting|firebasestorage|identitytoolkit)\.googleapis\.com$/.test(url.host)
      || url.pathname.endsWith(':testIamPermissions');
    if (needsClientQuota && headers['x-goog-user-project'] !== PROJECT) {
      return answer({ error: { message: 'requires a quota project' } }, 403);
    }
    const publicUrl = new URL(state.variables.EVENT_PUBLIC_URL || `https://${DOMAIN}`);
    if (url.host === DOMAIN || url.host === publicUrl.host) {
      if (!state.httpsServing) throw new TypeError('fetch failed');
      if (headers['cache-control'] === 'no-cache') {
        const release = state.runs.findLast((run) => run.conclusion === 'success' && !run.display_title.includes('(bootstrap)'));
        if (!release) return answer({}, 404);
        if (url.pathname.endsWith('/version.json')) return answer({ commit: state.publicRevision ?? release.head_sha });
        if (url.pathname.endsWith('/entry.js')) return new Response('export {};');
        return new Response('<link href="entry.js" data-app-entry><div id="root"></div>');
      }
      return answer({}, typeof state.website === 'function' ? state.website() : state.website);
    }
    if (url.host.endsWith('.cloudfunctions.net')) return answer({}, state.functionStatus);
    let response = null;
    if (url.host.endsWith('.googleapis.com')) response = googleRoute(url, method, body, headers);
    else if (url.host === 'api.cloudflare.com') response = cloudflareRoute(url, method, body, headers);
    else if (url.host === 'api.postmarkapp.com') response = postmarkRoute(url, method, body, headers);
    else if (url.host === 'api.stripe.com') response = stripeRoute(url, method, body, headers);
    else if (url.host === 'www.eventbriteapi.com') {
      response = headers.Authorization === `Bearer ${state.eventbriteToken}` ? answer({ id: 'x' }) : answer({ error_description: 'gone' }, 401);
    } else if (url.host === 'api.github.com') response = githubRoute(url, method, body, headers);
    if (!response) throw new Error(`the fake has no route for ${method} ${address}`);
    return response;
  };
  return { state, calls, fetch };
}

/** One request and everything the builder is handed. */
function setup({ app = {}, cloud = {}, secrets, accounts, branding = '  branding/         4 uploaded, 0 protected, 0 errors', env = {}, initCode = 0 } = {}) {
  const fake = fakeCloud(cloud);
  const db = seeded({
    'applications/a1': application({ status: 'approved', buildStart: { state: 'started', at: new Date(NOW - 1000) }, ...app }),
    'console_connections/a1': accounts || { stripe: { accountId: 'acct_1', connectedBy: 'ana' } },
  });
  const consoleSecrets = makeFakeSecrets({
    CONSOLE_STRIPE_WEBHOOK_SECRET: 'whsec_shared_fixture',
    ...(secrets || { 'connection-stripe-a1': STRIPE_TOKEN, 'connection-eventbrite-a1': EVENTBRITE_TOKEN }),
  });
  const clientSecrets = makeFakeSecrets();
  const clientFirestore = makeFakeDb({});
  const clientCollection = clientFirestore.collection.bind(clientFirestore);
  clientFirestore.collection = (name) => {
    const collection = clientCollection(name);
    if (name !== 'config') return collection;
    return { ...collection, doc(id) {
      const ref = collection.doc(id);
      if (id !== 'providers') return ref;
      return { ...ref, async set(data, options) {
        // Firestore merges nested provider fields when a webhook stamps its receipt.
        const ticketing = options?.merge && data.ticketing ? { ...(await ref.get()).data()?.ticketing, ...data.ticketing } : data.ticketing;
        return ref.set(ticketing ? { ...data, ticketing } : data, options);
      } };
    } };
  };
  const mailer = fakeMailer();
  const commands = [];
  const answersWritten = [];
  const deps = {
    env: { ...ENV, ...env },
    fetch: fake.fetch,
    getAccessToken: async () => ({ access_token: 'gcp-token' }),
    dig: async (_server, owner, type) => {
      const records = fake.state.dns.filter((row) => row.name === owner.slice(0, -1) && row.type === type);
      return [';; flags: qr aa;', ...records.map(({ content, priority }) => {
        const value = type === 'TXT' ? `"${content}"` : type === 'MX' ? `${priority} ${content}.` : content;
        return `${owner}\t300\tIN\t${type}\t${value}`;
      })].join('\n');
    },
    sleep: async () => {},
    statusAt: async (address, host) => {
      assert.deepEqual([address, host], ['199.36.158.100', DOMAIN]);
      return fake.state.direct ?? (typeof fake.state.website === 'function' ? fake.state.website() : fake.state.website);
    },
    now: () => fake.state.clock,
    log: { ...quietLog(), log() {}, warn() {} },
    db,
    clientDb: () => clientFirestore,
    consoleSecrets,
    clientSecrets: () => clientSecrets,
    mailer,
    writeAnswers: async (written) => {
      answersWritten.push(written);
      return '/fake/answers.json';
    },
    runCommand: async (command, args, { env: childEnv }) => {
      commands.push({ command, args, env: childEnv });
      if (args[0] === 'scripts/init-event.cjs') {
        if (initCode !== 0) return { code: initCode, output: '' };
        await clientFirestore.collection('config').doc('event').set({ sender: answersWritten.at(-1).event.sender });
        const bootstrap = clientFirestore.collection('config').doc('bootstrap');
        const existing = (await bootstrap.get()).data() || {};
        const flagged = (flag) => args.flatMap((arg, i) => arg === flag ? [args[i + 1]] : []);
        await bootstrap.set({ ...existing,
          adminEmails: [...new Set([...(existing.adminEmails || []), ...flagged('--admin')])],
          staffEmails: [...new Set([...(existing.staffEmails || []), ...flagged('--staff')])],
        });
        return { code: 0, output: `init-event\n${branding}\n` };
      }
      // The real script merges field by field; this fake's merge stops at the top level.
      assert.ok(fake.state.runs.some((run) => run.conclusion === 'success' && !run.display_title.includes('(bootstrap)')));
      const providers = clientFirestore.collection('config').doc('providers');
      const ticketing = (await providers.get()).data()?.ticketing;
      await providers.set({ ticketing: { ...ticketing, webhookRegisteredAt: 'now', webhookId: 'wh' } }, { merge: true });
      return { code: 0, output: '' };
    },
  };
  return { ...fake, db, deps, consoleSecrets, clientSecrets, clientFirestore, mailer, commands, answersWritten };
}

const bindingsOf = (fake, resource) => fake.state.policies[resource] || [];
const holds = (bindings, role, member) => bindings.some((b) => b.role === role && b.members.includes(member));
const statusMail = (mailer) => mailer.sent.filter((m) => m.kind === 'status').map((m) => m.status);
const notices = (mailer) => mailer.sent.filter((m) => m.kind === 'operator');
const remainingConnectionTokens = (fake) => [...fake.consoleSecrets.store.keys()].filter((id) => id.startsWith('connection-'));
const SIGNER_KEY = `iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${COMPUTE}`;
const policyCall = (call, action) => new URL(call.url).pathname.endsWith(`:${action}IamPolicy`);

async function existingSite(fake, { status = 'ready', record = {}, project = {} } = {}) {
  await fake.db.doc('applications/a1').update({ status });
  const built = { appId: 'a1', state: 'done', resources: { projectId: PROJECT } };
  await fake.db.doc('console_builds/a1').set({
    ...built,
    ...record,
    resources: { ...built.resources, ...(record.resources || {}) },
  });
  fake.state.project = {
    name: `projects/${NUMBER}`,
    projectId: PROJECT,
    labels: { 'eventrunner-request': createHash('sha256').update('a1', 'utf8').digest('hex').slice(0, 32) },
    state: 'ACTIVE',
    ...project,
  };
}

test('one approved request becomes a built site, and the record and the status say so', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);

  const app = fake.db.read('applications/a1');
  assert.equal(app.status, 'ready');
  assert.deepEqual(app.history.slice(-2).map((h) => [h.status, h.by]), [['building', 'build'], ['ready', 'build']]);

  const record = fake.db.read('console_builds/a1');
  assert.equal(record.state, 'done');
  assert.equal(record.resources.httpLayout, 'grouped-v1');
  assert.equal(fake.state.variables.EVENT_HTTP_LAYOUT, 'grouped-v1');
  assert.equal(record.runUrl, 'https://github.com/owner/repo/actions/runs/42');
  assert.deepEqual(record.steps.map((s) => [s.id, s.state]), STEPS.map((s) => [s.id, 'done']));

  assert.deepEqual(fake.mailer.sent.filter((m) => m.kind === 'status').map((m) => m.to).sort(), ['ana@example.org', 'bo@example.org']);
  assert.deepEqual([...new Set(statusMail(fake.mailer))], ['ready']);
  const ready = fake.mailer.sent.find((m) => m.status === 'ready');
  assert.equal(ready.adminLink, `https://${DOMAIN}/admin`);
});

test('the layout applies to a queued new build and keeps its value on a retry', async () => {
  const fake = setup();
  const record = fake.db.doc('console_builds/a1');
  await record.set({ state: 'queued', resources: { dnsInventoryComplete: true } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('console_builds/a1').resources.httpLayout, 'grouped-v1');

  await fake.db.doc('applications/a1').update({ status: 'building' });
  await record.update({ state: 'failed' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('console_builds/a1').resources.httpLayout, 'grouped-v1');
  assert.equal(fake.state.variables.EVENT_HTTP_LAYOUT, 'grouped-v1');
});

test('a build started before grouped HTTP keeps its original layout on a retry', async () => {
  const fake = setup();
  await fake.db.doc('console_builds/a1').set({
    state: 'failed', startedAt: new Date(0), resources: { dnsInventoryComplete: true },
  });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.ok(!Object.hasOwn(fake.db.read('console_builds/a1').resources, 'httpLayout'));
  assert.ok(!Object.hasOwn(fake.state.variables, 'EVENT_HTTP_LAYOUT'));
});

test('capacity counts every GitHub Environment variable the grouped build writes', async () => {
  const fake = setup();
  assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 0);
  const capacity = fake.db.read('console_builds/a1').capacityPreflight.checks
    .find(({ resource }) => resource === 'GitHub environment variables');
  assert.equal(capacity.used, 0);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.variables.EVENT_HTTP_LAYOUT, 'grouped-v1');
  assert.equal(capacity.needed, Object.keys(fake.state.variables).length);
});

test('rate limits, transient reads and a lost bucket create response converge on one bucket', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  let reads = 0;
  let creates = 0;
  const waits = [];
  fake.deps.sleep = async (ms) => waits.push(ms);
  fake.deps.fetch = async (url, request) => {
    if (!url.endsWith('/defaultBucket')) return fetch(url, request);
    if (request.method === 'GET') {
      reads += 1;
      if (reads === 1) return answer({ error: { message: 'rate limited' } }, 429);
      if (reads === 2) return answer({ error: { message: 'temporary provider failure' } }, 503);
    }
    const response = await fetch(url, request);
    if (request.method !== 'POST') return response;
    creates += 1;
    return answer({ error: { message: 'gateway lost the bucket response' } }, 502);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(creates, 1);
  assert.equal(reads, 4);
  assert.deepEqual(waits.slice(0, 2), [60_000, 120_000]);
  assert.deepEqual(fake.db.read('console_builds/a1').resources.buckets, [`${PROJECT}.firebasestorage.app`]);
});

test('warn about exhausted billing slots before the build and identify a later billing refusal', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  fake.deps.fetch = async (url, init) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'cloudbilling.googleapis.com' && pathname.startsWith('/v1/billingAccounts/') && pathname.endsWith('/projects')) {
      return answer({ projectBillingInfo: ['a', 'b', 'c', 'd', 'e'].map((projectId) => ({ projectId })) });
    }
    if (hostname === 'cloudbilling.googleapis.com' && init.method === 'PUT') {
      return answer({ error: { status: 'FAILED_PRECONDITION', message: 'Precondition check failed.' } }, 400);
    }
    return fetch(url, init);
  };
  assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 0);
  await fake.db.doc('console_config/settings').update({ billingProjectLimit: 5 });
  assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.state.project, null);
  assert.match(fake.db.read('console_builds/a1').error, /Cloud Billing \(5 of 5 in use\)/);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.ok(fake.mailer.sent.some(({ noticeKind, problem }) => noticeKind === 'build-run-failed'
    && /lists 5 linked projects\. The configured limit is 5/.test(problem)));
});

test('capacity check blocks a full Postmark plan before any provider resource is created', async () => {
  const fake = setup();
  await fake.db.doc('console_config/settings').update({ postmarkServerLimit: 5 });
  await fake.db.doc('console_rate_limits/billing-capacity-a1').set({ agreementBillingReadFailed: true });
  fake.state.servers.push(...Array.from({ length: 5 }, (_, index) => ({ ID: index + 1, Name: `used-${index}` })));
  assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.state.project, null);
  assert.ok(!fake.calls.some(({ method, url }) => method === 'POST' && url === 'https://api.postmarkapp.com/servers'));
  const build = fake.db.read('console_builds/a1');
  assert.deepEqual(build.capacityPreflight.checks.find(({ resource }) => resource === 'Postmark servers'), {
    resource: 'Postmark servers', used: 5, limit: 5, needed: 1,
  });
  assert.match(build.error, /Postmark servers \(5 of 5 in use\)/);
  assert.equal(fake.db.read('applications/a1').buildStart.reason, 'capacity');
  assert.equal(fake.db.read('applications/a1').buildStart.needsHelp, true);
  assert.ok(fake.mailer.sent.some(({ noticeKind, problem }) => noticeKind === 'build-run-failed'
    && /Console could not list linked projects when the owner accepted/.test(problem)));
  assert.ok(fake.mailer.sent.every(({ noticeKind }) => noticeKind !== 'billing-capacity-unreadable'));
});

test('reusing a Postmark server or confirming an unlimited plan needs no free server slot', async () => {
  for (const limit of [1, 'unlimited', null]) {
    const fake = setup();
    await fake.db.doc('console_config/settings').update({ postmarkServerLimit: limit });
    fake.state.servers.push({ ID: 1, Name: limit === 1 ? 'nclocal' : 'used' });
    assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 0);
    const build = fake.db.read('console_builds/a1');
    assert.equal(build.state, 'queued');
    assert.equal(build.resources.dnsInventoryComplete, true);
    const capacity = build.capacityPreflight.checks.find(({ resource }) => resource === 'Postmark servers');
    assert.equal(capacity.used, 1);
    if (limit === 1) assert.equal(capacity.needed, 0);
    if (limit === 'unlimited') assert.equal(capacity.unlimited, true);
    if (limit === null) assert.match(capacity.unknown, /current Postmark plan/);
    assert.equal(fake.state.project, null);
  }
});

test('warn once about the shared capacity conditions that the preflight cannot compare', async () => {
  const fake = setup();
  const marker = fake.db.doc('console_rate_limits/billing-capacity-a1');
  await marker.set({ billingRefusal: 'existing-refusal', agreementBillingReadFailed: true });
  await fake.db.doc('console_config/settings').update({ billingProjectLimit: 5 });
  await fake.db.doc('console_config/alerts').set({ agentEmails: ['agent@ccm.example'] });
  const fetch = fake.deps.fetch;
  let dnsLimit = null;
  fake.deps.fetch = (url, init) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'api.postmarkapp.com' && pathname === '/domains') {
      return Promise.resolve(answer({ TotalCount: 7, Domains: [{ Name: DOMAIN }] }));
    }
    if (pathname.endsWith('/dns_records/usage')) {
      return Promise.resolve(answer({ result: { record_usage: 58, ...(dnsLimit && { record_quota: dnsLimit }) } }));
    }
    return fetch(url, init);
  };
  const check = () => checkProvisionCapacity({ appId: 'a1', deps: fake.deps });
  const notices = () => fake.mailer.sent.filter(({ noticeKind }) => noticeKind === 'billing-capacity-unreadable');

  assert.equal(await check(), 0);
  assert.equal(notices().length, 1);
  assert.equal(notices()[0].to, 'agent@ccm.example');
  assert.match(notices()[0].problem, /Postmark servers\. Used 0\. Needed 1\./);
  assert.doesNotMatch(notices()[0].problem, /Postmark sending domains/);
  const domainCheck = fake.db.read('console_builds/a1').capacityPreflight.checks.find(({ resource }) => resource === 'Postmark sending domains');
  assert.equal(domainCheck.used, 7);
  assert.equal(domainCheck.needed, 0);
  assert.match(notices()[0].problem, /Cloudflare DNS records\. Used 58\. Needed unknown\./);
  assert.match(notices()[0].problem, /Cloud Billing agreement check\..*Console could not list linked projects/);
  assert.doesNotMatch(notices()[0].problem, /Confirm the Cloud Billing project limit/);
  assert.equal((await marker.get()).data().billingRefusal, 'existing-refusal');
  assert.equal(await check(), 0);
  assert.equal(notices().length, 1);

  dnsLimit = 200;
  assert.equal(await check(), 0);
  assert.equal(notices().length, 1);
  dnsLimit = null;
  assert.equal(await check(), 0);
  assert.equal(notices().length, 2);
  assert.match(notices()[1].problem, /^Cloudflare DNS records\./);
  assert.equal(fake.state.project, null);
});

test('allow provisioning to continue when the capacity email fails', async () => {
  const fake = setup();
  const send = fake.mailer.sendOperatorNotice;
  fake.mailer.sendOperatorNotice = async () => { throw new Error('mail unavailable'); };
  const check = () => checkProvisionCapacity({ appId: 'a1', deps: fake.deps });
  assert.equal(await check(), 0);
  fake.mailer.sendOperatorNotice = send;
  assert.equal(await check(), 0);
  assert.ok(fake.mailer.sent.some(({ noticeKind, problem }) => noticeKind === 'billing-capacity-unreadable'
    && /Cloud Billing\..*Confirm the Cloud Billing project limit/.test(problem)));
});

test('keep sending-domain usage in the build record when the shared limits are known', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  fake.deps.fetch = (url, init) => url.endsWith('/dns_records/usage')
    ? Promise.resolve(answer({ result: { record_usage: 58, record_quota: 200 } })) : fetch(url, init);
  await fake.db.doc('console_config/settings').update({ billingProjectLimit: 5, postmarkServerLimit: 'unlimited' });

  assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.mailer.sent.length, 0);
  const domainCheck = fake.db.read('console_builds/a1').capacityPreflight.checks.find(({ resource }) => resource === 'Postmark sending domains');
  assert.match(domainCheck.unknown, /does not report a plan limit/);
});

test('a full Cloudflare zone blocks a new site when its DMARC record needs a slot', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  fake.deps.fetch = (url, init) => url.endsWith('/dns_records/usage')
    ? Promise.resolve(answer({ result: { record_quota: 200, record_usage: 200 } })) : fetch(url, init);
  assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.state.project, null);
  assert.match(fake.db.read('console_builds/a1').error, /Cloudflare DNS records \(200 of 200 in use\)/);
});

test('capacity check blocks an owned GitHub Environment without space for the remaining deployment variables', async () => {
  const fake = setup();
  fake.state.environment = { name: 'nclocal' };
  fake.state.variables = Object.fromEntries(Array.from({ length: 99 }, (_, index) => [`OTHER_${index}`, 'test']));
  fake.state.variables.EVENTRUNNER_REQUEST_ID = 'a1';

  assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 1);
  const build = fake.db.read('console_builds/a1');
  assert.match(build.error, /GitHub environment variables \(100 of 100 in use\)/);
  assert.equal(fake.state.project, null);
});

test('Postmark entitlement refusal after a capacity check uses the same hosting-team recovery', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  const url = 'https://api.postmarkapp.com/servers';
  fake.deps.fetch = (address, init) => address === url && init.method === 'POST'
    ? Promise.resolve(answer({ ErrorCode: 614, Message: 'Server limit reached' }, 422)) : fetch(address, init);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const build = fake.db.read('console_builds/a1');
  assert.equal(build.failedStep, 'email');
  assert.match(build.error, /Postmark rejected create the mail server/);
  assert.equal(fake.db.read('applications/a1').buildStart.reason, 'capacity');
  fake.deps.fetch = fetch;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/v3/projects')).length, 1);
});

test('a second GitHub dispatch of the same attempt cannot provision after the first fails', async () => {
  const fake = setup();
  const { env } = fake.deps;
  env.PROVISION_ATTEMPT_ID = 'attempt-1';
  await fake.db.doc('applications/a1').update({ buildStart: { state: 'pending', attemptId: env.PROVISION_ATTEMPT_ID } });
  const guard = () => guardProvisionAttempt({ appId: 'a1', attemptId: env.PROVISION_ATTEMPT_ID, db: fake.db });
  assert.equal(await guard(), true);
  const originalUrl = env.CONSOLE_PUBLIC_URL;
  delete env.CONSOLE_PUBLIC_URL;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const initialFailure = fake.db.read('console_builds/a1');

  env.CONSOLE_PUBLIC_URL = originalUrl;
  env.GITHUB_RUN_ID = '43';
  assert.equal(await guard(), false);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(fake.db.read('console_builds/a1'), initialFailure);
  assert.equal(fake.state.project, null);
});

test('the project is in the client folder, on the billing account, with every API, in small batches', async () => {
  const fake = setup({ cloud: { projectPermissionReadbacks: [403, []] } });
  assert.equal(await checkProvisionCapacity({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('console_builds/a1').state, 'queued');
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0, fake.deps.log.errors.at(-1));
  assert.equal(fake.state.project.projectId, PROJECT);
  assert.equal(fake.state.project.parent, 'folders/123456789012');
  assert.equal(fake.state.billing, 'billingAccounts/012345-6789AB-CDEF01');
  assert.ok(SERVICES.length > 20, 'the batch rule matters only past 20');
  assert.ok(fake.state.batches.length >= 2 && fake.state.batches.every((b) => b.length <= 20));
  for (const service of ['cloudbilling.googleapis.com', 'compute.googleapis.com', 'firebasestorage.googleapis.com']) {
    assert.ok(fake.state.services.has(service), service);
  }
  const firebaseSetup = fake.calls
    .filter(({ url }) => url.endsWith(':testIamPermissions') || url.endsWith(':addFirebase'))
    .map(({ url }) => url.slice(url.lastIndexOf(':') + 1));
  assert.deepEqual(firebaseSetup, ['testIamPermissions', 'testIamPermissions', 'testIamPermissions', 'addFirebase']);
  assert.deepEqual(fake.state.firestore, { type: 'FIRESTORE_NATIVE', locationId: 'nam5', deleteProtectionState: 'DELETE_PROTECTION_ENABLED' });
});

test('a project whose quota permission stays missing cannot start Firebase setup', async (t) => {
  const cases = [
    { projectPermissions: [], error: 'client project permissions not ready: serviceusage.services.use' },
    { projectPermissions: 403, error: 'check client project permissions: HTTP 403 quota project permission is still propagating' },
  ];
  for (const { projectPermissions, error } of cases) {
    await t.test(error, async () => {
      const fake = setup({ cloud: { projectPermissions } });
      assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
      assert.equal(fake.state.firebase, false);
      assert.ok(!fake.calls.some(({ url }) => url.startsWith('https://firebase.googleapis.com/')));
      assert.ok(fake.deps.log.errors.some(([, detail]) => detail === error));
    });
  }
});

test('existing Firestore databases gain delete protection without changing other settings', async () => {
  for (const deleteProtectionState of [undefined, 'DELETE_PROTECTION_DISABLED']) {
    const fake = setup();
    const original = {
      type: 'FIRESTORE_NATIVE', locationId: 'nam5', concurrencyMode: 'PESSIMISTIC',
      pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_ENABLED', etag: 'database-revision-1',
      ...(deleteProtectionState ? { deleteProtectionState } : {}),
    };
    fake.state.firestore = original;
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    assert.deepEqual(fake.state.firestore, { ...original, deleteProtectionState: 'DELETE_PROTECTION_ENABLED' });
    const writes = fake.calls.filter((call) => new URL(call.url).pathname.endsWith('/databases/(default)') && call.method !== 'GET');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].method, 'PATCH');
    assert.equal(writes[0].body.etag, original.etag);
  }
});

test('a protected Firestore database needs no write', async () => {
  const fake = setup();
  const original = { type: 'FIRESTORE_NATIVE', locationId: 'nam5', deleteProtectionState: 'DELETE_PROTECTION_ENABLED' };
  fake.state.firestore = original;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(fake.state.firestore, original);
  assert.equal(fake.calls.filter((call) => new URL(call.url).pathname.endsWith('/databases/(default)') && call.method !== 'GET').length, 0);
  assert.equal(fake.clientFirestore.read('config/content_versions'), undefined);
});

test('start every index and seed while the indexes build', async () => {
  const fake = setup({ cloud: { indexState: 'CREATING' } });
  const runCommand = fake.deps.runCommand;
  fake.deps.runCommand = (...args) => {
    if (args[1][0] === 'scripts/init-event.cjs') {
      assert.equal([...fake.state.indexes.values()].filter((index) => index.state === 'CREATING').length, INDEX_SPECS.length);
      assert.deepEqual(fake.clientFirestore.read('config/content_versions'), { tracked: true });
    }
    return runCommand(...args);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const posted = (call) => call.method === 'POST' && new URL(call.url).pathname.endsWith('/indexes');
  assert.deepEqual([...fake.state.indexes.keys()].sort(), INDEX_SPECS.map(indexName).sort());
  assert.equal(fake.calls.filter(posted).length, INDEX_SPECS.length);
  const databaseCreated = fake.calls.findIndex(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/databases'));
  const bucketEntered = fake.calls.findIndex(({ url }) => new URL(url).pathname.endsWith('/defaultBucket'));
  assert.ok(databaseCreated >= 0 && databaseCreated < fake.calls.findIndex(posted));
  assert.ok(fake.calls.findLastIndex(posted) < bucketEntered);
});

test('a failed seed leaves the started indexes for the retry', async () => {
  const fake = setup({ cloud: { indexState: 'CREATING' } });
  const runCommand = fake.deps.runCommand;
  let failSeed = true;
  fake.deps.runCommand = (...args) => {
    if (args[1][0] === 'scripts/init-event.cjs' && failSeed) {
      failSeed = false;
      return { code: 1, output: '' };
    }
    return runCommand(...args);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.db.read('console_builds/a1').failedStep, 'seed');
  assert.deepEqual(fake.clientFirestore.read('config/content_versions'), { tracked: true });
  for (const index of fake.state.indexes.values()) index.state = 'READY';
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.calls.filter(({ method, url }) => method === 'POST' && new URL(url).pathname.endsWith('/indexes')).length, INDEX_SPECS.length);
});

test('send one operator notice for a slow step while the build continues', async () => {
  const fake = setup();
  const startedAt = NOW - 60_000;
  const setBuild = (id, state, seedMs, legacy = false) => {
    let at = startedAt;
    const steps = STEPS.map((step) => {
      const durationMs = step.id === 'seed' ? seedMs : step.id === 'email' && !legacy ? 1_000 : 0;
      at += durationMs;
      const detail = step.id === 'email' ? 'already right' : step.id === 'tickets' ? 'no account to move' : 'completed';
      return { id: step.id, state: 'done', at: new Date(at), detail, ...(!legacy && { durationMs: step.id === 'tickets' ? 50 : durationMs }) };
    });
    return fake.db.collection('console_builds').doc(id).set({ state, startedAt: new Date(startedAt), steps });
  };
  await setBuild('completed-legacy', 'done', 5_000, true);
  await setBuild('completed', 'done', 4_000);
  await setBuild('failed', 'failed', 60_000);
  const timers = [];
  fake.deps.scheduleStepNotice = (ms, send) => {
    const timer = { ms, send, cancelled: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  };
  const runCommand = fake.deps.runCommand;
  fake.deps.runCommand = (...args) => {
    if (args[1][0] === 'scripts/init-event.cjs') {
      const [email, seed] = timers;
      assert.equal(email.ms, 2_000);
      assert.equal(email.cancelled, true);
      email.send();
      assert.equal(seed.ms, 10_000);
      assert.equal(seed.cancelled, false);
      fake.state.clock += 11_000;
      seed.send();
    }
    return runCommand(...args);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(timers.length, 2, 'tickets with no provider work do not set a baseline');
  assert.ok(timers.every(({ cancelled }) => cancelled));
  const record = fake.db.read('console_builds/a1');
  assert.equal(record.state, 'done');
  assert.equal(record.steps.find(({ id }) => id === 'seed').durationMs, 11_000);
  const slow = fake.mailer.sent.filter(({ noticeKind }) => noticeKind === 'build-step-slow');
  assert.deepEqual(slow.map(({ to }) => to).sort(), ['ops2@ccm.example', 'ops@ccm.example'].sort());
  for (const notice of slow) {
    assert.equal(notice.failedStep, 'Site content and team');
    assert.match(notice.problem, /11 seconds.*5 seconds/);
    assert.match(notice.runUrl, /\/actions\/runs\/42$/);
  }
});

test('a transient error after index creation can be retried without creating a duplicate', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  const statuses = [];
  fake.deps.fetch = async (address, init) => {
    const response = await fetch(address, init);
    const url = new URL(address);
    if (init?.method === 'POST' && url.hostname === 'firestore.googleapis.com' && url.pathname.endsWith('/indexes')) {
      statuses.push(response.status);
      if (statuses.length === 1) return answer({}, 503);
    }
    return response;
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(statuses.slice(0, 2), [200, 409]);
  assert.equal(statuses.length, INDEX_SPECS.length + 1);
  assert.deepEqual([...fake.state.indexes.keys()].sort(), INDEX_SPECS.map(indexName).sort());
  assert.ok(fake.commands.some(({ args }) => args[0] === 'scripts/init-event.cjs'));
});

test('a rejected Firestore protection update stops the build and remains retryable', async () => {
  const fake = setup();
  const original = { type: 'FIRESTORE_NATIVE', locationId: 'nam5', deleteProtectionState: 'DELETE_PROTECTION_DISABLED' };
  fake.state.firestore = original;
  const fetch = fake.deps.fetch;
  fake.deps.fetch = (address, init) => new URL(address).host === 'firestore.googleapis.com' && init?.method === 'PATCH'
    ? Promise.resolve(answer({ error: { message: 'provider refusal' } }, 403)) : fetch(address, init);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.db.read('console_builds/a1').failedStep, 'firebase');
  assert.deepEqual(fake.state.firestore, original);
  assert.equal(fake.state.bucket, null, 'later provisioning did not begin');
  fake.deps.fetch = fetch;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.firestore.deleteProtectionState, 'DELETE_PROTECTION_ENABLED');
});

test('each grant the rehearsal missed is made up front', async () => {
  const fake = setup();
  await provision({ appId: 'a1', deps: fake.deps });
  const iam = `iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts`;
  const project = bindingsOf(fake, `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`);
  const deploy = `serviceAccount:${DEPLOY}`;

  assert.ok(holds(project, `projects/${PROJECT}/roles/eventrunnerDeployInvoker`, deploy), 'the invoker role');
  assert.ok(fake.state.role.includedPermissions.includes('run.services.setIamPolicy'));
  assert.ok(holds(bindingsOf(fake, `${iam}/${COMPUTE}`), 'roles/iam.serviceAccountUser', deploy), 'act as compute');
  assert.ok(holds(bindingsOf(fake, `${iam}/${PROJECT}@appspot.gserviceaccount.com`), 'roles/iam.serviceAccountUser', deploy), 'appspot actAs for the Firebase deploy preflight');

  assert.ok(fake.state.identities.some((service) => service === 'storage.googleapis.com'), 'the storage agent is made first');
  assert.ok(holds(project, 'roles/pubsub.publisher', `serviceAccount:service-${NUMBER}@gs-project-accounts.iam.gserviceaccount.com`));
  assert.ok(holds(project, 'roles/iam.serviceAccountTokenCreator', `serviceAccount:service-${NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com`));
  assert.ok(holds(project, 'roles/eventarc.serviceAgent', `serviceAccount:service-${NUMBER}@gcp-sa-eventarc.iam.gserviceaccount.com`));
  assert.ok(holds(project, 'roles/run.invoker', `serviceAccount:${COMPUTE}`));
  assert.ok(holds(project, 'roles/eventarc.eventReceiver', `serviceAccount:${COMPUTE}`));
  for (const role of ['roles/datastore.user', 'roles/firebaseauth.admin', 'roles/firebasehosting.admin', 'roles/cloudbuild.builds.builder']) {
    assert.ok(holds(project, role, `serviceAccount:${COMPUTE}`), role);
  }
  assert.equal(holds(project, 'roles/editor', `serviceAccount:${COMPUTE}`), false);
  assert.ok(holds(bindingsOf(fake, `${iam}/${COMPUTE}`), 'roles/iam.serviceAccountTokenCreator', `serviceAccount:${COMPUTE}`), 'compute signs as itself');
});

test('the first deploy waits for the Eventarc service agent role to be confirmed', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  fake.deps.fetch = async (url, init) => {
    const response = await fetch(url, init);
    const endpoint = new URL(url);
    if (endpoint.origin !== 'https://cloudresourcemanager.googleapis.com'
      || endpoint.pathname !== `/v3/projects/${PROJECT}:getIamPolicy`) {
      return response;
    }
    const policy = await response.json();
    return answer({ ...policy, bindings: policy.bindings.filter(({ role }) => role !== 'roles/eventarc.serviceAgent') });
  };

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const build = fake.db.read('console_builds/a1');
  assert.equal(build.failedStep, 'deploy-identity');
  assert.match(build.error, /Eventarc service agent role: readback is missing/);
  assert.equal(fake.state.runs.length, 0);

  fake.deps.fetch = fetch;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.identities.filter((service) => service === 'eventarc.googleapis.com').length, 1);
});

test('a new project loses the automatic compute Editor grant and keeps support Editor access', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const project = bindingsOf(fake, `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`);
  assert.equal(holds(project, 'roles/editor', `serviceAccount:${COMPUTE}`), false);
  assert.ok(holds(project, 'roles/editor', 'user:support-one@example.org'));
});

test('a retry removes the compute Editor grant that an earlier run left', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const key = `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`;
  fake.state.policies[key].push({ role: 'roles/editor', members: [`serviceAccount:${COMPUTE}`] });
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const project = bindingsOf(fake, key);
  assert.equal(holds(project, 'roles/editor', `serviceAccount:${COMPUTE}`), false);
  assert.ok(holds(project, 'roles/editor', 'user:support-one@example.org'), 'support keeps Editor');
});

test('a build that failed right after it made the project removes Editor in the next run', async () => {
  const fake = setup();
  const { fetch } = fake.deps;
  fake.deps.fetch = async (url, init) => (new URL(url).hostname === 'firebase.googleapis.com' ? answer({ error: { message: 'no permission yet' } }, 403) : fetch(url, init));
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.db.read('console_builds/a1').failedStep, 'firebase');
  const key = `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`;
  assert.ok(holds(bindingsOf(fake, key), 'roles/editor', `serviceAccount:${COMPUTE}`), 'Google gave it in the first run');
  fake.deps.fetch = fetch;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(holds(bindingsOf(fake, key), 'roles/editor', `serviceAccount:${COMPUTE}`), false);
});

test('provisioning keeps three prior live releases and leaves other channel settings intact', async () => {
  const fake = setup();
  const isRetentionWrite = ({ method, url }) => method === 'PATCH' && url.includes('/live?updateMask=retainedReleaseCount');
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(fake.state.hostingChannel, { retainedReleaseCount: 3, labels: { test: 'unchanged' } });
  assert.equal(fake.calls.filter(isRetentionWrite).length, 1);

  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.calls.filter(isRetentionWrite).length, 1);
});

test('a new project provisions compute secret access and actAs without an appspot account', async () => {
  const fake = setup({ cloud: { noAppspot: true } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const appspot = `${PROJECT}@appspot.gserviceaccount.com`;
  assert.ok(!fake.calls.some((call) => {
    const url = new URL(call.url);
    const [account, action] = url.pathname.split('/').at(-1).split(':');
    return url.hostname === 'iam.googleapis.com' && account === appspot && action === 'setIamPolicy';
  }));
  const deploy = `serviceAccount:${DEPLOY}`;
  assert.ok(holds(bindingsOf(fake, `iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${COMPUTE}`), 'roles/iam.serviceAccountUser', deploy));
  for (const id of fake.clientSecrets.store.keys()) {
    const policy = bindingsOf(fake, `secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/${id}`);
    assert.ok(holds(policy, 'roles/secretmanager.secretAccessor', `serviceAccount:${COMPUTE}`), id);
    assert.ok(policy.every((binding) => binding.members.every((member) => member !== `serviceAccount:${appspot}`)));
  }
});

test('a new agent that IAM does not know yet is tried again, then the grant lands', async () => {
  const fake = setup({ cloud: { policyRefusals: 3 } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.policyRefusals, 0);
});

test('the identity pool belongs to this project, and its condition names this environment', async () => {
  const fake = setup();
  await provision({ appId: 'a1', deps: fake.deps });
  assert.match(fake.state.providerParent, new RegExp(`/projects/${PROJECT}/locations/global/workloadIdentityPools/github-actions/providers$`));
  const condition = fake.state.provider.attributeCondition;
  for (const part of ["assertion.environment == 'nclocal'", "assertion.ref == 'refs/heads/main'", "assertion.repository_id == '100'", "assertion.repository_owner_id == '200'", ".github/workflows/deploy.yml@refs/heads/main'"]) {
    assert.ok(condition.includes(part), part);
  }
  const binding = bindingsOf(fake, `iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${DEPLOY}`);
  assert.ok(holds(binding, 'roles/iam.workloadIdentityUser', `principalSet://iam.googleapis.com/projects/${NUMBER}/locations/global/workloadIdentityPools/github-actions/attribute.repository_and_ref/owner/repo#refs/heads/main`));
});

test('the image cleanup policy is set up front, on a new repository or on an existing one', async () => {
  const created = setup();
  await provision({ appId: 'a1', deps: created.deps });
  assert.equal(created.state.repository.cleanupPolicies['firebase-functions-cleanup'].condition.olderThan, '86400s');
  assert.equal(created.state.repository.cleanupPolicyDryRun, false);

  const existing = setup({ cloud: { repository: { format: 'DOCKER' } } });
  await provision({ appId: 'a1', deps: existing.deps });
  assert.equal(existing.state.repository.cleanupPolicies['firebase-functions-cleanup'].condition.olderThan, '86400s');
  assert.ok(existing.calls.some((c) => c.method === 'PATCH' && c.url.includes('/repositories/gcf-artifacts?updateMask=')));
});

test('the web address goes through v1beta1 and the zone, and sign-in allows it', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  const dig = fake.deps.dig;
  const checked = new Map();
  const servers = ['ns1.example.net', 'ns2.example.net'];
  const expectPublished = (name, type, value) => {
    for (const server of servers) {
      assert.ok(checked.get(`${server} ${name}. ${type}`)?.includes(value), `Provider checked DNS before ${server} published ${type} ${name}`);
    }
  };
  let laggingReplies = 0;
  let challengeId;
  fake.deps.dig = async (server, owner, type) => {
    if (server === 'ns2.example.net' && owner === `${ACME_CHALLENGE}.` && laggingReplies++ === 0) return ';; flags: qr aa;';
    const reply = await dig(server, owner, type);
    checked.set(`${server} ${owner} ${type}`, reply);
    return reply;
  };
  fake.deps.fetch = (url, init) => {
    if (url.includes('/customDomains') && !challengeId) {
      expectPublished(DOMAIN, 'A', '199.36.158.100');
      expectPublished(DOMAIN, 'TXT', `hosting-site=${PROJECT}`);
      expectPublished(ACME_CHALLENGE, 'TXT', 'eventrunner-dns-ready=');
      assert.equal(laggingReplies, 2);
    }
    if (url.includes('/customDomains') && fake.state.dns.some((row) => row.id === challengeId && row.content === 'cert-proof')) {
      expectPublished(ACME_CHALLENGE, 'TXT', 'cert-proof');
    }
    if (url.endsWith('/verifyDkim')) expectPublished(`pm._domainkey.${DOMAIN}`, 'TXT', 'k=rsa; p=key');
    if (url.endsWith('/verifyReturnPath')) expectPublished(`pm-bounces.${DOMAIN}`, 'CNAME', 'pm.mtasv.net');
    if (url === 'https://api.postmarkapp.com/server' && init.method === 'PUT') expectPublished(DOMAIN, 'MX', 'inbound.postmarkapp.com');
    if (url.includes('/customDomains?') && init.method === 'POST') {
      const [placeholder] = fake.state.dns.filter(({ name }) => name === ACME_CHALLENGE);
      assert.match(placeholder.content, /^eventrunner-dns-ready=[a-f0-9]+$/);
      challengeId = placeholder.id;
    }
    return fetch(url, init);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const hosting = fake.calls.filter((c) => c.url.includes('/customDomains'));
  assert.ok(hosting.length > 0 && hosting.every((c) => c.url.includes('/v1beta1/projects/') && c.headers['x-goog-user-project'] === PROJECT));
  const beforeRequest = fake.calls.slice(0, fake.calls.indexOf(hosting[0]));
  const earlyRecords = beforeRequest.find((call) => call.url.endsWith('/dns_records/batch')).body.posts;
  assert.deepEqual(earlyRecords.map(({ type, name, ttl }) => [type, name, ttl]), [
    ['A', DOMAIN, 300], ['TXT', DOMAIN, 300], ['TXT', ACME_CHALLENGE, 60],
  ]);
  assert.deepEqual(
    fake.state.dns.map((r) => [r.type, r.name, r.content]).sort(),
    [
      ['A', DOMAIN, '199.36.158.100'],
      ['MX', DOMAIN, 'inbound.postmarkapp.com'],
      ['TXT', DOMAIN, `hosting-site=${PROJECT}`],
      ['CNAME', `pm-bounces.${DOMAIN}`, 'pm.mtasv.net'],
      ['TXT', `_acme-challenge.${DOMAIN}`, 'cert-proof'],
      ['TXT', `_dmarc.${DOMAIN}`, 'v=DMARC1; p=none; rua=mailto:info@eventrunner.org'],
      ['TXT', `pm._domainkey.${DOMAIN}`, 'k=rsa; p=key'],
    ].sort(),
  );
  assert.ok(fake.state.dns.every((r) => r.proxied === false));
  const verification = fake.calls.findIndex((c) => c.method === 'PATCH' && c.url.endsWith(`/dns_records/${challengeId}`));
  const deploy = fake.calls.findIndex((c) => c.url.endsWith('/dispatches') && c.body?.inputs.provision === 'true');
  assert.ok(verification >= 0 && verification < deploy, 'the certificate can progress during the deploy');
  assert.deepEqual(fake.db.read('console_builds/a1').resources.dnsRecords.filter(({ name }) => name === ACME_CHALLENGE), [
    { id: challengeId, type: 'TXT', name: ACME_CHALLENGE, content: 'cert-proof' },
  ]);
  assert.deepEqual(fake.state.auth.authorizedDomains, ['localhost', DOMAIN, `${PROJECT}.web.app`, `${PROJECT}.firebaseapp.com`]);
});

test('keep both requested values at one certificate challenge name', async () => {
  const certProofs = ['first-cert-proof', 'second-cert-proof'];
  const fake = setup({ cloud: { certProofs }, initCode: 1 });
  const liveProofs = () => fake.state.dns.filter(({ name }) => name === ACME_CHALLENGE)
    .map(({ id, type, name, content }) => ({ id, type, name, content }));
  const savedProofs = () => fake.db.read('console_builds/a1').resources.dnsRecords.filter(({ name }) => name === ACME_CHALLENGE);
  const runToSeed = async () => {
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
    assert.equal(fake.db.read('console_builds/a1').failedStep, 'seed');
    assert.deepEqual(liveProofs().map(({ content }) => content), certProofs);
    assert.deepEqual(savedProofs(), liveProofs());
  };

  await runToSeed();
  const ids = liveProofs().map(({ id }) => id);
  certProofs[1] = 'rotated-cert-proof';
  await runToSeed();
  assert.deepEqual(liveProofs().map(({ id }) => id), ids);
});

test('a refused domain request takes back only the records created for it', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  const existing = { id: 'operator-record', type: 'TXT', name: DOMAIN, content: 'operator record' };
  fake.deps.fetch = async (url, init) => {
    if (url.includes('/customDomains?') && init.method === 'POST') {
      assert.deepEqual(fake.state.dns.map(({ type, name }) => [type, name]), [['A', DOMAIN], ['TXT', DOMAIN], ['TXT', ACME_CHALLENGE]]);
      fake.state.dns.push(existing);
      return answer({ error: { message: 'domain already attached' } }, 409);
    }
    return fetch(url, init);
  };

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.deepEqual(fake.state.dns, [existing]);
  assert.deepEqual(fake.db.read('console_builds/a1').resources.dnsRecords, []);
  assert.equal(fake.db.read('console_builds/a1').resources.pendingHostingDns, null);
});

test('an existing DNS record prevents writes before Firebase accepts the address', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  const existing = { id: 'operator-record', type: 'CNAME', name: DOMAIN, content: 'existing.example.test' };
  fake.state.dns.push(existing);
  fake.deps.fetch = (url, init) => url.includes('/customDomains?') && init.method === 'POST'
    ? Promise.resolve(answer({ error: { message: 'domain already attached' } }, 409)) : fetch(url, init);

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.deepEqual(fake.state.dns, [existing]);
  assert.equal(fake.calls.some((call) => call.url.includes('/dns_records') && call.method !== 'GET'), false);
});

test('an existing challenge record keeps its value and receives no placeholder', async () => {
  const fake = setup();
  const operator = { id: 'operator-challenge', type: 'TXT', name: ACME_CHALLENGE, content: 'operator-record', ttl: 300 };
  fake.state.dns.push({ ...operator });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const build = fake.db.read('console_builds/a1');
  assert.equal(build.state, 'done');
  const records = fake.state.dns.filter(({ name }) => name === ACME_CHALLENGE);
  assert.deepEqual(records[0], operator);
  assert.deepEqual(records.map(({ content }) => content), ['operator-record', 'cert-proof']);
  assert.deepEqual(build.resources.dnsRecords.filter(({ name }) => name === ACME_CHALLENGE).map(({ content }) => content), ['cert-proof']);
});

test('a lost challenge edit response keeps the same DNS record and its deletion proof', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  let lostId;
  fake.deps.fetch = async (url, init) => {
    const result = await fetch(url, init);
    if (init.method === 'PATCH' && url.includes('/dns_records/') && init.body.includes(ACME_CHALLENGE)) {
      lostId = url.split('/').at(-1);
      throw new TypeError('fetch failed');
    }
    return result;
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.ok(lostId);
  const [challenge] = fake.state.dns.filter(({ name }) => name === ACME_CHALLENGE);
  assert.deepEqual([challenge.id, challenge.content], [lostId, 'cert-proof']);
  assert.deepEqual(fake.db.read('console_builds/a1').resources.dnsRecords.filter(({ name }) => name === ACME_CHALLENGE), [
    { id: lostId, type: 'TXT', name: ACME_CHALLENGE, content: 'cert-proof' },
  ]);
});

test('a confirmed build-owned challenge can change its value without creating another TXT', async () => {
  const fake = setup({ initCode: 1 });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const build = fake.db.read('console_builds/a1');
  const current = fake.state.dns.find(({ name }) => name === ACME_CHALLENGE);
  current.content = 'prior-cert-proof';
  const dnsRecords = build.resources.dnsRecords.map((record) => record.id === current.id
    ? { ...record, content: current.content } : record);
  await fake.db.doc('console_builds/a1').update({ resources: { ...build.resources, dnsRecords, pendingHostingDns: null } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.db.read('console_builds/a1').failedStep, 'seed');
  assert.deepEqual(fake.state.dns.filter(({ name }) => name === ACME_CHALLENGE).map(({ id, content }) => [id, content]), [[current.id, 'cert-proof']]);
});

test('a failed DNS cleanup preserves the Hosting refusal and the record IDs', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  fake.deps.fetch = (url, init) => {
    if (url.includes('/customDomains?') && init.method === 'POST') {
      return Promise.resolve(answer({ error: { message: 'domain already attached' } }, 409));
    }
    if (url.includes('/dns_records/') && init.method === 'DELETE') return Promise.resolve(answer({}, 403));
    return fetch(url, init);
  };

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const build = fake.db.read('console_builds/a1');
  assert.match(build.error, /domain already attached.*DNS cleanup failed/);
  assert.deepEqual(build.resources.pendingHostingDns.ids, fake.state.dns.map(({ id }) => id));
});

test('a domain request that fails during the deploy takes back the address records', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  const operation = 'operations/mock-custom-domain';
  fake.deps.fetch = (url, init) => {
    if (url.includes('/customDomains?') && init.method === 'POST') return Promise.resolve(answer({ name: operation }));
    if (url.endsWith(`/${operation}`)) {
      return Promise.resolve(answer(fake.state.runs.length === 0
        ? { name: operation } : { name: operation, done: true, error: { message: 'domain already attached' } }));
    }
    return fetch(url, init);
  };

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.deepEqual(fake.state.runs.map((run) => run.inputs.provision), ['true']);
  assert.deepEqual(fake.state.dns.filter((record) => record.name === DOMAIN).map(({ type }) => type), ['MX']);
  assert.ok(!fake.state.dns.some(({ name }) => name === ACME_CHALLENGE));
  assert.match(fake.db.read('console_builds/a1').error, /domain already attached/);
  assert.equal(fake.db.read('console_builds/a1').resources.pendingHostingDns, null);
});

test('a missing Hosting operation still lets the builder use the domain it finds', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  const operation = 'operations/mock-custom-domain';
  fake.deps.fetch = async (url, init) => {
    if (url.endsWith(`/${operation}`)) return answer({}, 404);
    const response = await fetch(url, init);
    if (url.includes('/customDomains?') && init.method === 'POST') return answer({ name: operation });
    return response;
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.calls.filter(({ url, method }) => url.includes('/customDomains?') && method === 'POST').length, 1);
  assert.equal(fake.db.read('console_builds/a1').resources.pendingHostingDns, null);
});

test('Hosting records that appear late are written while the deploy runs', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  let deploy;
  let recordsReady = false;
  let deployWaits = 0;
  fake.deps.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (url.includes('/customDomains/') && !recordsReady) return answer({}, 404);
    if (url.endsWith('/dispatches') && !deploy) {
      [deploy] = fake.state.runs;
      assert.equal(deploy.inputs.provision, 'true');
      deploy.status = 'in_progress';
    }
    return response;
  };
  fake.deps.sleep = async (duration) => {
    if (deploy?.status !== 'in_progress') return;
    assert.equal(duration, 15_000);
    recordsReady = true;
    deployWaits += 1;
    if (deployWaits < 5) return;
    assert.deepEqual(fake.state.dns.filter(({ name }) => name === ACME_CHALLENGE).map(({ content }) => content), ['cert-proof']);
    deploy.status = 'completed';
  };

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
});

function isPostmarkDomainRequest(url) {
  const { origin, pathname } = new URL(url);
  return origin === 'https://api.postmarkapp.com' && /^\/domains\/5(?:\/|$)/.test(pathname);
}

test('successful Postmark verification replies finish the email step without another wait or read', async () => {
  const fake = setup();
  const waits = [];
  fake.deps.sleep = async (duration) => { waits.push(duration); };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const postmarkDomain = fake.calls.filter(({ url }) => isPostmarkDomainRequest(url));
  assert.deepEqual(postmarkDomain.map(({ method }) => method), ['GET', 'PUT', 'PUT']);
  assert.deepEqual(waits, [15_000]);
});

test('the email step checks again while Postmark still needs to verify the return path', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  const waits = [];
  let checks = 0;
  fake.deps.sleep = async (duration) => { waits.push(duration); };
  fake.deps.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (url.endsWith('/verifyReturnPath')) checks += 1;
    if (checks < 2 && isPostmarkDomainRequest(url)) {
      return answer({ ...await response.json(), ReturnPathDomainVerified: false });
    }
    return response;
  };

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(checks, 2);
  assert.deepEqual(waits, [5_000, 15_000]);
});

test('a Hosting read failure during the deploy leaves the certificate check for later', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  let refused = false;
  fake.deps.fetch = async (url, init) => {
    if (url.includes('/customDomains/') && fake.state.runs.length === 1 && !refused) {
      refused = true;
      return answer({}, 403);
    }
    return fetch(url, init);
  };

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(refused, true);
  assert.deepEqual(fake.state.runs.map((run) => run.inputs.provision), ['true']);
  assert.equal(fake.db.read('console_builds/a1').steps.find((step) => step.id === 'certificate').state, 'done');
});

test('a new sender gets one owned DMARC monitoring record in its own subdomain', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const records = fake.state.dns.filter((record) => record.name === `_dmarc.${DOMAIN}`);
  assert.equal(records.length, 1);
  assert.equal(records[0].type, 'TXT');
  assert.equal(records[0].content, 'v=DMARC1; p=none; rua=mailto:info@eventrunner.org');
  assert.equal(records[0].proxied, false);
  assert.ok(fake.db.read('console_builds/a1').resources.dnsRecords.some((record) => record.id === records[0].id));
  assert.ok(!fake.calls.some((call) => call.body?.name === '_dmarc.eventrunner.org'));
});

for (const policy of ['none', 'quarantine', 'reject']) {
  test(`an existing client DMARC ${policy} policy stays operator-owned`, async () => {
    const fake = setup();
    const record = { id: 'operator-dmarc', type: 'TXT', name: `_dmarc.${DOMAIN}`, content: `"v=DMARC1; p=${policy}; rua=mailto:owner@example.org"` };
    fake.state.dns.push(record);
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    assert.deepEqual(fake.state.dns.filter((item) => item.name === record.name), [record]);
    assert.ok(!fake.calls.some((call) => call.method !== 'GET' && call.body?.name === record.name));
    assert.ok(!fake.db.read('console_builds/a1').resources.dnsRecords.some((item) => item.name === record.name));
  });
}

test('multiple client DMARC policies refuse without replacing or adding a policy', async () => {
  const fake = setup();
  const records = ['none', 'reject'].map((policy) => ({ id: policy, type: 'TXT', name: `_dmarc.${DOMAIN}`, content: `v=DMARC1; p=${policy}` }));
  fake.state.dns.push(...records);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.db.read('console_builds/a1').failedStep, 'email');
  assert.match(fake.db.read('console_builds/a1').error, /multiple DMARC policies/);
  assert.deepEqual(fake.state.dns.filter((item) => item.name === `_dmarc.${DOMAIN}`), records);
  assert.equal(fake.state.runs.length, 0);
});

for (const certState of ['CERT_PREPARING', 'CERT_VALIDATING']) {
  test(`a ${certState} certificate waits without failure notices and a later run finishes`, async () => {
    const fake = setup({ cloud: { certNever: true, certState } });
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    const waiting = fake.db.read('console_builds/a1');
    assert.equal(waiting.state, 'waiting');
    assert.equal(waiting.error, null);
    assert.equal(waiting.failedStep, null);
    assert.equal(waiting.steps.at(-1).id, 'certificate');
    assert.equal(waiting.steps.at(-1).state, 'waiting');
    assert.equal(fake.db.read('applications/a1').status, 'building');
    assert.equal(fake.db.read('applications/a1').buildStart.state, 'started');
    assert.deepEqual(notices(fake.mailer).map(({ to, noticeKind }) => [to, noticeKind]), [
      ['ops@ccm.example', 'build-waiting'], ['ops2@ccm.example', 'build-waiting'],
    ]);
    assert.deepEqual(statusMail(fake.mailer), []);
    assert.ok(!statusMail(fake.mailer).includes('build-failed'));
    assert.deepEqual(fake.calls.filter(({ url }) => new URL(url).host === DOMAIN), []);
    assert.deepEqual(fake.state.runs.map((run) => run.inputs.provision), ['true']);
    assert.equal(fake.clientFirestore.read('config/event').sender.domainVerified, true);
    assert.equal(fake.state.webhooks.length, 2);
    await markStopped({ appId: 'a1', runId: ENV.GITHUB_RUN_ID, deps: fake.deps });
    assert.deepEqual(fake.db.read('console_builds/a1'), waiting, 'a workflow finalizer preserves the reported wait');

    fake.state.certNever = false;
    fake.state.certState = null;
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    assert.equal(fake.db.read('applications/a1').status, 'ready');
    assert.equal(fake.db.read('console_builds/a1').state, 'done');
    assert.deepEqual(fake.state.runs.map((run) => run.inputs.provision), ['true']);
    assert.equal(fake.state.webhooks.length, 2);
    assert.ok(statusMail(fake.mailer).includes('ready'));
    assert.ok(!statusMail(fake.mailer).includes('build-failed'));
  });
}

test('a certificate that Hosting still calls propagating does not stop the build once it is served', async () => {
  const fake = setup({ cloud: { certPropagating: true } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
  const reads = fake.calls.filter(({ url }) => new URL(url).host === DOMAIN);
  assert.equal(reads[0].method, 'HEAD');
  assert.match(reads[0].url, /\/\.well-known\/eventrunner-build-probe\?check=\d+$/);
  assert.equal(reads.filter(({ method }) => method === 'HEAD').length, 1);
  assert.ok(reads.some(({ url }) => new URL(url).pathname === '/'));
});

test('a propagating certificate that is not served yet waits for another check', async () => {
  const fake = setup({ cloud: { certPropagating: true, httpsServing: false } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('console_builds/a1').state, 'waiting');
  assert.equal(fake.db.read('applications/a1').status, 'building');
  assert.deepEqual(notices(fake.mailer).map((notice) => notice.noticeKind), ['build-waiting', 'build-waiting']);
  assert.deepEqual(statusMail(fake.mailer), []);
});

test('a Firebase missing-site page alerts the operator and leaves the build ready to retry', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  let missing = true;
  fake.deps.fetch = (address, options) => {
    if (missing && address === `https://${DOMAIN}/` && options?.headers?.['cache-control'] === 'no-cache') {
      return Promise.resolve(new Response('<title>Site Not Found</title>', { status: 404 }));
    }
    return fetch(address, options);
  };

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const waiting = fake.db.read('console_builds/a1');
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.steps.at(-1).id, 'public-site');
  assert.match(waiting.steps.at(-1).detail, /Site Not Found/);
  assert.deepEqual(notices(fake.mailer).map(({ noticeKind }) => noticeKind), ['build-waiting', 'build-waiting']);
  assert.deepEqual(statusMail(fake.mailer), []);

  missing = false;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
  assert.deepEqual(fake.state.runs.map((run) => run.inputs.provision), ['true']);
});

test('a pending certificate still fails for host, ownership or reported provider errors', async () => {
  for (const cloud of [
    { hostState: 'HOST_MISMATCH' },
    { hostState: 'HOST_CONFLICT' },
    { hostState: 'HOST_UNREACHABLE' },
    { hostState: 'HOST_STATE_UNSPECIFIED' },
    { ownershipState: 'OWNERSHIP_MISMATCH' },
    { ownershipState: 'OWNERSHIP_CONFLICT' },
    { ownershipState: 'OWNERSHIP_UNREACHABLE' },
    { ownershipState: 'OWNERSHIP_STATE_UNSPECIFIED' },
    { domainIssues: [{ code: 9, message: 'DNS configuration needs attention' }] },
  ]) {
    const fake = setup({ cloud: { certNever: true, certState: 'CERT_VALIDATING', ...cloud } });
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1, JSON.stringify(cloud));
    assert.equal(fake.db.read('console_builds/a1').state, 'failed');
    const conflict = cloud.hostState === 'HOST_CONFLICT' || cloud.ownershipState === 'OWNERSHIP_CONFLICT';
    assert.equal(fake.db.read('console_builds/a1').failedStep, conflict ? 'web-address' : 'certificate');
    assert.deepEqual(statusMail(fake.mailer), []);
    assert.deepEqual(notices(fake.mailer).map((notice) => notice.noticeKind), ['build-run-failed', 'build-run-failed']);
  }
});

test('missing or pending ownership can wait, and every unfinished manual check alerts operators', async () => {
  for (const ownershipState of ['OWNERSHIP_MISSING', 'OWNERSHIP_PENDING']) {
    const fake = setup({ cloud: { certNever: true, ownershipState } });
    for (let check = 1; check <= 2; check += 1) {
      assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
      assert.equal(fake.db.read('console_builds/a1').state, 'waiting');
      assert.deepEqual(notices(fake.mailer).map((notice) => notice.noticeKind), Array(check * 2).fill('build-waiting'));
      assert.deepEqual(statusMail(fake.mailer), []);
    }
  }
});

test('expired certificates and provider refusals still fail with notices', async () => {
  for (const refusal of [false, true]) {
    const fake = setup({ cloud: { certState: 'CERT_EXPIRED' } });
    if (refusal) {
      const fetch = fake.deps.fetch;
      fake.deps.fetch = (url, init) => url.includes('/customDomains')
        ? Promise.resolve(answer({ error: { message: 'provider refusal' } }, 403)) : fetch(url, init);
    }
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
    assert.equal(fake.db.read('console_builds/a1').state, 'failed');
    assert.equal(fake.db.read('console_builds/a1').failedStep, refusal ? 'web-address' : 'certificate');
    assert.ok(notices(fake.mailer).length > 0);
    assert.deepEqual(statusMail(fake.mailer), []);
  }
});

test('a record for this site alone: a name outside it is refused', async () => {
  const fake = setup();
  const realFetch = fake.deps.fetch;
  fake.deps.fetch = async (address, init) => {
    const response = await realFetch(address, init);
    if (address.includes('/customDomains/') && (init.method || 'GET') === 'GET' && response.status === 200) {
      const view = await response.json();
      view.requiredDnsUpdates.desired = [{ records: [{ type: 'A', domainName: 'eventrunner.org.', rdata: '192.0.2.9', requiredAction: 'ADD' }] }];
      return answer(view);
    }
    return response;
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /refused a record outside/);
  assert.deepEqual(new Set(fake.state.dns.map(({ name }) => name)), new Set([DOMAIN, ACME_CHALLENGE]));
});

test('email gets a server, its streams and webhooks, and a verified sender', async () => {
  const fake = setup();
  await provision({ appId: 'a1', deps: fake.deps });
  const serverRequest = fake.calls.find((call) => call.url === 'https://api.postmarkapp.com/servers' && call.method === 'POST');
  assert.deepEqual(serverRequest.body, { Name: 'nclocal', TrackLinks: 'None', TrackOpens: false });
  assert.equal(fake.clientSecrets.store.get('EMAIL_PROVIDER_API_KEY'), 'server-token');
  const basicAuth = fake.clientSecrets.store.get('EMAIL_WEBHOOK_BASIC_AUTH');
  assert.match(basicAuth, new RegExp(`^${PROJECT}:[0-9a-f]{40}$`));
  assert.ok(fake.state.streams.some((s) => s.ID === 'announcements' && s.MessageStreamType === 'Broadcasts'));
  assert.deepEqual(fake.state.webhooks.map((w) => w.MessageStream).sort(), ['announcements', 'outbound']);
  assert.ok(fake.state.webhooks.every((w) => w.Url === `https://us-central1-${PROJECT}.cloudfunctions.net/emailDeliveryWebhook`));
  assert.ok(fake.state.webhooks.every((w) => `${w.HttpAuth.Username}:${w.HttpAuth.Password}` === basicAuth));
  assert.equal(fake.state.webhooks.find((w) => w.MessageStream === 'announcements').Triggers.SubscriptionChange.Enabled, true);
  assert.equal(fake.state.webhooks.find((w) => w.MessageStream === 'outbound').Triggers.SubscriptionChange.Enabled, false);
  assert.ok(fake.state.webhooks.every((w) => w.Triggers.Open.Enabled === false && w.Triggers.Click.Enabled === false));
  assert.ok(fake.state.webhooks.every((w) => w.Triggers.Bounce.IncludeContent === false && w.Triggers.SpamComplaint.IncludeContent === false));
  assert.equal(fake.state.mailDomain.ReturnPathDomain, `pm-bounces.${DOMAIN}`);

  const sender = (await fake.clientFirestore.collection('config').doc('event').get()).data().sender;
  assert.equal(sender.domainVerified, true);
  assert.equal(sender.domainVerifiedBy, 'provider-check');
  assert.equal(sender.domainVerifiedDomain, DOMAIN);
});

/** What a step reads from a finished build. */
const builtResources = (fake) => ({
  domain: DOMAIN, name: 'nclocal', resources: fake.db.read('console_builds/a1').resources, recordRef: fake.db.doc('console_builds/a1'),
});

test('mail webhook reruns reconcile auth and triggers in place and leave unrelated hooks alone', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const step = STEPS.find((entry) => entry.id === 'mail-webhooks');
  const ctx = { projectId: PROJECT, region: 'us-central1', clientSecrets: fake.clientSecrets, deps: fake.deps, ...builtResources(fake) };
  const originalIds = fake.state.webhooks.map((hook) => hook.ID);
  const outbound = fake.state.webhooks.find((hook) => hook.MessageStream === 'outbound');
  outbound.HttpAuth = { Username: 'old-user', Password: 'old-password' };
  outbound.HttpHeaders = [{ Name: 'X-Existing', Value: 'header-fixture' }];
  outbound.Triggers = { Delivery: { Enabled: false }, Open: { Enabled: true }, Bounce: { Enabled: true, IncludeContent: true } };
  const announcements = fake.state.webhooks.find((hook) => hook.MessageStream === 'announcements');
  announcements.Triggers.SubscriptionChange.Enabled = false;
  const duplicate = { ID: 90, MessageStream: 'outbound', Url: `${outbound.Url}?old=1`, Triggers: {} };
  const unrelated = { ID: 91, MessageStream: 'outbound', Url: 'https://example.org/other-webhook', Triggers: { Click: { Enabled: true } } };
  fake.state.webhooks.push(duplicate, unrelated);
  const unrelatedBefore = structuredClone(unrelated);
  fake.clientSecrets.store.set('EMAIL_WEBHOOK_BASIC_AUTH', 'current-user:current-password');
  const start = fake.calls.length;
  await step.run(ctx);
  assert.equal(new URL(fake.state.inbound.InboundHookUrl).password, 'current-password', 'mail to the site keeps arriving');
  const edits = fake.calls.slice(start).filter((call) => call.method === 'PUT' && call.url.includes('/webhooks/'));
  assert.deepEqual(edits.map((call) => Number(new URL(call.url).pathname.split('/').at(-1))).sort((a, b) => a - b), [...originalIds, 90].sort((a, b) => a - b));
  assert.ok(edits.every((call) => !('MessageStream' in call.body)), 'provider edits must retain their stream');
  assert.equal(fake.calls.slice(start).filter((call) => call.method === 'POST').length, 0, 'repair must not create duplicate hooks');
  assert.deepEqual(unrelated, unrelatedBefore);
  for (const hook of [outbound, announcements, duplicate]) {
    assert.equal(hook.Url, `https://us-central1-${PROJECT}.cloudfunctions.net/emailDeliveryWebhook`);
    assert.deepEqual(hook.HttpAuth, { Username: 'current-user', Password: 'current-password' });
    assert.deepEqual(hook.Triggers, {
      Open: { Enabled: false }, Click: { Enabled: false }, Delivery: { Enabled: true },
      Bounce: { Enabled: true, IncludeContent: false }, SpamComplaint: { Enabled: true, IncludeContent: false },
      SubscriptionChange: { Enabled: hook.MessageStream === 'announcements' },
    });
  }
  assert.deepEqual(outbound.HttpHeaders, [{ Name: 'X-Existing', Value: 'header-fixture' }]);
  const retryStart = fake.calls.length;
  assert.equal(await step.run(ctx), 'already right');
  assert.ok(fake.calls.slice(retryStart).every((call) => call.method === 'GET'), 'correct hooks require no write');
});

test('a rejected webhook edit keeps the existing hook, hides reflected credentials and stays retryable', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const step = STEPS.find((entry) => entry.id === 'mail-webhooks');
  const ctx = { projectId: PROJECT, region: 'us-central1', clientSecrets: fake.clientSecrets, deps: fake.deps, ...builtResources(fake) };
  const hook = fake.state.webhooks[0];
  hook.Triggers.Delivery.Enabled = false;
  const before = structuredClone(fake.state.webhooks);
  const providerFetch = fake.deps.fetch;
  const start = fake.calls.length;
  fake.deps.fetch = async (address, init) => {
    if (address.includes('/webhooks/') && init.method === 'PUT') return answer({ Message: 'private-reflected-credential-sentinel' }, 422);
    return providerFetch(address, init);
  };
  await assert.rejects(step.run(ctx), (error) => {
    assert.match(error.message, /update the mail webhook: HTTP 422/);
    assert.doesNotMatch(error.message, /private-reflected/);
    return true;
  });
  assert.deepEqual(fake.state.webhooks, before);
  assert.ok(fake.calls.slice(start).every((call) => call.method !== 'POST'));
  fake.deps.fetch = providerFetch;
  await step.run(ctx);
  assert.equal(hook.Triggers.Delivery.Enabled, true);
  assert.deepEqual(fake.state.webhooks.map((item) => item.ID), before.map((item) => item.ID));
});

test('mail webhook repairs reject malformed auth and provider IDs without exposing their values', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const step = STEPS.find((entry) => entry.id === 'mail-webhooks');
  const ctx = { projectId: PROJECT, region: 'us-central1', clientSecrets: fake.clientSecrets, deps: fake.deps };
  const validAuth = fake.clientSecrets.store.get('EMAIL_WEBHOOK_BASIC_AUTH');
  const start = fake.calls.length;
  for (const malformed of ['private-sentinel', ':private-sentinel', 'private-sentinel:']) {
    fake.clientSecrets.store.set('EMAIL_WEBHOOK_BASIC_AUTH', malformed);
    await assert.rejects(step.run(ctx), (error) => {
      assert.match(error.message, /auth needs a username and password/);
      assert.doesNotMatch(error.message, /private-sentinel/);
      return true;
    });
  }
  assert.equal(fake.calls.length, start);
  fake.clientSecrets.store.set('EMAIL_WEBHOOK_BASIC_AUTH', validAuth);
  fake.state.webhooks[0].ID = '../private-sentinel';
  fake.state.webhooks[0].Triggers.Delivery.Enabled = false;
  await assert.rejects(step.run(ctx), /mail webhook has no valid provider ID/);
  assert.ok(fake.calls.slice(start).every((call) => call.method === 'GET'));
});

test('the token is tested, moved, and deleted from the console, and the leftover goes too', async () => {
  const fake = setup();
  await provision({ appId: 'a1', deps: fake.deps });
  assert.equal(fake.clientSecrets.store.get('TICKETING_API_TOKEN'), STRIPE_TOKEN);
  const secret = fake.clientSecrets.store.get('TICKETING_WEBHOOK_SECRET');
  assert.match(secret, /^whsec_[a-f0-9]{64}$/);
  assert.equal(fake.consoleSecrets.store.get('stripe-webhook-a1'), secret);
  assert.deepEqual(fake.db.read('console_stripe_routes/acct_1'), { appId: 'a1', projectId: PROJECT, region: 'us-central1' });
  assert.equal(fake.db.read('console_builds/a1').stripeRouteAccountId, 'acct_1');
  assert.ok(!fake.calls.some((c) => c.url.includes('/v1/webhook_endpoints')));
  assert.deepEqual(remainingConnectionTokens(fake), []);
  const secretPolicy = bindingsOf(fake, `secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/TICKETING_API_TOKEN`);
  assert.ok(holds(secretPolicy, 'roles/secretmanager.secretAccessor', `serviceAccount:${COMPUTE}`));
  assert.ok(fake.calls.some((c) => c.url.endsWith('/v1/account')));
  assert.equal(fake.state.endpoints.length, 0);
});

test('fresh provisioning grants CCM support operator, Editor and compute signer access alongside client Owners', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const bootstrap = fake.clientFirestore.read('config/bootstrap');
  for (const email of ['support-one@example.org', 'support-two@example.org', 'ana@example.org', 'bo@example.org']) {
    assert.equal(resolveAdminTier(bootstrap, email), 'operator', email);
  }
  assert.deepEqual(bootstrap.supportAdminEmails, ['support-one@example.org', 'support-two@example.org']);
  const project = bindingsOf(fake, `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`);
  const signer = bindingsOf(fake, `iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${COMPUTE}`);
  for (const email of ['support-one@example.org', 'support-two@example.org']) {
    assert.ok(holds(project, 'roles/editor', `user:${email}`), email);
    assert.ok(holds(signer, 'roles/iam.serviceAccountTokenCreator', `user:${email}`), email);
    assert.equal(holds(project, 'roles/iam.serviceAccountTokenCreator', `user:${email}`), false, 'signer grant stays scoped to the compute account');
  }
  assert.ok(holds(signer, 'roles/iam.serviceAccountTokenCreator', `serviceAccount:${COMPUTE}`));
  assert.equal(holds(signer, 'roles/iam.serviceAccountTokenCreator', 'user:ana@example.org'), false);
  assert.equal(holds(project, 'roles/editor', 'user:ana@example.org'), false);
});

test('a provisioning retry preserves client operators and configured support access after seed', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const ref = fake.clientFirestore.doc('config/bootstrap');
  const bootstrap = (await ref.get()).data();
  await ref.update({
    adminEmails: [...bootstrap.adminEmails.filter((email) => email !== 'support-two@example.org'), 'Added-by-client@Example.org'],
    supportAdminEmails: ['Support-One@Example.org', 'support-one@example.org'],
    staffExpiry: { 'temp@example.org': 'preserved' },
  });
  const project = bindingsOf(fake, `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`);
  const editor = project.find((binding) => binding.role === 'roles/editor');
  editor.members = editor.members.filter((member) => member !== 'user:support-two@example.org');
  editor.members.push('user:existing-operator@example.org');
  const signerKey = `iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${COMPUTE}`;
  const signer = bindingsOf(fake, signerKey).find((binding) => binding.role === 'roles/iam.serviceAccountTokenCreator');
  signer.members = signer.members.filter((member) => member !== 'user:support-two@example.org');
  signer.members.push('user:existing-helper@example.org');
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const after = (await ref.get()).data();
  for (const email of ['support-one@example.org', 'support-two@example.org', 'ana@example.org', 'added-by-client@example.org']) {
    assert.equal(resolveAdminTier(after, email), 'operator', email);
  }
  assert.deepEqual(after.supportAdminEmails, ['support-one@example.org', 'support-two@example.org']);
  assert.equal(after.adminEmails.includes('Added-by-client@Example.org'), false);
  assert.deepEqual(after.staffExpiry, { 'temp@example.org': 'preserved' });
  const afterPolicy = bindingsOf(fake, `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`);
  for (const email of ['support-one@example.org', 'support-two@example.org', 'existing-operator@example.org']) {
    assert.ok(holds(afterPolicy, 'roles/editor', `user:${email}`), email);
  }
  const afterSigner = bindingsOf(fake, signerKey);
  for (const email of ['support-one@example.org', 'support-two@example.org', 'existing-helper@example.org']) {
    assert.ok(holds(afterSigner, 'roles/iam.serviceAccountTokenCreator', `user:${email}`), email);
  }
  assert.ok(holds(afterSigner, 'roles/iam.serviceAccountTokenCreator', `serviceAccount:${COMPUTE}`));
});

test('existing-site access sync repairs only support signer members, preserves the policy and reads it back', async () => {
  const fake = setup();
  await existingSite(fake);
  const originalViewer = { role: 'roles/viewer', members: ['user:viewer@example.org'] };
  const conditional = {
    role: 'roles/iam.serviceAccountTokenCreator',
    members: ['user:support-one@example.org'],
    condition: { title: 'limited', expression: 'request.time < timestamp("2030-01-01T00:00:00Z")' },
  };
  fake.state.policies[SIGNER_KEY] = [
    { role: 'roles/iam.serviceAccountTokenCreator', members: [`serviceAccount:${COMPUTE}`, 'user:existing-helper@example.org'] },
    originalViewer,
    conditional,
  ];
  const appBefore = fake.db.read('applications/a1');
  const buildBefore = fake.db.read('console_builds/a1');

  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  const policy = bindingsOf(fake, SIGNER_KEY);
  const signer = policy.find((binding) => binding.role === 'roles/iam.serviceAccountTokenCreator' && !binding.condition);
  for (const member of [`serviceAccount:${COMPUTE}`, 'user:existing-helper@example.org', 'user:support-one@example.org', 'user:support-two@example.org']) {
    assert.ok(signer.members.includes(member), member);
  }
  assert.deepEqual(policy.find((binding) => binding.role === 'roles/viewer'), originalViewer);
  assert.deepEqual(policy.find((binding) => binding.condition), conditional);
  assert.deepEqual(fake.db.read('applications/a1'), appBefore);
  assert.deepEqual(fake.db.read('console_builds/a1'), buildBefore);
  const writes = fake.calls.filter((call) => policyCall(call, 'set'));
  assert.equal(writes.length, 1);
  assert.ok(writes[0].url.includes(`/serviceAccounts/${COMPUTE}:setIamPolicy`));
  const reads = fake.calls.filter((call) => policyCall(call, 'get'));
  assert.equal(reads.length, 2, 'read, then readback');
  assert.ok(reads.every((call) => Object.keys(call.body).length === 0
    && new URL(call.url).searchParams.get('options.requestedPolicyVersion') === '3'));

  const beforeRetry = fake.calls.length;
  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  const retry = fake.calls.slice(beforeRetry);
  assert.equal(retry.filter((call) => policyCall(call, 'set')).length, 0);
  assert.equal(retry.filter((call) => policyCall(call, 'get')).length, 2, 'an already-correct policy is still read back');
});

test('a support signer for this project only gets token signing on its compute signer', async () => {
  const fake = setup();
  await existingSite(fake);
  fake.deps.env = {
    ...fake.deps.env,
    EVENT_SUPPORT_SIGNERS: `${PROJECT}=serviceAccount:deploy-console@eventrunner-console.iam.gserviceaccount.com, other-project=serviceAccount:x@other-project.iam.gserviceaccount.com`,
  };
  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  const signer = bindingsOf(fake, SIGNER_KEY).find((binding) => binding.role === 'roles/iam.serviceAccountTokenCreator' && !binding.condition);
  assert.ok(signer.members.includes('serviceAccount:deploy-console@eventrunner-console.iam.gserviceaccount.com'));
  assert.ok(!signer.members.includes('serviceAccount:x@other-project.iam.gserviceaccount.com'));
  const projectWrites = fake.calls.filter((call) => call.url.includes(`/projects/${PROJECT}:setIamPolicy`));
  assert.equal(projectWrites.length, 0, 'no project role');

  fake.deps.env = { ...fake.deps.env, EVENT_SUPPORT_SIGNERS: 'not an entry' };
  assert.equal(await syncAccess({ appId: 'a1', deps: { ...fake.deps, log: { log() {}, error() {}, warn() {} } } }), 1);
});

test('a site support operator gets the site and its label, and no Google Cloud role', async () => {
  const fake = setup({ env: { EVENT_SUPPORT_OPERATOR_EMAILS: 'Site-Support@Example.org, support-one@example.org' } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const bootstrap = fake.clientFirestore.read('config/bootstrap');
  assert.equal(resolveAdminTier(bootstrap, 'site-support@example.org'), 'operator');
  assert.deepEqual(bootstrap.supportAdminEmails, ['support-one@example.org', 'support-two@example.org', 'site-support@example.org']);
  assert.doesNotMatch(JSON.stringify(fake.state.policies), /site-support/i);
  // An address in both settings keeps what the first one gives it.
  assert.ok(holds(bindingsOf(fake, SIGNER_KEY), 'roles/iam.serviceAccountTokenCreator', 'user:support-one@example.org'));
});

test('access sync adds a site support operator to a built site and leaves a viewer alone', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const ref = fake.clientFirestore.doc('config/bootstrap');
  const read = () => fake.clientFirestore.read('config/bootstrap');
  const built = read();
  const lines = capture(fake);

  // A missing or empty setting changes nothing.
  for (const value of [undefined, '']) {
    fake.deps.env = { ...fake.deps.env, EVENT_SUPPORT_OPERATOR_EMAILS: value };
    assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
    assert.deepEqual(read(), built);
  }

  // An operator made one support account View only.
  const adminEmails = built.adminEmails.filter((email) => email !== 'support-two@example.org');
  await ref.update({ adminEmails, viewAccess: { 'support-two@example.org': null } });
  fake.deps.env = { ...fake.deps.env, EVENT_SUPPORT_OPERATOR_EMAILS: 'site-support@example.org,support-two@example.org' };
  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  const synced = read();
  assert.deepEqual(synced.adminEmails, [...adminEmails, 'site-support@example.org']);
  assert.ok(synced.supportAdminEmails.includes('site-support@example.org'));
  // The label alone gives a viewer no role (supportAdminEmails still lists it).
  assert.ok(synced.supportAdminEmails.includes('support-two@example.org'));
  assert.equal(resolveAdminTier(synced, 'support-two@example.org'), null);
  assert.deepEqual(synced.viewAccess, { 'support-two@example.org': null });
  assert.doesNotMatch(JSON.stringify(fake.state.policies), /site-support/);

  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(read(), synced, 'a second run writes nothing');
  assert.match(lines.join('\n'), /2 configured site support operators; updated the site/);
  assert.match(lines.join('\n'), /2 configured site support operators; the site needed no change/);
  assert.doesNotMatch(lines.join('\n'), /@example\.org/, 'the public run log names no address');

  // A build retry reads both settings and does not raise the viewer either.
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(resolveAdminTier(read(), 'support-two@example.org'), null);
  assert.equal(resolveAdminTier(read(), 'site-support@example.org'), 'operator');
});

const TOKEN_CREATOR = 'roles/iam.serviceAccountTokenCreator';
const policyWrites = (calls) => calls.filter((call) => policyCall(call, 'set'));

/** A built site whose operator made support-two (a configured address) and old-support (only the site's label) View only. */
async function siteWithViewers(fake) {
  await existingSite(fake);
  await fake.clientFirestore.doc('config/bootstrap').set({
    adminEmails: ['ana@example.org', 'support-one@example.org'],
    supportAdminEmails: ['support-one@example.org', 'support-two@example.org', 'Old-Support@Example.org'],
    viewAccess: { 'support-two@example.org': null, 'old-support@example.org': null, 'client-viewer@example.org': null },
  });
  const users = ['support-one', 'support-two', 'old-support', 'client-viewer'].map((name) => `user:${name}@example.org`);
  fake.state.policies[PROJECT_KEY] = [
    { role: 'roles/editor', members: [...users] },
    { role: 'roles/viewer', members: ['user:support-two@example.org'] },
    { role: 'roles/editor', members: ['user:ana@example.org'], condition: { title: 'one day', expression: 'true' } },
  ];
  fake.state.policies[SIGNER_KEY] = [{ role: TOKEN_CREATOR, members: [`serviceAccount:${COMPUTE}`, ...users] }];
}

test('access sync takes Editor and token signing from a View only support address and from nobody else', async () => {
  const fake = setup();
  await siteWithViewers(fake);
  const lines = capture(fake);
  const kept = ['user:support-one@example.org', 'user:client-viewer@example.org'];
  const [, viewerRole, conditional] = structuredClone(fake.state.policies[PROJECT_KEY]);

  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(bindingsOf(fake, PROJECT_KEY), [{ role: 'roles/editor', members: kept }, viewerRole, conditional]);
  assert.deepEqual(bindingsOf(fake, SIGNER_KEY), [{ role: TOKEN_CREATOR, members: [`serviceAccount:${COMPUTE}`, ...kept] }]);
  const writes = policyWrites(fake.calls);
  assert.equal(writes.length, 2, 'one write for each policy');
  assert.ok(writes.every((call) => call.body.policy.etag === 'e'), 'each write names the policy it read');
  assert.match(lines.join('\n'), /2 View only support addresses have no Editor or signer role; removed 4/);
  assert.match(lines.join('\n'), /verified 1 support signer binding$/m);
  assert.doesNotMatch(lines.join('\n'), /@example\.org/, 'the public run log names no address');

  const before = fake.calls.length;
  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(policyWrites(fake.calls.slice(before)).length, 0, 'a second run writes nothing');
});

test('access sync passes when every configured support address is View only', async () => {
  const fake = setup({ env: { EVENT_SUPPORT_ADMIN_EMAILS: 'support-two@example.org' } });
  await siteWithViewers(fake);
  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(holds(bindingsOf(fake, SIGNER_KEY), TOKEN_CREATOR, 'user:support-two@example.org'), false);
});

test('access sync makes the same calls and prints the same log on a site with no support viewer', async () => {
  const run = async (bootstrap) => {
    const fake = setup();
    await existingSite(fake);
    if (bootstrap) await fake.clientFirestore.doc('config/bootstrap').set(bootstrap);
    const lines = capture(fake);
    assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
    return { lines, calls: fake.calls.map(({ method, url }) => `${method} ${url}`) };
  };
  const plain = await run(null);
  assert.equal(plain.calls.some((call) => call.includes(`/projects/${PROJECT}:`)), false, 'the project policy is not read');
  assert.deepEqual(plain.lines, ['access sync: request a1 verified 2 support signer bindings; added 2']);
  assert.deepEqual(await run({ adminEmails: ['ana@example.org'], viewAccess: { 'client-viewer@example.org': null } }), plain);
});

test('access sync keeps a policy change that lands between its read and its write', async () => {
  const fake = setup();
  await siteWithViewers(fake);
  const fetch = fake.deps.fetch;
  const late = { role: 'roles/logging.viewer', members: ['user:late@example.org'] };
  let refused = 0;
  fake.deps.fetch = async (address, init) => {
    if (address.endsWith(`${PROJECT}:setIamPolicy`) && refused === 0) {
      refused += 1;
      fake.state.policies[PROJECT_KEY] = [...fake.state.policies[PROJECT_KEY], late];
      return answer({ error: { message: 'There were concurrent policy changes.', status: 'ABORTED' } }, 409);
    }
    return fetch(address, init);
  };
  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(refused, 1);
  assert.deepEqual(bindingsOf(fake, PROJECT_KEY).at(-1), late);
  assert.equal(holds(bindingsOf(fake, PROJECT_KEY), 'roles/editor', 'user:support-two@example.org'), false);
});

test('access sync fails while a View only support address still holds either role', async () => {
  for (const [key, role] of [[PROJECT_KEY, 'roles/editor'], [SIGNER_KEY, TOKEN_CREATOR]]) {
    const fake = setup();
    await siteWithViewers(fake);
    // The sync leaves a conditional binding alone, so it must not report success.
    fake.state.policies[key].push({ role, members: ['user:support-two@example.org'], condition: { title: 'limited', expression: 'true' } });
    const lines = capture(fake);
    assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 1, role);
    assert.match(lines.join('\n'), /removal: readback still has 1 binding$/m);
    assert.doesNotMatch(lines.join('\n'), /@example\.org/);
  }
});

test('a build retry gives a View only support address neither role back', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const ref = fake.clientFirestore.doc('config/bootstrap');
  const { adminEmails } = (await ref.get()).data();
  await ref.update({ adminEmails: adminEmails.filter((email) => email !== 'support-two@example.org'), viewAccess: { 'support-two@example.org': null } });
  await fake.db.doc('applications/a1').update({ status: 'ready' });
  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 0);
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  for (const [key, role] of [[PROJECT_KEY, 'roles/editor'], [SIGNER_KEY, TOKEN_CREATOR]]) {
    assert.equal(holds(bindingsOf(fake, key), role, 'user:support-two@example.org'), false, role);
    assert.ok(holds(bindingsOf(fake, key), role, 'user:support-one@example.org'), role);
  }
});

test('existing-site access sync fails when the provider readback does not contain the requested grants', async () => {
  const fake = setup();
  await existingSite(fake);
  const original = [{ role: 'roles/iam.serviceAccountTokenCreator', members: [`serviceAccount:${COMPUTE}`] }];
  fake.state.policies[SIGNER_KEY] = original;
  const fetch = fake.deps.fetch;
  fake.deps.fetch = async (address, init) => {
    const response = await fetch(address, init);
    if (address.endsWith(':setIamPolicy')) fake.state.policies[SIGNER_KEY] = original;
    return response;
  };

  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.calls.filter((call) => policyCall(call, 'set')).length, 1);
  assert.equal(fake.calls.filter((call) => policyCall(call, 'get')).length, 2);
});

test('existing-site access sync refuses mismatched application, build and project identity before IAM', async () => {
  const cases = [
    ['unfinished application', 2, { status: 'building' }],
    ['other build', 2, { record: { appId: 'other' } }],
    ['unfinished build', 2, { record: { state: 'running' } }],
    ['other project owner', 1, { project: { labels: { 'eventrunner-request': 'other' } } }],
    ['other project id', 1, { project: { projectId: 'er-other-project' } }],
    ['inactive project', 1, { project: { state: 'DELETE_REQUESTED' } }],
  ];
  for (const [label, code, setupOptions] of cases) {
    const fake = setup();
    await existingSite(fake, setupOptions);
    assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), code, label);
    assert.equal(fake.calls.some((call) => call.url.includes(':getIamPolicy') || call.url.includes(':setIamPolicy')), false, label);
  }
});

const PUBLISHER = `site-publisher@${PROJECT}.iam.gserviceaccount.com`;
const PROJECT_KEY = `cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}`;
const PUBLISHER_KEY = `iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${PUBLISHER}`;
const jobKey = (region = 'us-central1') => `run.googleapis.com/v2/projects/${PROJECT}/locations/${region}/jobs/site-publisher`;
const quiet = (fake) => ({ ...fake.deps, log: { log() {}, error() {}, warn() {} } });

async function builtSite(fake, { variables = {}, record = {} } = {}) {
  await existingSite(fake, { record: { resources: { environment: 'nclocal' }, ...record } });
  fake.state.environment = { name: 'nclocal' };
  fake.state.variables = {
    EVENTRUNNER_REQUEST_ID: 'a1',
    EVENT_FIREBASE_PROJECT_ID: PROJECT,
    WIF_SERVICE_ACCOUNT: DEPLOY,
    EVENT_SITE_PUBLISHER_ENABLED: 'false',
    ...variables,
  };
}

const writesOf = (calls) => calls.filter((call) => call.method !== 'GET' && !policyCall(call, 'get')
  && !call.url.endsWith('/access_tokens') && !call.url.includes(':testIamPermissions'));

/** A finished site whose compute account kept Editor. `lacks` is a permission that no role gives. */
async function siteWithEditor({ lacks = null } = {}) {
  const fake = setup();
  await builtSite(fake);
  const { RUNTIME_CALLS } = require('./compute-editor-plan.cjs');
  const { fetch } = fake.deps;
  fake.deps.fetch = async (url, init) => (new URL(url).pathname.startsWith('/v1/roles/')
    ? answer({ includedPermissions: RUNTIME_CALLS.flatMap(({ permissions }) => permissions).filter((name) => name !== lacks) })
    : fetch(url, init));
  const compute = `serviceAccount:${COMPUTE}`;
  fake.state.policies[PROJECT_KEY] = [
    ...COMPUTE_ROLES.map((role) => ({ role, members: [compute] })),
    { role: 'roles/editor', members: [compute, 'user:support@example.org'] },
    { role: 'roles/editor', members: [compute], condition: { title: 'one day', expression: 'request.time < timestamp("2027-01-01T00:00:00Z")' } },
    { role: 'roles/viewer', members: ['user:ana@example.org'] },
  ];
  fake.state.policies[SIGNER_KEY] = [{ role: 'roles/iam.serviceAccountTokenCreator', members: [compute] }];
  return fake;
}
const logRule = (fake, action) => addressLogRule({ appId: 'a1', action, deps: fake.deps });

test('a new site leaves private addresses out of the request log before its first deploy', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0, fake.deps.log.errors.at(-1));
  assert.deepEqual(fake.state.logRules, { [ADDRESS_LOG_RULE.name]: ADDRESS_LOG_RULE });
  const at = (match) => fake.calls.findIndex(match);
  const rule = at(({ url, method }) => method === 'POST' && url.endsWith('/exclusions'));
  const deployed = at(({ url, method }) => method === 'POST' && url.endsWith('/dispatches'));
  assert.ok(rule >= 0 && deployed > rule, `rule ${rule}, first deploy ${deployed}`);
});

test('the address log rule covers the request entries of the five functions and nothing else', () => {
  assert.equal(ADDRESS_LOG_RULE.filter, 'resource.type="cloud_run_revision" AND log_id("run.googleapis.com/requests")'
    + ' AND resource.labels.service_name=("calendarfeed" OR "canceleventsignup" OR "confirmeventemails" OR "emailunsubscribe" OR "ticketingwebhook")');
});

test('the address log rule check writes nothing and fails until the rule is right', async () => {
  const cases = [
    ['missing', {}, 1],
    ['off', { [ADDRESS_LOG_RULE.name]: { ...ADDRESS_LOG_RULE, disabled: true } }, 1],
    ['different', { [ADDRESS_LOG_RULE.name]: { ...ADDRESS_LOG_RULE, filter: 'severity<ERROR' } }, 1],
    ['right', { [ADDRESS_LOG_RULE.name]: ADDRESS_LOG_RULE }, 0],
  ];
  for (const [word, rules, code] of cases) {
    const fake = setup();
    await builtSite(fake);
    fake.state.services.add('logging.googleapis.com');
    fake.state.logRules = structuredClone(rules);
    const lines = capture(fake);
    // No action means check.
    assert.equal(await main(['--application', 'a1', '--address-log-rule'], fake.deps.env, () => fake.deps), code, word);
    assert.match(lines.join('\n'), new RegExp(`request a1 is ${word}\\.`));
    assert.ok(!lines.join('\n').includes(PROJECT), 'the public run log does not name the project');
    assert.deepEqual(writesOf(fake.calls), [], word);

    assert.equal(await logRule(fake, 'apply'), 0, word);
    const { disabled = false, ...rule } = fake.state.logRules[ADDRESS_LOG_RULE.name];
    assert.deepEqual([disabled, rule], [false, { ...ADDRESS_LOG_RULE }], word);
    const before = fake.calls.length;
    assert.equal(await logRule(fake, 'apply'), 0);
    assert.deepEqual(writesOf(fake.calls.slice(before)), [], 'a second run changes nothing');
  }
});

test('the address log rule turns the API on for apply only, and refuses another request\'s project', async () => {
  const fake = setup();
  await builtSite(fake);
  capture(fake);
  assert.equal(await logRule(fake, 'check'), 1);
  assert.equal(fake.state.services.has('logging.googleapis.com'), false);
  assert.equal(await logRule(fake, 'apply'), 0);
  assert.ok(fake.state.logRules[ADDRESS_LOG_RULE.name]);

  const other = setup();
  await builtSite(other);
  other.state.project.labels = { 'eventrunner-request': 'other' };
  const lines = capture(other);
  assert.equal(await logRule(other, 'apply'), 1);
  assert.match(lines.join('\n'), /not made for this request/);
  assert.deepEqual(writesOf(other.calls), []);
});

test('the address log rule argument is check by default and runs alone', () => {
  const base = ['--application', 'a1', '--address-log-rule'];
  assert.equal(parseArgs(base).addressLogRule, 'check');
  assert.equal(parseArgs([...base, 'apply']).addressLogRule, 'apply');
  for (const extra of [['delete'], ['--test-mode'], ['check', '--sync-access'], ['apply', '--editor-removal', 'check']]) {
    assert.equal(parseArgs([...base, ...extra]), null, extra.join(' '));
  }
});

const removeEditor = (fake, action) => editorRemoval({ appId: 'a1', action, deps: fake.deps });

test('the Editor removal check prints the plan and writes nothing', async () => {
  const fake = await siteWithEditor();
  const lines = capture(fake);
  assert.equal(await removeEditor(fake, 'check'), 0, lines.join('\n'));
  assert.deepEqual(writesOf(fake.calls), []);
  const text = lines.join('\n');
  assert.match(text, /request a1: ready/);
  assert.match(text, /remove {2}roles\/editor on project/);
  assert.ok(!text.includes(PROJECT) && !text.includes('@'), 'the public run log names no project and no person');
});

test('the Editor removal writes one project policy without that one member, and nothing on a second run', async () => {
  const fake = await siteWithEditor();
  const lines = capture(fake);
  const before = structuredClone(fake.state.policies[PROJECT_KEY]);
  const app = fake.db.read('applications/a1');
  const build = fake.db.read('console_builds/a1');
  assert.equal(await main(['--application', 'a1', '--editor-removal', 'apply'], fake.deps.env, () => fake.deps), 0, lines.join('\n'));
  before.find(({ role, condition }) => role === 'roles/editor' && !condition).members = ['user:support@example.org'];
  assert.deepEqual(fake.state.policies[PROJECT_KEY], before);
  assert.deepEqual(writesOf(fake.calls).map((call) => call.url), [`https://${PROJECT_KEY}:setIamPolicy`]);
  assert.deepEqual([fake.db.read('applications/a1'), fake.db.read('console_builds/a1')], [app, build]);
  const calls = fake.calls.length;
  assert.equal(await removeEditor(fake, 'apply'), 0);
  assert.deepEqual(writesOf(fake.calls.slice(calls)), []);
});

test('the Editor removal writes nothing when the account would lose a permission or needs another role', async () => {
  const lacking = await siteWithEditor({ lacks: 'storage.objects.create' });
  const missing = await siteWithEditor();
  missing.state.policies[SIGNER_KEY] = [];
  for (const fake of [lacking, missing]) {
    const lines = capture(fake);
    assert.equal(await removeEditor(fake, 'apply'), 1);
    assert.deepEqual(writesOf(fake.calls), []);
    assert.match(lines.join('\n'), /not applied/);
  }
});

test('the Editor removal refuses a site that is not finished, and another project', async () => {
  const building = await siteWithEditor();
  await building.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await removeEditor(building, 'apply'), 2);
  const other = await siteWithEditor();
  other.state.project.labels = {};
  assert.equal(await removeEditor(other, 'apply'), 1);
  for (const fake of [building, other]) assert.deepEqual(writesOf(fake.calls), []);
});

test('the Editor removal says so when another permission changed at the same time', async () => {
  const fake = await siteWithEditor();
  const { fetch } = fake.deps;
  fake.deps.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (String(url).endsWith(`${PROJECT}:setIamPolicy`)) fake.state.policies[PROJECT_KEY] = fake.state.policies[PROJECT_KEY].filter(({ role }) => role !== 'roles/viewer');
    return response;
  };
  const lines = capture(fake);
  assert.equal(await removeEditor(fake, 'apply'), 1);
  assert.match(lines.join('\n'), /another project permission changed/);
});

test('the Editor removal takes one known action and no other mode', () => {
  assert.equal(parseArgs(['--application', 'a1', '--editor-removal', 'check']).editorRemoval, 'check');
  assert.equal(parseArgs(['--application', 'a1', '--editor-removal', 'delete']), null);
  assert.equal(parseArgs(['--application', 'a1', '--editor-removal']), null);
  for (const other of ['--test-mode', '--sync-access', '--sync-publisher', '--check-capacity']) {
    assert.equal(parseArgs(['--application', 'a1', '--editor-removal', 'check', other]), null, other);
  }
});

test('publisher setup makes the runbook 9.1 account, grants, registry and job, then turns the publisher on', async () => {
  const fake = setup();
  await builtSite(fake);
  fake.state.policies[PROJECT_KEY] = [{ role: 'roles/datastore.user', members: [`serviceAccount:${COMPUTE}`] }];
  const appBefore = fake.db.read('applications/a1');
  const buildBefore = fake.db.read('console_builds/a1');

  assert.equal(await syncPublisher({ appId: 'a1', deps: fake.deps }), 0);

  assert.ok(fake.state.accounts.has(PUBLISHER));
  assert.ok(fake.state.services.has('run.googleapis.com') && fake.state.services.has('artifactregistry.googleapis.com'));
  const project = bindingsOf(fake, PROJECT_KEY);
  for (const role of PUBLISHER_ROLES) assert.ok(holds(project, role, `serviceAccount:${PUBLISHER}`), role);
  assert.deepEqual(project.filter((b) => b.members.includes(`serviceAccount:${PUBLISHER}`)).map((b) => b.role).sort(), [...PUBLISHER_ROLES].sort(),
    'the publisher holds the four roles and nothing more');
  assert.ok(holds(project, 'roles/datastore.user', `serviceAccount:${COMPUTE}`), 'existing bindings stay');
  assert.deepEqual(bindingsOf(fake, PUBLISHER_KEY), [{ role: 'roles/iam.serviceAccountUser', members: [`serviceAccount:${DEPLOY}`] }]);
  assert.deepEqual(bindingsOf(fake, jobKey()), [{ role: 'roles/run.jobsExecutorWithOverrides', members: [`serviceAccount:${COMPUTE}`] }]);
  assert.match(fake.state.publisherRepository.path, new RegExp(`/projects/${PROJECT}/locations/us-central1/repositories$`));
  assert.equal(fake.state.publisherRepository.format, 'DOCKER');
  const cleanupPolicies = {
    'delete-older-images': { action: 'DELETE', condition: { tagState: 'ANY' } },
    'keep-recent-images': { action: 'KEEP', mostRecentVersions: { keepCount: 4 } },
  };
  assert.deepEqual(fake.state.publisherRepository.cleanupPolicies, cleanupPolicies);
  const job = fake.state.jobs[`/v2/projects/${PROJECT}/locations/us-central1/jobs/site-publisher`].template.template;
  assert.equal(job.serviceAccount, PUBLISHER);
  assert.equal(job.maxRetries, 0);
  assert.deepEqual(job.containers[0].command, ['/bin/false']);
  assert.equal(fake.state.variables.EVENT_SITE_PUBLISHER_ENABLED, 'true');
  assert.equal(fake.state.variables.EVENT_PUBLISHER_SERVICE_ACCOUNT, PUBLISHER);
  assert.equal(fake.state.runs.length, 0, 'no deploy');
  assert.deepEqual(fake.db.read('applications/a1'), appBefore);
  assert.deepEqual(fake.db.read('console_builds/a1'), buildBefore);

  const before = fake.calls.length;
  assert.equal(await syncPublisher({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(writesOf(fake.calls.slice(before)), [], 'a second run changes nothing');

  delete fake.state.publisherRepository.cleanupPolicies;
  assert.equal(await syncPublisher({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(fake.state.publisherRepository.cleanupPolicies, cleanupPolicies);
  assert.equal(fake.state.publisherRepository.cleanupPolicyDryRun, true);
});

test('publisher setup keeps the publisher off when the provider refuses a grant', async () => {
  for (const refused of [`/projects/${PROJECT}:setIamPolicy`, `/serviceAccounts/${PUBLISHER}:setIamPolicy`, '/jobs/site-publisher:setIamPolicy']) {
    const fake = setup({ cloud: { iamRefused: refused } });
    await builtSite(fake);
    assert.equal(await syncPublisher({ appId: 'a1', deps: quiet(fake) }), 1, refused);
    assert.equal(fake.state.variables.EVENT_SITE_PUBLISHER_ENABLED, 'false', refused);
    assert.equal(fake.state.variables.EVENT_PUBLISHER_SERVICE_ACCOUNT, undefined, refused);
  }
});

test('publisher setup fails when a grant does not read back', async () => {
  const fake = setup();
  await builtSite(fake);
  const fetch = fake.deps.fetch;
  fake.deps.fetch = async (address, init) => {
    const response = await fetch(address, init);
    if (address.endsWith('/jobs/site-publisher:setIamPolicy')) fake.state.policies[jobKey()] = [];
    return response;
  };
  assert.equal(await syncPublisher({ appId: 'a1', deps: quiet(fake) }), 1);
  assert.equal(fake.state.variables.EVENT_SITE_PUBLISHER_ENABLED, 'false');
});

test('publisher setup follows the environment region and functions account', async () => {
  const runtime = `functions-runtime@${PROJECT}.iam.gserviceaccount.com`;
  const fake = setup();
  await builtSite(fake, { variables: { EVENT_FIREBASE_REGION: 'us-east1', EVENT_FUNCTIONS_SERVICE_ACCOUNT: runtime } });
  assert.equal(await syncPublisher({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(bindingsOf(fake, jobKey('us-east1')), [{ role: 'roles/run.jobsExecutorWithOverrides', members: [`serviceAccount:${runtime}`] }]);
  assert.match(fake.state.publisherRepository.path, /\/locations\/us-east1\/repositories$/);
});

test('publisher setup refuses a request, project or environment that do not match before any IAM call', async () => {
  const cases = [
    ['unfinished application', 2, async (fake) => { await builtSite(fake); await fake.db.doc('applications/a1').update({ status: 'building' }); }],
    ['unfinished build', 2, (fake) => builtSite(fake, { record: { state: 'running' } })],
    ['no environment on the record', 1, (fake) => builtSite(fake, { record: { resources: { environment: '' } } })],
    ['other project owner', 1, async (fake) => { await builtSite(fake); fake.state.project.labels = { 'eventrunner-request': 'other' }; }],
    ['environment of another request', 1, (fake) => builtSite(fake, { variables: { EVENTRUNNER_REQUEST_ID: 'other' } })],
    ['environment of another project', 1, (fake) => builtSite(fake, { variables: { EVENT_FIREBASE_PROJECT_ID: 'er-other-project' } })],
    ['environment deploying as another account', 1, (fake) => builtSite(fake, { variables: { WIF_SERVICE_ACCOUNT: 'x@other.iam.gserviceaccount.com' } })],
    ['bad region', 1, (fake) => builtSite(fake, { variables: { EVENT_FIREBASE_REGION: '../x' } })],
  ];
  for (const [label, code, arrange] of cases) {
    const fake = setup();
    await arrange(fake);
    assert.equal(await syncPublisher({ appId: 'a1', deps: quiet(fake) }), code, label);
    assert.equal(fake.calls.some((call) => policyCall(call, 'get') || policyCall(call, 'set')), false, label);
    assert.equal(fake.state.variables.EVENT_SITE_PUBLISHER_ENABLED, 'false', label);
  }
});

test('the publisher setup runs from the command line alone', async () => {
  const fake = setup();
  await builtSite(fake);
  assert.equal(await main(['--application', 'a1', '--sync-publisher'], fake.deps.env, () => fake.deps), 0);
  assert.equal(fake.state.variables.EVENT_SITE_PUBLISHER_ENABLED, 'true');
  for (const other of ['--sync-access', '--sync-event-mount', '--test-mode', '--mark-stopped', '--guard-attempt', '--check-capacity']) {
    assert.equal(parseArgs(['--application', 'a1', '--sync-publisher', other]), null, other);
  }
});

const REPOSITORY = `projects/${PROJECT}/locations/us-central1/repositories/run-of-show`;
const IMAGE = `us-central1-docker.pkg.dev/${PROJECT}/run-of-show/site-publisher`;
const AUDIT_KEY = `/v3/projects/${PROJECT}`;
const DAY = 24 * 60 * 60 * 1000;
const versionName = (n) => `${REPOSITORY}/packages/site-publisher/versions/sha256:${String(n).repeat(64)}`;
const activePolicy = (dryRun) => ({ format: 'DOCKER', cleanupPolicies: structuredClone(PUBLISHER_POLICIES), ...(dryRun ? { cleanupPolicyDryRun: true } : {}) });

/** Six images, one a day, the newest in use, and a dry run after the fifth that names the first. */
async function publishedSite(fake) {
  await builtSite(fake, { variables: { EVENT_SITE_PUBLISHER_ENABLED: 'true' } });
  const now = fake.deps.now();
  const at = (daysAgo) => new Date(now - daysAgo * DAY).toISOString();
  fake.state.services.add('logging.googleapis.com');
  fake.state.publisherRepository = activePolicy(true);
  fake.state.publisherVersions = [1, 2, 3, 4, 5, 6].map((n) => ({
    name: versionName(n),
    createTime: at(6.5 - n),
    relatedTags: [{ name: `${REPOSITORY}/packages/site-publisher/tags/build-${n}` }],
    metadata: { mediaType: 'application/vnd.docker.distribution.manifest.v2+json' },
  }));
  fake.state.cleanupLog = [{ timestamp: at(1), protoPayload: { request: { names: [versionName(1)] } } }];
  useImage(fake, `${IMAGE}:build-6`);
  return { at };
}

function useImage(fake, image) {
  fake.state.jobs[`/v2/projects/${PROJECT}/locations/us-central1/jobs/site-publisher`] = { template: { template: { containers: [{ image }] } } };
}

const cleanup = (fake, action) => publisherCleanup({ appId: 'a1', action, deps: fake.deps });

test('the publisher cleanup check reports the mode, the images and the image in use, and writes nothing', async () => {
  const fake = setup();
  await publishedSite(fake);
  const lines = capture(fake);
  assert.equal(await cleanup(fake, 'check'), 0);
  assert.deepEqual(writesOf(fake.calls).filter((call) => !call.url.endsWith('/entries:list')), []);
  const text = lines.join('\n');
  assert.match(text, /mode: not active; images: 6; dry-run log entries: 1/);
  assert.match(text, /keeps: [^\n]*build-6[^\n]*build-5[^\n]*build-4[^\n]*build-3\)$/m);
  assert.match(text, /image in use: sha256:666666666666 \(build-6\)/);
  assert.doesNotMatch(text, /problem/);
  assert.ok(!text.includes(PROJECT), 'the public run log does not name the project');
});

test('the publisher cleanup applies the policy, reads it back, and changes nothing on a second run', async () => {
  for (const image of [`${IMAGE}:build-3`, `${IMAGE}@sha256:${'3'.repeat(64)}`]) {
    const fake = setup();
    await publishedSite(fake);
    useImage(fake, image);
    const lines = capture(fake);
    assert.equal(await cleanup(fake, 'apply'), 0, lines.join('\n'));
    assert.deepEqual(fake.state.publisherRepository.cleanupPolicies, PUBLISHER_POLICIES);
    assert.equal(fake.state.publisherRepository.cleanupPolicyDryRun, false);
    assert.ok(lines.some((line) => line.includes('policy applied and read back')));
    fake.state.cleanupLog = [];
    const before = fake.calls.length;
    assert.equal(await cleanup(fake, 'apply'), 0);
    assert.deepEqual(writesOf(fake.calls.slice(before)), []);
  }
});

test('the publisher cleanup refuses to apply while anything it needs is wrong or unread', async () => {
  const cases = [
    ['the job uses the fifth newest image', /job uses is not among the newest 4/, (fake) => useImage(fake, `${IMAGE}:build-2`)],
    ['the job uses an image that is gone', /not in the repository/, (fake) => useImage(fake, `${IMAGE}:build-0`)],
    ['the job uses another repository', /not in the repository/, (fake) => useImage(fake, `${IMAGE.replace('us-central1', 'us-central9')}:build-6`)],
    ['a dry run names an image that was among the newest four', /would delete one of the newest 4/, (fake) => {
      fake.state.cleanupLog[0].protoPayload.request.names.push(versionName(2));
    }],
    ['an older dry run names one of them', /would delete one of the newest 4/, (fake, { at }) => {
      fake.state.cleanupLog.push({ timestamp: at(2), protoPayload: { request: { names: [versionName(1)] } } });
    }],
    ['no dry run in the last three days', /log has no entries/, (fake, { at }) => { fake.state.cleanupLog[0].timestamp = at(4); }],
    ['a log entry without names', /entry cannot be read/, (fake) => { fake.state.cleanupLog[0].protoPayload.request = {}; }],
    ['the log is refused', /log cannot be read/, (fake) => fake.state.services.delete('logging.googleapis.com')],
    ['the policy is missing', /not in dry-run mode/, (fake) => { fake.state.publisherRepository = { format: 'DOCKER' }; }],
    ['another policy is in dry run', /not in dry-run mode/, (fake) => {
      fake.state.publisherRepository.cleanupPolicies['keep-recent-images'].mostRecentVersions.keepCount = 2;
    }],
    ['a kept image has no tag', /has no tag/, (fake) => { delete fake.state.publisherVersions[4].relatedTags; }],
    ['a kept image is an index', /not a single image/, (fake) => {
      fake.state.publisherVersions[2].metadata.mediaType = 'application/vnd.oci.image.index.v1+json';
    }],
    ['an image has no upload time', /no upload time/, (fake) => { delete fake.state.publisherVersions[0].createTime; }],
    ['there are no images', /no publisher images/, (fake) => { fake.state.publisherVersions = []; }],
    ['there is no repository', /no publisher repository/, (fake) => { fake.state.publisherRepository = null; }],
    ['the project is not the request\'s', /not made for this request/, (fake) => { fake.state.project.labels = { 'eventrunner-request': 'other' }; }],
    ['the environment is another request\'s', /does not match the request/, (fake) => { fake.state.variables.EVENTRUNNER_REQUEST_ID = 'other'; }],
  ];
  for (const [label, reason, arrange] of cases) {
    const fake = setup();
    arrange(fake, await publishedSite(fake));
    const lines = capture(fake);
    assert.equal(await cleanup(fake, 'apply'), 1, label);
    assert.match(lines.join('\n'), reason, label);
    assert.equal(fake.calls.some((call) => call.method === 'PATCH'), false, label);
  }
});

test('the publisher cleanup prepare sets the dry run and turns on its log, and keeps every grant', async () => {
  const fake = setup();
  await publishedSite(fake);
  fake.state.publisherRepository = { format: 'DOCKER' };
  fake.state.services.delete('logging.googleapis.com');
  const grants = [{ role: 'roles/datastore.user', members: [`serviceAccount:${COMPUTE}`] }];
  fake.state.policies[PROJECT_KEY] = structuredClone(grants);
  const other = { service: 'storage.googleapis.com', auditLogConfigs: [{ logType: 'DATA_READ' }] };
  fake.state.auditConfigs[AUDIT_KEY] = [other];
  assert.equal(await cleanup(fake, 'prepare'), 0);
  assert.equal(fake.state.publisherRepository.cleanupPolicyDryRun, true);
  assert.deepEqual(fake.state.publisherRepository.cleanupPolicies, PUBLISHER_POLICIES);
  assert.ok(fake.state.services.has('logging.googleapis.com'));
  assert.deepEqual(fake.state.auditConfigs[AUDIT_KEY], [
    other, { service: 'artifactregistry.googleapis.com', auditLogConfigs: [{ logType: 'DATA_WRITE' }] },
  ]);
  assert.deepEqual(bindingsOf(fake, PROJECT_KEY), grants);
  const before = fake.calls.length;
  assert.equal(await cleanup(fake, 'prepare'), 0);
  assert.deepEqual(writesOf(fake.calls.slice(before)), [], 'a second run changes nothing');

  // An active policy stays active.
  fake.state.publisherRepository = activePolicy(false);
  assert.equal(await cleanup(fake, 'prepare'), 0);
  assert.equal(fake.state.publisherRepository.cleanupPolicyDryRun, undefined);
});

test('the publisher cleanup runs from the command line alone, with a known action', async () => {
  const fake = setup();
  await publishedSite(fake);
  assert.equal(await main(['--application', 'a1', '--publisher-cleanup', 'apply'], fake.deps.env, () => fake.deps), 0);
  assert.equal(fake.state.publisherRepository.cleanupPolicyDryRun, false);
  for (const action of ['', 'delete']) assert.equal(parseArgs(['--application', 'a1', '--publisher-cleanup', action]), null);
  assert.equal(parseArgs(['--application', 'a1', '--publisher-cleanup']), null);
  for (const other of ['--sync-access', '--sync-event-mount', '--sync-publisher', '--test-mode', '--mark-stopped', '--guard-attempt', '--check-capacity']) {
    assert.equal(parseArgs(['--application', 'a1', '--publisher-cleanup', 'check', other]), null, other);
  }
});

const OWNER_ENV = { EVENT_PROJECT_OWNER_EMAILS: 'Operator@Example.org' };
const capture = (fake) => {
  const lines = [];
  fake.deps.log = { log: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')), warn() {} };
  return lines;
};

test('owner sync makes the operator an owner of a built client project, reads it back, and changes nothing on a second run', async () => {
  const fake = setup({ env: OWNER_ENV });
  await existingSite(fake);
  fake.state.policies[PROJECT_KEY] = [{ role: 'roles/editor', members: ['user:operator@example.org'] }];
  const lines = capture(fake);
  assert.equal(await syncOwners({ deps: fake.deps }), 0);
  assert.ok(holds(bindingsOf(fake, PROJECT_KEY), 'roles/owner', 'user:operator@example.org'));
  assert.ok(holds(bindingsOf(fake, PROJECT_KEY), 'roles/editor', 'user:operator@example.org'), 'other bindings stay');
  assert.ok(lines.includes('owner sync: a1 an operator holds roles/owner, read back'), lines.join('\n'));
  assert.ok(lines.includes('owner sync: 1 client project, 0 failed'));
  const before = fake.calls.length;
  assert.equal(await syncOwners({ deps: fake.deps }), 0);
  assert.equal(fake.calls.slice(before).filter((call) => policyCall(call, 'set')).length, 0);
});

test('owner sync falls back to Project IAM Admin when Google refuses Owner for a user, once per run', async () => {
  const fake = setup({ env: OWNER_ENV, cloud: { ownerRefused: true } });
  await existingSite(fake);
  const lines = capture(fake);
  assert.equal(await syncOwners({ deps: fake.deps }), 0);
  const project = bindingsOf(fake, PROJECT_KEY);
  assert.ok(!holds(project, 'roles/owner', 'user:operator@example.org'));
  assert.ok(holds(project, 'roles/resourcemanager.projectIamAdmin', 'user:operator@example.org'));
  assert.ok(lines.includes('owner sync: a1 an operator holds roles/resourcemanager.projectIamAdmin, read back'), lines.join('\n'));
  const writes = fake.calls.filter((call) => policyCall(call, 'set'));
  assert.equal(writes.length, 2, 'one refused Owner write, one Project IAM Admin write, no retries');

  const before = fake.calls.length;
  assert.equal(await syncOwners({ deps: fake.deps }), 0);
  assert.equal(fake.calls.slice(before).filter((call) => policyCall(call, 'set')).length, 1, 'a rerun asks for Owner once more and writes nothing else');
});

test('owner sync fails the run for a project it may not touch, and needs a named operator', async () => {
  const fake = setup({ env: OWNER_ENV });
  await existingSite(fake, { project: { labels: { 'eventrunner-request': 'other' } } });
  capture(fake);
  assert.equal(await syncOwners({ deps: fake.deps }), 1);
  assert.equal(fake.calls.some((call) => policyCall(call, 'get') || policyCall(call, 'set')), false);

  const nobody = setup({ env: { EVENT_PROJECT_OWNER_EMAILS: '' } });
  await existingSite(nobody);
  const lines = capture(nobody);
  assert.equal(await syncOwners({ deps: nobody.deps }), 2);
  assert.match(lines.join('\n'), /no value for EVENT_PROJECT_OWNER_EMAILS/);
  assert.equal(parseArgs(['--sync-owners']).syncOwners, true);
  assert.equal(parseArgs(['--sync-owners', '--application', 'a1']), null);
});

test('a new build makes the operator a project owner', async () => {
  for (const ownerRefused of [false, true]) {
    const fake = setup({ env: OWNER_ENV, cloud: { ownerRefused } });
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    const project = bindingsOf(fake, PROJECT_KEY);
    assert.equal(holds(project, 'roles/owner', 'user:operator@example.org'), !ownerRefused);
    assert.equal(holds(project, 'roles/resourcemanager.projectIamAdmin', 'user:operator@example.org'), ownerRefused);
  }
});

const ANA = { uid: 'ana', email: 'ana@example.org' };
// A removal confirms the member the Team page read.
async function memberVersion(db, uid) {
  const { body } = await getTeam({ db }, { body: { orgId: 'o1' }, user: ANA });
  return body.members.find((member) => member.uid === uid).confirmationVersion;
}

/** An Owner invites through the console; returns the token from the email. */
async function invite(fake, email, role) {
  const deps = { db: fake.db, mailer: fake.mailer, now: fake.deps.now, publicUrl: 'https://console.example' };
  await inviteMember(deps, { body: { orgId: 'o1', email, role }, user: ANA });
  const link = fake.mailer.sent.filter((m) => m.kind === 'invite').at(-1).link;
  return { inviteId: link.split('/invite/')[1].split('#')[0], token: link.split('#token=')[1] };
}

/** The same person opens the link and joins. */
async function join(fake, email, role) {
  const sent = await invite(fake, email, role);
  await acceptInvite({ db: fake.db, now: fake.deps.now }, { body: sent, user: { uid: email.split('@')[0], email } });
}

/** The site record of a sync from before `consoleInvitedEmails`, which gave access to an invited Owner. */
async function grantedByInvite(fake, ...emails) {
  const ref = fake.clientFirestore.doc('config/bootstrap');
  const { consoleInvitedEmails, consoleInvitedSince, ...older } = (await ref.get()).data();
  await ref.set({ ...older, adminEmails: [...older.adminEmails, ...emails], consoleAdminEmails: [...older.consoleAdminEmails, ...emails] });
}

/** An operator takes the address off on the site's Access page. */
async function takeOffSite(fake, email) {
  const ref = fake.clientFirestore.doc('config/bootstrap');
  await ref.update({ adminEmails: (await ref.get()).data().adminEmails.filter((held) => held !== email) });
}

const tierOn = (fake, email) => resolveAdminTier(fake.clientFirestore.read('config/bootstrap'), email, fake.state.clock);

test('an invite gives site access when the person accepts it, at the build and after it', async () => {
  const fake = setup();
  const sent = await invite(fake, 'cara@example.org', 'owner');
  await invite(fake, 'dee@example.org', 'editor');
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), null);
  assert.equal(tierOn(fake, 'dee@example.org'), null);
  await acceptInvite({ db: fake.db, now: fake.deps.now }, { body: sent, user: { uid: 'cara', email: 'cara@example.org' } });
  fake.state.clock += 8 * 24 * 3600000;
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), 'operator');
  assert.equal(tierOn(fake, 'dee@example.org'), null);
});

test('console team changes after the build reach the site without a rebuild', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), null);
  // A site operator's own Access page grant is not the console's to undo.
  const ref = fake.clientFirestore.doc('config/bootstrap');
  await ref.update({ adminEmails: [...(await ref.get()).data().adminEmails, 'local@example.org'] });

  await join(fake, 'cara@example.org', 'owner');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), 'operator');

  await changeMemberRole({ db: fake.db }, { body: { orgId: 'o1', uid: 'cara', role: 'editor', expectedVersion: await memberVersion(fake.db, 'cara') }, user: ANA });
  const logged = fake.clientFirestore.paths('admin_logs/');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), 'staff');
  // The admin log has one row for the change, by the system actor (docs/ADMIN_GUIDE.md).
  const rows = fake.clientFirestore.paths('admin_logs/').filter((path) => !logged.includes(path)).map((path) => fake.clientFirestore.read(path));
  assert.deepEqual(rows.map(({ action, uid, details }) => ({ action, uid, details })), [
    { action: 'syncConsoleTeam', uid: 'system', details: { email: 'cara@example.org', tier: 'staff', previousTier: 'operator' } },
  ]);

  await removeMember({ db: fake.db }, { body: { orgId: 'o1', uid: 'cara', expectedVersion: await memberVersion(fake.db, 'cara') }, user: ANA });
  await removeMember({ db: fake.db }, { body: { orgId: 'o1', uid: 'ben', expectedVersion: await memberVersion(fake.db, 'ben') }, user: ANA });
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), null);
  assert.equal(tierOn(fake, 'ben@example.org'), null);
  for (const email of ['ana@example.org', 'local@example.org', 'support-one@example.org', 'support-two@example.org']) {
    assert.equal(tierOn(fake, email), 'operator', email);
  }
});

test('a sync keeps and lists the access of an address whose invite nobody accepted', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const { inviteId } = await invite(fake, 'cara@example.org', 'owner');
  await invite(fake, 'dee@example.org', 'owner');
  // Cara got access from the console before anyone accepted, and an operator added Dee by hand, as on NC Local.
  await grantedByInvite(fake, 'cara@example.org');
  const ref = fake.clientFirestore.doc('config/bootstrap');
  await ref.update({ adminEmails: [...(await ref.get()).data().adminEmails, 'dee@example.org'] });
  const warnings = [];
  fake.deps.log = { ...fake.deps.log, warn: (line) => warnings.push(line) };
  // While the invites are open, and after they expire.
  for (const days of [0, 8]) {
    fake.state.clock += days * 24 * 3600000;
    warnings.length = 0;
    assert.equal(await syncTeams({ deps: fake.deps }), 0);
    assert.equal(tierOn(fake, 'cara@example.org'), 'operator');
    assert.equal(tierOn(fake, 'dee@example.org'), 'operator');
    assert.deepEqual(warnings.sort(), ['cara', 'dee'].map((who) =>
      `team sync: a1 review: ${who}@example.org has site access as operator, but nobody accepted the console invite`));
  }
  // Once the invite is no longer pending, what the console granted ends. Dee's access is not the console's.
  await withdrawInvite({ db: fake.db, now: fake.deps.now }, { body: { orgId: 'o1', inviteId }, user: ANA });
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), null);
  assert.equal(tierOn(fake, 'dee@example.org'), 'operator');
});

test('a person an operator took off before they accepted gets access when they accept', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const people = ['cara', 'dee'].map((uid) => ({ uid, email: `${uid}@example.org` }));
  const sent = [];
  for (const { email } of people) sent.push(await invite(fake, email, 'owner'));
  await grantedByInvite(fake, ...people.map(({ email }) => email));
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  for (const [n, user] of people.entries()) {
    await takeOffSite(fake, user.email);
    // Cara accepts after a sync, Dee before one.
    if (n === 0) assert.equal(await syncTeams({ deps: fake.deps }), 0);
    assert.equal(tierOn(fake, user.email), null);
    await acceptInvite({ db: fake.db, now: fake.deps.now }, { body: sent[n], user });
    assert.equal(await syncTeams({ deps: fake.deps }), 0);
    assert.equal(tierOn(fake, user.email), 'operator', user.email);
  }
  // From then on it is a member's access: an operator's change stays.
  await takeOffSite(fake, 'cara@example.org');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), null);
});

test('a member removed and invited again before the next sync has no access until they accept', async () => {
  // A record without `consoleInvitedEmails` cannot tell this person from one who never joined: that sync keeps and lists them.
  for (const older of [false, true]) {
    const fake = setup();
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    await join(fake, 'cara@example.org', 'owner');
    assert.equal(await syncTeams({ deps: fake.deps }), 0);
    await removeMember({ db: fake.db }, { body: { orgId: 'o1', uid: 'cara', expectedVersion: await memberVersion(fake.db, 'cara') }, user: ANA });
    await invite(fake, 'cara@example.org', 'editor');
    if (older) await grantedByInvite(fake);
    const warnings = [];
    fake.deps.log = { ...fake.deps.log, warn: (line) => warnings.push(line) };
    assert.equal(await syncTeams({ deps: fake.deps }), 0);
    assert.equal(tierOn(fake, 'cara@example.org'), older ? 'operator' : null);
    assert.deepEqual(warnings, older ? ['team sync: a1 review: cara@example.org has site access as operator, but nobody accepted the console invite'] : []);
    // What that first sync kept, a later one keeps too: the only acceptance is from before it.
    fake.state.clock += 1000;
    assert.equal(await syncTeams({ deps: fake.deps }), 0);
    assert.equal(tierOn(fake, 'cara@example.org'), older ? 'operator' : null);
  }
});

test('accepting ends the access an earlier invite gave, also when the member is removed and invited again before the next sync', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const sent = await invite(fake, 'cara@example.org', 'owner');
  await grantedByInvite(fake, 'cara@example.org');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), 'operator');

  fake.state.clock += 1000;
  await acceptInvite({ db: fake.db, now: fake.deps.now }, { body: sent, user: { uid: 'cara', email: 'cara@example.org' } });
  await removeMember({ db: fake.db }, { body: { orgId: 'o1', uid: 'cara', expectedVersion: await memberVersion(fake.db, 'cara') }, user: ANA });
  await invite(fake, 'cara@example.org', 'editor');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), null);
});

test('a person who accepts while a sync reads the team keeps their access', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const sent = await invite(fake, 'cara@example.org', 'owner');
  await grantedByInvite(fake, 'cara@example.org');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  fake.state.clock += 1000;

  const { collection } = fake.db;
  fake.db.collection = (name) => (name !== 'organizations' ? collection(name) : {
    doc: (id) => ({
      collection: (child) => ({
        // Cara accepts right after the sync has read the members.
        get: async () => {
          const members = await collection(name).doc(id).collection(child).get();
          fake.db.collection = collection;
          await acceptInvite({ db: fake.db, now: fake.deps.now }, { body: sent, user: { uid: 'cara', email: 'cara@example.org' } });
          return members;
        },
      }),
    }),
  });
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(fake.db.collection, collection);
  assert.equal(tierOn(fake, 'cara@example.org'), 'operator');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), 'operator');
});

test('withdrawing ends the access an invite gave, also when the address is invited again before the next sync', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const { inviteId } = await invite(fake, 'cara@example.org', 'owner');
  await grantedByInvite(fake, 'cara@example.org');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), 'operator');

  fake.state.clock += 1000;
  await withdrawInvite({ db: fake.db, now: fake.deps.now }, { body: { orgId: 'o1', inviteId }, user: ANA });
  await invite(fake, 'cara@example.org', 'editor');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), null);
});

test('the build masks each team address in the Actions log, invited ones too', async (t) => {
  const fake = setup({ env: { GITHUB_ACTIONS: 'true' } });
  await invite(fake, 'cara@example.org', 'owner');
  const printed = t.mock.method(console, 'log', () => {});
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const lines = printed.mock.calls.map((call) => call.arguments[0]);
  for (const who of ['ana', 'ben', 'cara']) assert.ok(lines.includes(`::add-mask::${who}@example.org`), who);
});

test('the first sync on an older site does not undo an Access page removal', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  // A site built before #839: no console record, and an operator took Bo off.
  const ref = fake.clientFirestore.doc('config/bootstrap');
  const { consoleAdminEmails, consoleStaffEmails, ...older } = (await ref.get()).data();
  await ref.set({ ...older, adminEmails: older.adminEmails.filter((email) => email !== 'bo@example.org') });
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'bo@example.org'), null);
  assert.ok(fake.clientFirestore.read('config/bootstrap').consoleAdminEmails.includes('bo@example.org'));
});

test('the first sync on an older site lists console and site differences and changes no access', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  // A site built before #839, then changed in the console before its first sync (#848).
  const ref = fake.clientFirestore.doc('config/bootstrap');
  const { consoleAdminEmails, consoleStaffEmails, ...older } = (await ref.get()).data();
  await ref.set({ ...older, adminEmails: [...older.adminEmails, 'local@example.org'] });
  await changeMemberRole({ db: fake.db }, { body: { orgId: 'o1', uid: 'bo', role: 'editor', expectedVersion: await memberVersion(fake.db, 'bo') }, user: ANA });
  await join(fake, 'cara@example.org', 'owner');
  const warnings = [];
  fake.deps.log = { ...fake.deps.log, warn: (line) => warnings.push(line) };
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.deepEqual(warnings.sort(), [
    'team sync: a1 review: bo@example.org console editor, site operator',
    'team sync: a1 review: cara@example.org console owner, site none',
    'team sync: a1 review: local@example.org console none, site operator',
  ]);
  assert.equal(tierOn(fake, 'bo@example.org'), 'operator');
  assert.equal(tierOn(fake, 'cara@example.org'), null);
  warnings.length = 0;
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.deepEqual(warnings, []);
});

test('the first sync on an older site lists a staff grant that core/auth.cjs refuses', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const ref = fake.clientFirestore.doc('config/bootstrap');
  const { consoleAdminEmails, consoleStaffEmails, ...older } = (await ref.get()).data();
  // Ben is a console Editor on the staff list, which this staffExpiry refuses.
  await ref.set({ ...older, staffExpiry: new Date(NOW) });
  assert.ok(older.staffEmails.includes('ben@example.org'));
  const warnings = [];
  fake.deps.log = { ...fake.deps.log, warn: (line) => warnings.push(line) };
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.deepEqual(warnings, ['team sync: a1 review: ben@example.org console editor, site none']);
});

test('a team sync keeps a staffExpiry that is not a plain map', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const ref = fake.clientFirestore.doc('config/bootstrap');
  // The fake store keeps a Date where Firestore keeps a Timestamp.
  await ref.update({ staffEmails: ['old@example.org'], staffExpiry: new Date(NOW) });
  assert.equal(tierOn(fake, 'old@example.org'), null);
  await join(fake, 'dee@example.org', 'editor');
  const warnings = [];
  fake.deps.log = { ...fake.deps.log, warn: (line) => warnings.push(line) };
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  // core/auth.cjs refuses all staff for it, so the new Editor is named (#849).
  assert.deepEqual(warnings, ['team sync: a1 review: staffExpiry is not a map; new staff dee@example.org are refused']);
  assert.equal(tierOn(fake, 'dee@example.org'), null);
  assert.equal(fake.clientFirestore.read('config/bootstrap').staffExpiry.getTime(), NOW);
  assert.equal(tierOn(fake, 'old@example.org'), null);
});

test('a provisioning retry names new staff that a staffExpiry which is not a plain map refuses', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  await fake.clientFirestore.doc('config/bootstrap').update({ staffExpiry: new Date(NOW) });
  await join(fake, 'dee@example.org', 'editor');
  const warnings = [];
  fake.deps.log = { ...fake.deps.log, warn: (line) => warnings.push(line) };
  await fake.db.doc('applications/a1').update({ status: 'building' });
  // Actions logs are public, so the warning there leaves the address out.
  fake.deps.env.GITHUB_ACTIONS = 'true';
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(warnings, ['team sync: a1 review: staffExpiry is not a map; new staff *** are refused']);
  assert.match(fake.db.read('console_builds/a1').steps.find((step) => step.id === 'seed').detail, /updated the site team/);
});

test('a build, an access sync and a team sync refuse a missing operator address and name the secret', async () => {
  for (const name of ['EVENT_SUPPORT_ADMIN_EMAILS', 'EVENT_PROJECT_OWNER_EMAILS', 'EVENT_ALERT_EMAIL']) {
    const fake = setup({ env: { [name]: ' ' } });
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
    assert.match(fake.db.read('console_builds/a1').error, new RegExp(`no value for ${name}`));
    assert.equal(fake.state.project, null, 'nothing is created');
  }
  const fake = setup({ env: { EVENT_SUPPORT_ADMIN_EMAILS: '' } });
  await existingSite(fake);
  const lines = capture(fake);
  assert.equal(await syncAccess({ appId: 'a1', deps: fake.deps }), 1);
  const before = fake.calls.length;
  assert.equal(await syncTeams({ deps: fake.deps }), 2);
  assert.equal(fake.calls.length, before);
  assert.match(lines.join('\n'), /team sync: the run has no value for EVENT_SUPPORT_ADMIN_EMAILS/);
});

test('a team sync skips a site with no project and still succeeds', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  // A ready application whose build record names no project, as the rehearsal organization.
  await fake.db.doc('applications/a2').set({ ...fake.db.read('applications/a1'), status: 'ready' });
  const warnings = [];
  fake.deps.log = { ...fake.deps.log, warn: (line) => warnings.push(line) };
  await join(fake, 'cara@example.org', 'owner');
  assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(tierOn(fake, 'cara@example.org'), 'operator');
  assert.deepEqual(warnings, ['team sync: a2 skipped: the build record has no project']);
});

test('a finished build and each saved team change are owed until a sync without a failure', async () => {
  const fake = setup();
  const owed = () => {
    const { change = null, synced = null } = fake.db.read('team_sync/state') || {};
    return change !== synced;
  };
  const sync = async () => assert.equal(await syncTeams({ deps: fake.deps }), 0);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(owed(), true, 'the sync skips a site during its build');
  await sync();
  assert.equal(owed(), false);
  const version = () => memberVersion(fake.db, 'cara');
  const { inviteId } = await invite(fake, 'dee@example.org', 'editor');
  assert.equal(owed(), false, 'an invite gives no access before the person accepts it');
  for (const change of [
    () => join(fake, 'cara@example.org', 'owner'),
    async () => changeMemberRole({ db: fake.db }, { body: { orgId: 'o1', uid: 'cara', role: 'editor', expectedVersion: await version() }, user: ANA }),
    async () => removeMember({ db: fake.db }, { body: { orgId: 'o1', uid: 'cara', expectedVersion: await version() }, user: ANA }),
    () => withdrawInvite({ db: fake.db, now: fake.deps.now }, { body: { orgId: 'o1', inviteId }, user: ANA }),
  ]) {
    await change();
    assert.equal(owed(), true);
    await sync();
    assert.equal(owed(), false);
  }
  await join(fake, 'cara@example.org', 'editor');
  for (const uid of ['ana', 'bo']) await fake.db.doc(`organizations/o1/members/${uid}`).delete();
  assert.equal(await syncTeams({ deps: fake.deps }), 1);
  assert.equal(owed(), true);
});

test('a team sync never removes the last client operator or a support account', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const before = fake.clientFirestore.read('config/bootstrap');
  for (const uid of ['ana', 'bo']) await fake.db.doc(`organizations/o1/members/${uid}`).delete();
  assert.equal(await syncTeams({ deps: fake.deps }), 1);
  assert.deepEqual(fake.clientFirestore.read('config/bootstrap'), before);
});

test('a dead token fails clearly, keeps the console copy, and says nothing the provider said', async () => {
  const fake = setup({ cloud: { stripeToken: 'someone-else' } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const record = fake.db.read('console_builds/a1');
  assert.equal(record.failedStep, 'tickets');
  assert.match(record.error, /HTTP 401.*connect the Stripe account again/);
  assert.ok(!JSON.stringify(record).includes(STRIPE_TOKEN));
  assert.equal(fake.clientSecrets.store.has('TICKETING_API_TOKEN'), false);
  assert.equal(fake.consoleSecrets.store.get('connection-stripe-a1'), STRIPE_TOKEN);
  const owners = fake.mailer.sent.filter((mail) => mail.kind === 'status');
  assert.deepEqual(owners.map(({ to, status }) => [to, status]), [
    ['ana@example.org', 'build-reconnect'], ['bo@example.org', 'build-reconnect'],
  ]);
  assert.match(owners[0].link, /\/organizations\/o1\/applications\/a1$/);
  assert.ok(!JSON.stringify(owners).includes('github.example'));
});

test('a provider outage in the tickets step alerts operators and sends no Owner email', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  fake.deps.fetch = (url, init) => {
    const address = new URL(url);
    return address.origin === 'https://api.stripe.com' && address.pathname === '/v1/account'
      ? Promise.resolve(answer({}, 503)) : fetch(url, init);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const record = fake.db.read('console_builds/a1');
  assert.equal(record.failedStep, 'tickets');
  assert.equal(record.needsReconnect, false);
  assert.deepEqual(statusMail(fake.mailer), []);
  assert.match(notices(fake.mailer).find((notice) => notice.noticeKind === 'build-run-failed').problem, /HTTP 503/);
});

test('a token for another account fails', async () => {
  const fake = setup({ accounts: { stripe: { accountId: 'acct_other', connectedBy: 'ana' } } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /another account/);
});

test('a test-mode connection fails a live build and its token is deleted', async () => {
  const fake = setup({
    app: { connections: { stripe: { connected: true, displayName: 'NC Local', livemode: false } } },
    secrets: { 'connection-stripe-a1': TEST_TOKEN },
    cloud: { stripeToken: TEST_TOKEN },
  });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /test mode, and this is a live build/);
  assert.deepEqual(remainingConnectionTokens(fake), []);
  assert.equal(fake.clientSecrets.store.has('TICKETING_API_TOKEN'), false);
  assert.ok(!fake.calls.some((c) => new URL(c.url).host === 'api.stripe.com'), 'a test token is not used');
  assert.ok(notices(fake.mailer).some((n) => n.noticeKind === 'build-run-failed'));
});

test('a test token with a live label still fails a live build', async () => {
  const fake = setup({ secrets: { 'connection-stripe-a1': TEST_TOKEN } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /test mode/);
});

test('a test-mode run builds with a test-mode connection, and records that it did', async () => {
  const fake = setup({
    app: { connections: { stripe: { connected: true, displayName: 'NC Local', livemode: false } } },
    secrets: { 'connection-stripe-a1': TEST_TOKEN },
    cloud: { stripeToken: TEST_TOKEN },
  });
  const deleteSecret = fake.consoleSecrets.deleteSecret.bind(fake.consoleSecrets);
  fake.consoleSecrets.deleteSecret = async (id) => {
    if (id.startsWith('stripe-webhook-')) throw new Error('secret delete: HTTP 403');
    return deleteSecret(id);
  };
  assert.equal(await provision({ appId: 'a1', testMode: true, deps: fake.deps }), 0);
  assert.equal(fake.db.read('console_builds/a1').testMode, true);
  assert.equal(fake.state.endpoints.length, 1);
  assert.equal(fake.state.endpoints[0].api_version, require('stripe').API_VERSION);
  assert.equal(fake.state.variables.EVENT_STRIPE_MODE, 'test');
});

test('direct test Stripe endpoint retries replace version drift and reuse the pinned endpoint', async () => {
  const fake = setup({
    accounts: { stripe: { accountId: 'acct_1', livemode: false, connectedBy: 'ana' } },
    secrets: { 'connection-stripe-a1': TEST_TOKEN },
    cloud: { stripeToken: TEST_TOKEN },
  });
  const retry = async () => {
    await fake.db.doc('applications/a1').update({ status: 'building' });
    return provision({ appId: 'a1', testMode: true, deps: fake.deps });
  };
  assert.equal(await provision({ appId: 'a1', testMode: true, deps: fake.deps }), 0);
  for (const apiVersion of [null, '2020-08-27']) {
    const oldId = fake.state.endpoints[0].id;
    fake.state.endpoints[0].api_version = apiVersion;
    assert.equal(await retry(), 0);
    assert.equal(fake.state.endpoints.length, 1);
    const endpoint = fake.state.endpoints[0];
    assert.notEqual(endpoint.id, oldId);
    assert.equal(endpoint.api_version, require('stripe').API_VERSION);
    assert.equal(fake.db.read('console_builds/a1').stripeEndpointId, endpoint.id);
    const made = fake.state.endpointsMade;
    assert.equal(await retry(), 0);
    assert.equal(fake.state.endpointsMade, made, 'a matching version and saved secret need no replacement');
    assert.equal(fake.state.endpoints[0].id, endpoint.id);
  }
});

test('a direct test Stripe endpoint whose signing secret is lost is replaced', async () => {
  const url = `https://us-central1-${PROJECT}.cloudfunctions.net/ticketingWebhook`;
  const fake = setup({
    app: { connections: { stripe: { connected: true, displayName: 'NC Local', livemode: false } } },
    secrets: { 'connection-stripe-a1': TEST_TOKEN },
    cloud: { stripeToken: TEST_TOKEN, endpoints: [{ id: 'we_old', url, status: 'enabled', enabled_events: [] }] },
  });
  assert.equal(await provision({ appId: 'a1', testMode: true, deps: fake.deps }), 0);
  assert.deepEqual(fake.state.endpoints.map((e) => e.id), ['we_1']);
  assert.ok(fake.state.endpoints[0].enabled_events.includes('checkout.session.completed'));
  assert.equal(fake.clientSecrets.store.get('TICKETING_WEBHOOK_SECRET'), 'whsec_fixture');
});

test('a second live Stripe site registers its own route without changing another site', async () => {
  const fake = setup();
  const other = { appId: 'a2', projectId: 'er-second', region: 'us-central1' };
  await fake.db.doc('console_stripe_routes/acct_other').set(other);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(fake.db.read('console_stripe_routes/acct_other'), other);
  assert.equal(fake.db.read('console_stripe_routes/acct_1').appId, 'a1');
  assert.equal(fake.state.endpoints.length, 0);
});

test('a live Stripe account another site already claimed is refused before its token moves', async () => {
  const fake = setup();
  const winner = { appId: 'a2', projectId: 'er-second', region: 'us-central1' };
  await fake.db.doc('console_stripe_routes/acct_1').set(winner);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const record = fake.db.read('console_builds/a1');
  assert.equal(record.failedStep, 'tickets');
  assert.match(record.error, /already routes to another site.*connect a different live account/);
  assert.deepEqual(fake.db.read('console_stripe_routes/acct_1'), winner);
  assert.equal(fake.clientSecrets.store.has('TICKETING_API_TOKEN'), false);
  assert.equal(fake.consoleSecrets.store.get('connection-stripe-a1'), STRIPE_TOKEN);
});

function eventbriteRequest() {
  const frozen = { ...application().frozen, tickets: { choice: 'eventbrite' } };
  return {
    app: {
      frozen,
      answers: frozen,
      connections: { eventbrite: { connected: true, displayName: 'NC Local', event: { id: '555', name: 'Summit' } } },
    },
    accounts: { eventbrite: { accountId: 'u1', connectedBy: 'ana', eventOrganizationId: 'org-holding-the-event' } },
    secrets: { 'connection-eventbrite-a1': EVENTBRITE_TOKEN, 'connection-stripe-a1': STRIPE_TOKEN },
  };
}

test('Eventbrite: registering the webhook uses the organization that holds the event', async () => {
  const fake = setup(eventbriteRequest());
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const register = fake.commands.find((c) => c.args[0] === 'scripts/register-ticketing-webhook.cjs');
  assert.equal(register.env.EVENT_TICKETING_ORGANIZATION_ID, 'org-holding-the-event');
  assert.equal(register.env.TICKETING_API_TOKEN, EVENTBRITE_TOKEN);
  assert.equal(register.env.TICKETING_WEBHOOK_SECRET, fake.clientSecrets.store.get('TICKETING_WEBHOOK_SECRET'));
  assert.equal(register.env.EVENT_TICKETING_EVENT_ID, '555');
  assert.deepEqual(remainingConnectionTokens(fake), []);
  assert.ok(fake.calls.some((c) => c.url.endsWith('/v3/events/555/')));
});

test('with no ticket account nothing moves, and any leftover is deleted', async () => {
  const frozen = { ...application().frozen, tickets: { choice: 'spreadsheet' } };
  const fake = setup({ app: { frozen, answers: frozen, connections: {} }, accounts: {} });
  const deleteSecret = fake.consoleSecrets.deleteSecret.bind(fake.consoleSecrets);
  fake.consoleSecrets.deleteSecret = async (id) => {
    if (id.startsWith('stripe-webhook-')) throw new Error('secret delete: HTTP 403');
    return deleteSecret(id);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.variables.EVENT_TICKETING_PROVIDER, 'manual');
  assert.equal(fake.state.variables.EVENT_TICKETING_EVENT_ID, 'nclocal');
  assert.deepEqual(remainingConnectionTokens(fake), []);
  assert.equal(fake.clientSecrets.store.has('TICKETING_API_TOKEN'), false);
  assert.ok(!fake.commands.some((c) => c.args[0].includes('register-ticketing')));
});

test('the Environment masks the Stripe identifier and preserves the deploy settings', async () => {
  const sodium = require('libsodium-wrappers');
  await sodium.ready;
  const pair = sodium.crypto_box_keypair();
  const fake = setup({ cloud: { environmentPublicKey: Buffer.from(pair.publicKey).toString('base64') } });
  await provision({ appId: 'a1', deps: fake.deps });
  assert.equal(fake.state.environment.name, 'nclocal');
  assert.deepEqual(fake.state.environment.deployment_branch_policy, { protected_branches: false, custom_branch_policies: true });
  assert.deepEqual(fake.state.branchRules, [{ name: 'main', type: 'branch' }]);
  const asked = fake.calls.find((c) => c.url.endsWith('/access_tokens')).body;
  assert.deepEqual(asked, { repositories: ['repo'], permissions: { administration: 'write', environments: 'write', actions: 'read' } });

  const { variables } = fake.state;
  const secret = fake.state.environmentSecrets.EVENT_STRIPE_ACCOUNT_ID;
  assert.equal(secret.key_id, 'key-1');
  const account = Buffer.from(sodium.crypto_box_seal_open(Buffer.from(secret.encrypted_value, 'base64'), pair.publicKey, pair.privateKey)).toString();
  assert.equal(account, 'acct_1');
  assert.doesNotMatch(JSON.stringify(secret), /acct_1/);
  const checked = validateDeployEnv({ ...variables, EVENT_STRIPE_ACCOUNT_ID: account });
  assert.deepEqual([checked.ok, checked.missing, checked.errors], [true, [], []]);
  assert.equal(variables.WIF_SERVICE_ACCOUNT, DEPLOY);
  assert.equal(variables.WIF_PROVIDER, `projects/${NUMBER}/locations/global/workloadIdentityPools/github-actions/providers/github`);
  assert.equal(variables.EVENT_PUBLIC_URL, `https://${DOMAIN}`);
  assert.equal(variables.EVENT_STRIPE_ACCOUNT_ID, undefined);
  assert.ok(!fake.calls.some((c) => c.url.includes('/variables') && c.body?.name === 'EVENT_STRIPE_ACCOUNT_ID'));
  assert.equal(variables.EVENT_STRIPE_MODE, 'live');
  assert.equal(variables.EVENT_OPERATOR_NOTIFIER, 'email');

  // Deletion must repair the secret, and a new merchant must not reuse an old binding.
  for (const accountId of ['acct_1', 'acct_2']) {
    if (accountId === 'acct_1') delete fake.state.environmentSecrets.EVENT_STRIPE_ACCOUNT_ID;
    fake.state.stripeAccountId = accountId;
    await fake.db.collection('console_connections').doc('a1').set({ stripe: { accountId, connectedBy: 'ana' } });
    await fake.db.collection('applications').doc('a1').update({ status: 'building' });
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    const current = fake.state.environmentSecrets.EVENT_STRIPE_ACCOUNT_ID;
    const decrypted = sodium.crypto_box_seal_open(Buffer.from(current.encrypted_value, 'base64'), pair.publicKey, pair.privateKey);
    assert.equal(Buffer.from(decrypted).toString(), accountId);
    assert.equal(fake.db.read('console_builds/a1').stripeEnvironmentBinding, `nclocal:${accountId}`);
  }
});

test('a refused masked identifier write stops before deployment without logging the provider body', async () => {
  const fake = setup({ cloud: { environmentSecretRefused: true } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.state.runs.length, 0);
  const record = fake.db.read('console_builds/a1');
  assert.match(record.error, /write the Stripe account identifier: HTTP 403/);
  assert.doesNotMatch(record.error, /acct_1/);
});

test('it seeds before one deploy and verifies the public release before readiness', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  fake.deps.fetch = async (url, init) => {
    if (url.endsWith('/dispatches')) {
      assert.equal(fake.clientFirestore.read('config/event').sender.domainVerified, true);
      assert.equal(fake.state.webhooks.length, 0);
    }
    if (url === `https://${DOMAIN}/version.json`) {
      assert.equal(fake.state.webhooks.length, 2);
      assert.deepEqual(statusMail(fake.mailer), []);
    }
    return fetch(url, init);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(fake.state.runs.map((run) => run.inputs), [{ client: 'nclocal', provision_run_id: '42', provision: 'true' }]);
  assert.ok(fake.calls.some(({ url }) => url === `https://${DOMAIN}/version.json`));
  const init = fake.commands.find((c) => c.args[0] === 'scripts/init-event.cjs');
  assert.deepEqual(init.args, [
    'scripts/init-event.cjs', '--answers', '/fake/answers.json',
    '--admin', 'ana@example.org', '--admin', 'bo@example.org', '--staff', 'ben@example.org',
  ]);
  assert.equal(fake.answersWritten[0].providers.email.announcementStream, 'announcements');
  assert.deepEqual(fake.answersWritten[0].providers.notifier, {
    operatorEmail: 'alerts@example.org',
  });
  assert.equal(fake.answersWritten[0].event.sender.email.endsWith(`@${DOMAIN}`), true);
});

test('a wrong public release stops readiness and a retry reuses the successful deploy', async () => {
  const fake = setup();
  fake.state.publicRevision = 'b'.repeat(40);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.db.read('console_builds/a1').failedStep, 'public-site');
  assert.equal(fake.db.read('applications/a1').status, 'building');
  assert.deepEqual(statusMail(fake.mailer), []);
  fake.state.publicRevision = null;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 1);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
});

test('a retry on newer code can reuse the already live site at the original build revision', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 1);
  const patched = 'b'.repeat(40);
  fake.deps.env.GITHUB_SHA = patched;
  fake.state.sourceRevision = patched;
  fake.state.clock += 3600000;
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 1);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
});

test('a new build attempt can retry a cancelled full deploy at the current main revision', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs[0].head_sha, ENV.GITHUB_SHA);
  fake.state.runs[0].conclusion = 'cancelled';
  fake.deps.env.GITHUB_RUN_ID = '43';
  fake.deps.env.GITHUB_SHA = fake.state.sourceRevision = 'b'.repeat(40);
  fake.state.compareStatus = 'ahead';
  fake.state.clock += 3600000;
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 2);
  assert.equal(fake.state.runs[1].head_sha, fake.deps.env.GITHUB_SHA);
  assert.equal(fake.state.runs[1].inputs.sha, undefined);
});

test('a retry cannot reuse deployment runs from before the original build revision', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  for (const run of fake.state.runs) {
    run.head_sha = 'b'.repeat(40);
    run.display_title = run.display_title.replace(/ [a-f0-9]{40}$/, ` ${run.head_sha}`);
  }
  fake.deps.env.GITHUB_SHA = fake.state.sourceRevision = 'c'.repeat(40);
  fake.state.clock += 3600000;
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 2);
  assert.equal(fake.state.runs[1].head_sha, fake.deps.env.GITHUB_SHA);
  assert.ok(fake.calls.filter((c) => c.url.endsWith('/dispatches')).every((c) => c.body.ref === 'main'));
});

test('a legacy failed build can finish from an out-of-band live deploy with no replacement resources', async () => {
  const answers = { ...application().frozen, tickets: { choice: 'spreadsheet' } };
  const fake = setup({ app: { answers, frozen: answers, connections: {} }, secrets: {}, accounts: {} });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const buildRef = fake.db.doc('console_builds/a1');
  const record = { ...(await buildRef.get()).data() };
  const { steps } = record;
  delete record.deploymentSource;
  delete record.deployInputsChangedAt;
  await buildRef.set({ ...record, state: 'failed', ownersEmailedAt: null, steps: steps.slice(0, -2) });
  await fake.db.doc('applications/a1').update({ status: 'building' });
  fake.deps.env.GITHUB_SHA = fake.state.sourceRevision = 'c'.repeat(40);
  fake.deps.env.GITHUB_RUN_ID = '43';
  fake.state.compareStatus = 'ahead';
  fake.state.clock += 3600000;
  Object.assign(fake.state.runs[0], {
    display_title: 'Deploy nclocal', head_sha: 'b'.repeat(40), created_at: new Date(fake.state.clock).toISOString(),
  });
  fake.calls.length = 0;
  fake.commands.length = 0;
  fake.mailer.sent.length = 0;
  const logs = [];
  fake.deps.log.log = (line) => logs.push(line);

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 1);
  const build = fake.db.read('console_builds/a1');
  assert.deepEqual(build.deploymentSource, { runId: '42', sha: ENV.GITHUB_SHA });
  assert.deepEqual(build.steps.slice(0, -2), steps.slice(0, -2));
  assert.equal(build.steps.at(-2).state, 'done');
  assert.deepEqual(logs.filter((line) => !line.startsWith('provision-client: Hosting ')), [
    ...build.steps.slice(0, -1).map(({ id }) => `provision-client: skipped ${id} after live readback`),
    'provision-client: running ready',
  ]);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
  assert.deepEqual(statusMail(fake.mailer), ['ready', 'ready']);
  assert.equal(fake.state.servers.length, 1);
  assert.deepEqual(fake.commands, []);
  const reads = [':getIamPolicy', ':testIamPermissions', '/access_tokens'];
  assert.ok(fake.calls.every(({ method, url }) => method === 'GET' || (method === 'POST' && reads.some((suffix) => url.endsWith(suffix)))));
});

test('a retry can redeploy when the old deploy has aged out of the live history window', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  await fake.db.doc('applications/a1').update({ status: 'building' });
  const oldRunId = fake.state.runs.at(-1).id;
  const fetch = fake.deps.fetch;
  fake.deps.fetch = async (address, init) => {
    const response = await fetch(address, init);
    const url = new URL(address);
    if (init.method !== 'GET' || !url.pathname.endsWith('/workflows/deploy.yml/runs')
        || url.searchParams.has('event')) return response;
    const { workflow_runs: runs } = await response.json();
    return answer({ workflow_runs: runs.filter(({ id }) => id !== oldRunId) });
  };
  fake.calls.length = 0;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 2);
  assert.equal(fake.state.runs.at(-1).inputs.provision, 'true');
  assert.ok(!fake.calls.some(({ url }) => new URL(url).pathname.endsWith(`/runs/${oldRunId}/jobs`)));
});

test('a completed workflow without a site smoke check must deploy the unfinished site', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  fake.state.runs[0].smoke = false;
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 2);
  assert.equal(fake.state.runs[1].inputs.provision, 'true');
  assert.equal(fake.db.read('applications/a1').status, 'ready');
});

const mailHooks = (fake) => fake.state.webhooks.map((hook) => hook.MessageStream).sort().join(',');
const resumeRepairs = [
  ['project', (fake) => fake.state.services.delete('artifactregistry.googleapis.com'),
    (fake) => fake.state.services.has('artifactregistry.googleapis.com')],
  ['firebase', (fake) => { fake.state.firebase = false; }, (fake) => fake.state.firebase],
  ['deploy-identity', (fake) => { fake.state.role = null; }, (fake) => fake.state.role !== null],
  ['web-address', (fake) => { fake.state.dns = fake.state.dns.filter((record) => record.type !== 'A'); },
    (fake) => fake.state.dns.some((record) => record.type === 'A' && record.name === DOMAIN)],
  ['sign-in', (fake) => { fake.state.auth.authorizedDomains = ['localhost']; },
    (fake) => fake.state.auth.authorizedDomains.some((domain) => domain === DOMAIN)],
  ['email', (fake) => { fake.state.streams = fake.state.streams.filter((stream) => stream.ID === 'outbound'); },
    (fake) => fake.state.streams.some((stream) => stream.ID === 'announcements')],
  ['tickets', (fake) => fake.consoleSecrets.store.set('connection-eventbrite-a1', EVENTBRITE_TOKEN),
    (fake) => !fake.consoleSecrets.store.has('connection-eventbrite-a1')],
  ['environment', (fake) => { fake.state.variables.EVENT_OTP_SEND_CEILING_PER_HOUR = '123'; },
    (fake) => fake.state.variables.EVENT_OTP_SEND_CEILING_PER_HOUR === '500' && fake.state.runs.length === 2],
  ['full-deploy', (fake) => { fake.state.runs = []; },
    (fake) => fake.state.runs.length === 1 && fake.state.runs[0].inputs.provision === 'true'],
  ['mail-webhooks', (fake) => { fake.state.webhooks = []; },
    (fake) => mailHooks(fake) === 'announcements,outbound'],
  ['seed', (fake) => fake.clientFirestore.doc('config/event').delete(),
    (fake) => fake.clientFirestore.read('config/event').sender.domainVerified === true],
];

for (const [id, loseResult, hasResult] of resumeRepairs) {
  test(`retry repairs a missing ${id} result after verifying the earlier steps`, async () => {
    const answers = { ...application().frozen, tickets: { choice: 'spreadsheet' } };
    const fake = setup({ app: { answers, frozen: answers, connections: {} }, secrets: {}, accounts: {} });
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    const previous = fake.db.read('console_builds/a1').steps;
    const index = previous.findIndex((step) => step.id === id);
    await fake.db.doc('applications/a1').update({ status: 'building' });
    fake.state.clock += 60_000;
    await loseResult(fake);

    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    assert.equal(hasResult(fake), true);
    const next = fake.db.read('console_builds/a1').steps;
    assert.deepEqual(next.slice(0, index), previous.slice(0, index));
    assert.equal(next[index].at.getTime(), fake.state.clock);
    assert.equal(fake.state.servers.length, 1);
    assert.equal(fake.db.read('applications/a1').status, 'ready');
  });
}

test('retry deploys environment input changes if a previous attempt lost its readback after writing them', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  await fake.db.doc('applications/a1').update({ status: 'building' });
  fake.state.clock += 60_000;
  fake.state.variables.EVENT_OTP_SEND_CEILING_PER_HOUR = '123';
  const fetch = fake.deps.fetch;
  fake.deps.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const result = await fetch(url, init);
    if (init.method === 'PATCH' && path.endsWith('/variables/EVENT_OTP_SEND_CEILING_PER_HOUR')) throw new Error('lost response');
    return result;
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.db.read('console_builds/a1').failedStep, 'environment');
  assert.equal(fake.state.variables.EVENT_OTP_SEND_CEILING_PER_HOUR, '500');

  fake.deps.fetch = fetch;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 2);
  assert.equal(fake.state.runs[1].inputs.provision, 'true');
});

const MOUNT = 'https://client.example.test/events/summit/';

// Publish and remove confirm the route the operator's page read with get.
async function mountVersion(db, routeMaps) {
  return (await manageEventMount({ db, routeMaps }, { body: { action: 'get', appId: 'a1' }, user: ops })).body.route?.confirmationVersion;
}

async function enrollMountedEvent(db, publicBase = MOUNT) {
  await consentEventMount({ db }, { body: { appId: 'a1', orgId: 'o1', publicBase, confirm: true }, user: ana });
  await manageEventMount({ db }, { body: {
    action: 'enroll', appId: 'a1', publicBase, authorityReference: 'fixture-approval', confirmAuthority: true,
  }, user: ops });
}

test('provision retries keep the root while staged and preserve the published base for both builds', async () => {
  const fake = setup();
  const { routeMaps } = fakeRouteMap();
  fake.deps.routeMaps = routeMaps;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  await fake.db.doc('applications/a1').update({ status: 'building' });
  await fake.db.doc('console_builds/a1').update({ state: 'failed', ownersEmailedAt: null });
  fake.mailer.sent.length = 0;
  await enrollMountedEvent(fake.db);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const variables = fake.state.variables;
  assert.equal(variables.EVENT_PUBLIC_URL, `https://${DOMAIN}`);
  assert.equal(variables.VITE_EVENT_PUBLIC_URL, `https://${DOMAIN}`);
  assert.equal(fake.mailer.sent.find(({ status }) => status === 'ready').adminLink, `https://${DOMAIN}/admin`);

  await manageEventMount({ db: fake.db, routeMaps }, { body: {
    action: 'publish', appId: 'a1', expectedVersion: await mountVersion(fake.db, routeMaps), publicBase: MOUNT, publicTitle: 'Summit', confirm: true,
  }, user: ops });
  await fake.db.doc('applications/a1').update({ status: 'building' });
  await fake.db.doc('console_builds/a1').update({ state: 'failed', ownersEmailedAt: null });
  fake.mailer.sent.length = 0;
  const previousRuns = fake.state.runs.length;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, previousRuns + 1);
  assert.equal(variables.EVENT_PUBLIC_URL, MOUNT);
  assert.equal(variables.VITE_EVENT_PUBLIC_URL, MOUNT);
  assert.equal(variables.VITE_FIREBASE_AUTH_DOMAIN, `${PROJECT}.firebaseapp.com`);
  assert.equal(variables.EVENT_ALLOWED_ORIGINS, `https://${DOMAIN},https://${PROJECT}.web.app,https://client.example.test`);
  const publisher = resolvePublisherEnv({ ...variables, EVENT_STRIPE_ACCOUNT_ID: 'acct_1' });
  assert.equal(publisher.ok, true, publisher.message);
  const plan = buildPlan({ env: publisher.resolved, generatedDir: '/fixture/generated' });
  assert.equal(plan.find(({ stage }) => stage === 'build').env.VITE_EVENT_PUBLIC_URL, MOUNT);
  assert.equal(plan.find(({ stage }) => stage === 'build').env.VITE_FIREBASE_AUTH_DOMAIN, `${PROJECT}.firebaseapp.com`);
  assert.ok(plan.at(-1).args.includes(PROJECT));
  assert.equal(fake.db.read('console_event_mounts/a1').hostingOrigin, `https://${PROJECT}.web.app`);
  assert.equal(fake.db.read('console_event_mounts/a1').appliedPublicBase, MOUNT);
  const ready = fake.mailer.sent.find(({ status }) => status === 'ready');
  assert.equal(ready.adminLink, `${MOUNT}admin`);

  await fake.db.doc('applications/a1').update({ status: 'building' });
  await fake.db.doc('console_builds/a1').update({ state: 'failed' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, previousRuns + 1);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
});

/** A built site whose Owner just connected Stripe again in the console. */
async function reconnectedSite({ livemode = true, token = STRIPE_TOKEN, record = {}, variables = {}, ...options } = {}) {
  const fake = setup({
    app: { connections: { stripe: { connected: true, livemode, connectedAt: new Date(NOW) } } },
    accounts: { stripe: { accountId: 'acct_1', connectedBy: 'site:owner', livemode } },
    secrets: { CONSOLE_STRIPE_WEBHOOK_SECRET: 'whsec_shared_fixture', ...(token ? { 'connection-stripe-a1': token } : {}) },
    ...options,
  });
  await existingSite(fake, { record: { resources: { environment: 'nclocal' }, ...record } });
  fake.state.stripeToken = token;
  fake.state.environment = { name: 'nclocal' };
  fake.state.variables = {
    EVENTRUNNER_REQUEST_ID: 'a1', EVENT_FIREBASE_PROJECT_ID: PROJECT,
    EVENT_TICKETING_PROVIDER: 'stripe', EVENT_STRIPE_MODE: livemode ? 'live' : 'test', ...variables,
  };
  fake.client = fake.deps.clientDb();
  await fake.client.collection('config').doc('providers').set({ ticketing: { stripeAccountId: 'acct_1' } });
  await fake.client.collection('ticket_catalog').doc('connection').set({ ended: true, at: new Date(NOW) });
  await fake.deps.clientSecrets().writeSecret('TICKETING_API_TOKEN', 'rk_live_ended');
  const bound = (secret, version) => ({ key: secret, projectId: PROJECT, secret, version });
  const named = (name, ...secrets) => ({
    name: `projects/${PROJECT}/locations/us-central1/functions/${name}`, state: 'ACTIVE',
    serviceConfig: { environmentVariables: { EVENT_BUILD: 'live' }, secretEnvironmentVariables: secrets },
  });
  fake.state.secretVersions = { TICKETING_API_TOKEN: '2', TICKETING_WEBHOOK_SECRET: '5' };
  fake.state.functions = [
    named('ticketingCheckout', bound('TICKETING_API_TOKEN', '1'), bound('TICKETING_WEBHOOK_SECRET', '5')),
    named('processTicketSyncQueue', bound('POSTMARK_SERVER_TOKEN', '1'), bound('TICKETING_API_TOKEN', '1')),
    named('sendAnnouncement', bound('POSTMARK_SERVER_TOKEN', '1')),
  ];
  fake.versions = () => fake.state.functions.map(({ serviceConfig }) => (
    Object.fromEntries(serviceConfig.secretEnvironmentVariables.map(({ secret, version }) => [secret, version]))
  ));
  fake.functionWrites = () => fake.calls.filter(({ method, url }) => method === 'PATCH' && url.includes('cloudfunctions')).length;
  fake.lines = [];
  const line = (...args) => fake.lines.push(args.join(' '));
  fake.deps.log = { log: line, warn: line, error: line };
  fake.mark = async () => (await fake.client.collection('ticket_catalog').doc('connection').get()).data();
  fake.siteToken = () => fake.deps.clientSecrets().readSecret('TICKETING_API_TOKEN');
  return fake;
}
const connect = (fake) => connectStripe({ appId: 'a1', deps: fake.deps });

test('a key from a new Stripe connection reaches the running functions, and a newer main is not deployed', async () => {
  const fake = await reconnectedSite();
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.equal(await fake.siteToken(), STRIPE_TOKEN);
  assert.equal(await fake.deps.consoleSecrets.readSecret('connection-stripe-a1'), null, 'the console keeps no copy');
  assert.equal(fake.db.read('console_stripe_routes/acct_1').appId, 'a1');
  assert.deepEqual(fake.versions(), [
    { TICKETING_API_TOKEN: '2', TICKETING_WEBHOOK_SECRET: '5' },
    { POSTMARK_SERVER_TOKEN: '1', TICKETING_API_TOKEN: '2' },
    { POSTMARK_SERVER_TOKEN: '1' },
  ]);
  assert.equal(fake.functionWrites(), 2, 'a function without the key is left alone');
  assert.equal(fake.deps.clientSecrets().older.size, 0, 'the ended key is destroyed');
  assert.deepEqual(fake.state.functions[0].serviceConfig.environmentVariables, { EVENT_BUILD: 'live' });
  // A client site changes its version only by a release.
  assert.equal(fake.calls.some(({ url }) => url.includes('/dispatches')), false);
  assert.equal(fake.state.runs.length, 0);
  const { ended, reconnect } = await fake.mark();
  assert.deepEqual([ended, reconnect.state], [true, 'ready'], 'only the site opens paid sales');
  assert.equal(fake.db.read('applications/a1').status, 'ready');

  // A rerun after the move finds the key on the site and every function in order.
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.equal(fake.functionWrites(), 2);
  assert.doesNotMatch(fake.lines.join(), /acct_|rk_|whsec_/, 'the public log names no account and no key');
});

test('a key from a newer connection survives the run before it', async () => {
  const fake = await reconnectedSite();
  const { consoleSecrets, db } = fake.deps;
  const app = db.collection('applications').doc('a1');
  const { readSecret, deleteSecret } = consoleSecrets;
  const stripe = () => fake.db.read('applications/a1').connections.stripe;
  // The Owner connects again after this run read the first key.
  consoleSecrets.readSecret = async function read(id) {
    const value = await readSecret.call(this, id);
    if (id === 'connection-stripe-a1') {
      consoleSecrets.readSecret = readSecret;
      await consoleSecrets.writeSecret(id, 'rk_live_newer');
      await app.update({ connections: { stripe: { ...stripe(), connectedAt: new Date(NOW + 1) } } });
    }
    return value;
  };
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.equal(await consoleSecrets.readSecret('connection-stripe-a1'), 'rk_live_newer');

  // Its own run moves it, and no other connection can start during the delete.
  fake.state.stripeToken = 'rk_live_newer';
  let until = null;
  consoleSecrets.deleteSecret = async function remove(id) {
    until = stripe().change.until;
    return deleteSecret.call(this, id);
  };
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.ok(until > new Date(NOW));
  assert.equal(await fake.siteToken(), 'rk_live_newer');
  assert.equal(await consoleSecrets.readSecret('connection-stripe-a1'), null);
  assert.deepEqual([stripe().connected, stripe().change], [true, undefined], 'the mark is gone');
});

test('a connection that Stripe ends during the move stays ended', async () => {
  const { recordStripeDeauthorization } = require('../console/functions/src/connections.cjs');
  const fake = await reconnectedSite();
  fake.state.clock = NOW + 60_000;
  const { consoleSecrets, db } = fake.deps;
  const { deleteSecret } = consoleSecrets;
  consoleSecrets.deleteSecret = async function remove(id) {
    // Stripe ended it one second after the connection. The notice arrives late.
    await recordStripeDeauthorization(db, { account: 'acct_1', livemode: true, created: Math.floor(NOW / 1000) + 1 }, fake.deps.now());
    return deleteSecret.call(this, id);
  };
  assert.equal(await connect(fake), 1);
  assert.match(fake.lines.join(), /Stripe ended the connection during the move/);
  assert.equal(fake.db.read('applications/a1').connections.stripe, undefined);
  assert.equal(fake.db.read('console_connections/a1').stripe, undefined);
  assert.equal(fake.state.runs.length, 0);
});

test('a connection that Stripe ended is never live again when the move stops half way', async () => {
  const { recordStripeDeauthorization } = require('../console/functions/src/connections.cjs');
  const ended = (fake) => recordStripeDeauthorization(fake.db, { account: 'acct_1', livemode: true, created: Math.floor(NOW / 1000) + 1 }, fake.deps.now());
  // Before the move's own mark: the connection is gone, which is not a newer one.
  const before = await reconnectedSite();
  const { readSecret } = before.deps.consoleSecrets;
  before.deps.consoleSecrets.readSecret = async function read(id) {
    const value = await readSecret.call(this, id);
    await ended(before);
    return value;
  };
  assert.equal(await connect(before), 1);
  assert.match(before.lines.join(), /Stripe ended the connection during the move/);
  assert.equal(before.functionWrites(), 0);

  // After a delete that failed, while the mark is still held.
  const after = await reconnectedSite();
  after.deps.consoleSecrets.deleteSecret = async () => { throw new Error('fixture delete failure'); };
  assert.equal(await connect(after), 1);
  await ended(after);
  assert.equal(after.db.read('applications/a1').connections.stripe.connected, false);
});

test('a test connection reaches only a test-mode site', async () => {
  const token = 'rk_test_fixture';
  const fake = await reconnectedSite({ livemode: false, token, cloud: { stripeToken: token } });
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.equal(await fake.siteToken(), token);
  assert.equal(fake.state.endpoints.length, 1);
  assert.equal(fake.db.read('console_stripe_routes/acct_1'), undefined);
});

test('a connection that does not fit the site changes nothing', async () => {
  const cases = {
    'a test key on a live site': { livemode: false, variables: { EVENT_STRIPE_MODE: 'live' } },
    'a key in test mode with a live record': { token: 'rk_test_fixture' },
    'a live key on a test site': { variables: { EVENT_STRIPE_MODE: 'test' } },
    'no Stripe on the site': { variables: { EVENT_TICKETING_PROVIDER: 'manual' } },
    'the Environment of another request': { variables: { EVENTRUNNER_REQUEST_ID: 'a2' } },
    'another account on the site': { site: 'acct_2' },
    'another account in the build record': { record: { stripeRouteAccountId: 'acct_2' } },
    'a key for another account': { answers: 'acct_2' },
    'a key that Stripe refuses': { refused: true },
    'no connection': { app: { connections: {} } },
  };
  for (const [label, { site, answers, refused, ...options }] of Object.entries(cases)) {
    const fake = await reconnectedSite(options);
    if (site) await fake.client.collection('config').doc('providers').set({ ticketing: { stripeAccountId: site } });
    if (answers) fake.state.stripeAccountId = answers;
    if (refused) fake.state.stripeToken = 'other';
    assert.equal(await connect(fake), 1, label);
    assert.equal(await fake.siteToken(), 'rk_live_ended', label);
    assert.equal(fake.state.runs.length, 0, label);
    assert.equal(fake.db.read('console_stripe_routes/acct_1'), undefined, label);
    assert.doesNotMatch(fake.lines.join(), /acct_|rk_|whsec_/, label);
  }
});

for (const title of ['Deploy nclocal', `Deploy nclocal ${'c'.repeat(40)}`]) test(`a deploy that is running cannot leave the old key on a function: ${title}`, async () => {
  const fake = await reconnectedSite();
  const run = { id: 9, display_title: title, status: 'in_progress', created_at: new Date(NOW).toISOString() };
  const waiting = { ...run, id: 8, status: 'waiting' };
  const other = { ...run, id: 7, display_title: 'Deploy other' };
  fake.state.runs = [other, waiting, run];
  const { sleep } = fake.deps;
  let writesBefore = null;
  fake.deps.sleep = async (ms) => {
    if (run.status !== 'completed') {
      writesBefore = fake.functionWrites();
      // The deploy read the old version when it began, and writes it last.
      run.status = 'completed';
      fake.state.functions[2].serviceConfig.secretEnvironmentVariables.push({ key: 'TICKETING_API_TOKEN', projectId: PROJECT, secret: 'TICKETING_API_TOKEN', version: '1' });
    }
    return sleep(ms);
  };
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.equal(writesBefore, 0, 'it waits for the deploy');
  assert.deepEqual(fake.versions().map((held) => held.TICKETING_API_TOKEN), ['2', '2', '2']);
});

test('a site whose functions cannot take the key does not count as connected', async () => {
  const none = await reconnectedSite();
  none.state.functions.splice(0, 2);
  assert.equal(await connect(none), 1);
  assert.match(none.lines.join(), /no function reads the Stripe key/);
  const broken = await reconnectedSite();
  broken.state.functions[1].state = 'FAILED';
  assert.equal(await connect(broken), 1);
  assert.match(broken.lines.join(), /is not active/);
});

test('a run that fails leaves paid sales closed, and the last step tells the site and the operators', async () => {
  const fake = await reconnectedSite();
  fake.state.functionsRefused = true;
  assert.equal(await connect(fake), 1);
  // The functions still read the old version, and cannot start without it.
  assert.ok(fake.deps.clientSecrets().older.has('TICKETING_API_TOKEN'));
  assert.equal((await fake.mark()).reconnect, undefined, 'the site must not check a key that is not everywhere');
  assert.equal(await connectStripeStopped({ appId: 'a1', deps: fake.deps }), 0, fake.lines.join());
  const mark = await fake.mark();
  assert.equal(mark.ended, true);
  assert.equal(mark.reconnect.state, 'failed');
  const notices = fake.mailer.sent.filter(({ kind }) => kind !== 'status');
  assert.ok(notices.length > 0);
  assert.match(JSON.stringify(notices), /connected Stripe again/);
  assert.doesNotMatch(JSON.stringify([notices, fake.lines]), /acct_|rk_|whsec_/);

  // A later run works, because the key is already on the site.
  fake.state.functionsRefused = false;
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.equal(fake.deps.clientSecrets().older.size, 0);
  // The site is open again, so a late failure note must not close it.
  await fake.client.collection('ticket_catalog').doc('connection').set({});
  assert.equal(await connectStripeStopped({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(await fake.mark(), {});
});

/** A built site that imports its tickets, whose Owner just connected a first Stripe account. */
async function firstStripe({ live = true, state = 'moving', ...options } = {}) {
  const fake = await reconnectedSite({ variables: { EVENT_TICKETING_PROVIDER: 'manual' }, ...options });
  delete fake.state.variables.EVENT_STRIPE_MODE;
  const app = fake.db.collection('applications').doc('a1');
  await app.update({ stripeStart: { state, at: new Date(NOW) } });
  await fake.client.collection('config').doc('providers').set({ ticketing: { provider: 'manual' } });
  await fake.client.collection('ticket_catalog').doc('connection').delete();
  await fake.client.collection('ticket_catalog').doc('start').set({ state, displayName: 'NC Local', at: new Date(NOW) });
  releasedAt(fake, live ? fake.state.sourceRevision : 'b'.repeat(40));
  fake.start = async () => [fake.db.read('applications/a1').stripeStart.state, (await fake.client.collection('ticket_catalog').doc('start').get()).data()?.state];
  fake.dispatched = () => fake.state.runs.filter(({ inputs }) => inputs).map(({ inputs }) => inputs);
  return fake;
}

test('a first Stripe account: the site is deployed at once at its own version, with sales closed', async () => {
  const fake = await firstStripe();
  await fake.client.collection('ticket_catalog').doc('current').set({ published: true, salesPaused: false, revision: 4 });
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.equal(await fake.siteToken(), STRIPE_TOKEN);
  assert.equal(await fake.deps.consoleSecrets.readSecret('connection-stripe-a1'), null, 'the console keeps no copy');
  const { EVENT_TICKETING_PROVIDER, EVENT_TICKETING_EVENT_ID, EVENT_STRIPE_MODE, EVENT_STRIPE_ACCOUNT_ID } = fake.state.variables;
  assert.deepEqual([EVENT_TICKETING_PROVIDER, EVENT_TICKETING_EVENT_ID, EVENT_STRIPE_MODE, EVENT_STRIPE_ACCOUNT_ID], ['stripe', 'nclocal', 'live', undefined], 'the account is no public variable');
  assert.equal(fake.db.read('console_builds/a1').stripeEnvironmentBinding, 'nclocal:acct_1');
  assert.equal(fake.db.read('console_builds/a1').resources.ticketProvider, 'stripe');
  assert.deepEqual(fake.db.read('console_stripe_routes/acct_1'), { appId: 'a1', projectId: PROJECT, region: 'us-central1', waiting: true });
  const catalog = (await fake.client.collection('ticket_catalog').doc('current').get()).data();
  assert.deepEqual([catalog.salesPaused, catalog.revision], [true, 5]);
  const { ticketing } = (await fake.client.collection('config').doc('providers').get()).data();
  assert.deepEqual([ticketing.stripeAccountId, ticketing.externalEventId, ticketing.livemode, ticketing.webhookId], ['acct_1', 'nclocal', true, 'route:acct_1']);
  assert.equal(fake.functionWrites(), 0, 'the deploy gives the functions the key');
  assert.deepEqual(fake.dispatched().map(({ client, same_version: same }) => [client, same]), [['nclocal', 'true']]);
  assert.deepEqual(await fake.start(), ['changing', 'changing'], 'only the site says that it is done');
  assert.doesNotMatch(fake.lines.join(), /acct_|rk_|whsec_/, 'the public log names no account and no key');
});

test('a first Stripe account on a site behind main is saved for its next release', async () => {
  const fake = await firstStripe({ live: false });
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.equal(fake.state.variables.EVENT_TICKETING_PROVIDER, 'stripe');
  assert.deepEqual(fake.dispatched(), [], 'a version that nobody released to the site is not deployed');
  assert.deepEqual(await fake.start(), ['saved', 'saved']);
  assert.match(fake.lines.join(), /with its next release/);
});

test('a first Stripe account that does not fit leaves the site on imported tickets', async () => {
  for (const [label, { answers, refused, ...options }] of Object.entries({
    'a site with other tickets': { variables: { EVENT_TICKETING_PROVIDER: 'eventbrite' } },
    'a key for another account': { answers: 'acct_2' },
    'a key that Stripe refuses': { refused: true },
    'no connection': { app: { connections: {} } },
  })) {
    const fake = await firstStripe(options);
    const before = { ...fake.state.variables };
    if (options.app) await fake.db.collection('applications').doc('a1').update({ connections: {} });
    if (answers) fake.state.stripeAccountId = answers;
    if (refused) fake.state.stripeToken = 'other';
    assert.equal(await connect(fake), 1, label);
    assert.deepEqual(fake.state.variables, before, label);
    assert.deepEqual(fake.dispatched(), [], label);
    assert.equal(fake.db.read('console_stripe_routes/acct_1'), undefined, label);
    assert.equal(await connectStripeStopped({ appId: 'a1', deps: fake.deps }), 0, label);
    assert.deepEqual(await fake.start(), ['failed', 'failed'], label);
  }
});

test('a deploy that fails after a first connection stays saved, and nothing goes back on the site\'s own word', async () => {
  const fake = await firstStripe({ cloud: { deployFailures: 3 } });
  assert.equal(await connect(fake), 1);
  assert.equal(await connectStripeStopped({ appId: 'a1', deps: fake.deps }), 0, fake.lines.join());
  assert.deepEqual(await fake.start(), ['saved', 'saved']);
  const notices = JSON.stringify(fake.mailer.sent.filter(({ kind }) => kind !== 'status'));
  assert.match(notices, /deploy that changes the site over did not finish/);
  assert.doesNotMatch(notices, /acct_|rk_|whsec_/);

  // A later run works: the key and the settings are on the site.
  assert.equal(await connect(fake), 0, fake.lines.join());
  assert.deepEqual(await fake.start(), ['changing', 'changing']);
  // The site reports during the deploy, so the end of the run finds it done.
  await fake.db.collection('applications').doc('a1').update({ stripeStart: { state: 'done', at: new Date(NOW) } });
  await fake.client.collection('ticket_catalog').doc('start').delete();
  assert.equal(await connectStripeStopped({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(await fake.start(), ['done', undefined]);
});

test('a run whose Stripe account was replaced deploys nothing, and leaves the state to the newer run', async () => {
  const replace = async (fake) => {
    const app = fake.db.collection('applications').doc('a1');
    await app.update({
      connections: { stripe: { ...fake.db.read('applications/a1').connections.stripe, connectedAt: new Date(NOW + 1) } },
      stripeStart: { state: 'moving', at: new Date(NOW + 1) },
    });
  };
  // Before the run moved its key.
  const early = await firstStripe();
  const before = { ...early.state.variables };
  const { consoleSecrets } = early.deps;
  const { readSecret } = consoleSecrets;
  consoleSecrets.readSecret = async function read(id) {
    const value = await readSecret.call(this, id);
    if (id === 'connection-stripe-a1') { consoleSecrets.readSecret = readSecret; await replace(early); }
    return value;
  };
  assert.equal(await connect(early), 0, early.lines.join());
  assert.deepEqual([early.state.variables, early.dispatched()], [before, []]);
  assert.deepEqual(await early.start(), ['moving', 'moving']);
  assert.equal(await connect(early), 0, 'the newer run goes on');
  assert.deepEqual(await early.start(), ['changing', 'changing']);

  // While it wrote the site's settings.
  const late = await firstStripe();
  const providers = late.client.collection('config').doc('providers');
  const { collection } = late.client;
  late.client.collection = function read(name) {
    if (name !== 'config') return collection.call(this, name);
    late.client.collection = collection;
    return { doc: () => ({ get: () => providers.get(), set: async (...args) => { await providers.set(...args); await replace(late); } }) };
  };
  assert.equal(await connect(late), 0, late.lines.join());
  assert.deepEqual(late.dispatched(), []);
  assert.deepEqual(await late.start(), ['moving', 'moving']);
});

test('connecting Stripe is one operation of its own', () => {
  const app = ['--application', 'a1'];
  assert.equal(parseArgs([...app, '--connect-stripe']).connectStripe, true);
  assert.equal(parseArgs([...app, '--connect-stripe-stopped']).connectStripeStopped, true);
  for (const other of ['--test-mode', '--mark-stopped', '--sync-access', '--connect-stripe-stopped']) {
    assert.equal(parseArgs([...app, '--connect-stripe', other]), null, other);
  }
});

/** The site's last release, from before the address changed. */
function releasedAt(fake, sha) {
  fake.state.runs.push({
    id: 1, head_sha: sha, display_title: 'Deploy nclocal', status: 'completed', conclusion: 'success',
    created_at: new Date(NOW - 60_000).toISOString(),
  });
}

test('sync preserves a custom standalone address through mounted publication and rollback', async () => {
  const fake = setup();
  const { routeMaps, controls } = fakeRouteMap();
  fake.deps.routeMaps = routeMaps;
  await existingSite(fake, { record: { resources: { site: PROJECT, domain: DOMAIN, environment: 'nclocal' } } });
  const publicBase = `https://${DOMAIN}/events/summit/`;
  const standalone = 'https://annual-summit.example.test';
  await enrollMountedEvent(fake.db, publicBase);
  fake.state.environment = { name: 'nclocal' };
  fake.state.variables = {
    EVENTRUNNER_REQUEST_ID: 'a2',
    EVENT_FIREBASE_PROJECT_ID: PROJECT,
    EVENT_HOSTING_SITE: PROJECT,
    EVENT_ALLOWED_ORIGINS: 'https://additional.example.test',
    EVENT_PUBLIC_URL: standalone,
    VITE_EVENT_PUBLIC_URL: standalone,
    VITE_FIREBASE_AUTH_DOMAIN: `${PROJECT}.firebaseapp.com`,
  };
  releasedAt(fake, fake.state.sourceRevision);
  const sync = () => syncEventMount({ appId: 'a1', deps: fake.deps });
  assert.equal(await sync(), 0);
  assert.equal(fake.calls.length, 0);
  assert.equal(fake.state.variables.EVENT_PUBLIC_URL, standalone);
  await manageEventMount({ db: fake.db, routeMaps }, { body: {
    action: 'publish', appId: 'a1', expectedVersion: await mountVersion(fake.db, routeMaps), publicBase, publicTitle: 'Summit', confirm: true,
  }, user: ops });
  await assert.rejects(sync(), /deployment environment does not match/);
  fake.state.variables.EVENTRUNNER_REQUEST_ID = 'a1';
  const old = { ...fake.state.variables };
  controls.beforeWrite = () => { throw Object.assign(new Error('fixture write failure'), { code: 503 }); };
  await assert.rejects(sync(), /Writing the route map object failed/);
  assert.equal((await routeMaps.read(DOMAIN)).routes[0].publicTitle, null);
  assert.equal(await sync(), 0);
  assert.equal((await routeMaps.read(DOMAIN)).routes[0].publicTitle, 'Summit');
  assert.deepEqual(fake.state.variables, {
    ...old,
    EVENT_ALLOWED_ORIGINS: `https://additional.example.test,https://${DOMAIN},https://${PROJECT}.web.app`,
    EVENT_PUBLIC_URL: publicBase,
    VITE_EVENT_PUBLIC_URL: publicBase,
  });
  assert.equal(fake.db.read('console_event_mounts/a1').standalonePublicBase, standalone);
  assert.equal(fake.db.read('console_event_mounts/a1').appliedPublicBase, publicBase);
  const writes = fake.calls.filter(({ method, url }) => method === 'PATCH' && url.includes('/environments/')).length;
  assert.equal(await sync(), 0);
  assert.equal(fake.calls.filter(({ method, url }) => method === 'PATCH' && url.includes('/environments/')).length, writes);
  assert.equal(fake.state.runs.length, 2);
  assert.equal(fake.state.runs[1].inputs.same_version, 'true');
  assert.equal(fake.mailer.sent.length, 0);
  await manageEventMount({ db: fake.db, routeMaps }, { body: { action: 'remove', appId: 'a1', confirm: true, expectedVersion: await mountVersion(fake.db, routeMaps) }, user: ops });
  assert.equal(await sync(), 0);
  assert.equal(fake.state.variables.EVENT_PUBLIC_URL, standalone);
  assert.equal(fake.state.variables.VITE_EVENT_PUBLIC_URL, standalone);
  assert.equal(fake.state.variables.VITE_FIREBASE_AUTH_DOMAIN, old.VITE_FIREBASE_AUTH_DOMAIN);
  assert.equal(fake.db.read('console_event_mounts/a1').publicBase, publicBase);
  assert.equal(fake.db.read('console_event_mounts/a1').appliedPublicBase, standalone);
  assert.equal(fake.state.runs.length, 3);
});

test('a newer main is not deployed for a new address, and a failed deploy keeps the applied one', async () => {
  const fake = setup({ cloud: { deployFailures: 3 } });
  const { routeMaps } = fakeRouteMap();
  fake.deps.routeMaps = routeMaps;
  await existingSite(fake, { record: { resources: { site: PROJECT, domain: DOMAIN, environment: 'nclocal' } } });
  await enrollMountedEvent(fake.db);
  await manageEventMount({ db: fake.db, routeMaps }, { body: {
    action: 'publish', appId: 'a1', expectedVersion: await mountVersion(fake.db, routeMaps), publicBase: MOUNT, publicTitle: 'Summit', confirm: true,
  }, user: ops });
  fake.state.environment = { name: 'nclocal' };
  fake.state.variables = {
    EVENTRUNNER_REQUEST_ID: 'a1', EVENT_FIREBASE_PROJECT_ID: PROJECT, EVENT_HOSTING_SITE: PROJECT,
    EVENT_PUBLIC_URL: `https://${DOMAIN}`, VITE_EVENT_PUBLIC_URL: `https://${DOMAIN}`,
  };
  releasedAt(fake, 'e'.repeat(40));
  const before = { ...fake.state.variables };
  await assert.rejects(syncEventMount({ appId: 'a1', deps: fake.deps }), /is not the version of this site \(e{40}\).*Nothing was changed/);
  assert.deepEqual([fake.state.runs.length, fake.state.variables], [1, before], 'a newer main reaches no site through a new address');
  fake.state.runs = [];
  releasedAt(fake, fake.state.sourceRevision);
  await assert.rejects(syncEventMount({ appId: 'a1', deps: fake.deps }), /the deploy failed/);
  assert.equal(fake.db.read('console_event_mounts/a1').appliedPublicBase, undefined);
  assert.equal((await routeMaps.read('client.example.test')).routes[0].publicTitle, null);
  assert.equal(fake.db.read('console_event_mounts/a1').standalonePublicBase, `https://${DOMAIN}`);
});

for (const date of ['old', 'missing', 'invalid']) {
  test(`deployment does not reuse a run with ${date} creation time`, async () => {
    const fake = setup();
    fake.state.runs.push({
      id: 1, head_sha: ENV.GITHUB_SHA, display_title: 'Deploy nclocal',
      status: 'completed', conclusion: 'success',
      ...(date !== 'missing' ? { created_at: date === 'old' ? new Date(NOW - 1000).toISOString() : 'invalid' } : {}),
    });
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    const dispatches = fake.calls.filter((call) => call.url.endsWith('/dispatches'));
    assert.deepEqual(dispatches.map((call) => call.body.inputs.provision), ['true']);
  });
}

test('deployment timestamps use provider precision and same-request successful runs stay reusable', async () => {
  const fake = setup({ app: { createdAt: new Date(NOW + 123) } });
  fake.state.clock = NOW + 456;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.ok(fake.state.runs.every((run) => run.created_at === new Date(NOW).toISOString()));
  await fake.db.doc('applications/a1').update({ status: 'building' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 1, 'a retry reuses the successful deploy from this request');
});

test('a newly dispatched run still needs a valid creation time', async () => {
  const fake = setup();
  const fetch = fake.deps.fetch;
  fake.deps.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (url.includes('/actions/workflows/deploy.yml/runs')) {
      const body = await response.json();
      return answer({ ...body, workflow_runs: body.workflow_runs.map((run) => ({ ...run, created_at: 'invalid' })) });
    }
    return response;
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.equal(fake.db.read('console_builds/a1').failedStep, 'full-deploy');
  assert.equal(fake.state.runs.length, 1, 'a bad timestamp cannot prove dispatch completion or start another run');
});

test('a request without a creation time fails before dispatching a deployment', async () => {
  const fake = setup({ app: { createdAt: null } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /no valid creation time/);
  assert.equal(fake.state.runs.length, 0);
});

test('a deployment from a newer main revision is accepted only with proven ancestry', async () => {
  const fake = setup();
  fake.state.sourceRevision = 'b'.repeat(40);
  fake.state.compareStatus = 'ahead';
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.runs.length, 1);
  assert.equal(fake.calls.filter((c) => c.url.includes('/compare/')).length, 1);
});

test('a local operator invocation resolves main when no Actions revision is present', async () => {
  const fake = setup({ env: { GITHUB_SHA: '' } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.calls.filter((c) => c.url.endsWith('/git/ref/heads/main')).length, 1);
});

test('a deployment retries transient failures', async () => {
  const fake = setup({ cloud: { deployFailures: 2 } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const titles = fake.state.runs.map((r) => r.display_title);
  assert.deepEqual(titles, Array(3).fill('Deploy nclocal [build 42]'));
  const alerts = notices(fake.mailer).filter((notice) => notice.to === 'ops@ccm.example');
  assert.deepEqual(alerts.map(({ noticeKind, attempt }) => [noticeKind, attempt]), [
    ['build-retrying', 2], ['build-retrying', 3], ['build-recovered', 3],
  ]);
  assert.ok(alerts.every(({ appId, failedStep, attempts, runUrl }) => appId === 'a1' && failedStep === 'full-deploy' && attempts === 3 && runUrl));
  assert.match(fake.db.read('console_builds/a1').steps.find((s) => s.id === 'full-deploy').detail, /try 3/);
});

test('a deploy that keeps failing leaves a readable record and tells operators, and a second run repairs it', async () => {
  const fake = setup({ cloud: { deployFailures: 3 } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const app = fake.db.read('applications/a1');
  assert.equal(app.status, 'building');
  assert.equal(app.buildStart.state, 'failed');
  const record = fake.db.read('console_builds/a1');
  assert.equal(record.state, 'failed');
  assert.equal(record.failedStep, 'full-deploy');
  assert.match(record.error, /Full deploy: the deploy failed 3 times\. Last run: https:\/\/github\.example\/run\/3/);
  assert.equal(record.steps.at(-1).state, 'failed');
  const notice = notices(fake.mailer).find((item) => item.noticeKind === 'build-run-failed');
  assert.equal(notice.noticeKind, 'build-run-failed');
  assert.match(notice.problem, /the deploy failed 3 times/);
  assert.equal(notice.attempt, 3);
  assert.equal(notice.attempts, 3);
  assert.ok(fake.db.paths('console_audit/').map((p) => fake.db.read(p).action).includes('build-failed'));
  assert.ok(!fake.mailer.sent.some((m) => m.kind === 'status' && m.problem), 'a client sees only the status');
  assert.deepEqual(statusMail(fake.mailer), []);

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
  assert.equal(fake.db.read('console_builds/a1').error, null);
  assert.equal(statusMail(fake.mailer).filter((s) => s === 'ready').length, 2, 'one email per Owner, once');
});

for (const allFail of [false, true]) {
  test(`a completed site stays ready when ${allFail ? 'all Owner emails fail' : 'one Owner email fails'}`, async () => {
    const fake = setup();
    const send = fake.mailer.sendStatusChange.bind(fake.mailer);
    const attempts = [];
    fake.mailer.sendStatusChange = async (message) => {
      if (message.status === 'ready') {
        attempts.push(message.to);
        if (allFail || message.to === 'ana@example.org') throw new Error(`mail refused for ${message.to}`);
      }
      return send(message);
    };
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    assert.equal(fake.db.read('applications/a1').status, 'ready');
    const record = fake.db.read('console_builds/a1');
    assert.equal(record.state, 'done');
    assert.equal(record.error, null);
    assert.ok(record.ownersEmailedAt);
    assert.match(record.steps.find((step) => step.id === 'ready').detail, /some Owner emails could not be sent/);
    assert.deepEqual(attempts.sort(), ['ana@example.org', 'bo@example.org']);
    assert.ok(!statusMail(fake.mailer).includes('build-failed'));
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
    assert.equal(attempts.length, 2, 'no repeat notice attempt after the completed build');
  });
}

test('a second run after a finished build changes nothing and emails nobody', async () => {
  const fake = setup();
  await provision({ appId: 'a1', deps: fake.deps });
  const finished = fake.db.read('console_builds/a1').steps;
  await fake.db.collection('applications').doc('a1').update({ status: 'building' });
  fake.calls.length = 0;
  fake.commands.length = 0;
  const mailed = fake.mailer.sent.length;

  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  const readOnlyPosts = [':getIamPolicy', ':testIamPermissions', '/access_tokens'];
  const writes = fake.calls.filter(({ method, url }) => (
    method !== 'GET' && !(method === 'POST' && readOnlyPosts.some((suffix) => url.endsWith(suffix)))
  ));
  assert.deepEqual(writes.map((c) => `${c.method} ${c.url}`), []);
  assert.deepEqual(fake.commands, []);
  assert.equal(fake.mailer.sent.length, mailed);
  const steps = fake.db.read('console_builds/a1').steps;
  assert.deepEqual(steps.slice(0, -1), finished.slice(0, -1));
  assert.equal(fake.db.read('applications/a1').status, 'ready');
});

test('a retry after the token moved finds it in the client project', async () => {
  const fake = setup({ cloud: { deployFailures: 3 } });
  await provision({ appId: 'a1', deps: fake.deps });
  assert.deepEqual(remainingConnectionTokens(fake), []);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.clientSecrets.store.get('TICKETING_API_TOKEN'), STRIPE_TOKEN);
});

test('a retry after the route was made keeps its account and site signing secret', async () => {
  const fake = setup({ cloud: { deployFailures: 3 } });
  await provision({ appId: 'a1', deps: fake.deps });
  const secret = fake.clientSecrets.store.get('TICKETING_WEBHOOK_SECRET');
  assert.equal(fake.db.read('console_builds/a1').stripeRouteAccountId, 'acct_1');
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.state.endpoints.length, 0);
  assert.equal(fake.db.read('console_builds/a1').stripeRouteAccountId, 'acct_1');
  assert.equal(fake.consoleSecrets.store.get('stripe-webhook-a1'), secret);
});

test('a failed test-account signing-secret write leaves its owner available for decommission', async () => {
  const fake = setup({
    accounts: { stripe: { accountId: 'acct_1', livemode: false, connectedBy: 'ana' } },
    secrets: { 'connection-stripe-a1': TEST_TOKEN },
    cloud: { stripeToken: TEST_TOKEN },
  });
  const write = fake.clientSecrets.writeSecret.bind(fake.clientSecrets);
  fake.clientSecrets.writeSecret = async (id, value) => {
    if (id === 'TICKETING_WEBHOOK_SECRET') throw new Error('secret add: HTTP 500');
    return write(id, value);
  };
  assert.equal(await provision({ appId: 'a1', testMode: true, deps: fake.deps }), 1);
  const record = fake.db.read('console_builds/a1');
  assert.equal(record.failedStep, 'tickets');
  assert.equal(fake.state.endpoints.length, 1);
  assert.equal(record.stripeEndpointId, null, 'the endpoint is not yet paired with a saved secret');
  assert.equal(record.stripeEndpointOwner, 'account');
  assert.equal(fake.clientSecrets.store.has('TICKETING_WEBHOOK_SECRET'), false);
  // Cleanup uses the direct test account's token for this partial record.
  await DECOMMISSION_STEPS.find((step) => step.id === 'ticket-webhooks').run({
    appId: 'a1', app: fake.db.read('applications/a1'), build: record, resources: record.resources, deps: fake.deps,
  });
  assert.equal(fake.state.endpoints.length, 0);
  const removed = fake.calls.find((call) => call.method === 'DELETE' && call.url.includes('/v1/webhook_endpoints/'));
  assert.equal(removed.headers.Authorization, `Bearer ${TEST_TOKEN}`);
  // Retrying without a saved secret replaces the endpoint and records the new identity.
  fake.clientSecrets.writeSecret = write;
  assert.equal(await provision({ appId: 'a1', testMode: true, deps: fake.deps }), 0);
  assert.equal(fake.state.endpoints.length, 1);
  assert.equal(fake.db.read('console_builds/a1').stripeEndpointId, fake.state.endpoints[0].id);
});

test('a failed Console signing-secret copy leaves no route, and a retry uses the saved site secret', async () => {
  const fake = setup();
  fake.consoleSecrets.failWrite = true;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const secret = fake.clientSecrets.store.get('TICKETING_WEBHOOK_SECRET');
  assert.ok(secret);
  assert.equal(fake.db.read('console_stripe_routes/acct_1'), undefined);
  assert.equal(fake.db.read('console_builds/a1').stripeRouteAccountId, 'acct_1', 'cleanup can recover an interrupted secret copy');
  fake.consoleSecrets.failWrite = false;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.consoleSecrets.store.get('stripe-webhook-a1'), secret);
  assert.equal(fake.db.read('console_stripe_routes/acct_1').appId, 'a1');
  assert.equal(fake.state.endpoints.length, 0);
});

test('a test-account signing secret that did not save is not paired with the new endpoint', async () => {
  const fake = setup({
    accounts: { stripe: { accountId: 'acct_1', livemode: false, connectedBy: 'ana' } },
    secrets: { 'connection-stripe-a1': TEST_TOKEN },
    cloud: { stripeToken: TEST_TOKEN },
  });
  const stored = () => fake.clientSecrets.store.get('TICKETING_WEBHOOK_SECRET');
  assert.equal(await provision({ appId: 'a1', testMode: true, deps: fake.deps }), 0);
  await fake.clientSecrets.writeSecret('TICKETING_WEBHOOK_SECRET', 'whsec_account_a');
  await fake.db.doc('applications/a1').update({ status: 'building' });
  fake.state.endpoints = [];
  fake.state.stripeToken = `${TEST_TOKEN}2`;
  fake.consoleSecrets.store.set('connection-stripe-a1', fake.state.stripeToken);
  const writeSecret = fake.clientSecrets.writeSecret.bind(fake.clientSecrets);
  fake.clientSecrets.writeSecret = async (id, value) => {
    if (id === 'TICKETING_WEBHOOK_SECRET') throw new Error('no answer');
    return writeSecret(id, value);
  };
  assert.equal(await provision({ appId: 'a1', testMode: true, deps: fake.deps }), 1);
  assert.equal(stored(), 'whsec_account_a');
  assert.equal(fake.state.endpoints.length, 1, 'the new account has its endpoint, and the old secret');
  fake.clientSecrets.writeSecret = writeSecret;
  assert.equal(await provision({ appId: 'a1', testMode: true, deps: fake.deps }), 0);
  assert.equal(stored(), 'whsec_fixture');
  assert.equal(fake.state.endpoints.length, 1);
});

test('a retry on a replaced token deploys again, or the site keeps the old one', async () => {
  const fake = setup();
  const again = async () => {
    await fake.db.doc('applications/a1').update({ status: 'building' });
    fake.state.clock += 3600000;
    return provision({ appId: 'a1', deps: fake.deps });
  };
  const fullDeploys = () => fake.state.runs.filter((r) => r.display_title.startsWith('Deploy nclocal [build 42]')).length;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fullDeploys(), 1);
  assert.equal(await again(), 0);
  assert.equal(fullDeploys(), 1, 'nothing changed, so the earlier deploy counts');
  fake.state.stripeToken = `${STRIPE_TOKEN}2`;
  fake.consoleSecrets.store.set('connection-stripe-a1', fake.state.stripeToken);
  assert.equal(await again(), 0);
  assert.equal(fullDeploys(), 2);
  assert.equal(fake.state.runs.length, 2);
  assert.equal(await again(), 0);
  assert.equal(fullDeploys(), 2, 'the new deploy counts for the next retry');
});

test('a retry on another Eventbrite event registers its webhook and records the event', async () => {
  const request = eventbriteRequest();
  const fake = setup(request);
  const registrations = () => fake.commands.filter((c) => c.args[0] === 'scripts/register-ticketing-webhook.cjs');
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(registrations().length, 1);
  const connections = { eventbrite: { ...request.app.connections.eventbrite, event: { id: '666', name: 'B' } } };
  await fake.db.doc('applications/a1').update({ status: 'building', connections });
  await fake.db.doc('console_connections/a1').set({ eventbrite: { ...request.accounts.eventbrite, eventOrganizationId: 'org-b' } });
  fake.state.clock += 3600000;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(registrations().length, 2);
  assert.equal(registrations()[1].env.EVENT_TICKETING_EVENT_ID, '666');
  assert.equal(registrations()[1].env.EVENT_TICKETING_ORGANIZATION_ID, 'org-b');
  const { ticketing } = (await fake.clientFirestore.collection('config').doc('providers').get()).data();
  assert.equal(ticketing.externalEventId, '666');
  assert.ok(ticketing.webhookRegisteredAt);
  assert.equal(fake.state.runs.filter((r) => r.display_title.startsWith('Deploy nclocal [build 42]')).length, 2);
});

test('init-event gets no foreign quota project, and no credential it does not need', async () => {
  const fake = setup();
  await provision({ appId: 'a1', deps: fake.deps });
  const { env } = fake.commands.find((c) => c.args[0] === 'scripts/init-event.cjs');
  for (const name of ['GOOGLE_CLOUD_QUOTA_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'GITHUB_TOKEN', 'CLOUDFLARE_API_TOKEN', 'POSTMARK_ACCOUNT_TOKEN', 'PROVISIONER_APP_PRIVATE_KEY', 'CONSOLE_POSTMARK_TOKEN']) {
    assert.equal(env[name], undefined, name);
  }
  assert.equal(env.EVENT_FIREBASE_PROJECT_ID, PROJECT);
  assert.equal(env.EVENT_STORAGE_BUCKET, `${PROJECT}.firebasestorage.app`);
});

test('a branding error is a failure, though init-event exits 0', async () => {
  const fake = setup({ branding: '  branding/         1 uploaded, 1 protected, 2 errors\n    warning: branding/logo.svg: User project specified in the request is invalid' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const record = fake.db.read('console_builds/a1');
  assert.equal(record.failedStep, 'seed');
  assert.match(record.error, /branding uploads failed/);
  const stored = (await fake.clientFirestore.collection('config').doc('event').get()).data();
  assert.notEqual(stored.sender.domainVerified, true, 'an unstamped site is seeded again');
});

test('a retry after a seed failure seeds again with --force', async () => {
  const fake = setup({ branding: '  branding/         0 uploaded, 0 protected, 4 errors' });
  await provision({ appId: 'a1', deps: fake.deps });
  fake.commands.length = 0;
  await provision({ appId: 'a1', deps: fake.deps }).catch(() => {});
  assert.ok(fake.commands[0].args.includes('--force'));
});

test('a retry builds in the region and folder the first run chose, even after the settings change', async () => {
  const fake = setup({ initCode: 1 });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const first = fake.db.read('console_builds/a1').resources;
  assert.ok(first.region && first.gcpFolder);
  // An operator changes the console's default region and folder before the retry.
  const settings = fake.db.read('console_config/settings');
  await fake.db.collection('console_config').doc('settings').set({ ...settings, region: 'europe-west1', gcpFolder: 'folders/999999999999' });
  await provision({ appId: 'a1', deps: fake.deps }).catch(() => {});
  const retried = fake.db.read('console_builds/a1').resources;
  assert.equal(retried.region, first.region, 'the project and its data stay where the first run put them');
  assert.equal(retried.gcpFolder, first.gcpFolder);
  assert.equal(retried.projectId, first.projectId);
  assert.equal(retried.environment, first.environment);
});

for (const source of ['resources', 'approval']) {
  test(`a saved project ID from ${source} wins over the new naming default`, async () => {
    const settings = { projectId: 'er-nclocal', region: 'us-central1', environment: 'nclocal', gcpFolder: 'folders/123456789012', billingAccount: '012345-6789AB-CDEF01' };
    const fake = setup({ app: source === 'approval' ? { review: { settings } } : {} });
    if (source === 'resources') await fake.db.doc('console_builds/a1').set({ resources: settings });
    const projectReads = [];
    fake.deps.fetch = async (url) => {
      projectReads.push(url);
      return answer({}, 401);
    };
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
    assert.deepEqual(projectReads, ['https://cloudresourcemanager.googleapis.com/v3/projects/er-nclocal']);
    assert.equal(fake.db.read('console_builds/a1').resources.projectId, 'er-nclocal');
  });
}

test('brandingProblem reads the line init-event prints', () => {
  assert.equal(brandingProblem('  branding/         4 uploaded, 0 protected, 0 errors\n'), null);
  assert.equal(brandingProblem('  branding/         3 uploaded, 1 protected, 0 errors\n'), null);
  assert.match(brandingProblem('  branding/         skipped (--skip-branding)\n'), /result was missing/);
  assert.match(brandingProblem('nothing here'), /no branding line/);
});

test('a preserved client logo does not fail a build retry', async () => {
  const fake = setup({ branding: '  branding/         3 uploaded, 1 protected, 0 errors' });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(fake.db.read('applications/a1').status, 'ready');
});

test('init-event exiting with an error fails the step', async () => {
  const fake = setup({ initCode: 1 });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /init-event exited 1/);
});

test('an unset input is a failed record, not a half-built site', async () => {
  const fake = setup({ env: { CLOUDFLARE_ZONE_ID: '', POSTMARK_ACCOUNT_TOKEN: ' ' } });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /no value for CLOUDFLARE_ZONE_ID, POSTMARK_ACCOUNT_TOKEN/);
  assert.equal(fake.calls.length, 0);
  assert.equal(fake.db.read('applications/a1').status, 'approved');
  assert.ok(notices(fake.mailer).length > 0);
});

test('a project in another folder stops the build rather than taking it over', async () => {
  const fake = setup();
  fake.state.project = { name: `projects/${NUMBER}`, projectId: PROJECT, parent: 'folders/999', state: 'ACTIVE' };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /outside the client folder/);
  assert.equal(fake.state.billing, '');
});

test('a project made for another request stops the build rather than sharing it', async () => {
  const fake = setup();
  fake.state.project = { name: `projects/${NUMBER}`, projectId: PROJECT, parent: 'folders/123456789012', labels: { 'eventrunner-request': 'someone-else' }, state: 'ACTIVE' };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /was not made for this request/);
  assert.equal(fake.state.billing, '');
});

test('an Environment holding another owner\'s variables stops the build and is left alone', async () => {
  const fake = setup();
  const theirs = { deployment_branch_policy: { protected_branches: false, custom_branch_policies: false }, name: 'nclocal' };
  fake.state.environment = theirs;
  fake.state.variables = { WIF_PROVIDER: 'theirs' };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /was not made for this request/);
  assert.deepEqual(fake.state.variables, { WIF_PROVIDER: 'theirs' });
  assert.equal(fake.state.environment, theirs);
});

test('a run that stops after creating an Environment can be retried, whatever it lost', async () => {
  for (const lost of ['failOwnerWrite', 'loseCreateAnswer']) {
    const fake = setup();
    fake.state[lost] = true;
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1, lost);
    assert.ok(fake.state.environment, lost);
    assert.deepEqual(fake.state.variables, {}, lost);
    fake.state[lost] = false;
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0, lost);
    assert.equal(fake.state.variables.EVENTRUNNER_REQUEST_ID, 'a1', lost);
  }
});

test('a request losing the race for an Environment name stops and removes nothing', async () => {
  const fake = setup();
  fake.state.ownerTaken = true;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /EVENTRUNNER_REQUEST_ID/);
  assert.ok(fake.state.environment);
});

test('an existing Environment with no variables has no owner, so it stops the build', async () => {
  const fake = setup();
  const theirs = { deployment_branch_policy: { protected_branches: false, custom_branch_policies: false }, name: 'nclocal' };
  fake.state.environment = theirs;
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.match(fake.db.read('console_builds/a1').error, /was not made for this request/);
  assert.deepEqual(fake.state.variables, {});
  assert.equal(fake.state.environment, theirs);
});

test('settings an operator approved win over the console settings', async () => {
  const settings = { gcpFolder: 'folders/222222', billingAccount: 'AAAAAA-BBBBBB-CCCCCC', region: 'us-central1', projectId: PROJECT, environment: 'nclocal' };
  const reviewed = setup({ app: { review: { settings } } });
  assert.equal(await provision({ appId: 'a1', deps: reviewed.deps }), 0);
  assert.equal(reviewed.state.project.parent, 'folders/222222');
  assert.equal(reviewed.state.billing, 'billingAccounts/AAAAAA-BBBBBB-CCCCCC');
});

for (const [name, status, code] of [
  ['a site that is already ready', 'ready', 0],
  ['a launched site', 'launched', 0],
  ['a draft', 'draft', 2],
  ['a request waiting for review', 'submitted', 2],
  ['a declined request', 'declined', 2],
]) {
  test(`${name} starts nothing`, async () => {
    const fake = setup({ app: { status } });
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), code);
    assert.equal(fake.calls.length, 0);
    assert.equal(fake.db.read('console_builds/a1'), undefined);
    assert.equal(fake.db.read('applications/a1').status, status);
  });
}

test('a request that does not exist is an error', async () => {
  const fake = setup();
  assert.equal(await provision({ appId: 'gone', deps: fake.deps }), 2);
});

test('the workflow\'s last step records a run that stopped, once', async () => {
  const fake = setup({ app: { status: 'building' } });
  await fake.db.collection('console_builds').doc('a1').set({ state: 'running', steps: [{ id: 'project', state: 'running' }] });
  assert.equal(await markStopped({ appId: 'a1', deps: fake.deps }), 0);
  const record = fake.db.read('console_builds/a1');
  assert.equal(record.state, 'failed');
  assert.match(record.error, /stopped before it finished/);
  assert.equal(record.steps.length, 1);
  assert.equal(fake.db.read('applications/a1').buildStart.state, 'failed');
  assert.equal(notices(fake.mailer).length, 2);

  await markStopped({ appId: 'a1', deps: fake.deps });
  assert.equal(notices(fake.mailer).length, 2);
});

test('a retry made before the failed run\'s last step is not undone by that step', async () => {
  const fake = setup({ app: { status: 'building', buildStart: { state: 'pending', at: new Date() } } });
  const runUrl = 'https://github.com/o/r/actions/runs/77';
  await fake.db.collection('console_builds').doc('a1').set({ state: 'queued', runUrl, error: 'the first failure', steps: [] });
  await markStopped({ appId: 'a1', runId: '77', deps: fake.deps });
  assert.equal(fake.db.read('console_builds/a1').state, 'queued');
  assert.equal(fake.db.read('applications/a1').buildStart.state, 'pending');
  assert.equal(notices(fake.mailer).length, 0);

  // The retry's own run, dying before it writes, still gets recorded.
  await markStopped({ appId: 'a1', runId: '78', deps: fake.deps });
  assert.equal(fake.db.read('console_builds/a1').state, 'failed');
  assert.equal(fake.db.read('applications/a1').buildStart.state, 'failed');
});

test('--mark-stopped leaves a finished request alone', async () => {
  const fake = setup({ app: { status: 'ready' } });
  assert.equal(await main(['--application', 'a1', '--mark-stopped'], ENV, () => fake.deps), 0);
  assert.equal(fake.db.read('console_builds/a1'), undefined);
});

test('the id is checked before anything reads it', async () => {
  assert.deepEqual(parseArgs(['--application', 'app_1-A', '--test-mode']), { appId: 'app_1-A', testMode: true, markStopped: false });
  assert.deepEqual(parseArgs(['--sync-teams']), { syncTeams: true });
  assert.deepEqual(parseArgs(['--application', 'a1', '--sync-access']), { appId: 'a1', testMode: false, markStopped: false, syncAccess: true });
  assert.equal(parseArgs(['--application', 'a1', '--sync-access', '--test-mode']), null);
  assert.equal(parseArgs(['--application', 'a1', '--sync-access', '--mark-stopped']), null);
  for (const argv of [[], ['--sync-teams', '--application', 'a1'], ['--application'], ['--application', 'a;rm -rf /'], ['--application', '../x'], ['--application', 'a', '--nope']]) {
    assert.equal(parseArgs(argv), null, argv.join(' '));
  }
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await main(['--application', 'a b'], ENV, () => { throw new Error('not reached'); }), 2);
  } finally {
    console.error = original;
  }
});

test('a run stops when the request closed after its first read', async () => {
  const fake = setup();
  const realTransaction = fake.db.runTransaction.bind(fake.db);
  let closed = false;
  fake.db.runTransaction = async (work) => {
    if (!closed) {
      closed = true;
      await fake.db.collection('applications').doc('a1').update({ status: 'declined' });
    }
    return realTransaction(work);
  };
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 2);
  assert.equal(fake.db.read('console_builds/a1'), undefined, 'no run was recorded');
  assert.equal(fake.db.read('applications/a1').status, 'declined');
});

test('the private resource inventory retains deletion identities and DNS proof across retries', async () => {
  const fake = setup({ initCode: 1 });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  const resources = fake.db.read('console_builds/a1').resources;
  assert.equal(resources.projectId, PROJECT);
  assert.equal(resources.site, PROJECT);
  assert.deepEqual(resources.buckets, [`${PROJECT}.firebasestorage.app`]);
  assert.equal(resources.postmarkServerId, 3);
  assert.equal(resources.postmarkDomainId, 5);
  assert.equal(resources.githubEnvironment, 'nclocal');
  assert.equal(resources.dnsInventoryComplete, true);
  assert.ok(resources.dnsRecords.some((r) => r.name === `_acme-challenge.${DOMAIN}` && r.content === 'cert-proof'));
  assert.ok(resources.dnsRecords.some((r) => r.name === `pm._domainkey.${DOMAIN}` && r.content === 'k=rsa; p=key'));
  assert.ok(resources.dnsRecords.some((r) => r.name === `pm-bounces.${DOMAIN}`));
  assert.ok(resources.dnsRecords.every((r) => r.id && fake.state.dns.some((record) => record.id === r.id && record.type === r.type && record.name === r.name && record.content === r.content)));
  assert.ok(!JSON.stringify(resources).includes('server-token'));
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
  assert.deepEqual(fake.db.read('console_builds/a1').resources, resources, 'completed verification no longer exposes its original proof, so the inventory must persist');
});

for (const host of [DOMAIN, `_dmarc.${DOMAIN}`]) {
  test(`a DNS write to ${host} with a lost response retains its intent and records its id on retry`, async () => {
    const fake = setup({ initCode: 1 });
    const fetch = fake.deps.fetch;
    let loseResponse = true;
    fake.deps.fetch = async (url, init) => {
      const response = await fetch(url, init);
      if (loseResponse && new URL(url).host === 'api.cloudflare.com' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        if ((body.posts || [body]).some((record) => record.name === host && record.type !== 'MX')) {
          loseResponse = false;
          throw new Error('lost response');
        }
      }
      return response;
    };
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1);
    const intent = fake.db.read('console_builds/a1').resources.dnsRecords.find((record) => record.name === host);
    assert.equal(intent.id, undefined);
    assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 1, 'the retry reaches the later seed failure');
    const saved = fake.db.read('console_builds/a1').resources.dnsRecords.find((r) => r.type === intent.type && r.name === intent.name && r.content === intent.content);
    assert.equal(saved.id, fake.state.dns.find((r) => r.type === intent.type && r.name === intent.name && r.content === intent.content).id);
    assert.equal(fake.state.dns.filter((record) => record.name === host && record.type === intent.type && record.content === intent.content).length, 1);
    assert.equal(fake.db.read('console_builds/a1').failedStep, 'seed');
    assert.deepEqual(fake.state.dns.filter(({ name }) => name === ACME_CHALLENGE).map(({ content }) => content), ['cert-proof']);
  });
}

const inventory = (fake) => fake.db.read('console_builds/a1').resources;
const atHost = (fake) => fake.state.dns.filter((record) => record.name === DOMAIN).map((record) => [record.type, record.content]).sort();
const MAIL_READY = [['A', '199.36.158.100'], ['MX', 'inbound.postmarkapp.com'], ['TXT', `hosting-site=${PROJECT}`]];
const OLD_SITE = [['CNAME', `${PROJECT}.web.app`]];

test("a new site's own address receives mail through its Postmark server, and the password stays out of the log", async () => {
  const fake = setup();
  const lines = capture(fake);
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(atHost(fake), MAIL_READY);
  assert.equal(fake.state.inbound.InboundDomain, DOMAIN);
  assert.equal(fake.state.inbound.InboundSpamThreshold, 30);
  const hook = new URL(fake.state.inbound.InboundHookUrl);
  assert.equal(hook.pathname, '/receiveSiteMail');
  assert.equal(`${hook.username}:${hook.password}`, await fake.clientSecrets.readSecret('EMAIL_WEBHOOK_BASIC_AUTH'));
  assert.equal(inventory(fake).mailReceiving, 'done');
  assert.ok(inventory(fake).dnsRecords.some((record) => record.type === 'MX' && record.id), 'a deletion can find the record');
  assert.ok(!lines.join().includes(hook.password));
});

test('Postmark that does not see the MX record yet is asked again', async () => {
  const fake = setup();
  const waits = [];
  fake.deps.sleep = async (duration) => { waits.push(duration); };
  fake.state.inboundRefusals = [610, 610];
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.equal(inventory(fake).mailReceiving, 'done');
  assert.deepEqual(waits, [15_000, 5_000, 10_000]);
});

test('a refused inbound domain leaves no MX record, finishes the site and alerts the operators', async () => {
  const fake = setup();
  const lines = capture(fake);
  fake.state.inboundRefusals = [602];
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.deepEqual(atHost(fake), MAIL_READY.filter(([type]) => type !== 'MX'));
  assert.ok(!inventory(fake).dnsRecords.some((record) => record.type === 'MX'));
  assert.equal(inventory(fake).mailReceiving, 'failed');
  const alert = fake.mailer.sent.find((mail) => mail.noticeKind === 'mail-not-receiving');
  assert.match(alert.problem, /HTTP 422/);
  const password = (await fake.clientSecrets.readSecret('EMAIL_WEBHOOK_BASIC_AUTH')).split(':')[1];
  assert.ok(!(lines.join() + alert.problem).includes(password));

  fake.state.website = 200;
  assert.equal(await siteMail({ appId: 'a1', action: 'apply', deps: fake.deps }), 0, lines.join('\n'));
  assert.equal(inventory(fake).mailReceiving, 'done');
});

test("another service's mail server record stops the mail setup and stays", async () => {
  const fake = setup();
  fake.state.dns.push({ id: 'other', type: 'MX', name: DOMAIN, content: 'route1.mx.cloudflare.net', priority: 5 });
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  assert.match(fake.mailer.sent.find((mail) => mail.noticeKind === 'mail-not-receiving').problem, /another service \(route1\.mx\.cloudflare\.net\)\. Remove it in Cloudflare/);
  assert.equal(fake.state.inbound.InboundDomain, '');
  assert.ok(fake.state.dns.some((record) => record.id === 'other'));
});

/** A site from before this change: a CNAME at its name, and no inbound mail. */
async function siteWithCname() {
  const fake = setup();
  assert.equal(await provision({ appId: 'a1', deps: fake.deps }), 0);
  fake.state.dns = [...fake.state.dns.filter((record) => record.name !== DOMAIN), { id: 'cname', type: 'CNAME', name: DOMAIN, content: `${PROJECT}.web.app`, proxied: false }];
  const { mailReceiving, ...resources } = inventory(fake);
  await fake.db.doc('console_builds/a1').update({ resources: {
    ...resources, dnsRecords: [...resources.dnsRecords.filter((record) => record.name !== DOMAIN), { type: 'CNAME', name: DOMAIN, content: `${PROJECT}.web.app`, id: 'cname' }],
  } });
  Object.assign(fake.state.inbound, { InboundHookUrl: '', InboundDomain: '', InboundSpamThreshold: 0 });
  fake.state.website = 200;
  fake.lines = capture(fake);
  fake.before = fake.calls.length;
  return fake;
}
const run = (fake, action) => siteMail({ appId: 'a1', action, deps: fake.deps });

test('the site mail check writes nothing, and apply changes the CNAME and turns mail on', async () => {
  const fake = await siteWithCname();
  assert.equal(await main(['--application', 'a1', '--site-mail', 'check'], fake.deps.env, () => fake.deps), 0, fake.lines.join('\n'));
  assert.deepEqual(writesOf(fake.calls.slice(fake.before)), []);
  assert.match(fake.lines.join('\n'), /mail goes to the Owners \(\d+\)[\s\S]*ready\. apply changes the CNAME/);
  assert.ok(!fake.lines.join().includes('@'), 'the public log names no address');

  assert.equal(await run(fake, 'apply'), 0, fake.lines.join('\n'));
  assert.deepEqual(atHost(fake), MAIL_READY);
  assert.equal(fake.state.inbound.InboundDomain, DOMAIN);
  assert.deepEqual(inventory(fake).dnsRecords.filter((record) => record.name === DOMAIN).map((record) => record.type).sort(), ['A', 'MX', 'TXT']);

  const after = fake.calls.length;
  assert.equal(await run(fake, 'apply'), 0);
  assert.deepEqual(writesOf(fake.calls.slice(after)), [], 'a second run changes nothing');
});

test('apply puts the CNAME back when the website stops working, and turns no mail on', async () => {
  const fake = await siteWithCname();
  fake.state.website = () => (fake.state.dns.some((record) => record.type === 'CNAME' && record.name === DOMAIN) ? 200 : 503);
  assert.equal(await run(fake, 'apply'), 1);
  assert.deepEqual(atHost(fake), OLD_SITE);
  assert.deepEqual(inventory(fake).dnsRecords.filter((record) => record.name === DOMAIN).map((record) => record.type), ['CNAME']);
  assert.equal(fake.state.inbound.InboundDomain, '');
  assert.match(fake.lines.join('\n'), /The CNAME is back, and the website answers 200/);
});

test('apply puts the CNAME back when Hosting no longer accepts the name', async () => {
  const fake = await siteWithCname();
  fake.state.ownershipState = 'OWNERSHIP_MISSING';
  assert.equal(await run(fake, 'apply'), 1);
  assert.deepEqual(atHost(fake), OLD_SITE);
});

test('finish recovery when a name server never publishes the new record', async (t) => {
  await t.test('restore the CNAME when the Hosting address is missing', async () => {
    const fake = await siteWithCname();
    const dig = fake.deps.dig;
    fake.deps.dig = (server, owner, type) => server === 'ns2.example.net' && type === 'A' ? '' : dig(server, owner, type);
    assert.equal(await run(fake, 'apply'), 1);
    assert.deepEqual(atHost(fake), OLD_SITE);
    assert.equal(inventory(fake).mailSwap, null);
    assert.ok(!fake.calls.slice(fake.before).some(({ url }) => url.includes('/customDomains')));
  });

  await t.test('remove the new MX when Postmark cannot receive mail', async () => {
    const fake = await siteWithCname();
    const dig = fake.deps.dig;
    fake.deps.dig = (server, owner, type) => server === 'ns2.example.net' && type === 'MX' ? '' : dig(server, owner, type);
    assert.equal(await run(fake, 'apply'), 1);
    assert.deepEqual(atHost(fake), MAIL_READY.filter(([type]) => type !== 'MX'));
    assert.equal(fake.state.inbound.InboundDomain, '');
    assert.ok(!fake.calls.slice(fake.before).some(({ url, method }) => url === 'https://api.postmarkapp.com/server' && method === 'PUT'));
  });
});

test('apply changes nothing when a check before it fails', async () => {
  for (const [state, reason] of [
    [{ website: 503 }, /the website does not answer/],
    [{ direct: 404 }, /does not give the same website/],
    [{ functionStatus: 404 }, /receiveSiteMail answers 404, not 405\. Deploy the site first/],
  ]) {
    const fake = await siteWithCname();
    Object.assign(fake.state, state);
    assert.equal(await run(fake, 'apply'), 1);
    assert.match(fake.lines.join('\n'), reason);
    assert.deepEqual(writesOf(fake.calls.slice(fake.before)), []);
  }
  const foreign = await siteWithCname();
  foreign.state.dns = foreign.state.dns.filter((record) => record.id !== 'cname')
    .concat({ id: 'other', type: 'MX', name: DOMAIN, content: 'route1.mx.cloudflare.net' });
  assert.equal(await run(foreign, 'check'), 1);
  assert.match(foreign.lines.join('\n'), /Remove it in Cloudflare, then run this again/);
});

test('a swap that cannot be confirmed is undone, by this run or by the next one', async () => {
  const fake = await siteWithCname();
  const { fetch } = fake.deps;
  let swapped = false;
  fake.deps.fetch = async (url, init = {}) => {
    if (swapped && url.includes('/dns_records?')) return answer({}, 503);
    const response = await fetch(url, init);
    swapped ||= url.endsWith('/batch');
    return response;
  };
  fake.state.website = () => (fake.state.dns.some((record) => record.type === 'CNAME' && record.name === DOMAIN) ? 200 : 503);
  assert.equal(await run(fake, 'apply'), 1);
  assert.ok(!atHost(fake).some(([type]) => type === 'CNAME'), 'DNS could not be read, so this run could not undo it');

  fake.deps.fetch = fetch;
  assert.equal(await run(fake, 'check'), 0, fake.lines.join('\n'));
  assert.match(fake.lines.join('\n'), /an earlier run stopped in the middle/);
  assert.equal(await run(fake, 'apply'), 1);
  assert.deepEqual(atHost(fake), OLD_SITE);
  assert.equal(inventory(fake).mailSwap, null);
});

test('a run that stopped before its website check is finished by the next one', async () => {
  const fake = await siteWithCname();
  const { sleep } = fake.deps;
  fake.deps.sleep = () => new Promise(() => {});
  run(fake, 'apply');
  while (!atHost(fake).some(([type]) => type === 'A')) await new Promise(setImmediate);
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  fake.deps.sleep = sleep;
  assert.equal(await run(fake, 'apply'), 0, fake.lines.join('\n'));
  assert.deepEqual(atHost(fake), MAIL_READY);
  assert.equal(inventory(fake).mailSwap, null);
});
