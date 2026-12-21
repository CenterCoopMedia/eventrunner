// The light event view against real Firestore reads (issue #579). The function's
// own tests use a fake database and check which collections it asks for; this
// spec checks what a visitor receives from the emulators.
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { test, expect } from '@playwright/test';
import { FUNCTIONS_ORIGIN, adminAuth, adminDb, adminIdToken, ensureUser, idTokenFor } from './helpers.mjs';

const LIGHT_VIEW = `${FUNCTIONS_ORIGIN}/lightView`;
const LIMIT_BYTES = 51_200;
const SESSIONS = 60;
const stamp = `light-${Date.now()}`;
const WORDS = 'archive budget census corridor deadline editor festival gallery harbor index journal kiosk ledger market notebook opinion press query record source transit utility venue witness'.split(' ');
// Different words in every title, so the text compresses as a real programme does.
const words = (seed, count) => Array.from({ length: count }, (_, i) => WORDS[(seed * 7 + i * i * 5 + i * seed) % WORDS.length]).join(' ');

let db;
let saved;
let written;
let attendeeUid;

/** One request with the encoding a browser asks for. `body` is the decoded text. */
function read({ method = 'GET', headers = {}, query = '' } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(`${LIGHT_VIEW}${query}`, { method, headers: { 'accept-encoding': 'gzip', ...headers } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const raw = Buffer.concat(chunks);
        const zipped = response.headers['content-encoding'] === 'gzip' && raw.length > 0;
        resolve({ status: response.statusCode, headers: response.headers, bytes: raw.length, body: (zipped ? gunzipSync(raw) : raw).toString() });
      });
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end();
  });
}

const withoutReadTime = (html) => html.replace(/Read from the event site on [^<]*?\. This page/, 'Read. This page');

test.beforeAll(async () => {
  expect(process.env.FIRESTORE_EMULATOR_HOST).toBeTruthy();
  db = adminDb();
  const [event, features] = await Promise.all(['event', 'features'].map((id) => db.doc(`config/${id}`).get()));
  saved = { event: event.data(), features: features.data() };
  const dayId = saved.event.days[0].id;
  const docs = {
    [`cmsPages/${stamp}`]: { label: 'Light safety', path: `/${stamp}`, visible: true, systemPage: false, order: 900,
      sections: [{ id: `${stamp}-shown`, label: 'Exits' }, { id: `${stamp}-off`, label: 'CANARY off section', visible: false }] },
    [`cmsContent/${stamp}-shown`]: { section: `${stamp}-shown`, blockType: 'text', value: 'Use the east doors.', visible: true, order: 0,
      publishedBy: 'CANARY publisher' },
    [`cmsContent/${stamp}-hidden`]: { section: `${stamp}-shown`, blockType: 'text', value: 'CANARY hidden block', visible: false, order: 1 },
    [`cmsContent/${stamp}-off`]: { section: `${stamp}-off`, blockType: 'text', value: 'CANARY off block', visible: true, order: 0 },
    [`cmsSchedule/${stamp}-hidden`]: { title: 'CANARY hidden session', visible: false, dayId, startTime: '08:00', endTime: '08:30', speakerIds: [], order: 0 },
    [`cmsSchedule/${stamp}-unstated`]: { title: 'CANARY unstated session', dayId, startTime: '08:00', endTime: '08:30', speakerIds: [], order: 0 },
    [`cmsSchedule_drafts/${stamp}-draft`]: { title: 'CANARY draft session', visible: true, dayId, startTime: '08:00', endTime: '08:30', speakerIds: [], order: 0 },
    [`speakers/${stamp}`]: { firstName: 'Lightview', lastName: 'Speaker', status: 'approved', email: 'canary-speaker@example.test' },
  };
  for (let i = 0; i < SESSIONS; i += 1) {
    docs[`cmsSchedule/${stamp}-${i}`] = {
      title: `Light ${i}: ${words(i, 8)}`, visible: true, dayId, speakerIds: [], order: i, location: words(i + 3, 2),
      startTime: `${String(8 + (i % 10)).padStart(2, '0')}:00`, endTime: `${String(8 + (i % 10)).padStart(2, '0')}:45`,
    };
  }
  written = Object.keys(docs);
  const batch = db.batch();
  for (const [path, data] of Object.entries(docs)) batch.set(db.doc(path), data);
  batch.update(db.doc('config/event'), { lightViewPageIds: [stamp] });
  batch.update(db.doc('config/features'), { lightView: true, schedule: true, speakers: true });
  await batch.commit();
});

test.afterAll(async () => {
  if (!saved) return;
  if (attendeeUid) await adminAuth().deleteUser(attendeeUid);
  const batch = db.batch();
  for (const path of [...(written ?? []), ...(attendeeUid ? [`users/${attendeeUid}`] : [])]) batch.delete(db.doc(path));
  batch.set(db.doc('config/event'), saved.event);
  batch.set(db.doc('config/features'), saved.features);
  await batch.commit();
  await expect.poll(async () => (await db.doc(`speakers_public/${stamp}`).get()).exists).toBe(false);
});

test('a visitor, an attendee and an admin receive the same published text and nothing private', async () => {
  await expect.poll(async () => (await read()).body, { timeout: 20_000 }).toContain('Lightview Speaker');
  const visitor = await read();
  expect(visitor.status).toBe(200);
  expect(visitor.headers['cache-control']).toBe('no-store');
  expect(visitor.body).toContain('Use the east doors.');
  expect(visitor.body).toContain(`Light ${SESSIONS - 1}: `);
  expect(visitor.body).not.toMatch(/CANARY|canary-speaker/);
  attendeeUid = await ensureUser(`${stamp}@example.test`);
  const attendee = await idTokenFor(attendeeUid);
  for (const token of [attendee, await adminIdToken()]) {
    const signedIn = await read({ query: '?preview=1', headers: { authorization: `Bearer ${token}` } });
    expect(withoutReadTime(signedIn.body)).toBe(withoutReadTime(visitor.body));
  }
  expect((await read({ method: 'HEAD' })).status).toBe(200);
  expect((await read({ method: 'POST' })).status).toBe(405);
});

test('the next visit shows an edit, an unpublish, a removed speaker and the switch', async () => {
  await expect.poll(async () => (await read()).body, { timeout: 20_000 }).toContain('Lightview Speaker');
  const session = db.doc(`cmsSchedule/${stamp}-1`);
  await session.update({ title: 'Edited light session' });
  expect((await read()).body).toContain('Edited light session');
  await session.update({ visible: false });
  expect((await read()).body).not.toContain('Edited light session');
  await db.doc(`cmsPages/${stamp}`).update({ visible: false });
  expect((await read()).body).not.toMatch(/east doors|Light safety/);
  await db.doc(`cmsPages/${stamp}`).update({ visible: true });

  await db.doc(`speakers/${stamp}`).update({ status: 'removed' });
  await expect.poll(async () => (await db.doc(`speakers_public/${stamp}`).get()).exists, { timeout: 20_000 }).toBe(false);
  expect((await read()).body).not.toContain('Lightview Speaker');

  await db.doc('config/features').update({ lightView: false });
  const off = await read();
  expect(off.status).toBe(404);
  expect(off.body).not.toMatch(/east doors|Light \d+: /);
  await db.doc('config/features').update({ lightView: true });
});

for (const javaScriptEnabled of [true, false]) {
  test(`on slow 3G the page is one small request, usable within five seconds, with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled });
    try {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000 });
      const requests = [];
      let received = 0;
      cdp.on('Network.requestWillBeSent', ({ request }) => { if (!request.url.startsWith('data:')) requests.push(request.url); });
      cdp.on('Network.loadingFinished', ({ encodedDataLength }) => { received += encodedDataLength; });
      const started = Date.now();
      await page.goto(LIGHT_VIEW, { waitUntil: 'commit' });
      await expect(page.getByText(/^Light 0: /)).toBeVisible();
      const usable = Date.now() - started;
      await page.waitForLoadState('load');
      const { bytes, body } = await read();
      console.log(`[light view] sessions=${SESSIONS} javascript=${javaScriptEnabled} usable_ms=${usable} received=${received} encoded_body=${bytes} decoded_body=${Buffer.byteLength(body)}`);
      expect(requests).toHaveLength(1);
      expect(received).toBeLessThanOrEqual(LIMIT_BYTES);
      expect(usable).toBeLessThan(5000);
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'Read this page again' }).first()).toBeFocused();
      expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth)).toBe(true);
    } finally {
      await context.close();
    }
  });
}
