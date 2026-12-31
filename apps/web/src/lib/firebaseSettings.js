// Public deployment settings; reading a URL never initializes an SDK.
import { emulators } from '../../../../firebase.json';
import { IS_DEMO } from './demoMode.js';
import { DEPLOYMENT_ENV } from './deploymentEnv.js';
import { siteFunctionOrigin } from './functionAddresses.js';

export const appCheckSiteKey = IS_DEMO ? '' : (import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY || '').trim();
export const appCheckEnabled = Boolean(appCheckSiteKey);
// The e2e suite also builds the production bundle against the emulators
// (VITE_E2E_EMULATOR_BUILD=true, e2e/bundle.mjs). The flag only picks the
// emulator hosts. It is unset in every other build, so the emulator code
// drops out, and a deploy refuses a build that sets it
// (scripts/check-web-bundle.cjs).
const emulatorBuild = import.meta.env.DEV || import.meta.env.VITE_E2E_EMULATOR_BUILD === 'true';
export const useEmulators = emulatorBuild && import.meta.env.VITE_USE_EMULATORS === 'true';
export const storageBucketName = import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? '';
// The emulator ports: the free ports of the emulator run that started this
// dev server (scripts/dev/emulators.cjs, #1982), else firebase.json.
export const emulatorPorts = useEmulators ? {
  auth: Number(import.meta.env.VITE_AUTH_EMULATOR_PORT || emulators.auth.port),
  firestore: Number(import.meta.env.VITE_FIRESTORE_EMULATOR_PORT || emulators.firestore.port),
  storage: Number(import.meta.env.VITE_STORAGE_EMULATOR_PORT || emulators.storage.port),
} : null;
export const storageDownloadOrigin = useEmulators
  ? `http://127.0.0.1:${emulatorPorts.storage}`
  : 'https://firebasestorage.googleapis.com';

export function functionsOrigin(endpoint) {
  const origin = siteFunctionOrigin(DEPLOYMENT_ENV, endpoint);
  if (origin !== null) return origin;
  console.error('VITE_FIREBASE_PROJECT_ID is not set; cannot build the functions origin.');
  const region = import.meta.env.VITE_FIREBASE_REGION || 'us-central1';
  return `https://${region}-${import.meta.env.VITE_FIREBASE_PROJECT_ID}.cloudfunctions.net`;
}
