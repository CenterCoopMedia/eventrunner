'use strict';

const { APP_ICON_SIZES, REASONS, appIconPath, iconsForMark } = require('shared/appIcons');
const { methodNotAllowed, notFound } = require('../core/errors.cjs');

/**
 * `appIcon` serves the two app icons the web manifest lists
 * (`/app-icon-192.png`, `/app-icon-512.png`, shared/appIcons) from the live
 * square icon slot, `config/theme.logos.mark`, so an uploaded icon reaches
 * installed apps without a deploy (#1696). No build file sits at those
 * paths, so the firebase.json rewrite sends them here.
 *
 * When the slot holds no usable upload (empty, the placeholder, not a PNG,
 * or a file that fails to download or decode), the answer is a redirect to
 * the icon file the last deploy wrote beside the build. The redirect is
 * relative, so it stays under a mounted site's prefix.
 *
 * An upload's path names one asset id and never changes content, so the
 * resized icons are held per container for the current mark, for at most
 * HOLD_MS: an admin can force-delete a referenced upload without changing
 * the slot. The work in progress is held too, so a burst of requests costs
 * one download and one resize. A failure is not held: the next request
 * tries again.
 */

/** Short enough that a new upload shows within minutes everywhere. */
const ICON_CACHE_CONTROL = 'public, max-age=300, s-maxage=300';

/** How long resized icons are reused before the upload is fetched again. */
const HOLD_MS = 10 * 60 * 1000;

/**
 * The mounted-site router (console clientHostRouter) gives the whole
 * upstream request 10 seconds, so a slow download must leave time for the
 * fallback redirect and the file it points to.
 */
const DOWNLOAD_TIMEOUT_MS = 4000;

function createAppIconHandler({ getConfig, fetchImpl = globalThis.fetch, log = console, now = Date.now }) {
  let held = null; // { mark, at, pending: Promise<{ files } | { reason }> }

  return async function appIcon(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, ['GET', 'HEAD']);
    const size = Number(/^\/app-icon-(\d+)\.png$/.exec(req.path || '')?.[1]);
    if (!APP_ICON_SIZES.includes(size)) return notFound(res, 'No such icon.');

    const fallback = () => {
      res.set('Cache-Control', ICON_CACHE_CONTROL);
      return res.redirect(302, appIconPath(size));
    };
    let config;
    try {
      config = await getConfig();
    } catch (err) {
      log.error('appIcon could not read the configuration', err);
      return fallback();
    }
    const mark = typeof config?.theme?.logos?.mark === 'string' ? config.theme.logos.mark.trim() : '';
    if (held?.mark !== mark || now() - held.at > HOLD_MS) {
      const bucket = config?.tierA?.storageBucket;
      held = { mark, at: now(), pending: iconsForMark({ mark, bucket, fetchImpl, timeoutMs: DOWNLOAD_TIMEOUT_MS }) };
    }
    const entry = held;
    let icons;
    try {
      icons = await entry.pending;
    } catch (err) {
      if (held === entry) held = null;
      throw err;
    }
    if (!icons.files) {
      // Only the request that clears the entry logs, once per failure.
      if (held !== entry) return fallback();
      held = null;
      // Saving the slot starts no deploy, so this line is the only record of
      // why an upload was not used. A slot naming no upload (empty, or the
      // seeded flat `branding/mark.svg`) is the normal case and stays quiet.
      const quiet = icons.reason === REASONS.placeholder || icons.reason === REASONS.notUploaded;
      if (!quiet) log.warn(`appIcon: deployed icon served: ${icons.reason}`);
      return fallback();
    }
    res.status(200);
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', ICON_CACHE_CONTROL);
    return res.send(icons.files.find((file) => file.size === size).bytes);
  };
}

function buildHandlers() {
  const { onRequest } = require('firebase-functions/v2/https');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  // One handler per container, so the resized icons it holds are reused.
  const handler = createAppIconHandler({
    getConfig: () => {
      const { getDb } = require('../core/firestore.cjs');
      const { getEventConfig } = require('../core/config.cjs');
      return getEventConfig({ db: getDb() });
    },
  });
  return {
    // A 4096-pixel upload decodes to 64 MB of pixels, so this runs apart
    // from the page function with room for that, and few instances.
    appIcon: onRequest({ region, memory: '512MiB', maxInstances: 3 }, async (req, res) => {
      const { applyCors, eventAllowedOrigins } = require('../core/http.cjs');
      if (applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env), methods: ['GET', 'HEAD'] })) return;
      await handler(req, res);
    }),
  };
}

module.exports = {
  createAppIconHandler,
  get handlers() {
    return buildHandlers();
  },
};
