#!/usr/bin/env node
'use strict';

/**
 * Build-time content snapshot generator (ADR 0001, decision 4).
 *
 * Writes the seven `apps/web/src/generated/*` files the web app renders on
 * first paint, from one of two sources:
 *
 *   --demo            the in-repo synthetic demo fixture
 *                     (scripts/lib/demo-event.cjs). No credentials, no
 *                     network, no emulator. This is what regenerates the
 *                     COMMITTED snapshot, and what the §8.6 hygiene gate
 *                     runs on every PR including forks.
 *   (default)         a real deployment, read through the Admin SDK:
 *                     config/* plus the PUBLISHED cms collections.
 *
 * Deploy-time generation must never write into the working tree (§8.6): a
 * client's real content sitting in a public repo's tree, one `git add -A`
 * from being committed, is the failure this guards. So `--out <dir>` (or
 * GENERATED_DIR) is required whenever the source is a real project, and
 * writing to the committed directory from a real project is refused.
 *
 * Usage:
 *   node scripts/generate-content.cjs --demo
 *   node scripts/generate-content.cjs --demo --check      # diff, write nothing
 *   node scripts/generate-content.cjs --out "$RUNNER_TEMP/generated"
 *
 * Against the emulator:
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 \
 *   EVENT_FIREBASE_PROJECT_ID=demo-run-of-show \
 *   node scripts/generate-content.cjs --out /tmp/generated
 */

const fs = require('node:fs');
const path = require('node:path');

const { parseArgv, unknownFlags } = require('./lib/args.cjs');
const { emitAll } = require('./lib/emit.cjs');
const { demoSnapshot } = require('./lib/demo-event.cjs');
const { assertNoPitchPageCollisions } = require('./lib/pitch-route-check.cjs');
const { imageSizePaths, readImageSizeManifest } = require('shared/imageSizes');
const { readImageHeader } = require('./lib/image-header.cjs');
const { publishedTicketCatalog, isSalesWindowOpen } = require('shared/ticketCommerce');
const { homeTicketPrice } = require('shared/registration');
const { readClosesAt, readPitchFormUrl } = require('shared/pitch');
const { isPublicPage } = require('shared/page');
const { SMALL_EVENTS_COLLECTION } = require('shared/smallEvent');
const { isMediaLibraryPath, storageObjectPath } = require('shared/venueFields');

const ROOT = path.resolve(__dirname, '..');
const COMMITTED_DIR = path.join(ROOT, 'apps', 'web', 'src', 'generated');

const FLAGS = ['demo', 'out', 'check', 'help'];
const IMAGE_MANIFEST_BUDGET_MS = 4000;
const IMAGE_MANIFEST_BATCH_SIZE = 8;
// Enough for the size fields of every format readImageHeader reads, short of
// a JPEG with a very large metadata block.
const IMAGE_HEADER_BYTES = 65536;

/**
 * True when `target` is the repository root or anything under it.
 *
 * Path-based rather than string-prefix based: `path.relative` handles
 * `..`, and a sibling directory whose name merely starts with the repo's
 * (`/work/run-of-show-out`) must NOT be treated as inside it.
 *
 * @param {string} target absolute path
 * @returns {boolean}
 */
function isInsideRepo(target) {
  const rel = path.relative(ROOT, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function usage() {
  return [
    'Usage: node scripts/generate-content.cjs [--demo] [--out <dir>] [--check]',
    '',
    '  --demo         generate from the in-repo demo fixture (no credentials)',
    '  --out <dir>    write here instead of apps/web/src/generated',
    '                 (required when reading a real project — §8.6)',
    '  --check        compare against the target directory and exit non-zero',
    '                 on any difference; writes nothing',
  ].join('\n');
}

/**
 * Read dimensions for every uploaded image a public page draws (Image blocks,
 * the header and footer logos, organization logos, timeline images, speaker
 * headshots and the venue map), and the responsive copies each one's
 * manifest lists. With an image's
 * dimensions its page draws the image's final box before the file arrives
 * (components/media/AssetImage.jsx, components/Layout.jsx).
 *
 * The size manifest the image-size function writes comes first. An upload
 * with no manifest (an SVG or GIF, or a file from before that function) has
 * its size read from the start of the file itself, so an existing upload
 * gets its box without a new upload.
 */
async function readPublishedImages(content, storageBucket, fetchImpl, imagePaths = [], headerLogoPath = null) {
  const imageDimensions = {};
  const imageSizes = {};
  if (!storageBucket) return { imageDimensions, imageSizes };
  // object path -> rank; lower ranks are read first.
  const wanted = new Map();
  for (const block of content) {
    if (block.blockType !== 'image') continue;
    // The picture made for dark (#2055) is drawn in the same place.
    for (const url of [block.url, block.darkUrl]) {
      const object = storageObjectPath(url);
      if (!isMediaLibraryPath(object)) continue;
      // An image used in the hero and in a later block keeps the hero's rank.
      wanted.set(object, Math.min(wanted.get(object) ?? 1, block.section === 'hero' ? 0 : 1));
    }
  }
  // The header logo is on every page's first paint, so it ranks with the hero.
  if (isMediaLibraryPath(headerLogoPath)) wanted.set(headerLogoPath, 0);
  // The other images wait behind every content image, so they never take the
  // budget that existing Image block reservations depend on.
  // A speaker headshot is outside the media library but gets display sizes.
  for (const object of imagePaths) {
    if ((isMediaLibraryPath(object) || imageSizePaths(object)) && !wanted.has(object)) wanted.set(object, 2);
  }

  const entries = [...wanted].sort(([a, rankA], [b, rankB]) => rankA - rankB || a.localeCompare(b));
  const baseUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket)}/o/`;
  // The lookup is optional. Missing copies or a slow bucket must not block publishing.
  const signal = AbortSignal.timeout(IMAGE_MANIFEST_BUDGET_MS);
  const download = (object, headers) => fetchImpl(`${baseUrl}${encodeURIComponent(object)}?alt=media`, {
    redirect: 'error',
    signal,
    ...(headers ? { headers } : {}),
  });
  const readManifest = async (object) => {
    const manifest = imageSizePaths(object)?.manifest;
    if (!manifest) return null;
    const response = await download(manifest);
    return response.ok ? readImageSizeManifest(object, await response.json()) : null;
  };
  const readOriginal = async (object) => {
    const response = await download(object, { Range: `bytes=0-${IMAGE_HEADER_BYTES - 1}` });
    if (!response.ok) return null;
    return readImageHeader(new Uint8Array(await response.arrayBuffer()));
  };
  for (let index = 0; index < entries.length && !signal.aborted; index += IMAGE_MANIFEST_BATCH_SIZE) {
    const batch = entries.slice(index, index + IMAGE_MANIFEST_BATCH_SIZE);
    const results = await Promise.all(batch.map(async ([object]) => {
      const manifest = await readManifest(object).catch(() => null);
      if (manifest?.height) return { manifest, size: manifest };
      return { manifest, size: await readOriginal(object).catch(() => null) };
    }));
    for (const [offset, [object]] of batch.entries()) {
      const { manifest, size } = results[offset];
      // A size read from the file is marked: it reserves the box, but unlike
      // a manifest it does not say responsive copies exist
      // (components/blocks/ImageBlock.jsx).
      if (size?.height) {
        imageDimensions[object] = size === manifest
          ? { width: size.width, height: size.height }
          : { width: size.width, height: size.height, fromFile: true };
      }
      // The page offers these sizes at its first render instead of reading
      // the manifest again, so a first visible image starts its request
      // with the page (#1938; lib/mediaSource.js peekImageSizeSrcSet). This
      // ships in the first script of every page, so it holds only what names
      // each copy (imageSizeCopyPath): its folder width and real width, not
      // its path.
      if (manifest?.sizes.length) {
        imageSizes[object] = {
          width: manifest.width,
          generation: manifest.generation,
          sizes: manifest.sizes.map(({ target, width }) => ({ width, target })),
        };
      }
    }
  }
  return { imageDimensions, imageSizes };
}

/**
 * The deployed call for sessions in the form isPitchCallOpen reads:
 * `enabled`, and `closesAt` as a normalized RFC 3339 string or null for no
 * deadline. A deadline the rule cannot read closes the call, as it does live.
 * `externalFormUrl` is the public form link /pitch shows, or null.
 */
function deployedPitchCall(call) {
  const externalFormUrl = readPitchFormUrl(call?.externalFormUrl);
  const closed = { enabled: false, closesAt: null, externalFormUrl };
  if (!call || call.enabled !== true) return closed;
  if (call.closesAt === null) return { enabled: true, closesAt: null, externalFormUrl };
  const closesAt = readClosesAt(call.closesAt);
  return closesAt ? { enabled: true, closesAt, externalFormUrl } : closed;
}

/**
 * Read a live deployment into the emitter snapshot shape. Published
 * collections only — drafts are not what the public bundle ships.
 *
 * @param {{ db: object, storageBucket?: string, fetchImpl?: typeof fetch }} deps
 * @returns {Promise<object>}
 */
async function readDeployment({ db, storageBucket, ticketingProvider, fetchImpl = fetch }) {
  // Stamped before the first read: a change saved while these reads run is
  // then newer than the copy, and routeMeta marks the copy as old (#2253).
  const snapshotGeneratedAt = new Date().toISOString();
  const configIds = ['event', 'features', 'theme'];
  // config/launch rides the same read, and is optional: a site from before
  // the coming-soon page has no such document, and is open.
  const [launchSnap, pitchSnap, ...configSnaps] = await db.getAll(
    db.collection('config').doc('launch'),
    db.collection('config').doc('pitch_call'),
    ...configIds.map((id) => db.collection('config').doc(id)),
  );
  const launch = launchSnap?.exists ? launchSnap.data() : null;
  // The call for sessions as deployed, so the home hero draws its "Pitch a
  // session" action on the first paint; the live listener corrects a change
  // made after the deploy. Only the two fields the open rule reads ship.
  const pitchCall = deployedPitchCall(pitchSnap?.exists ? pitchSnap.data() : null);
  const config = {};
  configIds.forEach((id, i) => {
    config[id] = configSnaps[i].exists ? configSnaps[i].data() : null;
  });
  for (const id of configIds) {
    if (!config[id]) throw new Error(`config/${id} is missing — run scripts/init-event.cjs first`);
  }

  const readCollection = async (name) => {
    const snap = await db.collection(name).get();
    // `id` last: a stored field named `id` (a page doc carries one — §5.2)
    // must not win over the document's actual id, or the emitted map would
    // be keyed wrong and two docs could collapse onto one key.
    return snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
  };
  // Every PUBLISHABLE_COLLECTIONS live doc (functions/src/cms/blockTypes.cjs)
  // carries `visible` — unpublish sets it false WITHOUT
  // deleting the live doc, so reading the live collection unfiltered would
  // still ship an explicitly-unpublished doc into the public JS bundle.
  // firestore.rules lets a visitor read only a `visible` live doc; this is
  // that same filter, applied here so the build-time snapshot and the
  // runtime read agree.
  const readVisibleCollection = async (name) => {
    const snap = await db.collection(name).where('visible', '==', true).get();
    return snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
  };
  // Speakers come from `speakers_public`, NOT from the canonical
  // `speakers` collection (ADR 0001, decision 8). The canonical record carries
  // `email`, `uid`, `inviteToken`, and the pipeline `status`; emitting it
  // would compile a client's speaker email addresses and live invite
  // tokens into a publicly served JavaScript bundle. The projection is the
  // published, public-safe view by definition, and it exists only for
  // speakers whose status is `approved` — so it also replaces the
  // `visible == true` filter the publishable collections need. No
  // per-collection catch: a collection that does not exist yet already
  // returns an empty snapshot, so the only thing a catch here could
  // swallow is a transient read failure — which would silently ship a
  // build with no speakers rather than failing the generation.
  const [allPages, content, sessions, organizations, timeline, speakerProjections] = await Promise.all([
    readCollection('cmsPages'),
    readVisibleCollection('cmsContent'),
    readVisibleCollection('cmsSchedule'),
    readVisibleCollection('cmsOrganizations'),
    readVisibleCollection('cmsTimeline'),
    readCollection('speakers_public'),
  ]);
  const draftPaths = await db.collection('cmsPages_drafts').select('path').get();
  assertNoPitchPageCollisions([...allPages, ...draftPaths.docs.map((doc) => doc.data())]);
  // Hidden page bodies are inspected for collisions, never emitted.
  const pages = allPages.filter((page) => page.visible === true);
  const updates = launch?.comingSoon !== true
    && isPublicPage(pages.find((page) => page.id === 'updates'), config.features)
    ? await readVisibleCollection('cmsUpdates')
    : [];
  const events = launch?.comingSoon !== true && config.features.events === true
    ? await readVisibleCollection(SMALL_EVENTS_COLLECTION)
    : [];
  const organizer = config.features.events === true ? (await db.collection('config').doc('organizer').get()).data() : null;
  // `speakerId` on the projection is the document id under another name;
  // the emitted snapshot addresses speakers by `id` like every other
  // collection, so carrying both would be two spellings of one value.
  const speakers = speakerProjections.map(({ speakerId: _speakerId, ...rest }) => rest);
  // Saves per session as published (#1966): aggregates only, for the
  // sessions this snapshot ships. The live listener replaces the figures.
  const savedCounts = {};
  if (config.features.sessionBookmarks) {
    const shipped = new Set(sessions.map((session) => session.id));
    for (const doc of (await db.collection('sessionBookmarks').get()).docs) {
      const count = doc.data().count;
      if (shipped.has(doc.id) && Number.isFinite(count) && count > 0) savedCounts[doc.id] = count;
    }
  }
  const provider = ticketingProvider?.trim() || null;
  // The same rule as the public catalog read (shared/ticketCommerce). A
  // catalog published or withdrawn after this deploy is corrected by the
  // header's live check.
  const catalogSnap = provider === 'stripe' ? await db.collection('ticket_catalog').doc('current').get() : null;
  const catalog = publishedTicketCatalog(catalogSnap?.exists ? catalogSnap.data() : null);
  const catalogPublished = catalogSnap ? Boolean(catalog) : null;
  // The price as deployed only holds the place beside the button; the live
  // catalog read draws it.
  const price = catalog?.showHomePrice && !catalog.salesPaused && isSalesWindowOpen(catalog)
    ? homeTicketPrice(catalog.ticketTypes.filter((type) => type.visibility === 'public' && type.active && isSalesWindowOpen(type))) : null;
  const homePrice = price && { ...price, currency: catalog.currency };
  const headerLogoPath = storageObjectPath(config.theme?.logos?.primary);
  // Every other uploaded image a public page draws as an <img> of its own size.
  const imagePaths = [
    config.theme?.logos?.footer,
    config.event?.venue?.map?.image,
    ...organizations.map((organization) => organization.logoPath),
    ...timeline.map((entry) => entry.image),
    ...speakers.map((speaker) => speaker.headshotPath),
    organizer?.logo,
    ...events.map((event) => event.image),
  ].map(storageObjectPath);
  const images = await readPublishedImages(content, storageBucket, fetchImpl, imagePaths, headerLogoPath);

  return {
    event: config.event,
    features: { coreWebVitals: true, ...config.features },
    theme: config.theme,
    launch,
    ticketingProvider: provider,
    catalogPublished,
    homePrice,
    pitchCall,
    pages,
    content,
    ...images,
    sessions,
    savedCounts,
    organizations,
    timeline,
    speakers,
    updates,
    events,
    snapshotGeneratedAt,
  };
}

async function main(argv) {
  const args = parseArgv(argv, { withValue: ['out'] });
  const unknown = unknownFlags(args, FLAGS);
  if (args.help) {
    console.log(usage());
    return 0;
  }
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.map((f) => `--${f}`).join(', ')}\n\n${usage()}`);
    return 2;
  }

  const outDir = path.resolve(
    ROOT,
    (typeof args.out === 'string' && args.out) || process.env.GENERATED_DIR || COMMITTED_DIR,
  );

  let snapshot;
  if (args.demo) {
    snapshot = demoSnapshot();
  } else if (isInsideRepo(outDir)) {
    // ANY path inside the checkout, not just the committed directory:
    // `--out apps/web/client-generated` would drop a client's real event
    // config into the working tree of a public repo, which is the thing
    // §8.6 is about — one `git add -A` from being committed. The
    // committed-directory check alone was a spelling test, not a guard.
    console.error(
      `Refusing to write a real deployment inside the repository (${path.relative(ROOT, outDir) || '.'}) — ADR 0001, decision 4.\n` +
      'Point --out (or GENERATED_DIR) at a directory outside the checkout, e.g. "$RUNNER_TEMP/generated".',
    );
    return 2;
  } else {
    const { initFirebase } = require('./lib/firebase-init.cjs');
    const { db, projectId, mode } = initFirebase({ env: process.env });
    console.log(`generate-content: reading ${projectId} (${mode})`);
    snapshot = await readDeployment({
      db,
      storageBucket: process.env.EVENT_STORAGE_BUCKET?.trim(),
      ticketingProvider: process.env.EVENT_TICKETING_PROVIDER,
    });
  }

  const files = emitAll(snapshot);

  if (args.check) {
    const differences = [];
    for (const [name, contents] of Object.entries(files)) {
      const target = path.join(outDir, name);
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      // Compare on content, not line endings: a CRLF checkout (the Windows
      // git default) rewrites every LF this script wrote to CRLF on disk,
      // which would otherwise report every file as stale for no reason.
      const normalize = (text) => (text === null ? null : text.replace(/\r\n/g, '\n'));
      if (normalize(existing) !== normalize(contents)) differences.push(name);
    }
    // A byte-for-byte match on the expected file set is not the whole
    // hygiene gate: it says nothing about an EXTRA file sitting in the
    // directory (a leaked real-deployment artifact, a stray debug file)
    // that the expected-name loop above never looks at. List the
    // directory and flag anything present that emitAll() did not produce.
    const expected = new Set(Object.keys(files));
    const unexpected = fs.existsSync(outDir)
      ? fs.readdirSync(outDir).filter((entry) => !expected.has(entry))
      : [];
    if (differences.length > 0 || unexpected.length > 0) {
      const lines = [];
      if (differences.length > 0) {
        lines.push(
          `${differences.length} file(s) differ from ${path.relative(ROOT, outDir)}:`,
          ...differences.map((d) => `  - ${d}`),
        );
      }
      if (unexpected.length > 0) {
        lines.push(
          `${unexpected.length} unexpected file(s) present in ${path.relative(ROOT, outDir)}:`,
          ...unexpected.map((d) => `  - ${d}`),
        );
      }
      console.error(
        `generate-content --check:\n${lines.join('\n')}\n\n` +
        'Regenerate with: node scripts/generate-content.cjs --demo\n' +
        '(an unexpected file must be removed by hand — regenerating does not delete it).',
      );
      return 1;
    }
    console.log(`generate-content --check: ${Object.keys(files).length} file(s) match the committed snapshot`);
    return 0;
  }

  fs.mkdirSync(outDir, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    fs.writeFileSync(path.join(outDir, name), contents);
  }
  console.log(`generate-content: wrote ${Object.keys(files).length} file(s) to ${path.relative(ROOT, outDir) || outDir}`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      console.error(`generate-content: ${err.message}`);
      process.exitCode = 1;
    });
}

module.exports = { main, readDeployment, internals: { COMMITTED_DIR } };
