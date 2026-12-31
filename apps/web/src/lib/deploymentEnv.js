// The build settings that runtime code reads through an `env` argument.
//
// Vite replaces only static `import.meta.env.NAME` reads. A bare
// `import.meta.env` used as a value (a default parameter, for example) can
// compile to `{}` in a production chunk, and every setting read from it is
// then undefined: on rehearsal-nov4 the footer Contact and feedback forms
// sent nothing (#2099). Functions that take an `env` for tests default to
// this object; the lint rule in eslint.config.mjs refuses a bare read.
// Each getter is a static read, so the build inlines its value and a test's
// vi.stubEnv still reaches it. Add a setting here when code reads it
// through `env`.
export const DEPLOYMENT_ENV = Object.freeze({
  get DEV() { return import.meta.env.DEV; },
  get PROD() { return import.meta.env.PROD; },
  get BASE_URL() { return import.meta.env.BASE_URL; },
  get VITE_DEMO_MODE() { return import.meta.env.VITE_DEMO_MODE; },
  get VITE_ENABLE_CLIENT_ERROR_REPORTING() { return import.meta.env.VITE_ENABLE_CLIENT_ERROR_REPORTING; },
  get VITE_DIRECT_HTTP_ROUTES() { return import.meta.env.VITE_DIRECT_HTTP_ROUTES; },
  get VITE_FIREBASE_PROJECT_ID() { return import.meta.env.VITE_FIREBASE_PROJECT_ID; },
  get VITE_FIREBASE_REGION() { return import.meta.env.VITE_FIREBASE_REGION; },
  get VITE_FUNCTIONS_ORIGIN() { return import.meta.env.VITE_FUNCTIONS_ORIGIN; },
  get VITE_HTTP_HOSTING_ORIGIN() { return import.meta.env.VITE_HTTP_HOSTING_ORIGIN; },
});
