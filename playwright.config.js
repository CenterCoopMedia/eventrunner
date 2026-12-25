// Playwright config for the e2e suite (issue #38).
//
// Specs run against the Vite dev server (apps/web/README.md "Dev loop").
// The slow-network specs run against the built bundle instead, as visitors
// get it: `test.use({ bundled: true })`, served by e2e/bundle.mjs.
//
// This config never runs `playwright install` (spec: pre-installed Chromium
// only, PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers locally; the CI workflow
// installs its own copy explicitly — see .github/workflows/ci.yml `e2e`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import emulatorRun from './scripts/dev/emulators.cjs';
import webEnv from './scripts/dev/e2e-web-env.cjs';
import e2eShards from './scripts/ci/e2e-shards.cjs';

const { runAppUrl } = emulatorRun;
const { e2eWebEnv } = webEnv;
const APP_URL = runAppUrl();
const textSettings = process.env.PLAYWRIGHT_TEXT_SETTINGS === 'true';
const consoleOnly = process.env.PLAYWRIGHT_CONSOLE_ONLY === 'true';
// e2e/fragment-landing.spec.js in Chrome and WebKit, on a fixture page that
// needs no emulator.
const fragmentLanding = process.env.PLAYWRIGHT_FRAGMENT_LANDING === 'true';
// A second seed: a site with no conference, walked by its own file.
const organizationSite = process.env.PLAYWRIGHT_ORGANIZATION_SITE === 'true';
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
  testMatch: organizationSite ? '**/organization-walk.js' : fragmentLanding ? '**/fragment-landing.spec.js' : textSettings ? [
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
    // Chromium on Linux rounds each letter to whole pixels, which makes a
    // stand-in font up to 7% wider than its real font, so text wraps a line
    // more until the real font arrives. Phones do not round. With the flag, a
    // load-shift test measures the page and not the rounding.
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { chromiumSandbox: true, args: ['--font-render-hinting=none'] } } },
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
    // VITE_USE_EMULATORS + import.meta.env.DEV (true under `vite`) is what
    // src/lib/firebaseSettings.js gates the emulator connection on.
    env: e2eWebEnv(),
  },
});
