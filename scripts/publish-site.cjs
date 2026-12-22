#!/usr/bin/env node
'use strict';

/**
 * Site publisher entrypoint — the command the `site-publisher` Cloud Run
 * job runs (ADR 0001, decision 4; issue #36).
 *
 * Three steps, in the order §8.4 names them, plus one write of static
 * artifacts between the second and third:
 *
 *   1. `generate-content.cjs --out <dir>`  the PUBLISHED collections of the
 *                                          project this job runs in, read
 *                                          through the Admin SDK.
 *   2. `npm run build -w apps/web`         the bundle, against that snapshot
 *                                          and this client's VITE_* values.
 *      sitemap.xml, robots.txt, the        written straight into the built
 *      web manifest, and the two app       `apps/web/dist` (scripts/lib/
 *      icons                               site-manifest.cjs, M7 issue 5;
 *                                          scripts/lib/app-icons.cjs, #218)
 *                                          so they deploy as ordinary hosting
 *                                          files. Not a spawned step: it
 *                                          reads this project's own
 *                                          config/event, config/features,
 *                                          config/theme, and cmsPages
 *                                          documents through the same `db`
 *                                          handle the queue-status write
 *                                          already uses.
 *   3. `firebase deploy --only hosting`    under the job's own service
 *                                          account (ADC from the Cloud Run
 *                                          metadata server). No cross-project
 *                                          credential exists anywhere in
 *                                          this path, and no GitHub token:
 *                                          replacing `repository_dispatch`
 *                                          is the entire point (§8.4).
 *
 * Why a script in `scripts/` rather than a file inside `publisher/`: this is
 * a deploy-time node script exactly like `generate-content.cjs`,
 * `validate-deploy-env.cjs`, and `smoke-test.cjs`, and putting it here means
 * the ordinary `npm test` glob covers it. `publisher/Dockerfile` is a
 * packaging of this repository; the logic under test is this file.
 *
 * Idempotent by construction: every step overwrites its output rather than
 * appending, `--out` is a scratch directory, and a hosting deploy replaces
 * the release wholesale. Re-running after any failure is always safe, which
 * is why `--max-retries` on the job can be raised without a second thought.
 *
 * Exit codes are per-stage, so an operator reading `gcloud run jobs
 * executions describe` knows which stage failed without opening the log:
 *
 *   0  published
 *   1  unexpected error (a bug here, not a stage failure)
 *   2  invalid configuration — nothing ran
 *   3  snapshot generation failed
 *   4  web build failed
 *   5  hosting deploy failed
 *   6  writing sitemap.xml, robots.txt, the web manifest, or the app
 *      icons failed (an icon that cannot be fetched or decoded is not a
 *      failure: the neutral placeholder ships and the log says why)
 *
 * When PUBLISH_QUEUE_ID is set (cmsPublish passes it as a per-execution
 * override), the terminal outcome is written back to that `cmsPublishQueue`
 * row under `publisher` (§8.4: "cmsPublishQueue keeps its status field").
 * Failing to write the row never changes the exit code — the deploy either
 * happened or it did not, and a status write cannot alter that.
 *
 * Usage (inside the container; the flags exist for local dry runs):
 *   node scripts/publish-site.cjs
 *   node scripts/publish-site.cjs --dry-run
 *   node scripts/publish-site.cjs --out /tmp/generated
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { parseArgv, unknownFlags } = require('./lib/args.cjs');
const { validateDeployEnv } = require('../packages/shared/src/config/deploy.cjs');
const { contentLanguages } = require('shared/contentLanguages');
const { SMALL_EVENTS_COLLECTION } = require('shared/smallEvent');
const { buildSiteArtifacts } = require('./lib/site-manifest.cjs');
const { writeAppIcons } = require('./lib/app-icons.cjs');
const { npmCommand } = require('./prepare-functions.cjs');

const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'apps', 'web', 'dist');
const FLAGS = ['out', 'dry-run', 'help'];

const EXIT = Object.freeze({
  OK: 0,
  UNEXPECTED: 1,
  CONFIG: 2,
  GENERATE: 3,
  BUILD: 4,
  DEPLOY: 5,
  SITEMAP: 6,
});

/** Stage name → exit code, for the status row and the log line. */
const STAGE_EXIT = Object.freeze({
  generate: EXIT.GENERATE,
  build: EXIT.BUILD,
  deploy: EXIT.DEPLOY,
});

function usage() {
  return [
    'Usage: node scripts/publish-site.cjs [--out <dir>] [--dry-run]',
    '',
    '  --out <dir>    scratch directory for the generated snapshot',
    '                 (default: <tmp>/run-of-show-publisher)',
    '  --dry-run      print the plan and exit 0 without running anything',
  ].join('\n');
}

/**
 * Validate the job's environment. The job is handed the same per-client
 * variables as deploy-client.yml's `build` step (the maintainer decision on
 * issue #36: publisher env is per-client env, with no subdomain coupling),
 * so the same Tier A validator applies — one definition of "configured",
 * not a second one that can drift.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {{ ok: true, resolved: Record<string, string> } |
 *            { ok: false, message: string }}
 */
function resolvePublisherEnv(env) {
  const result = validateDeployEnv(env);
  if (!result.ok) {
    const lines = [];
    if (result.missing.length > 0) {
      lines.push(`Missing required variable(s): ${result.missing.join(', ')}`);
    }
    lines.push(...result.errors.map((e) => `Invalid: ${e}`));
    return { ok: false, message: lines.join('\n') };
  }
  return { ok: true, resolved: result.resolved };
}

/**
 * The ordered plan. Pure: no spawn, no filesystem, so the exact argv of
 * every stage is assertable in a unit test even though the container is
 * not runnable here.
 *
 * @param {{ env: Record<string, string>, generatedDir: string }} args
 * @returns {Array<{ stage: string, label: string, command: string,
 *                   args: string[], env: Record<string, string> }>}
 */
function buildPlan({ env, generatedDir }) {
  const projectId = env.EVENT_FIREBASE_PROJECT_ID;
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return [
    {
      stage: 'generate',
      label: 'Generate the content snapshot from the published collections',
      command: process.execPath,
      args: [path.join(ROOT, 'scripts', 'generate-content.cjs'), '--out', generatedDir],
      // --out keeps this out of apps/web/src/generated (§8.6). The rule is
      // about a public repo's working tree, and this container is built
      // from that repo, so it holds here for the same reason.
      env: {
        EVENT_FIREBASE_PROJECT_ID: projectId,
        EVENT_STORAGE_BUCKET: env.EVENT_STORAGE_BUCKET,
        EVENT_TICKETING_PROVIDER: env.EVENT_TICKETING_PROVIDER,
      },
    },
    {
      stage: 'build',
      label: 'Build the web app against the generated snapshot',
      ...npmCommand(['run', 'build', '-w', 'apps/web']),
      // Match deploy-client.yml's production build and client settings.
      env: {
        // The image installs Vite and other devDependencies in development mode.
        NODE_ENV: 'production',
        GENERATED_DIR: generatedDir,
        VITE_FIREBASE_API_KEY: env.VITE_FIREBASE_API_KEY,
        VITE_FIREBASE_AUTH_DOMAIN: env.VITE_FIREBASE_AUTH_DOMAIN,
        VITE_FIREBASE_PROJECT_ID: env.VITE_FIREBASE_PROJECT_ID,
        VITE_FIREBASE_STORAGE_BUCKET: env.VITE_FIREBASE_STORAGE_BUCKET,
        VITE_FIREBASE_MESSAGING_SENDER_ID: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
        VITE_FIREBASE_APP_ID: env.VITE_FIREBASE_APP_ID,
        VITE_FIREBASE_MEASUREMENT_ID: env.VITE_FIREBASE_MEASUREMENT_ID,
        VITE_FIREBASE_REGION: env.EVENT_FIREBASE_REGION,
        VITE_FIREBASE_APP_CHECK_SITE_KEY: env.VITE_FIREBASE_APP_CHECK_SITE_KEY,
        VITE_ENABLE_CLIENT_ERROR_REPORTING: env.VITE_ENABLE_CLIENT_ERROR_REPORTING,
        VITE_EVENT_PUBLIC_URL: env.EVENT_PUBLIC_URL,
      },
    },
    {
      stage: 'deploy',
      label: 'Refuse the e2e emulator bundle',
      command: process.execPath,
      args: [path.join(ROOT, 'scripts', 'check-web-bundle.cjs'), DIST_DIR],
      env: {},
    },
    {
      stage: 'deploy',
      label: 'Map the hosting target for this project',
      command: npx,
      args: [
        'firebase', 'target:apply', 'hosting', 'site', env.EVENT_HOSTING_SITE,
        '--project', projectId,
      ],
      env: {},
    },
    {
      stage: 'deploy',
      label: 'Deploy hosting',
      command: npx,
      args: [
        'firebase', 'deploy',
        '--only', 'hosting:site',
        '--project', projectId,
        '--non-interactive',
      ],
      env: {},
    },
  ];
}

/**
 * Point every `updatesMeta` hosting rewrite at this project's region.
 *
 * The same patch deploy-client.yml applies with jq, for the same reason:
 * `firebase.json` is one committed file shared by every client's deploy,
 * while the function's region is per-client. The bare-string rewrite form
 * silently defaults to us-central1, so a client outside that region would
 * have /updates/** routed at a backend that does not exist. Pure, so the
 * rule is testable without a deploy.
 *
 * Every object-form function rewrite is patched, not just `updatesMeta`:
 * one client deploys all of its functions to one region, so a rewrite that
 * appears later needs the same treatment and must not have to remember to
 * add itself here.
 *
 * @param {object} config parsed firebase.json
 * @param {string} region
 * @returns {object} a new config; the input is not mutated
 */
function patchHostingRegion(config, region) {
  const rewrites = config?.hosting?.rewrites;
  if (!Array.isArray(rewrites)) return config;
  return {
    ...config,
    hosting: {
      ...config.hosting,
      rewrites: rewrites.map((rewrite) => (
        rewrite && typeof rewrite.function === 'object' && rewrite.function !== null
          ? { ...rewrite, function: { ...rewrite.function, region } }
          : rewrite
      )),
    },
  };
}

/**
 * Terminal patch for the `cmsPublishQueue` row, under `publisher` so the
 * publish's own `status` (written by cmsPublish) is never overwritten by
 * the job. §8.4 keeps one row per publish; this is the deploy half of it.
 *
 * @param {{ ok: boolean, stage?: string, error?: string, at: Date }} outcome
 * @returns {object}
 */
function publisherStatusPatch({ ok, stage, error, at }) {
  return {
    publisher: {
      status: ok ? 'done' : 'failed',
      finishedAt: at,
      ...(ok ? {} : { failedStage: stage || 'unknown', error: String(error || '').slice(0, 500) }),
    },
  };
}

/**
 * Write the terminal status back to the queue row. Never throws and never
 * influences the exit code: the hosting deploy either happened or it did
 * not, and a failed status write cannot change that. It is logged loudly,
 * because a row stuck at `running` is what the maintenance sweep's
 * job-level timeout then has to clean up (§8.4).
 *
 * @param {{ db: object|null, queueId: string|null, patch: object,
 *           log?: Console }} args
 * @returns {Promise<boolean>} true when the row was written
 */
async function writeQueueStatus({ db, queueId, patch, log = console }) {
  if (!db || !queueId) return false;
  try {
    await db.collection('cmsPublishQueue').doc(queueId).set(patch, { merge: true });
    return true;
  } catch (err) {
    log.error(
      `publish-site: could not write publisher status to cmsPublishQueue/${queueId} ` +
      `(the maintenance sweep will time the row out): ${err?.message || err}`,
    );
    return false;
  }
}

/**
 * Read the documents `buildSiteArtifacts` needs, straight through the
 * Admin SDK.
 *
 * cmsPages is read UNFILTERED, unlike `generate-content.cjs`'s
 * `readVisibleCollection`: a hidden page (`visible: false`) has to reach
 * `buildSiteArtifacts` so it can be named in robots.txt, not merely
 * dropped as if it never existed.
 *
 * cmsSchedule and cmsUpdates ARE filtered to `visible == true` — the same
 * query `generate-content.cjs` runs — because a draft session or update
 * detail page is never linked from anywhere public, so unlike a hidden
 * cmsPages page there is no robots.txt entry to build for it either; only
 * the sitemap needs to know about these at all. `speakers_public` needs no
 * filter: that projection exists only for a speaker whose status is
 * `approved` (functions/src/speakers/projection.cjs).
 *
 * @param {{ db: object }} args
 * @returns {Promise<{ event: object, features: object, theme: object,
 *                     pages: object[], sessions: object[],
 *                     speakers: object[], organizations: object[], updates: object[], blocks: object[],
 *                     comingSoon: boolean }>}
 */
async function readSiteDocs({ db }) {
  const configIds = ['event', 'features', 'theme', 'launch'];
  const configSnaps = await db.getAll(...configIds.map((id) => db.collection('config').doc(id)));
  const config = {};
  configIds.forEach((id, i) => {
    config[id] = configSnaps[i].exists ? configSnaps[i].data() : null;
  });
  if (!config.event) throw new Error('config/event is missing — run scripts/init-event.cjs first');

  const [pagesSnap, sessionsSnap, speakersSnap, organizationsSnap, updatesSnap, blocksSnap, eventsSnap] = await Promise.all([
    db.collection('cmsPages').get(),
    db.collection('cmsSchedule').where('visible', '==', true).get(),
    db.collection('speakers_public').get(),
    db.collection('cmsOrganizations').where('visible', '==', true).get(),
    db.collection('cmsUpdates').where('visible', '==', true).get(),
    contentLanguages(config.event).available.includes('es')
      ? db.collection('cmsContent').where('visible', '==', true).get() : null,
    config.features?.events === true
      ? db.collection(SMALL_EVENTS_COLLECTION).where('visible', '==', true).get() : null,
  ]);
  const asDocs = (snap) => snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }));

  return {
    event: config.event,
    features: config.features || {},
    theme: config.theme || {},
    pages: asDocs(pagesSnap),
    sessions: asDocs(sessionsSnap),
    speakers: asDocs(speakersSnap),
    organizations: asDocs(organizationsSnap),
    updates: asDocs(updatesSnap),
    events: eventsSnap ? asDocs(eventsSnap) : [],
    blocks: blocksSnap ? asDocs(blocksSnap) : [],
    comingSoon: config.launch?.comingSoon === true,
  };
}

/**
 * Write sitemap.xml, robots.txt, the web manifest, and the two app icons
 * into the built hosting directory (M7 issue 5, #218). Runs after the build
 * stage — `distDir` must already hold the vite build's output — and before
 * the two deploy stages, so the files ship as ordinary hosting files with
 * no separate rewrite or function.
 *
 * The fallback icon files: when the live `config/theme.logos.mark` names
 * an uploaded PNG, it is fetched from `storageBucket` over its public
 * download URL; in any other case the committed placeholders ship
 * (scripts/lib/app-icons.cjs).
 *
 * @param {{ db: object, distDir: string, publicUrl: string,
 *           storageBucket?: string, fetchImpl?: typeof fetch,
 *           log?: Console }} args
 * @returns {Promise<void>}
 */
async function generateSiteFiles({
  db, distDir, publicUrl, storageBucket, fetchImpl, log = console,
}) {
  if (!db) throw new Error('generateSiteFiles: no Firestore handle available');
  const {
    event, features, theme, pages, sessions, speakers, organizations, updates, events, blocks, comingSoon,
  } = await readSiteDocs({ db });

  fs.mkdirSync(distDir, { recursive: true });
  await writeAppIcons({
    distDir, theme, bucket: storageBucket, fetchImpl, log,
  });
  const artifacts = buildSiteArtifacts({
    event, features, theme, pages, sessions, speakers, organizations, updates, events, blocks, publicUrl, comingSoon,
  });

  fs.writeFileSync(path.join(distDir, 'sitemap.xml'), artifacts.sitemapXml);
  fs.writeFileSync(path.join(distDir, 'robots.txt'), artifacts.robotsTxt);
  fs.writeFileSync(
    path.join(distDir, 'manifest.webmanifest'),
    `${JSON.stringify(artifacts.manifest, null, 2)}\n`,
  );
  log.log(
    `publish-site: wrote sitemap.xml, robots.txt, manifest.webmanifest, and the two app icons to ${distDir}`,
  );
}

/**
 * Run the plan.
 *
 * @param {{
 *   env: Record<string, string>,
 *   argv?: string[],
 *   runStep?: (step: object, ctx: { env: Record<string,string> }) => { status: number|null, error?: Error },
 *   readFirebaseJson?: () => object,
 *   writeFirebaseJson?: (config: object) => void,
 *   getDb?: () => object,
 *   generateSiteFiles?: (args: { db: object, distDir: string,
 *                                publicUrl: string, storageBucket: string,
 *                                log: Console }) => Promise<void>,
 *   now?: () => number,
 *   log?: Console,
 * }} deps
 * @returns {Promise<number>} process exit code
 */
async function main({
  env = process.env,
  argv = [],
  runStep,
  readFirebaseJson,
  writeFirebaseJson,
  getDb,
  generateSiteFiles: generateSiteFilesFn = generateSiteFiles,
  now = Date.now,
  log = console,
} = {}) {
  const parsed = parseArgv(argv, { withValue: ['out'] });
  const unknown = unknownFlags(parsed, FLAGS);
  if (unknown.length > 0) {
    log.error(`publish-site: unknown flag(s): ${unknown.map((f) => `--${f}`).join(', ')}\n\n${usage()}`);
    return EXIT.CONFIG;
  }
  if (parsed.help) {
    log.log(usage());
    return EXIT.OK;
  }

  const config = resolvePublisherEnv(env);
  if (!config.ok) {
    log.error(`publish-site: the job environment is invalid, nothing ran.\n${config.message}`);
    return EXIT.CONFIG;
  }
  const resolved = config.resolved;
  const queueId = typeof env.PUBLISH_QUEUE_ID === 'string' && env.PUBLISH_QUEUE_ID.trim()
    ? env.PUBLISH_QUEUE_ID.trim()
    : null;
  const generatedDir = typeof parsed.out === 'string' && parsed.out
    ? path.resolve(parsed.out)
    : path.join(os.tmpdir(), 'run-of-show-publisher', 'generated');

  const plan = buildPlan({ env: resolved, generatedDir });
  if (parsed['dry-run']) {
    log.log('publish-site: plan (dry run, nothing executed)');
    for (const step of plan) {
      log.log(`  [${step.stage}] ${step.label}: ${step.command} ${step.args.join(' ')}`);
      // Not a spawned step (see generateSiteFiles below), so it carries no
      // command/args of its own — printed here so a dry run still shows an
      // operator every effect a real run would have, in the order it runs.
      if (step.stage === 'build') {
        log.log(
          '  [sitemap] Write sitemap.xml, robots.txt, the web manifest, and the two app icons into apps/web/dist',
        );
      }
    }
    return EXIT.OK;
  }

  // One line an operator can grep for in Cloud Logging to tie an execution
  // to the publish that caused it.
  log.log(`publish-site: start project=${resolved.EVENT_FIREBASE_PROJECT_ID} ` +
    `site=${resolved.EVENT_HOSTING_SITE} queueId=${queueId || '-'}`);

  const db = getDb ? getDb() : null;
  await writeQueueStatus({
    db,
    queueId,
    patch: { publisher: { status: 'running', startedAt: new Date(now()) } },
    log,
  });

  const finish = async (code, stage, error) => {
    const ok = code === EXIT.OK;
    await writeQueueStatus({
      db,
      queueId,
      patch: publisherStatusPatch({ ok, stage, error, at: new Date(now()) }),
      log,
    });
    if (ok) log.log('publish-site: done — hosting refreshed');
    else log.error(`publish-site: failed at stage "${stage}" (exit ${code}): ${error}`);
    return code;
  };

  // The region patch happens once, before the deploy stages read
  // firebase.json. Never committed — the container's copy is discarded
  // with the execution.
  try {
    const firebaseJson = readFirebaseJson
      ? readFirebaseJson()
      : JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
    const patched = patchHostingRegion(firebaseJson, resolved.EVENT_FIREBASE_REGION);
    if (writeFirebaseJson) writeFirebaseJson(patched);
    else fs.writeFileSync(path.join(ROOT, 'firebase.json'), `${JSON.stringify(patched, null, 2)}\n`);
  } catch (err) {
    return finish(EXIT.CONFIG, 'configure', err?.message || err);
  }

  const exec = runStep || defaultRunStep;
  for (const step of plan) {
    log.log(`publish-site: [${step.stage}] ${step.label}`);
    const result = await exec(step, { env: resolved });
    if (result.status !== 0) {
      const reason = result.error
        ? result.error.message
        : `${step.command} exited ${result.status === null ? 'on a signal' : result.status}`;
      return finish(STAGE_EXIT[step.stage] || EXIT.UNEXPECTED, step.stage, reason);
    }
    // Not a spawned step: sitemap.xml, robots.txt, the web manifest, and
    // the two app icons are written straight into apps/web/dist right after
    // the build produces it, and before either deploy step ships that
    // directory to hosting.
    if (step.stage === 'build') {
      log.log('publish-site: [sitemap] Write sitemap.xml, robots.txt, the web manifest, and the two app icons');
      try {
        await generateSiteFilesFn({
          db,
          distDir: DIST_DIR,
          publicUrl: resolved.EVENT_PUBLIC_URL,
          storageBucket: resolved.EVENT_STORAGE_BUCKET,
          log,
        });
      } catch (err) {
        return finish(EXIT.SITEMAP, 'sitemap', err?.message || err);
      }
    }
  }
  return finish(EXIT.OK);
}

/**
 * Default executor: inherit stdio so every underlying tool's output lands
 * in Cloud Logging unfiltered — a publisher failure is triaged from the
 * execution log, so swallowing vite's or firebase's output would defeat
 * the point.
 */
function defaultRunStep(step, { env }) {
  const result = spawnSync(step.command, step.args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env, ...step.env },
  });
  return { status: result.error ? 1 : result.status, error: result.error };
}

if (require.main === module) {
  main({
    argv: process.argv.slice(2),
    // Same credential resolution as every other operator script: ADC,
    // which on Cloud Run is the job's own service account from the
    // metadata server.
    getDb: () => require('./lib/firebase-init.cjs').initFirebase().db,
  })
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      console.error(`publish-site: ${err?.stack || err}`);
      process.exitCode = EXIT.UNEXPECTED;
    });
}

module.exports = {
  main,
  buildPlan,
  patchHostingRegion,
  resolvePublisherEnv,
  publisherStatusPatch,
  writeQueueStatus,
  readSiteDocs,
  generateSiteFiles,
  EXIT,
  internals: { usage, defaultRunStep, STAGE_EXIT, FLAGS, DIST_DIR },
};
