// The staff screen "What each ticket opens" (#557), in Admin > Ticketing. A
// site without limits asks the suite's own functions. They have no ticketing
// event, so with limits the endpoint runs here in the test process, as itself:
// its own handler on the emulator's database and sign-in.
/* global document */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, APP_BASE_URL, adminAuth, adminDb, endTourAt, signIn } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { createGetTicketAccessHandler } = require('../functions/src/ticketing/ticketAccessView.cjs');

const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const HEADERS = { 'access-control-allow-origin': APP_BASE_URL, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck' };
const SCOPE = { provider: 'manual', eventId: 'ticket-access-screen' };
const CURRENT = 'ticket_access_policies/current';
const REVISION = 'ticket_access_policies/revision-1';
const doc = (documentPath) => adminDb().doc(documentPath);
const resources = (sessions, open = {}) => ({ sessions: { all: false, dayIds: [], sessionIds: [], ...sessions },
  directory: false, attendeeUpdates: false, interactions: false, protectedMaterials: 'existing-embargo', ...open });
const EVERYTHING = { directory: true, attendeeUpdates: true, interactions: true };

let original;
let theme;
let days;
let sessions;
const tickets = [];
const PROGRAM = [
  [0, '09:00', 'Opening remarks'], [0, '10:00', 'What readers pay for'], [0, '13:30', 'Covering a county with three people'],
  [1, '09:30', 'Budgets for small newsrooms'], [1, '11:00', 'Workshop: records requests that work'], [1, '14:00', 'Closing conversation'],
].map(([day, startTime, title], index) => ({ id: `access-screen-${index}`, day, startTime, title }));

async function sell(count, ticketClassId, ticketClass, fields = {}) {
  for (let index = 0; index < count; index += 1) {
    const id = `access-screen-${tickets.length}`;
    tickets.push(id);
    await doc(`tickets/${id}`).set({ ...SCOPE, externalId: id, ticketClassId, ticketClass, status: 'valid', claimedByUid: null, ...fields });
  }
}

async function useEndpoint(page) {
  const getConfig = async () => ({ bootstrap: (await doc('config/bootstrap').get()).data() });
  const handler = createGetTicketAccessHandler({ db: adminDb(), auth: adminAuth(), getConfig,
    env: { EVENT_TICKETING_PROVIDER: SCOPE.provider, EVENT_TICKETING_EVENT_ID: SCOPE.eventId } });
  await page.route('**/getTicketAccess**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: HEADERS });
    const answer = { status: 200, json: null };
    const res = { set() { return res; }, status(code) { answer.status = code; return res; }, json(value) { answer.json = value; return res; } };
    await handler({ method: 'POST', headers: await request.allHeaders(), body: request.postDataJSON() }, res);
    return route.fulfill({ ...answer, headers: HEADERS });
  });
}

const panel = (page) => page.locator('section.admin-panel').filter({ has: page.getByRole('heading', { name: 'What each ticket opens' }) });

test.describe.serial('what each ticket opens', () => {
  test.beforeAll(async () => {
    original = (await doc(CURRENT).get()).data();
    theme = (await doc('config/theme').get()).data();
    // Follow the browser's mode, so each page draws light or dark.
    await doc('config/theme').set({ mode: 'system' }, { merge: true });
    ({ days } = (await doc('config/event').get()).data());
    await Promise.all(PROGRAM.map(({ id, day, startTime, title }) => doc(`cmsSchedule/${id}`).set({ title, startTime, endTime: null,
      dayId: days[day].id, visible: true, type: 'panel', speakerIds: [], order: 900 })));
    sessions = (await adminDb().collection('cmsSchedule').where('visible', '==', true).get()).docs.map((snap) => ({ ...snap.data(), id: snap.id }));
    const workshop = PROGRAM.find(({ title }) => title.startsWith('Workshop'));
    await doc(REVISION).set({ policy: { schemaVersion: 1, ...SCOPE, revision: 1, lifetime: 'current-policy',
      classes: [
        { id: 'everything', resources: resources({ all: true }, EVERYTHING) },
        { id: 'first-day', resources: resources({ dayIds: [days[0].id] }, { attendeeUpdates: true }) },
        { id: 'workshop', resources: resources({ sessionIds: [workshop.id] }, { interactions: true }) },
      ],
      mappings: [['full', 'everything'], ['day-one', 'first-day'], ['workshop', 'workshop']].map(([sourceClassId, classId]) => ({ sourceClassId, classId })) } });
    await sell(6, 'full', 'Full pass');
    await sell(2, 'full', 'Full pass', { dayIds: [days[1].id] });
    await sell(4, 'day-one', 'One-day pass');
    await sell(3, 'workshop', 'Workshop only');
    await sell(1, 'press', 'Press pass');
  });
  test.afterAll(async () => {
    await Promise.all([doc(REVISION).delete(), original ? doc(CURRENT).set(original) : doc(CURRENT).delete(),
      theme ? doc('config/theme').set(theme) : doc('config/theme').delete(),
      ...tickets.map((id) => doc(`tickets/${id}`).delete()), ...PROGRAM.map(({ id }) => doc(`cmsSchedule/${id}`).delete())]);
  });

  test('a site without limits says that every ticket opens the whole event', async ({ page }) => {
    await doc(CURRENT).delete();
    await signIn(page, ADMIN_EMAIL);
    await endTourAt(page, '/admin/ticketing');
    await expect(panel(page)).toContainText('Every valid ticket opens the whole event');
    await expect(panel(page).getByRole('table')).toHaveCount(0);
  });

  for (const [device, viewport] of Object.entries({ phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } })) {
    for (const colorScheme of ['light', 'dark']) {
      test(`each kind of ticket reads in words and shows what its holder sees, ${device}, ${colorScheme}`, async ({ page }) => {
        await doc(CURRENT).set({ effectiveRevision: 1, candidateRevision: null, cursor: null, processed: 0, remaining: 0 });
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme });
        await useEndpoint(page);
        await signIn(page, ADMIN_EMAIL);
        await endTourAt(page, '/admin/ticketing');
        await expect(page.locator('html')).toHaveAttribute('data-mode', colorScheme);
        const screen = panel(page);
        const rows = device === 'phone' ? screen.getByRole('list', { name: 'What each ticket opens' }).getByRole('listitem') : screen.getByRole('table').getByRole('row');
        await expect(screen.getByText('1 kind of ticket opens nothing: Press pass. Contact support.')).toBeVisible();
        await expect(rows.filter({ hasText: 'Press pass' })).toContainText('the limits do not name this ticket type');
        await expect(rows.filter({ hasText: 'Full pass' })).toHaveCount(2);
        await expect(rows.filter({ hasText: 'Full pass' }).filter({ hasNotText: 'Sold for' })).toContainText('Every session');

        await rows.filter({ hasText: 'One-day pass' }).getByRole('button').first().press('Enter');
        const heading = screen.getByRole('heading', { name: 'What a holder sees: One-day pass' });
        await expect(heading).toBeFocused();
        const preview = screen.getByRole('region', { name: 'What a holder sees: One-day pass' });
        const count = (day) => sessions.filter(({ dayId }) => dayId === days[day].id).length;
        await expect(preview.getByRole('heading', { name: `all ${count(0)} included` })).toBeVisible();
        await expect(preview.getByRole('heading', { name: `none of ${count(1)} included` })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
        await fs.mkdir(EVIDENCE, { recursive: true });
        await screen.screenshot({ path: path.join(EVIDENCE, `ticket-access-${device}-${colorScheme}.png`), animations: 'disabled' });

        // A mixed day: only the one session that the ticket opens has a label.
        await rows.filter({ hasText: 'Workshop only' }).getByRole('button').first().click();
        const workshop = screen.getByRole('region', { name: 'What a holder sees: Workshop only' });
        await expect(workshop.getByRole('heading', { name: `1 of ${count(1)} included` })).toBeVisible();
        await expect(workshop.getByRole('listitem').filter({ hasText: 'ncluded' })).toHaveText([/Workshop: records requests that work\s*Included$/]);
        await screen.screenshot({ path: path.join(EVIDENCE, `ticket-access-workshop-${device}-${colorScheme}.png`), animations: 'disabled' });
      });
    }
  }
});
