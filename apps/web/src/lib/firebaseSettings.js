// Public deployment settings; reading a URL never initializes an SDK.
import { emulators } from '../../../../firebase.json';
import { IS_DEMO } from './demoMode.js';

export const appCheckSiteKey = IS_DEMO ? '' : (import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY || '').trim();
export const appCheckEnabled = Boolean(appCheckSiteKey);
export const useEmulators = import.meta.env.DEV && import.meta.env.VITE_USE_EMULATORS === 'true';
export const storageBucketName = import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? '';
// The emulator ports: firebase.json plus the offset of the e2e port slot,
// which playwright.config.js passes on (scripts/dev/e2e-ports.cjs, #1836).
const portOffset = Number(import.meta.env.VITE_E2E_PORT_OFFSET || 0);
export const emulatorPorts = useEmulators ? {
  auth: emulators.auth.port + portOffset,
  firestore: emulators.firestore.port + portOffset,
  storage: emulators.storage.port + portOffset,
} : null;
export const storageDownloadOrigin = useEmulators
  ? `http://127.0.0.1:${emulatorPorts.storage}`
  : 'https://firebasestorage.googleapis.com';

export function functionsOrigin() {
  const override = import.meta.env.VITE_FUNCTIONS_ORIGIN;
  if (override) return override.replace(/\/+$/, '');
  const region = import.meta.env.VITE_FIREBASE_REGION || 'us-central1';
  const project = import.meta.env.VITE_FIREBASE_PROJECT_ID;
  if (!project) console.error('VITE_FIREBASE_PROJECT_ID is not set; cannot build the functions origin.');
  return `https://${region}-${project}.cloudfunctions.net`;
}
