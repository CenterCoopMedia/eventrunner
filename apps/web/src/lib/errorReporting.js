// Client-error capture (issue #10) — the browser side of
// logClientError. Registers window 'error' and 'unhandledrejection'
// handlers that forward to the Cloud Function through the sender in
// lib/clientErrorReport.js, which loads with the first report. The sender
// exists to make that forwarding safe to run unattended in every visitor's
// tab:
//
//   - a local benign filter (mirrors functions/src/telemetry/benignFilter.cjs
//     — SafeLinks / stale-bundle / browser-extension noise) so a page left
//     open across a deploy doesn't fire a report on every failed chunk load;
//   - a per-session cap plus a short dedupe window, so a script that throws
//     in a loop cannot flood the endpoint from one tab; and
//   - every reporting path is wrapped so a failure IN reporting (network
//     down, fetch rejected, JSON.stringify throws on a circular context)
//     never becomes a second uncaught error — telemetry must not loop on
//     its own failures.
//
// Server-side redaction (functions/src/telemetry/redact.cjs) is the
// authoritative PII scrub; nothing here needs to duplicate it.
//
// Disabled by default outside a production build (spec: "disabled in
// dev/emulator unless configured") — see isClientErrorReportingEnabled.
//
// Also off entirely in the static demo build (lib/demoMode.js): that build IS
// a production build and it carries a placeholder VITE_FIREBASE_PROJECT_ID,
// so resolveFunctionsOrigin would happily resolve and the first uncaught
// error in the tab would POST a stack trace to a cloudfunctions.net host that
// is not ours. Firestore being offline does not cover a bare fetch.
import { IS_DEMO } from './demoMode.js';
import { afterPagesShown, routePage } from './routePage.jsx';
import { DEPLOYMENT_ENV } from './deploymentEnv.js';

const importSender = () => import('./clientErrorReport.js');
let senderLoad = null;

/**
 * The sender, kept out of first paint (lib/clientErrorReport.js). It is a
 * speculative import: installChunkReload ignores its failure, so a failed
 * load never reloads the reader's page. That load resolves undefined and is
 * forgotten, so the next report tries again.
 * @returns {Promise<typeof import('./clientErrorReport.js') | undefined>}
 */
export function loadClientErrorReport() {
  senderLoad ||= routePage(importSender).prefetch().then((sender) => {
    if (!sender) senderLoad = null;
    return sender;
  });
  return senderLoad;
}

/**
 * Base URL for the deployed HTTP functions (mirrors AuthContext.jsx's
 * functionsOrigin, minus the console.error — telemetry failing to resolve
 * its own endpoint must stay silent, not add console noise on every page).
 * @param {Record<string, string|boolean|undefined>} [env]
 * @returns {string|null}
 */
export function resolveFunctionsOrigin(env = DEPLOYMENT_ENV) {
  const override = env.VITE_FUNCTIONS_ORIGIN;
  if (override) return String(override).replace(/\/+$/, '');
  const project = env.VITE_FIREBASE_PROJECT_ID;
  if (!project) return null;
  const region = env.VITE_FIREBASE_REGION || 'us-central1';
  return `https://${region}-${project}.cloudfunctions.net`;
}

/**
 * Whether capture should be active at all. Explicit opt-in/out wins;
 * otherwise on in a production build, off in dev (including the emulator).
 * @param {Record<string, string|boolean|undefined>} [env]
 */
export function isClientErrorReportingEnabled(env = DEPLOYMENT_ENV) {
  // Not even an explicit opt-in turns telemetry on in the demo: there is no
  // endpoint to receive it. Compile-time `false` in a normal client build.
  if (IS_DEMO) return false;
  const explicit = env.VITE_ENABLE_CLIENT_ERROR_REPORTING;
  if (explicit === 'true') return true;
  if (explicit === 'false') return false;
  return Boolean(env.PROD);
}

let installed = false;

/**
 * Register window error capture. Call once from the app entry (main.jsx).
 * A no-op when reporting is disabled (see isClientErrorReportingEnabled) or
 * when already installed. Returns a teardown function.
 * @param {{ env?: object }} [opts]
 * @returns {() => void}
 */
export function initErrorReporting({ env = DEPLOYMENT_ENV } = {}) {
  if (installed || typeof window === 'undefined') return () => {};
  if (!isClientErrorReportingEnabled(env)) return () => {};

  installed = true;
  const send = (use) => {
    void loadClientErrorReport().then((sender) => sender && use(sender));
  };
  const onError = (event) => send(({ reportFromWindowErrorEvent }) => reportFromWindowErrorEvent(event, { env }));
  const onRejection = (event) => send(({ reportFromRejectionEvent }) => reportFromRejectionEvent(event, { env }));
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  // Load the sender once the first page has painted, while this build's
  // files are still served, so a report after a later deploy finds it.
  afterPagesShown(() => requestAnimationFrame(() => requestAnimationFrame(() => {
    void loadClientErrorReport();
  })));

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    installed = false;
  };
}

/** Test hook: allow initErrorReporting to install again in a fresh test. */
export function resetErrorReportingInstalledForTest() {
  installed = false;
}
