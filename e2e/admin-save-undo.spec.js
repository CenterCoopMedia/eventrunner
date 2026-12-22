// Undo after a save that changes the public site at once (#1815), against the
// real functions and Firestore: repeated, simultaneous and outdated presses
// each leave one correct result. Also measures layout shift and takes the
// review pictures at desktop and phone width.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, adminIdToken, callFunction, signIn } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

const EVIDENCE = 'test-results/admin-visual-evidence';
const stamp = `undo-${Date.now()}`;
const update = (message) => ({ message: `${message} ${stamp}`, pinned: false, category: null, audience: 'everyone' });
const banner = (message) => ({
  message: `${message} ${stamp}`, level: 'info',
  startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z', link: null,
});

test.afterAll(async () => {
  const token = await adminIdToken();
  for (const [name, remove] of [['live_updates', 'deleteLiveUpdate'], ['announcements', 'deleteAnnouncement']]) {
    const rows = await adminDb().collection(name).get();
    for (const row of rows.docs) {
      if (String(row.data().message ?? '').includes(stamp)) await callFunction(remove, { id: row.id }, token);
    }
  }
});

for (const [kind, collection, save, remove, field, value] of [
  ['live update', 'live_updates', 'saveLiveUpdate', 'deleteLiveUpdate', 'update', update],
  ['banner', 'announcements', 'saveAnnouncement', 'deleteAnnouncement', 'announcement', banner],
]) {
  test(`the server keeps one correct result when a ${kind} Undo repeats or is outdated`, async () => {
    const token = await adminIdToken();
    const stored = async (id) => (await adminDb().collection(collection).doc(id).get()).data();
    const first = value('First');
    const second = value('Second');
    const { body: { id } } = await callFunction(save, { [field]: first }, token);

    // Two editors save over the same opened values at once: one wins, one is told.
    const race = await Promise.all([value('A'), value('B')].map((next) => (
      callFunction(save, { id, [field]: next, expected: first }, token)
    )));
    expect(race.map(({ status }) => status).sort()).toEqual([200, 409]);

    // The Undo of the first post is outdated now, so it removes nothing.
    const outdated = await callFunction(remove, { id, expected: first }, token);
    expect(outdated.status).toBe(409);
    expect(await stored(id)).toBeTruthy();

    // An Undo of an edit, pressed twice at once, puts the earlier values back.
    expect((await callFunction(save, { id, [field]: second }, token)).status).toBe(200);
    const undo = () => callFunction(save, { id, [field]: first, expected: second, undo: true }, token);
    expect((await Promise.all([undo(), undo()])).map(({ status }) => status)).toEqual([200, 200]);
    expect((await stored(id)).message).toBe(first.message);

    // A later change to any other field stops the whole Undo.
    const later = { ...second, ...(collection === 'live_updates' ? { pinned: true } : { level: 'urgent' }) };
    expect((await callFunction(save, { id, [field]: later }, token)).status).toBe(200);
    expect((await undo()).status).toBe(409);
    expect((await stored(id)).message).toBe(second.message);
    expect((await callFunction(save, { id, [field]: first }, token)).status).toBe(200);

    // An Undo of the post, pressed twice at once, removes it once.
    const gone = () => callFunction(remove, { id, expected: first }, token);
    expect((await Promise.all([gone(), gone()])).map(({ status }) => status)).toEqual([200, 200]);
    expect(await stored(id)).toBeUndefined();
    if (collection === 'announcements') {
      const shown = (await adminDb().doc('announcements_public/current').get()).data().announcements;
      expect(shown.some((row) => row.id === id)).toBe(false);
    }
  });
}

for (const [width, height] of [[1280, 800], [390, 844]]) {
  test(`a posted live update can be undone from the same screen at ${width} px`, async ({ page, context }) => {
    test.setTimeout(200_000);
    await page.setViewportSize({ width, height });
    await signIn(page, ADMIN_EMAIL);
    await page.addInitScript(() => {
      globalThis.__shift = { load: 0, input: 0 };
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) globalThis.__shift[entry.hadRecentInput ? 'input' : 'load'] += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    // Chrome DevTools "Slow 4G".
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
    });
    await page.goto('/admin/live-updates');
    const message = page.getByLabel('Message', { exact: true });
    await expect(message).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText('Loading live updates…')).toBeHidden({ timeout: 90_000 });
    const loaded = await page.evaluate(() => globalThis.__shift.load);
    console.log(`live updates ${width} load CLS ${loaded.toFixed(4)}`);
    expect(Number(loaded.toFixed(2))).toBe(0);

    const text = `Posted by mistake ${width} ${stamp}`;
    await message.fill(text);
    const post = page.getByRole('button', { name: 'Post update', exact: true });
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    const composer = page.locator('form').filter({ has: message });
    const place = async () => (await post.boundingBox()).y - (await composer.boundingBox()).y;
    const placed = await place();
    await post.dblclick();
    await expect(undo).toBeVisible({ timeout: 30_000 });
    // The button stays where it was, so a second press cannot land on Undo.
    expect(await place()).toBe(placed);
    const posted = () => adminDb().collection('live_updates').where('message', '==', text).get();
    expect((await posted()).size).toBe(1);
    await undo.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${EVIDENCE}/save-undo-live-update-${width}.png`, animations: 'disabled' });

    await undo.dblclick();
    await expect(composer.getByText('Undone. The live update is off the site.')).toBeVisible({ timeout: 30_000 });
    expect((await posted()).size).toBe(0);
    const after = await page.evaluate(() => globalThis.__shift);
    console.log(`live updates ${width} CLS after post and Undo: load ${after.load.toFixed(4)}, input ${after.input.toFixed(4)}`);
    await page.screenshot({ path: `${EVIDENCE}/save-undo-live-update-undone-${width}.png`, animations: 'disabled' });
  });
}
