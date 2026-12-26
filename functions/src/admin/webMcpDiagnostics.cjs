'use strict';

const { evaluateReadiness, allReady } = require('shared/readiness');
const { hasMailingAddress } = require('shared/email');
const { countsAsSeeded } = require('shared/seedCount');
const { requireAdmin } = require('../core/auth.cjs');
const { sendError, methodNotAllowed, internal } = require('../core/errors.cjs');
const { validatePageDoc, internals: pageInternals } = require('../cms/pages.cjs');
const { scanUsage } = require('../media/usage.cjs');
const { readTicketingStatus } = require('../ticketing/index.cjs');

const PAGE_ISSUE_LIMIT = 20;
const PUBLISH_QUEUE_LIMIT = 10;
const SYSTEM_ERROR_LIMIT = 20;
const MEDIA_ASSET_LIMIT = 50;
/** Documents read from each content collection while sampling media use. */
const DIAGNOSTIC_USAGE_DOC_LIMIT = 100;
const SAFE_KIND_RE = /^[a-z0-9-]{1,80}$/;
const SENSITIVE_KEY_PARTS = Object.freeze([
  'email',
  'token',
  'secret',
  'password',
  'credential',
  'authorization',
  'attendee',
  'ticket',
  'payment',
  'invitation',
  'storage',
  'path',
  'url',
  'userid',
  'uid',
  'requestedby',
  'resolvedby',
  'webhookid',
  'externaleventid',
]);

class DiagnosticError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function normalizedKey(key) {
  return String(key).replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function isSensitiveKey(key) {
  const normalized = normalizedKey(key);
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

function redactDiagnosticValue(value) {
  if (Array.isArray(value)) return value.map(redactDiagnosticValue);
  if (value instanceof Date) return value.toISOString();
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !isSensitiveKey(key))
      .map(([key, entry]) => [key, redactDiagnosticValue(entry)]),
  );
}

function bounded(items, limit) {
  return {
    items: items.slice(0, limit),
    total: items.length,
    truncated: Math.max(0, items.length - limit),
  };
}

function toMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toIso(value) {
  const millis = toMillis(value);
  return millis === null ? null : new Date(millis).toISOString();
}

function assertOnlyKeys(body, allowed) {
  const unknown = Object.keys(body || {}).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new DiagnosticError(400, 'invalid-input', 'The diagnostic input is not valid.');
  }
}

/**
 * The tier each diagnostic asks of its caller (issue #186). Each one
 * mirrors the admin page it diagnoses: system errors are an operator
 * surface (telemetry/systemErrorsAdmin.cjs), everything else reads what a
 * staff member already sees on the content, media, and ticketing pages.
 * An unlisted diagnostic falls to the strictest tier.
 */
const DIAGNOSTIC_TIERS = Object.freeze({
  webMcpCheckEventReadiness: 'staff',
  webMcpValidateCurrentPageDraft: 'staff',
  webMcpInspectPublishQueue: 'staff',
  webMcpInspectSystemErrors: 'operator',
  webMcpCheckMediaUsage: 'staff',
  webMcpCheckTicketingHealth: 'staff',
});

function createDiagnosticHandler({ db, auth, getConfig, log = console }, name, read) {
  const tier = DIAGNOSTIC_TIERS[name] ?? 'operator';
  return async function diagnostic(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier, view: true });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    try {
      const result = await read(req.body || {});
      return res.status(200).json(redactDiagnosticValue(result));
    } catch (error) {
      if (error instanceof DiagnosticError) {
        return sendError(res, error.status, error.code, error.message);
      }
      log.error('WebMCP diagnostic failed', error);
      return internal(res, 'The diagnostic is temporarily unavailable. Keep this page open and contact support for help.');
    }
  };
}

async function readEventReadiness({ db, getConfig }) {
  const [config, seeded, launch] = await Promise.all([
    // Fresh, not the container cache (core/config.cjs, five minutes): the
    // setup page (ADR 0007) checks again right after a save, and a launch
    // check must not report a state that has already changed.
    getConfig({ forceRefresh: true }),
    db.collection('cmsContent').where('seeded', '==', true).get(),
    db.collection('config').doc('launch').get(),
  ]);
  // A site that runs only small events (ADR 0012) has events, not sessions.
  const program = await db.collection(config.features?.events === true ? 'cmsEvents' : 'cmsSchedule')
    .where('visible', '==', true).limit(1).get();
  const step = (name, ok) => ({ name, state: ok ? 'ready' : 'action-required' });
  const rows = evaluateReadiness({
    event: config.event,
    features: config.features,
    providers: config.providers,
    theme: config.theme,
    bootstrap: config.bootstrap,
    // The counter the setup list and scripts/lib/write.cjs countSeeded use:
    // a filled block built from config/event stays the seed's.
    seededContentCount: seeded.docs.filter((doc) => countsAsSeeded(doc.data(), config.event)).length,
  });
  return {
    ready: allReady(rows),
    // Advisory for email delivery; it does not change the launch gate.
    mailingAddressReady: hasMailingAddress(config.event?.legal?.postalAddressHtml),
    checks: bounded(
      rows.map((row) => ({
        name: row.id,
        label: row.label,
        state: row.ok ? 'ready' : 'action-required',
      })),
      rows.length,
    ),
    // The setup page's own steps. They do not change the launch gate.
    setup: [step('program', !program.empty), step('open', launch.data()?.comingSoon !== true)],
  };
}

async function readCurrentPageDraft({ db }, body) {
  assertOnlyKeys(body, ['pageId']);
  if (typeof body.pageId !== 'string' || !pageInternals.DOC_ID_RE.test(body.pageId)) {
    throw new DiagnosticError(400, 'invalid-input', 'Open a page editor before you run this diagnostic.');
  }
  const snapshot = await db.collection('cmsPages_drafts').doc(body.pageId).get();
  if (!snapshot.exists) {
    throw new DiagnosticError(409, 'unavailable-diagnostic', 'The current page has no draft to validate.');
  }
  const verdict = validatePageDoc({ id: body.pageId, ...snapshot.data() });
  return {
    valid: verdict.ok,
    issues: bounded(
      verdict.errors.map((issue) => String(issue).slice(0, 240)),
      PAGE_ISSUE_LIMIT,
    ),
  };
}

function publishRow(doc) {
  const data = doc.data() || {};
  const request = data.request && typeof data.request === 'object' ? data.request : {};
  const progress = data.progress && typeof data.progress === 'object' ? data.progress : {};
  return {
    state: ['running', 'done', 'failed'].includes(data.status) ? data.status : 'unknown',
    requestedAt: toIso(data.requestedAt),
    updatedAt: toIso(data.updatedAt),
    finishedAt: toIso(data.finishedAt),
    collectionCount: Object.keys(request).length,
    documentCount: Object.values(request).reduce(
      (total, ids) => total + (Array.isArray(ids) ? ids.length : 0),
      0,
    ),
    publishedCount: Object.values(progress).reduce(
      (total, item) => total + (Array.isArray(item?.published) ? item.published.length : 0),
      0,
    ),
  };
}

function boundedRows(items, total) {
  return {
    items,
    total,
    truncated: Math.max(0, total - items.length),
  };
}

/** Count and page share one snapshot, so a write between them cannot disagree. */
async function readCountedPage(db, source, page) {
  return db.runTransaction(async (tx) => {
    const counted = await tx.get(source.count());
    const snapshot = await tx.get(page);
    return { total: counted.data().count, docs: snapshot.docs };
  });
}

async function readPublishQueue({ db }) {
  const source = db.collection('cmsPublishQueue');
  const page = await readCountedPage(
    db,
    source,
    source.orderBy('requestedAt', 'desc').limit(PUBLISH_QUEUE_LIMIT),
  );
  return { rows: boundedRows(page.docs.map(publishRow), page.total) };
}

async function readSystemErrors({ db }) {
  const source = db.collection('system_errors').where('resolved', '==', false);
  const page = await readCountedPage(
    db,
    source,
    source.orderBy('createdAt', 'desc').limit(SYSTEM_ERROR_LIMIT),
  );
  const snapshot = { docs: page.docs };
  const total = page.total;
  const rows = snapshot.docs
    .map((doc) => {
      const data = doc.data() || {};
      return {
        kind: SAFE_KIND_RE.test(data.kind || '') ? data.kind : 'unknown',
        createdAt: toIso(data.createdAt),
        lastSeenAt: toIso(data.lastSeenAt),
        state: 'open',
      };
    });
  return { rows: boundedRows(rows, total) };
}

async function readMediaUsage({ db }) {
  const source = db.collection('media_assets');
  const page = await readCountedPage(db, source, source.limit(MEDIA_ASSET_LIMIT));
  const assets = page.docs
    .map((doc) => doc.data() || {})
    .filter((asset) => typeof asset.path === 'string' && asset.path.length > 0);
  const paths = [...new Set(assets.map((asset) => asset.path))];
  const sampleMissingIndexData = page.docs.length - assets.length;
  const truncated = Math.max(0, page.total - page.docs.length);
  const sample = {
    checked: assets.length,
    total: page.total,
    truncated,
    // The page count is global only when the page is the whole collection.
    missingIndexData: truncated === 0 ? sampleMissingIndexData : null,
    sampleMissingIndexData,
  };
  let usage;
  try {
    usage = await scanUsage({ db, paths, maxDocs: DIAGNOSTIC_USAGE_DOC_LIMIT });
  } catch (error) {
    if (error?.code !== 'usage-scan-incomplete') throw error;
    return { assets: { ...sample, incomplete: true } };
  }
  const referenceCounts = paths.map((path) => usage[path]?.length ?? 0);
  return {
    assets: {
      ...sample,
      referenced: referenceCounts.filter((count) => count > 0).length,
      unused: referenceCounts.filter((count) => count === 0).length,
      references: referenceCounts.reduce((sum, count) => sum + count, 0),
    },
  };
}

async function readTicketingHealth({ db, provider, getConfig, now }) {
  const status = await readTicketingStatus({ db, provider, getConfig, now });
  return {
    integration: typeof status.provider === 'string' ? status.provider : 'unknown',
    webhookSupported: status.webhookSupported === true,
    webhookConfigured: Boolean(status.webhookRegisteredAt),
    lastDeliveryAt: toIso(status.lastDeliveryAt),
    queue: {
      pending: Number.isInteger(status.queue?.pending) ? status.queue.pending : 0,
      pendingCapped: status.queue?.pendingCapped === true,
      exhausted: Number.isInteger(status.queue?.exhausted) ? status.queue.exhausted : 0,
      exhaustedCapped: status.queue?.exhaustedCapped === true,
      oldestReadyAt: toIso(status.queue?.oldestReadyAt),
    },
    checkedAt: toIso(status.checkedAt),
  };
}

function createCheckEventReadinessHandler(deps) {
  return createDiagnosticHandler(deps, 'webMcpCheckEventReadiness', (body) => {
    assertOnlyKeys(body, []);
    return readEventReadiness(deps);
  });
}

function createValidateCurrentPageDraftHandler(deps) {
  return createDiagnosticHandler(deps, 'webMcpValidateCurrentPageDraft', (body) => readCurrentPageDraft(deps, body));
}

function createInspectPublishQueueHandler(deps) {
  return createDiagnosticHandler(deps, 'webMcpInspectPublishQueue', (body) => {
    assertOnlyKeys(body, []);
    return readPublishQueue(deps);
  });
}

function createInspectSystemErrorsHandler(deps) {
  return createDiagnosticHandler(deps, 'webMcpInspectSystemErrors', (body) => {
    assertOnlyKeys(body, []);
    return readSystemErrors(deps);
  });
}

function createCheckMediaUsageHandler(deps) {
  return createDiagnosticHandler(deps, 'webMcpCheckMediaUsage', (body) => {
    assertOnlyKeys(body, []);
    return readMediaUsage(deps);
  });
}

function createCheckTicketingHealthHandler(deps) {
  return createDiagnosticHandler(deps, 'webMcpCheckTicketingHealth', (body) => {
    assertOnlyKeys(body, []);
    return readTicketingHealth(deps);
  });
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { getDb } = require('../core/firestore.cjs');
  const { getAuth } = require('firebase-admin/auth');
  const { getEventConfig } = require('../core/config.cjs');
  const { getTicketingProvider, ticketingSecretNames } = require('../ticketing/index.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const db = getDb();
    return {
      db,
      auth: getAuth(),
      getConfig: (options = {}) => getEventConfig({ db, forceRefresh: options.forceRefresh === true }),
      now: () => new Date(),
      log: console,
    };
  };
  const { withEventCors } = require('../core/http.cjs');
  const expose = (create, options = {}) =>
    onRequest({ region, ...options }, withEventCors(async (req, res) => {
      await create(buildDeps())(req, res);
    }));

  const ticketingSecrets = ticketingSecretNames(process.env).map(defineSecret);
  return {
    webMcpCheckEventReadiness: expose(createCheckEventReadinessHandler),
    webMcpValidateCurrentPageDraft: expose(createValidateCurrentPageDraftHandler),
    webMcpInspectPublishQueue: expose(createInspectPublishQueueHandler),
    webMcpInspectSystemErrors: expose(createInspectSystemErrorsHandler),
    webMcpCheckMediaUsage: expose(createCheckMediaUsageHandler),
    webMcpCheckTicketingHealth: onRequest(
      { region, secrets: ticketingSecrets },
      withEventCors(async (req, res) => {
        const deps = buildDeps();
        deps.provider = getTicketingProvider({
          env: process.env,
          db: deps.db,
          getConfig: deps.getConfig,
        });
        await createCheckTicketingHealthHandler(deps)(req, res);
      }),
    ),
  };
}

module.exports = {
  createCheckEventReadinessHandler,
  createValidateCurrentPageDraftHandler,
  createInspectPublishQueueHandler,
  createInspectSystemErrorsHandler,
  createCheckMediaUsageHandler,
  createCheckTicketingHealthHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    DiagnosticError,
    redactDiagnosticValue,
    bounded,
    readEventReadiness,
    readCurrentPageDraft,
    readPublishQueue,
    readSystemErrors,
    readMediaUsage,
    readTicketingHealth,
    PUBLISH_QUEUE_LIMIT,
    SYSTEM_ERROR_LIMIT,
    DIAGNOSTIC_TIERS,
    MEDIA_ASSET_LIMIT,
  },
};
