// Playwright config for the e2e suite (issue #38).
//
// Dev server vs. preview (judgment call): `apps/web/src/firebase.js` only
// connects to the Auth/Firestore/Storage emulators when
// `import.meta.env.DEV && VITE_USE_EMULATORS === 'true'` — `import.meta.env.DEV`
// is `false` in a production build (`vite build` + `vite preview`), so a
// preview server would silently talk to production Firebase endpoints that
// do not exist in this credential-free CI run. The dev server is therefore
// the only server this app's own emulator wiring supports; see
// apps/web/README.md "Dev loop" for the same env vars used interactively.
//
// This config never runs `playwright install` (spec: pre-installed Chromium
// only, PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers locally; the CI workflow
// installs its own copy explicitly — see .github/workflows/ci.yml `e2e`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import emulatorRun from './scripts/dev/emulators.cjs';
import e2eShards from './scripts/ci/e2e-shards.cjs';

const { runAppUrl, runPorts } = emulatorRun;
const APP_URL = runAppUrl();
const PORTS = runPorts();
const PROJECT_ID = process.env.EVENT_FIREBASE_PROJECT_ID || 'demo-run-of-show';
const REGION = process.env.EVENT_FIREBASE_REGION || 'us-central1';
const textSettings = process.env.PLAYWRIGHT_TEXT_SETTINGS === 'true';
const consoleOnly = process.env.PLAYWRIGHT_CONSOLE_ONLY === 'true';
// e2e/fragment-landing.spec.js in Chrome and WebKit, on a fixture page that
// needs no emulator.
const fragmentLanding = process.env.PLAYWRIGHT_FRAGMENT_LANDING === 'true';
// PLAYWRIGHT_SHARD=2/4 runs that shard's files, split by measured duration
// (scripts/ci/e2e-shards.cjs). Each pattern names one file under e2e/.
const shard = process.env.PLAYWRIGHT_SHARD;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const shardMatch = shard
  ? e2eShards.shardFiles(shard, path.resolve(__dirname, 'e2e'))
    .map((file) => new RegExp(`[\\\\/]e2e[\\\\/]${escapeRegExp(file).replaceAll('/', '[\\\\/]')}$`))
  : undefined;
// The app paints first from a snapshot of the seeded data (#2053), as a
// deployed site paints from its own. The committed demo snapshot differs from
// the seed, so a page would repaint when Firestore answers, and a layout test
// would measure that swap. The dev server starts on a copy of the committed
// snapshot; global setup regenerates it from the seed before any test runs.
// The run's TMPDIR is deleted when the run ends. The path keeps
// `src/generated` so a test that rewrites one snapshot module still matches.
if (!fragmentLanding && process.env.FIRESTORE_EMULATOR_HOST && !process.env.E2E_GENERATED_DIR) {
  process.env.E2E_GENERATED_DIR = path.join(os.tmpdir(), 'e2e-seeded-snapshot', 'src', 'generated');
  fs.cpSync(path.resolve(__dirname, 'apps/web/src/generated'), process.env.E2E_GENERATED_DIR, { recursive: true });
}

// The dev server the webServer block below launches has to bind the SAME
// host/port that baseURL/webServer.url (both derived from APP_URL) probe
// and navigate to — an E2E_APP_URL override that changed one without the
// other would start Vite on 127.0.0.1:5173 regardless while Playwright
// polled a different address, timing out even though a server is running.
// Parsed once here so overriding APP_URL is a one-variable change, not a
// two-variable one that silently drifts apart.
const appUrl = new URL(APP_URL);
const APP_HOST = appUrl.hostname;
const APP_PORT = appUrl.port || (appUrl.protocol === 'https:' ? '443' : '80');
// new URL('http://127.0.0.1;id') keeps the semicolon in the hostname. The
// webServer command is a shell string, so that value would run as a second
// command. The whole 127.0.0.0/8 range is loopback, as are localhost and ::1.
// The port must be numeric. Quotes match the shell Playwright uses: cmd.exe
// on Windows, and a POSIX shell elsewhere.
function isIpv4Loopback(hostname) {
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts[0] !== '127') return false;
  return parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '::1' || hostname === '[::1]' || isIpv4Loopback(hostname);
}

if (!isLoopbackHost(APP_HOST)) {
  throw new Error(`E2E_APP_URL host must be a loopback address. Received "${APP_HOST}".`);
}
if (!/^[1-9]\d{0,4}$/.test(APP_PORT) || Number(APP_PORT) > 65535) {
  throw new Error(`E2E_APP_URL port must be a number from 1 to 65535. Received "${APP_PORT}".`);
}

function shellQuote(value) {
  const text = String(value);
  if (process.platform === 'win32') return `"${text.replaceAll('"', '""')}"`;
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export default defineConfig({
  testDir: './e2e',
  testMatch: fragmentLanding ? '**/fragment-landing.spec.js' : textSettings ? [
    '**/public-language.spec.js', '**/complete-registration.spec.js',
    '**/admin-nav-layout.spec.js', '**/console-action-feedback.spec.js',
    '**/error-recovery.spec.js',
  ] : consoleOnly ? '**/console-*.spec.js' : shardMatch,
  grep: textSettings ? /@browser-text-settings/ : undefined,
  outputDir: textSettings ? 'test-results/browser-text-settings' : 'test-results',
  // The four journeys share one seeded emulator project (config/bootstrap,
  // the demo fixture's speakers/sessions) — running spec files in parallel
  // would race writes to that shared state, so the whole suite is serial.
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: textSettings ? 'playwright-text-settings-report' : 'playwright-report' }]]
    : 'list',
  globalSetup: fragmentLanding ? undefined : './e2e/global-setup.mjs',
  use: {
    baseURL: APP_URL,
    launchOptions: { chromiumSandbox: true },
    // The focused report captures layout states explicitly after any sign-in.
    trace: textSettings ? 'off' : 'retain-on-failure',
    screenshot: textSettings ? 'off' : 'only-on-failure',
  },
  projects: fragmentLanding ? [
    { name: 'chrome-fragment', use: { ...devices['Desktop Chrome'], channel: 'chrome' } },
    { name: 'webkit-fragment', use: { ...devices['Desktop Safari'] } },
  ] : textSettings ? [
    { name: 'chromium-page-zoom', use: { channel: 'chrome', textSettings: 'chrome-zoom' } },
    { name: 'chromium-android-text', use: { ...devices['Pixel 7'], channel: 'chrome', textSettings: 'android-text', reducedMotion: 'reduce' } },
    { name: 'webkit-iphone-text', use: { ...devices['iPhone 15'], textSettings: 'webkit-text', reducedMotion: 'reduce' } },
  ] : [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    // --host pins the bind address explicitly. Without it, Vite binds
    // "localhost", and on ubuntu-latest runners Node's DNS resolution of
    // "localhost" can land on ::1 while Playwright's own webServer probe
    // (and baseURL/APP_URL above) hit 127.0.0.1 — a bind/probe mismatch that
    // reads as a plain timeout ("Timed out waiting ... from
    // config.webServer") with no other clue, since the server logs "ready"
    // regardless. --host/--port are derived from APP_URL (above) rather
    // than hardcoded, so binding and probing stay the SAME literal address
    // under an E2E_APP_URL override too, instead of just by coincidence at
    // the default.
    command: `npm run dev -w apps/web -- --host ${shellQuote(APP_HOST)} --port ${shellQuote(APP_PORT)} --strictPort`,
    url: APP_URL,
    reuseExistingServer: !process.env.CI,
    // Modest headroom for a cold CI cache (first Vite dependency
    // pre-bundle) — the bind fix above is the actual cure; this alone
    // would not have helped a mismatched bind that never becomes reachable.
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      // Non-secret client config pointed at the emulators (apps/web/README.md
      // "Dev loop"). VITE_USE_EMULATORS + import.meta.env.DEV (true under
      // `vite`) is what src/firebase.js gates the emulator connection on.
      VITE_FIREBASE_API_KEY: 'demo-api-key',
      VITE_FIREBASE_AUTH_DOMAIN: `${PROJECT_ID}.firebaseapp.com`,
      VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
      VITE_FIREBASE_STORAGE_BUCKET: `${PROJECT_ID}.appspot.com`,
      VITE_FIREBASE_MESSAGING_SENDER_ID: '000000000000',
      VITE_FIREBASE_APP_ID: '1:000000000000:web:0000000000000000000000',
      VITE_FIREBASE_REGION: REGION,
      VITE_USE_EMULATORS: 'true',
      VITE_FUNCTIONS_ORIGIN: `http://127.0.0.1:${PORTS.functions}/${PROJECT_ID}/${REGION}`,
      ...(process.env.E2E_GENERATED_DIR ? { GENERATED_DIR: process.env.E2E_GENERATED_DIR } : {}),
    },
  },
});
