// ADR 0011 section 6 and issue #1081 are the oracle: a signed-in attendee
// reports another attendee's custom badge from the profile, by keyboard, at
// phone and desktop widths, and the directory offers the same control; a missing or private target answers like a
// stored report; only staff read the report, with every related feature
// flag off; staff record "removed" through the existing removal endpoint,
// recovering from a failed call; and an operator records "reversed", or
// reverses a removal from the attendee's record. A save the server refuses
// (issue #1080) names the badge and keeps the other edits. All
// identities and labels here are fictional emulator data; no email is sent.
import fs from 'node:fs/promises';
import { test, expect } from './fixtures.mjs';
import {
  ADMIN_EMAIL, APP_BASE_URL, PROJECT_ID, adminAuth, adminDb, callFunction, endTourAt, ensureUser, idTokenFor, signIn,
} from './helpers.mjs';

const TARGET_EMAIL = 'e2e-badge-target@example.test';
const REPORTER_EMAIL = 'e2e-badge-reporter@example.test';
const STAFF_EMAIL = 'e2e-badge-staff@example.test';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

function syntheticDb() {
  // Must precede adminDb() and every seed or configuration write.
  if (!process.env.FIRESTORE_EMULATOR_HOST?.trim() || !/^demo-[a-z0-9-]+$/.test(PROJECT_ID)) {
    throw new Error('Badge report seeds require FIRESTORE_EMULATOR_HOST and a demo-* project.');
  }
  return adminDb();
}

async function reportRead(token) {
  return fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents/custom_badge_reports?pageSize=1`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

async function noHorizontalScroll(page) {
  return page.locator('html').evaluate((element) => element.scrollWidth <= element.getBoundingClientRect().width);
}

function watchShift() {
  globalThis.__shift = { late: 0, input: 0 };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) globalThis.__shift[entry.hadRecentInput ? 'input' : 'late'] += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

async function slowNetwork(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  // Chrome DevTools "Slow 4G".
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
  });
}

test.describe.serial('custom badge reports', () => {
  const stamp = Date.now();
  const label = `Synthetic Label ${stamp % 100000}`;
  const second = `Second Label ${stamp % 100000}`;
  const targetName = `Fictional Target ${stamp}`;
  let db;
  let features;
  let bootstrap;
  let event;
  let reporter;
  let staff;
  let targetUid;
  let reporterUid;
  let reporterToken;
  let staffToken;

  test.beforeAll(async ({ browser }) => {
    db = syntheticDb();
    features = (await db.doc('config/features').get()).data();
    bootstrap = (await db.doc('config/bootstrap').get()).data();
    event = (await db.doc('config/event').get()).data();
    await db.doc('config/bootstrap').set({
      ...bootstrap, staffEmails: [...(bootstrap.staffEmails ?? []), STAFF_EMAIL],
    });
    await db.doc('config/event').set({
      ...event, legal: { ...(event?.legal ?? {}), conductEmail: 'conduct@example.test' },
    });
    await db.doc('config/features').set({ ...features, attendeeDirectory: true, customBadges: true });
    targetUid = await ensureUser(TARGET_EMAIL);
    reporterUid = await ensureUser(REPORTER_EMAIL);
    staffToken = await idTokenFor(await ensureUser(STAFF_EMAIL));
    reporterToken = await idTokenFor(reporterUid);
    await db.doc(`users/${reporterUid}`).set({
      registrationStatus: 'approved', role: 'attendee', displayName: 'Fictional Reporter', profileVisibility: 'attendees_only',
    });
    await db.doc(`users/${targetUid}`).set({
      registrationStatus: 'approved', role: 'attendee', displayName: targetName,
      profileVisibility: 'attendees_only', customBadges: [label, second],
    });
    const projection = db.doc(`users_public/${targetUid}`);
    await expect.poll(async () => (await projection.get()).data()?.customBadges, { timeout: 30_000 })
      .toEqual([label, second]);
    reporter = await (await browser.newContext()).newPage();
    staff = await (await browser.newContext()).newPage();
    await signIn(reporter, REPORTER_EMAIL);
    await signIn(staff, STAFF_EMAIL);
  });

  test.afterAll(async () => {
    await reporter?.context().close();
    await staff?.context().close();
    if (!db) return;
    syntheticDb();
    if (features) await db.doc('config/features').set(features);
    if (bootstrap) await db.doc('config/bootstrap').set(bootstrap);
    if (event) await db.doc('config/event').set(event);
    for (const field of ['targetUid', 'reporterUid']) {
      for (const uid of [targetUid, reporterUid].filter(Boolean)) {
        const rows = await db.collection('custom_badge_reports').where(field, '==', uid).get();
        await Promise.all(rows.docs.map((entry) => entry.ref.delete()));
      }
    }
    for (const uid of [targetUid, reporterUid].filter(Boolean)) {
      const decisions = await db.collection('custom_badge_decisions').where('uid', '==', uid).get();
      await Promise.all(decisions.docs.map((entry) => entry.ref.delete()));
      const logs = await db.collection('admin_logs').where('docPath', '==', `users/${uid}`).get();
      await Promise.all(logs.docs.map((entry) => entry.ref.delete()));
      await db.doc(`custom_badge_blocks/${uid}`).delete();
    }
    for (const uid of [targetUid, reporterUid].filter(Boolean)) {
      await db.doc(`users/${uid}`).delete();
      await db.doc(`custom_badge_report_rate_limits/${uid}`).delete();
    }
  });

  for (const [width, viewport, badge] of [['phone', PHONE, label], ['desktop', DESKTOP, second]]) {
    test(`an attendee reports a badge by keyboard at ${width} width`, async () => {
      await reporter.setViewportSize(viewport);
      await reporter.goto(`/attendees/${targetUid}`);
      await expect(reporter.getByRole('heading', { level: 1, name: targetName })).toBeVisible();
      await expect(reporter.getByRole('link', { name: 'conduct@example.test' })).toBeVisible();
      const trigger = reporter.getByRole('button', { name: `Report badge “${badge}”`, exact: true });
      await trigger.focus();
      await reporter.keyboard.press('Enter');
      const send = reporter.getByRole('button', { name: 'Send report', exact: true });
      await expect(send).toBeFocused();
      await reporter.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await reporter.keyboard.press('Enter');
      await expect(send).toBeFocused();
      if (width === 'desktop') {
        const refuse = async (route) => {
          const headers = {
            'access-control-allow-origin': APP_BASE_URL,
            'access-control-allow-headers': 'authorization, content-type',
            'access-control-allow-methods': 'POST, OPTIONS',
          };
          if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
          return route.fulfill({ status: 403, headers, json: { error: { message: 'This report could not be saved.' } } });
        };
        await reporter.route('**/reportCustomBadge', refuse);
        await send.press('Enter');
        await expect(reporter.getByRole('alert')).toHaveText('This report could not be saved.');
        await expect(reporter.getByRole('button', { name: 'Try again', exact: true })).toBeFocused();
        await reporter.unroute('**/reportCustomBadge', refuse);
      }
      const response = reporter.waitForResponse((entry) => entry.url().endsWith('/reportCustomBadge') && entry.request().method() === 'POST');
      await reporter.keyboard.press('Enter');
      expect((await response).status()).toBe(202);
      await expect(reporter.getByRole('status').filter({ hasText: `Report sent for “${badge}”.` })).toBeFocused();
      expect(await noHorizontalScroll(reporter)).toBe(true);
      await fs.mkdir('test-results/visual-evidence', { recursive: true });
      await reporter.screenshot({ path: `test-results/visual-evidence/custom-badge-report-${width}.png`, animations: 'disabled' });

      const stored = await db.collection('custom_badge_reports').where('reporterUid', '==', reporterUid)
        .where('label', '==', badge).get();
      expect(stored.size).toBe(1);
      expect(Object.keys(stored.docs[0].data()).sort())
        .toEqual(['createdAt', 'label', 'labelKey', 'reporterUid', 'status', 'targetUid']);
      expect(stored.docs[0].data()).toMatchObject({ targetUid, label: badge, status: 'open' });
      // The public projection carries nothing of the report.
      const projected = JSON.stringify((await db.doc(`users_public/${targetUid}`).get()).data());
      expect(projected).not.toContain(reporterUid);
    });
  }

  test('an account switch on the current page closes the other account’s badge report', async ({ page }) => {
    const alternateEmail = 'e2e-badge-alternate@example.test';
    const alternateUid = await ensureUser(alternateEmail);
    await db.doc(`users/${alternateUid}`).set({
      registrationStatus: 'approved', role: 'attendee', displayName: 'Fictional Alternate', profileVisibility: 'attendees_only',
    });
    try {
      await signIn(page, REPORTER_EMAIL);
      await page.goto(`/attendees/${targetUid}`);
      const trigger = page.getByRole('button', { name: `Report badge “${label}”`, exact: true });
      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      // Exchange an emulator-only token inside the open document so a full
      // navigation cannot mask state that survived the account change.
      await page.evaluate(async (token) => {
        const { auth, signInWithCustomToken } = await import('/src/firebase.js');
        await signInWithCustomToken(auth, token);
      }, await adminAuth().createCustomToken(alternateUid));
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('button', { name: 'Send report', exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(`/attendees/${targetUid}`);
    } finally {
      await db.doc(`users/${alternateUid}`).delete();
    }
  });

  for (const [width, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
    test(`the directory offers the same Report control by keyboard at ${width} width (issue 1534)`, async () => {
      await reporter.setViewportSize(viewport);
      await reporter.goto('/attendees');
      await expect(reporter.getByRole('link', { name: targetName, exact: true })).toBeVisible();
      await expect(reporter.getByRole('link', { name: 'conduct@example.test' })).toBeVisible();
      const trigger = reporter.getByRole('button', { name: `Report ${targetName}’s badge “${label}”`, exact: true });
      await trigger.focus();
      await reporter.keyboard.press('Enter');
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await expect(reporter.getByRole('button', { name: 'Send report', exact: true })).toBeFocused();
      expect(await noHorizontalScroll(reporter)).toBe(true);
      await reporter.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await expect(reporter.getByRole('button', { name: 'Send report', exact: true })).toHaveCount(0);
    });
  }

  test('a missing, private or stale target answers like a stored report, and attendees cannot read reports', async () => {
    const before = (await db.collection('custom_badge_reports').where('reporterUid', '==', reporterUid).get()).size;
    const valid = await callFunction('reportCustomBadge', { uid: targetUid, badge: label }, reporterToken);
    const missing = await callFunction('reportCustomBadge', { uid: `missing-${stamp}`, badge: label }, reporterToken);
    const stale = await callFunction('reportCustomBadge', { uid: targetUid, badge: 'Never Shown' }, reporterToken);
    for (const answer of [valid, missing, stale]) {
      expect(answer.status).toBe(202);
      expect(answer.body).toEqual({ reported: true });
    }
    expect((await db.collection('custom_badge_reports').where('reporterUid', '==', reporterUid).get()).size).toBe(before);
    expect((await reportRead(reporterToken)).status).toBe(403);
    expect((await reportRead(await idTokenFor(targetUid))).status).toBe(403);
    expect((await reportRead(null)).status).toBe(403);
    expect((await reportRead(staffToken)).status).toBe(200);
  });

  test('staff remove the reported badge with every related flag off, recovering from a failed call', async () => {
    await db.doc('config/features').set({
      ...features, customBadges: false, attendeeDirectory: false, socialFeed: false, feedbackInbox: false,
    });
    await staff.setViewportSize(DESKTOP);
    await staff.goto('/admin/attendees');
    const endTour = staff.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await staff.getByRole('button', { name: 'Review reports', exact: true }).click();
    const reports = staff.getByRole('list', { name: 'Custom badge reports' });
    const row = reports.getByRole('listitem').filter({ hasText: `“${label}” on ${targetName}` });
    await expect(row.getByText('Open', { exact: true })).toBeVisible();
    await expect(row).not.toContainText(reporterUid);
    await expect(row).not.toContainText('Fictional Reporter');
    await row.getByLabel('Removal reason', { exact: true }).selectOption('listed-term');
    await staff.route('**/removeUserCustomBadge', (route) => route.abort('failed'));
    const trigger = row.getByRole('button', { name: 'Remove badge', exact: true });
    await trigger.focus();
    await staff.keyboard.press('Enter');
    await row.getByRole('button', { name: `Remove “${label}”`, exact: true }).click();
    await expect(row.getByRole('alert')).toContainText('you can try again');
    expect((await db.doc(`users/${targetUid}`).get()).data().customBadges).toContain(label);
    await staff.unroute('**/removeUserCustomBadge');

    const response = staff.waitForResponse((entry) => entry.url().endsWith('/removeUserCustomBadge') && entry.request().method() === 'POST');
    const retry = row.getByRole('button', { name: `Remove “${label}”`, exact: true });
    if (!(await retry.isVisible())) await row.getByRole('button', { name: 'Remove badge', exact: true }).click();
    await row.getByRole('button', { name: `Remove “${label}”`, exact: true }).click();
    expect((await response).status()).toBe(200);
    await expect(row.getByText('Removed', { exact: true })).toBeVisible();
    await expect(row.getByRole('heading', { name: `“${label}” on ${targetName}` })).toBeFocused();

    const reportRows = await db.collection('custom_badge_reports').where('targetUid', '==', targetUid)
      .where('label', '==', label).get();
    expect(reportRows.docs[0].data()).toMatchObject({ status: 'removed' });
    expect((await db.doc(`users/${targetUid}`).get()).data().customBadges).toEqual([second]);
    const decisions = await db.collection('custom_badge_decisions').where('uid', '==', targetUid).get();
    expect(decisions.docs.map((entry) => entry.data())).toContainEqual(expect.objectContaining({
      action: 'removed', reason: 'listed-term', reportId: reportRows.docs[0].id,
    }));
    // Staff are not offered the operator-only reversal.
    await expect(row.getByRole('button', { name: 'Reverse removal' })).toHaveCount(0);

    await staff.setViewportSize(PHONE);
    await expect(row.getByText('Removed', { exact: true })).toBeVisible();
    expect(await noHorizontalScroll(staff)).toBe(true);
    await fs.mkdir('test-results/admin-visual-evidence', { recursive: true });
    await staff.screenshot({ path: 'test-results/admin-visual-evidence/custom-badge-reports-phone.png', animations: 'disabled' });
  });

  test('staff record "kept", and an operator reverses the removal', async ({ page }) => {
    await staff.setViewportSize(DESKTOP);
    await staff.goto('/admin/attendees');
    await staff.getByRole('button', { name: 'Review reports', exact: true }).click();
    const reports = staff.getByRole('list', { name: 'Custom badge reports' });
    const kept = reports.getByRole('listitem').filter({ hasText: `“${second}” on ${targetName}` });
    await kept.getByRole('button', { name: 'Keep badge', exact: true }).click();
    await expect(kept.getByText('Kept', { exact: true })).toBeVisible();
    const keptRows = await db.collection('custom_badge_reports').where('label', '==', second).get();
    expect(keptRows.docs[0].data()).toMatchObject({ status: 'kept' });
    expect((await db.doc(`users/${targetUid}`).get()).data().customBadges).toEqual([second]);

    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/attendees');
    await page.getByRole('button', { name: 'Review reports', exact: true }).click();
    const row = page.getByRole('list', { name: 'Custom badge reports' }).getByRole('listitem')
      .filter({ hasText: `“${label}” on ${targetName}` });
    await row.getByRole('button', { name: 'Reverse removal', exact: true }).click();
    await expect(row.getByText('Reversed', { exact: true })).toBeVisible();
    const reportRows = await db.collection('custom_badge_reports').where('label', '==', label).get();
    expect(reportRows.docs[0].data()).toMatchObject({ status: 'reversed' });
    expect((await db.doc(`custom_badge_blocks/${targetUid}`).get()).data().labels).toEqual([]);
  });

  // The operator record checks run on the built bundle, slowed after it opens.
  test.describe('on the built bundle', () => {
    test.use({ bundled: true });

    for (const [width, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
      test(`an operator removes a badge and reverses it from the record without moving the page at ${width} width`, async ({ page }) => {
        const own = `Record Label ${width}`;
        await db.doc(`users/${targetUid}`).update({ customBadges: [own] });
        await page.setViewportSize(viewport);
        await signIn(page, ADMIN_EMAIL);
        await endTourAt(page, '/admin/attendees');
        await page.addInitScript(watchShift);
        await page.goto('/admin/attendees');
        await page.getByLabel('Search attendees', { exact: true }).fill(targetName);
        await page.getByRole('button', { name: new RegExp(`^${targetName}`) }).filter({ visible: true }).first().click();
        const record = page.getByRole('region', { name: `Record for ${targetName}` });
        const item = record.getByRole('listitem').filter({ hasText: new RegExp(own, 'i') });

        const opened = await page.evaluate(() => ({ ...globalThis.__shift }));
        await slowNetwork(page);
        await item.getByRole('button', { name: `Remove “${own}”`, exact: true }).click();
        await item.getByRole('button', { name: `Remove “${own}”`, exact: true }).click();
        await expect(item.getByText('Removed', { exact: true })).toBeVisible({ timeout: 30_000 });
        const reverse = item.getByRole('button', { name: `Reverse removal of “${own}”`, exact: true });
        await expect(reverse).toBeVisible();
        expect((await db.doc(`custom_badge_blocks/${targetUid}`).get()).data().labels).toEqual([own.toLowerCase()]);
        await fs.mkdir('test-results/admin-visual-evidence', { recursive: true });
        await page.screenshot({ path: `test-results/admin-visual-evidence/custom-badge-record-${width}.png`, animations: 'disabled' });

        // The reversal, by keyboard: the row changes in place and keeps focus.
        const before = await page.evaluate(() => ({ ...globalThis.__shift }));
        const height = (await item.boundingBox()).height;
        await reverse.focus();
        await page.keyboard.press('Enter');
        await expect(item.getByText('Reversed', { exact: true })).toBeVisible({ timeout: 30_000 });
        await expect(reverse).toHaveCount(0);
        expect(await item.evaluate((node) => node.contains(node.ownerDocument.activeElement))).toBe(true);
        expect((await item.boundingBox()).height).toBe(height);
        const after = await page.evaluate(() => ({ ...globalThis.__shift }));
        test.info().annotations.push({ type: 'layout-shift', description: JSON.stringify({ width, opened, before, after }) });
        expect(after.late - before.late).toBeLessThan(0.005);
        expect((await db.doc(`custom_badge_blocks/${targetUid}`).get()).data().labels).toEqual([]);
        expect(await noHorizontalScroll(page)).toBe(true);
      });

      test(`a refused badge save names the badge, keeps other edits and saves after a change at ${width} width`, async ({ page }) => {
        await db.doc('config/features').set({ ...features, attendeeDirectory: true, customBadges: true });
        const removed = `Gone ${width}`;
        const accepted = `Kept ${width}`;
        await db.doc(`users/${reporterUid}`).update({ customBadges: [removed], organization: 'Before' });
        const staffRemoval = await callFunction('removeUserCustomBadge', { uid: reporterUid, badge: removed }, staffToken);
        expect(staffRemoval.status).toBe(200);
        await page.setViewportSize(viewport);
        await signIn(page, REPORTER_EMAIL);
        await page.goto('/profile');
        const badge = page.getByLabel('Custom badge 1', { exact: true });
        await expect(badge).toHaveValue('');
        await page.getByLabel('Organization', { exact: true }).fill('Unsaved Desk');
        // The browser does not know the removal, so the server refuses this save.
        await badge.fill(removed.toUpperCase());
        const save = page.getByRole('button', { name: 'Save profile', exact: true });
        await save.click();
        await expect(badge).toHaveAccessibleDescription(/^Event staff removed custom badge 1 from your profile/);
        await expect(badge).toBeFocused();
        await expect(page.getByLabel('Organization', { exact: true })).toHaveValue('Unsaved Desk');
        expect((await db.doc(`users/${reporterUid}`).get()).data()).toMatchObject({ customBadges: [], organization: 'Before' });
        expect(await noHorizontalScroll(page)).toBe(true);

        await badge.fill(accepted);
        await save.click();
        await expect.poll(async () => (await db.doc(`users/${reporterUid}`).get()).data())
          .toMatchObject({ customBadges: [accepted], organization: 'Unsaved Desk' });
      });
    }
  });
});
