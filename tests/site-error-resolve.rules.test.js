// Resolve from the Console (#1658) on real Firestore transactions: two calls
// at the same time close each page error once, and nothing else.
import { createRequire } from 'node:module';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { readOpenErrors, resolveErrors } = require('../functions/src/telemetry/siteErrorCheck.cjs');

const NOW = Date.parse('2026-12-23T12:00:00Z');
const HOUR = 60 * 60 * 1000;
let app;
let db;

beforeAll(() => {
  // This suite must fail rather than fall through to a real project.
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
  app = initializeApp({ projectId: 'demo-site-error-resolve' }, 'site-error-resolve');
  db = getFirestore(app);
});
afterAll(async () => {
  await db.recursiveDelete(db.collection('system_errors'));
  await db.recursiveDelete(db.collection('admin_logs'));
  await deleteApp(app);
});

it('two calls at once close each error once and leave later errors, other pages and alerts open', async () => {
  const batch = db.batch();
  const add = (id, extra) => batch.create(db.doc(`system_errors/${id}`), {
    kind: 'client-error', url: '/schedule', resolved: false, createdAt: new Date(NOW - 3 * HOUR), ...extra,
  });
  for (let i = 0; i < 230; i += 1) add(`page-error-${i}`);
  add('came-later', { createdAt: new Date(NOW) });
  add('other-page', { url: '/speakers' });
  add('payment-review', { kind: 'warning' });
  await batch.commit();
  const run = () => resolveErrors({ db, now: () => NOW, log: console }, [{ route: '/schedule', through: NOW - HOUR, from: NOW - HOUR }]);
  const answers = (await Promise.all([run(), run()])).flat();
  expect(answers.map(({ done }) => done)).toEqual([true, true]);
  expect(answers[0].count + answers[1].count).toBe(230);
  const { open, rows } = await readOpenErrors({ db, now: () => NOW });
  expect(open).toBe(3);
  expect(rows).toHaveLength(3);
  const counted = (await db.collection('admin_logs').get()).docs.map((doc) => doc.data().details.count);
  expect(counted.reduce((sum, value) => sum + value, 0)).toBe(230);
});
