// The server stores a web address in its full form. The open form keeps what
// the person typed, and its next save must not read that as another person's
// change (#2443).
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, endTourAt, signIn } from './helpers.mjs';

test('a recording link is changed twice in one open session form', async ({ page }) => {
  const id = `second-change-${Date.now()}`;
  const live = adminDb().doc(`cmsSchedule/${id}`);
  const draft = adminDb().doc(`cmsSchedule_drafts/${id}`);
  const stored = async () => (await draft.get()).data()?.recordingUrl;
  const { days } = (await adminDb().doc('config/event').get()).data();
  try {
    await live.set({
      title: 'Records clinic', description: 'Bring your questions.', type: 'panel', dayId: days[0].id, startTime: '10:00', endTime: '10:45',
      speakerIds: [], visible: true, order: 900, revision: 1, publishedAt: new Date(),
    });
    await signIn(page, ADMIN_EMAIL);
    await endTourAt(page, '/admin/sessions');
    await page.goto(`/admin/sessions/${id}`);
    const link = page.getByLabel(/^Recording link/);
    const save = page.getByRole('button', { name: 'Save draft', exact: true });

    await link.fill('https://video.example.org');
    await save.click();
    await expect.poll(stored).toBe('https://video.example.org/');
    await expect(link).toHaveValue('https://video.example.org');
    await expect(save).toBeEnabled();

    await link.fill('https://video.example.org/clinic');
    await save.click();
    await expect.poll(stored).toBe('https://video.example.org/clinic');
    await expect(page.getByText('Someone else changed this while you were editing')).toHaveCount(0);

    // Another person's change to the link is still refused.
    await draft.update({ recordingUrl: 'https://other.example.org/', updatedAt: new Date(), updatedBy: 'second@example.test' });
    await link.fill('https://video.example.org/mine');
    await save.click();
    await expect(page.getByText('Someone else changed this while you were editing')).toBeVisible();
    expect(await stored()).toBe('https://other.example.org/');
  } finally {
    await live.delete();
    await draft.delete();
  }
});
