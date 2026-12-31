import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

// A setup page takes more than the default second to show the next step on a busy
// machine. The wait ends as soon as the page is there.
configure({ asyncUtilTimeout: 5000 });

// Tests run with no credentials and no network. Pages read the signed-in
// user and the sign-in methods from AuthContext (test/renderPage.jsx), and
// the server through api.js, which each test mocks. The Firebase entry
// module is mocked here so no test can start the SDK by accident.
vi.mock('../firebase.js', () => ({ app: {}, auth: {} }));
// jsdom does not implement navigation. A write whose first try already ran
// reloads the page (api.js); tests assert the call.
vi.mock('../pageReload.js', () => ({ reloadPage: vi.fn() }));

// jsdom has no layout engine. Existing page tests use the wide setup layout;
// responsive tests supply a changing MediaQueryList at the browser boundary.
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query) => ({
    media: query,
    matches: query === '(min-width: 52rem)',
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    // Storage can be missing; nothing to clear then.
  }
});
