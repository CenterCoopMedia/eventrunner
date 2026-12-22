'use strict';

const { parseEventPublicBase } = require('shared/config/publicBase');
const { joinEventPath } = require('shared/config/publicPath');
const { loadEmailImages } = require('../email/images.cjs');

/**
 * Config loader for the functions runtime (ADR 0001, decision 4).
 *
 * One in-memory cache per container, 5-minute TTL, seeded from Tier A env
 * for the handful of fields that exist there. Handlers await
 * getEventConfig(); nothing reads config at module scope, because a
 * module-scope read runs at deploy analysis time when Firestore is not
 * reachable.
 *
 * Tier A wins on conflict (ADR 0001, decision 2): the Tier B `providers` copy exists
 * only so the admin UI can display it read-only.
 */

const CONFIG_DOC_IDS = ['event', 'features', 'theme', 'badges', 'providers', 'bootstrap', 'organizer', 'email'];
const CACHE_TTL_MS = 5 * 60 * 1000;

/** Local emulator mail links can use the existing HTTP loopback address. */
function eventPublicAddress(value, env = process.env) {
  return parseEventPublicBase(value ?? undefined, { allowHttpLoopback: env.FUNCTIONS_EMULATOR === 'true' });
}

function eventPageUrl(config, path, env) {
  const { publicBase } = eventPublicAddress(config?.tierA?.publicUrl, env);
  return publicBase ? joinEventPath(publicBase, path) : null;
}

/**
 * Structured view of the Tier A env the functions runtime consumes
 * (ADR 0001, decision 2). Frontend-only VITE_* keys are deliberately not read here.
 *
 * @param {Record<string, string|undefined>} [env]
 */
function getTierA(env = process.env) {
  const get = (key) => {
    const v = env[key];
    return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
  };
  return {
    slug: get('EVENT_SLUG'),
    projectId: get('EVENT_FIREBASE_PROJECT_ID'),
    region: get('EVENT_FIREBASE_REGION') || 'us-central1',
    publicUrl: get('EVENT_PUBLIC_URL'),
    storageBucket: get('EVENT_STORAGE_BUCKET'),
    allowedOrigins: (get('EVENT_ALLOWED_ORIGINS') || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
    emailProvider: get('EVENT_EMAIL_PROVIDER'),
    ticketingProvider: get('EVENT_TICKETING_PROVIDER'),
    ticketingEventId: get('EVENT_TICKETING_EVENT_ID'),
    stripeAccountId: get('EVENT_STRIPE_ACCOUNT_ID'),
    stripeMode: get('EVENT_STRIPE_MODE'),
    operatorNotifier: get('EVENT_OPERATOR_NOTIFIER'),
  };
}

let cache = null; // { loadedAt, value }

/**
 * Load the Tier B config docs, cached per container.
 * Authorization grants must read their policy documents in their own
 * transaction; this display/config cache is not an authorization source.
 *
 * @param {{ db: FirebaseFirestore.Firestore, env?: Record<string, string|undefined>,
 *           now?: () => number, forceRefresh?: boolean, getBucket?: () => object }} deps
 * @returns {Promise<{ event: object|null, features: object, theme: object|null,
 *   badges: object|null, providers: object|null, bootstrap: object|null,
 *   organizer: object|null, email: object|null, tierA: ReturnType<typeof getTierA>,
 *   emailLogo: { path: string, width: number, height: number }|null,
 *   emailPicture: { path: string, width: number, height: number, alt: string }|null }>}
 *   Missing docs load as null (features as {}) — a handler that requires a
 *   seeded doc checks and fails itself; a half-seeded deployment must not
 *   crash every function in the container.
 */
async function getEventConfig({
  db,
  env = process.env,
  now = Date.now,
  forceRefresh = false,
  getBucket = () => require('./storage.cjs').getBucket(env),
}) {
  if (!forceRefresh && cache && now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.value;
  }
  const refs = CONFIG_DOC_IDS.map((id) => db.collection('config').doc(id));
  const snaps = await db.getAll(...refs);
  const docs = {};
  CONFIG_DOC_IDS.forEach((id, i) => {
    docs[id] = snaps[i].exists ? snaps[i].data() : null;
  });
  const value = {
    event: docs.event,
    features: docs.features || {},
    theme: docs.theme,
    badges: docs.badges,
    providers: docs.providers,
    bootstrap: docs.bootstrap,
    organizer: docs.organizer,
    email: docs.email,
    tierA: getTierA(env),
    // Where the email copies of the logo and the header picture are, read
    // once per cache load.
    ...await loadEmailImages({ db, theme: docs.theme, email: docs.email, getBucket }),
  };
  cache = { loadedAt: now(), value };
  return value;
}

/** Test hook: drop the container cache. */
function resetConfigCacheForTest() {
  cache = null;
}

module.exports = {
  eventPublicAddress,
  eventPageUrl,
  getEventConfig,
  getTierA,
  internals: { resetConfigCacheForTest, CACHE_TTL_MS, CONFIG_DOC_IDS },
};
