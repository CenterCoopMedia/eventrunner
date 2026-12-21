// Disconnect Google Calendar from My schedule. The Google popup is the Auth
// emulator's own. Only the Calendar and revocation endpoints are synthetic,
// at the network edge: no test may reach a real Google account.
import { test, expect } from '@playwright/test';
import { adminAuth, adminDb, signIn } from './helpers.mjs';
import { calendarProvider } from '../apps/web/src/test/calendarProvider.mjs';

const features = () => adminDb().doc('config/features');
const eventDoc = () => adminDb().doc('config/event');
let seeded;
test.beforeAll(async () => {
  seeded = { features: (await features().get()).data(), auth: (await eventDoc().get()).get('auth') ?? null };
  await features().set({ schedule: true, sessionBookmarks: true, icsExport: true, calendarSync: true }, { merge: true });
  await eventDoc().set({ auth: { ...seeded.auth, googleProviderEnabled: true } }, { merge: true });
});
test.afterAll(async () => {
  await features().set(seeded.features);
  await eventDoc().update({ auth: seeded.auth });
});

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

test('an attendee sees the count, removes the synced sessions, and is disconnected', async ({ page }) => {
  const email = `calendar-${Date.now()}@example.test`;
  const own = { id: 'dinner', summary: 'Dinner with friends', status: 'confirmed' };
  const google = calendarProvider([own]);
  const revoked = [];
  await page.route('https://www.googleapis.com/calendar/v3/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const answer = await google.fetchImpl(request.url(), { method: request.method(), body: request.postData() });
    return route.fulfill({ status: answer.status, headers: { ...cors, 'content-type': 'application/json' }, body: await answer.text() });
  });
  await page.route('https://oauth2.googleapis.com/revoke', (route) => {
    revoked.push({ hasToken: Boolean(new URLSearchParams(route.request().postData()).get('token')), left: google.live().map((event) => event.id) });
    return route.fulfill({ status: 200, body: '{}' });
  });

  await signIn(page, email);
  const { uid } = await adminAuth().getUserByEmail(email);
  const db = adminDb();
  await db.doc(`users/${uid}`).set({ registrationStatus: 'approved' }, { merge: true });
  const sessions = (await db.collection('cmsSchedule').where('visible', '==', true).get()).docs
    .filter((doc) => doc.get('startTime') && doc.get('endTime')).slice(0, 2);
  expect(sessions).toHaveLength(2);
  for (const session of sessions) {
    await db.doc(`users/${uid}/bookmarks/${session.id}`).set({ bookmarkedAt: new Date() });
  }

  await page.goto('/schedule/mine');
  const card = page.getByRole('region', { name: 'Google Calendar' });
  const popup = page.waitForEvent('popup');
  await card.getByRole('button', { name: 'Sync my sessions to Google Calendar' }).click();
  const picker = await popup;
  await picker.waitForLoadState('load');
  await picker.getByText('Add new account').click();
  await picker.locator('#email-input').fill(email);
  await picker.locator('#sign-in').click();
  await expect(card.getByRole('status')).toContainText('2 events written');
  expect(google.live()).toHaveLength(3);

  const disconnect = card.getByRole('button', { name: 'Disconnect Google Calendar' });
  await disconnect.click();
  await expect(card.getByRole('status')).toBeFocused();
  await page.keyboard.press('Tab');
  const remove = card.getByRole('button', { name: 'Remove 2 sessions from your Google Calendar and disconnect' });
  await expect(remove).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(card.getByRole('status')).toContainText('We asked Google to end access');
  await expect(card.getByRole('link', { name: 'your Google account' })).toHaveAttribute('href', 'https://myaccount.google.com/connections');
  expect(google.live()).toEqual([own]);
  expect(revoked).toEqual([{ hasToken: true, left: ['dinner'] }]);

  // The attendee stays signed in and keeps the bookmarks; the control is gone.
  await page.reload();
  await expect(card.getByRole('button', { name: 'Sync my sessions to Google Calendar' })).toBeVisible();
  await expect(card.getByRole('button', { name: /disconnect/i })).toHaveCount(0);
  expect((await db.collection(`users/${uid}/bookmarks`).get()).size).toBe(2);
});
