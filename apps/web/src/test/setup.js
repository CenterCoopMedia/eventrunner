import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { PRESET_REMAPS } from 'shared/presetRemaps';
import { presetRemapsLoaded, registerPresetRemaps } from 'shared/theme';
import { resetChunkRecoveryForTest } from '../lib/chunkReload.js';

// The preset remaps are a lazy chunk in the app (lib/presetRemaps.js) and a
// resolver that is asked for a style's tokens or picks before they arrive
// throws. A test is not a first paint: every test runs with the remaps
// registered, the way a Node caller requires them once, so a component under
// test resolves every style and the app's own loader is exercised where a
// test asks for it.
if (!presetRemapsLoaded()) registerPresetRemaps(PRESET_REMAPS);

// Tests run credential-free: no VITE_FIREBASE_* env, no network.
// The firebase entry module and the SDK functions the providers call are
// mocked here for every test file; individual tests steer behavior through
// vi.mocked(...) on the 'firebase/auth' / 'firebase/firestore' imports.
vi.mock('@/firebase.js', () => ({
  app: {},
  // Firebase's startup has finished in every test unless a test says otherwise.
  auth: { authStateReady: async () => {} },
  db: {},
  // App Check is unconfigured in a credential-free test run, which is also
  // its production default: no site key, no attestation header.
  appCheckEnabled: false,
  appCheckHeaders: vi.fn(async () => ({})),
}));

// A write that gets no answer is retried with the same key after a pause
// (shared/requestIntent). Tests keep the retries and skip the pauses.
vi.mock('shared/requestIntent', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, runIntent: (options) => actual.runIntent({ sleep: async () => {}, ...options }) };
});
// jsdom does not implement navigation. AuthContext reloads the page on an
// account change (issue 1017); its tests assert the call.
vi.mock('@/lib/pageReload.js', () => ({ reloadPage: vi.fn() }));

vi.mock('@/lib/firebaseSettings.js', async (importOriginal) => ({
  ...await importOriginal(),
  useEmulators: false,
  storageBucketName: 'demo-run-of-show.appspot.com',
  storageDownloadOrigin: 'https://firebasestorage.googleapis.com',
}));

// Source/provider contracts exercise their existing SDK mocks synchronously.
// firebaseLoader.test.js exercises the real asynchronous boundary separately.
vi.mock('@/lib/firebaseLoader.js', async () => {
  const sdk = {
    ...await import('@/firebase.js'),
    ...await import('firebase/auth'),
    ...await import('firebase/firestore'),
  };
  return {
    loadFirebase: vi.fn(async () => sdk),
    subscribeToFirebase: vi.fn((attach, onError) => {
      try { return attach(sdk); }
      catch (error) { onError?.(error); return () => {}; }
    }),
    rememberSignedIn: vi.fn(),
    appCheckHeaders: (...args) => sdk.appCheckHeaders(...args),
    prepareAppCheck: vi.fn(),
    isFirebaseLoading: () => false,
    startFirebaseNow: vi.fn(),
  };
});

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class GoogleAuthProvider {},
  // Default: signed out, synchronously — providers leave loading state fast.
  onAuthStateChanged: vi.fn((_auth, callback) => {
    callback(null);
    return () => {};
  }),
  onIdTokenChanged: vi.fn((_auth, callback) => {
    callback(null);
    return () => {};
  }),
  signInWithPopup: vi.fn(async () => ({ user: {} })),
  getAdditionalUserInfo: vi.fn((result) => ({ isNewUser: result?.isNewUser === true })),
  signInWithCustomToken: vi.fn(async () => ({ user: {} })),
  signOut: vi.fn(async () => {}),
}));

// Storage is mocked for every test file the same way: the media components
// resolve object paths to download URLs on mount (lib/mediaSource.js), and
// an unmocked SDK reaches for a real bucket the credential-free run has no
// configuration for. Individual tests override this per file when they need
// to assert on an upload.
vi.mock('firebase/storage', () => ({
  getStorage: vi.fn(() => ({})),
  connectStorageEmulator: vi.fn(),
  ref: vi.fn((_storage, path) => ({ path })),
  getDownloadURL: vi.fn(async (reference) => `https://example.test/${reference?.path ?? ''}`),
  uploadBytes: vi.fn(async () => ({})),
  deleteObject: vi.fn(async () => {}),
}));

vi.mock('firebase/firestore', () => {
  const permissionDenied = () => {
    const error = new Error('Missing or insufficient permissions.');
    error.code = 'permission-denied';
    return error;
  };
  return {
    collection: vi.fn((db, path) => ({ db, path })),
    query: vi.fn((ref, ...clauses) => ({ ref, clauses })),
    limit: vi.fn((n) => ({ limit: n })),
    // Default: the anonymous/non-admin answer (firestore.rules deny).
    getDocs: vi.fn(async () => {
      throw permissionDenied();
    }),
    onSnapshot: vi.fn(() => () => {}),
    doc: vi.fn((db, ...path) => ({ db, path })),
    getDoc: vi.fn(async () => {
      throw permissionDenied();
    }),
    where: vi.fn((...args) => ({ where: args })),
    orderBy: vi.fn((...args) => ({ orderBy: args })),
    getDocsFromServer: vi.fn(async () => ({ docs: [] })),
    getDocFromServer: vi.fn(async () => {
      throw permissionDenied();
    }),
    // Query cursors (the attendee feed pages with them, issue #788).
    startAfter: vi.fn((...args) => ({ startAfter: args })),
    endAt: vi.fn((...args) => ({ endAt: args })),
  };
});

// The shell reads one count document; full draft rows load on their page.
// Every editor holds its record at once unless a test says otherwise
// (editHold.test.jsx drives the other states). The listener reports the
// hold at once, so a test that saves right after render is not refused.
vi.mock('@/admin/editHoldSource.js', () => {
  const owner = { uid: 'test-user', tab: 'test-tab', instance: 'test-editor' };
  const isMine = (hold, instance) => Boolean(hold && hold.uid === owner.uid && hold.tab === owner.tab && hold.instance === instance);
  return {
    holdOwner: () => ({ uid: owner.uid }),
    newInstance: () => owner.instance,
    openInstance: () => () => {},
    isMine,
    // No editor closes during these tests.
    closedInThisTab: () => false,
    claimHold: vi.fn(async () => {}),
    askHold: vi.fn(async () => {}),
    keepHold: vi.fn(async () => {}),
    giveHold: vi.fn(async () => {}),
    leaveHold: vi.fn(async () => {}),
    subscribeHold: vi.fn((key, onNext) => { onNext({ ...owner, since: null }); return () => {}; }),
  };
});

vi.mock('@/admin/pendingCountsSource.js', () => ({
  subscribePendingCounts: vi.fn((_initialize, onNext) => {
    onNext({ cmsContent: 0, cmsPages: 0, cmsSchedule: 0, cmsOrganizations: 0, cmsUpdates: 0, cmsTimeline: 0, cmsEvents: 0 });
    return () => {};
  }),
}));
// Empty page rows are the default unless a test steers the subscription.
vi.mock('@/admin/pendingChangesSource.js', () => ({
  subscribeDirtyDrafts: vi.fn((_collection, onNext) => {
    onNext([]);
    return () => {};
  }),
  listenWithRetry: vi.fn(() => () => {}),
}));
// The Unpublished changes page's publish run reads, the same way.
vi.mock('@/admin/publishRunsSource.js', () => {
  const empty = (_count, onNext) => {
    onNext([]);
    return () => {};
  };
  return {
    subscribeRecentPublishRuns: vi.fn(empty),
    subscribeFailedPublishRuns: vi.fn(empty),
    subscribePublishRun: vi.fn(() => () => {}),
  };
});

// jsdom implements <dialog> as markup and nothing else: it ships the
// interface, but showModal, close, the top layer and cancel-on-Escape are
// all missing. A component that opens a dialog would therefore be untestable
// here, so the parts a test can OBSERVE are stood in for below. What is not
// stood in for, because jsdom has no top layer and no focus model to hang it
// on, is the focus trap and the inert page — those belong to the browser,
// and a test asserts that the component ASKS for them by calling showModal()
// rather than pretending to prove them here.
//
// The guard reads the METHOD, not the class: a check for the class finds one
// and stands nothing in.
const dialogPrototype = Object.getPrototypeOf(document.createElement('dialog'));
if (typeof dialogPrototype.showModal !== 'function') {
  dialogPrototype.showModal = function showModal() {
    this.setAttribute('open', '');
    this.querySelector('input, select, textarea, button')?.focus();
  };
  dialogPrototype.show = function show() {
    this.setAttribute('open', '');
  };
  dialogPrototype.close = function close() {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

afterEach(() => {
  cleanup();
  // A shell check that a test leaves pending must not answer the next test.
  resetChunkRecoveryForTest();
});
