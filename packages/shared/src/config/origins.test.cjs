'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { eventAllowedOrigins } = require('./origins.cjs');

test('the Hosting addresses and the public origin come before the extras, once each', () => {
  assert.deepEqual(
    eventAllowedOrigins({
      EVENT_HOSTING_SITE: 'er-demo',
      EVENT_FIREBASE_PROJECT_ID: 'er-project',
      EVENT_PUBLIC_URL: 'https://demo.example.org/2026/',
      EVENT_ALLOWED_ORIGINS: ' https://old.eventrunner.org ,https://demo.example.org,, ',
    }),
    [
      'https://er-demo.web.app',
      'https://er-demo.firebaseapp.com',
      'https://demo.example.org',
      'https://old.eventrunner.org',
    ],
  );
});

test('the public origin is the one a browser sends', () => {
  assert.deepEqual(
    eventAllowedOrigins({ EVENT_HOSTING_SITE: 's', EVENT_PUBLIC_URL: 'https://EVENTS.example.org:443/meeting/' }),
    ['https://s.web.app', 'https://s.firebaseapp.com', 'https://events.example.org'],
  );
});

test('the project ID stands in for the site, and an invalid public address adds nothing', () => {
  assert.deepEqual(
    eventAllowedOrigins({ EVENT_FIREBASE_PROJECT_ID: 'er-project', EVENT_PUBLIC_URL: 'not a url' }),
    ['https://er-project.web.app', 'https://er-project.firebaseapp.com'],
  );
  assert.deepEqual(eventAllowedOrigins({}), []);
});
