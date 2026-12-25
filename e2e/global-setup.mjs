// Playwright global setup (issue #38): seeds the emulator project once for
// the whole suite, the same two scripts an operator runs against a real
// project (scripts/README.md):
//
//   1. init-event.cjs   — bootstraps config/{event,features,theme,bootstrap}
//      from e2e/fixtures/answers.json, admin e2e-admin@example.test.
//     This is also where sessionBookmarks and
//      autoApproveTicketHolders get turned on for the ticket-claim journey.
//   2. seed-demo-event.cjs — layers the approved historical demo fixture on top
//      (§5.4): selected public sessions, speakers and partner roles. It never
//      touches config/event once init has already created it (idempotency
//      rule, scripts/lib/idempotency.cjs) — only cmsPages/cmsContent (still
//      `seeded: true`, so refreshed with the demo's overlay copy) and the
//      collections init does not seed at all (cmsSchedule, cmsOrganizations,
//      cmsTimeline, cmsUpdates, speakers).
//
// Runs inside `firebase emulators:exec` (scripts/dev/run-e2e.sh), so
// FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST /
// FIREBASE_STORAGE_EMULATOR_HOST are already exported — the two scripts
// need nothing else to connect.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { isPubliclyVisibleSpeaker } from 'shared/speaker';
import { serveBundle } from './bundle.mjs';
import consoleChecks from '../console/functions/src/checks.cjs';
import { adminDb, APP_BASE_URL, publicRecordKeys, SEEDED_RECORDS_FILE } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
// PLAYWRIGHT_ORGANIZATION_SITE seeds a site that runs only small events, from
// the answers an applicant gives in the console, and leaves it closed.
const organizationSite = process.env.PLAYWRIGHT_ORGANIZATION_SITE === 'true';

function answersPath() {
  if (!organizationSite) return path.join(here, 'fixtures', 'answers.json');
  const given = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'organization-answers.json'), 'utf8'));
  const file = path.join(here, '.tmp', 'organization-init-answers.json');
  fs.writeFileSync(file, JSON.stringify(consoleChecks.toInitAnswers(given)));
  return file;
}

// onSpeakerWritten fills speakers_public after the seed returns. Wait until
// it holds exactly the published speakers, so the snapshot is not partial.
async function speakerProjectionsSettled() {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const [speakers, projections] = await Promise.all([
      adminDb().collection('speakers').get(),
      adminDb().collection('speakers_public').get(),
    ]);
    const want = speakers.docs.filter((doc) => isPubliclyVisibleSpeaker(doc.data())).map((doc) => doc.id);
    const have = new Set(projections.docs.map((doc) => doc.id));
    const missing = want.filter((id) => !have.has(id));
    const extra = [...have].filter((id) => !want.includes(id));
    if (missing.length === 0 && extra.length === 0) return;
    if (Date.now() > deadline) {
      throw new Error(`[e2e global-setup] speakers_public did not settle: missing ${missing.join(', ') || 'none'}; extra ${extra.join(', ') || 'none'}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function run(script, args) {
  execFileSync('node', [path.join(repoRoot, 'scripts', script), ...args], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  });
}

// The dev server starts before the seed and compiles the pages meanwhile. A
// snapshot file that changes while the server reads it for the first time
// keeps its old text there, because Vite drops only a module it already
// knows. Every page of the run then painted the demo event first (#2625). So
// each file is written again until the server gives what it holds. A file read
// half-written gives an error page instead of code, which counts as old too.
async function snapshotServed() {
  const dir = process.env.E2E_GENERATED_DIR;
  const deadline = Date.now() + 30_000;
  const values = async (code) => ({ ...await import(`data:text/javascript,${encodeURIComponent(code)}`) });
  for (const name of fs.readdirSync(dir).filter((file) => file.endsWith('.js'))) {
    const file = path.join(dir, name);
    const source = fs.readFileSync(file, 'utf8');
    const seeded = await values(source);
    const address = new URL(`/@fs/${file.split(path.sep).join('/').replace(/^\//, '')}`, APP_BASE_URL);
    while (!isDeepStrictEqual(await values(await (await fetch(address)).text()).catch(() => null), seeded)) {
      if (Date.now() > deadline) throw new Error(`[e2e global-setup] the dev server still serves an old ${name}.`);
      console.log(`[e2e global-setup] the dev server had an old ${name}; it reads the file again.`);
      fs.writeFileSync(file, source);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

export default async function globalSetup() {
  await seed();
  if (process.env.E2E_GENERATED_DIR) await snapshotServed();
  // What fixtures.mjs keeps between spec files.
  fs.mkdirSync(path.dirname(SEEDED_RECORDS_FILE), { recursive: true });
  fs.writeFileSync(SEEDED_RECORDS_FILE, JSON.stringify(await publicRecordKeys()));
  // The text-settings, console-only and organization runs have no bundled spec.
  if (organizationSite || process.env.PLAYWRIGHT_TEXT_SETTINGS === 'true' || process.env.PLAYWRIGHT_CONSOLE_ONLY === 'true') return undefined;
  return serveBundle();
}

/** Seeds the emulators and writes the first-paint snapshot; e2e/build-bundle.mjs runs it too. */
export async function seed() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST is not set — the e2e suite must run inside ' +
      '`firebase emulators:exec` (npm run test:e2e / scripts/dev/run-e2e.sh), never directly.',
    );
  }

  console.log('[e2e global-setup] init-event.cjs');
  run('init-event.cjs', ['--answers', answersPath(), '--admin', 'e2e-admin@example.test', '--skip-branding']);

  if (!organizationSite) {
    console.log('[e2e global-setup] seed-demo-event.cjs');
    run('seed-demo-event.cjs', []);
  }

  // Sanity-check the seed actually landed before any spec starts — a failed
  // or partial seed should fail loudly here, not as a mysterious 404 three
  // specs later.
  const eventSnap = await adminDb().collection('config').doc('event').get();
  if (!eventSnap.exists) {
    throw new Error('[e2e global-setup] config/event is missing after seeding — see the seed output above.');
  }
  const bootstrapSnap = await adminDb().collection('config').doc('bootstrap').get();
  const adminEmails = bootstrapSnap.data()?.adminEmails || [];
  if (!adminEmails.includes('e2e-admin@example.test')) {
    throw new Error('[e2e global-setup] e2e-admin@example.test was not seeded as an admin.');
  }
  // A first run closes the site behind its coming-soon page until the first
  // admin publish (functions/src/cms/launch.cjs). The suite tests a site
  // whose team has already launched it, so it opens it here, after checking
  // that init closed it.
  const launchRef = adminDb().collection('config').doc('launch');
  if ((await launchRef.get()).data()?.comingSoon !== true) {
    throw new Error('[e2e global-setup] init-event did not write config/launch { comingSoon: true }.');
  }
  if (!organizationSite) await launchRef.set({ comingSoon: false }, { merge: true });
  // A new site starts on session cards. The suite tests the list, which every
  // site from before that start has; a spec of the cards sets them itself.
  if (!organizationSite) await adminDb().doc('config/theme').set({ scheduleLayout: 'list' }, { merge: true });
  // The first-paint snapshot, from the seeded data as a deploy builds it
  // (playwright.config.js, #2053).
  if (process.env.E2E_GENERATED_DIR) {
    await speakerProjectionsSettled();
    console.log('[e2e global-setup] generate-content.cjs');
    run('generate-content.cjs', ['--out', process.env.E2E_GENERATED_DIR]);
  }
  console.log('[e2e global-setup] seed complete.');
}
