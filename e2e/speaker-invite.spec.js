// Speaker invite -> accept -> wizard (issue #38 done-when c; issue #21/#22).
//
// The admin half — creating the speaker record and sending the invite — is
// driven at the HTTP layer, the same way scripts/dev/invite-smoke.mjs
// drives the whole pipeline: it is not what this spec is testing, and
// nothing about it is browser-observable. What IS the point of the
// exercise, ported into Playwright from invite-smoke.mjs's own comment on
// this: the invite token is stored only as a SHA-256 digest, so the ONLY
// way to obtain it is to read the mail — from the captured-mail file the
// console email provider appends to — exactly as an invited speaker does.
// From there the whole
// accept journey (sign in with an emailed code, accept, land on the
// profile wizard) runs through the real /speaker/accept page.
import { test, expect } from './fixtures.mjs';
import {
  adminIdToken, adminDb, callFunction, mailFileSize, waitForInviteToken, waitForOtpCode, waitForTaggedMail,
} from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

test.describe('A published speaker who was never invited', () => {
  const published = [];
  // A later spec in the shard would see one more person on the Speakers page
  // than the build has, and that page would move while it loads.
  test.afterAll(async () => {
    for (const id of published) {
      for (const collection of ['speakers', 'speakers_public']) await adminDb().collection(collection).doc(id).delete();
    }
  });

  const addSpeaker = async (stamp, email) => {
    const created = await callFunction('createSpeaker', {
      speaker: { firstName: 'Direct', lastName: `Speaker ${stamp}`, email, status: 'approved' },
    }, await adminIdToken());
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    published.push(created.body.speakerId);
    return created.body.speakerId;
  };
  const enterCode = async (page, email) => {
    const since = mailFileSize();
    await page.locator('#signin-email').fill(email);
    await page.getByRole('button', { name: /email me a code/i }).click();
    await page.locator('#signin-code').waitFor({ state: 'visible' });
    await page.locator('#signin-code').fill(await waitForOtpCode(since, email, 30000));
    await page.getByRole('button', { name: /^sign in$/i }).click();
  };

  test('signs in with their own address and reaches the speaker dashboard', async ({ page }) => {
    const stamp = Date.now();
    const email = `speaker-direct-${stamp}@example.test`;
    const speakerId = await addSpeaker(stamp, email);
    await page.goto('/speaker/dashboard');
    await enterCode(page, email);

    await expect(page.getByRole('heading', { name: 'Speaker dashboard' })).toBeVisible();
    await expect(page).toHaveURL(/\/speaker\/dashboard$/);
    const speaker = (await adminDb().collection('speakers').doc(speakerId).get()).data();
    expect(speaker.status).toBe('approved');
    expect((await adminDb().collection('users').doc(speaker.uid).get()).data().speakerId).toBe(speakerId);
  });

  test('lands on the speaker dashboard, not on a profile form, and finds it again on a phone', async ({ page }) => {
    const stamp = Date.now();
    const email = `speaker-phone-${stamp}@example.test`;
    await addSpeaker(stamp, email);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.goto('/signin');
    await enterCode(page, email);
    await expect(page.getByRole('heading', { name: 'Speaker dashboard' })).toBeVisible();
    // The attendee dashboard leads back to it.
    await page.goto('/dashboard');
    const link = page.locator('main').getByRole('link', { name: 'Speaker dashboard', exact: true });
    await expect(link).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
    expect(await page.evaluate(() => globalThis.__shift), 'load shift on the dashboard').toBeLessThan(0.005);
    await expect(page.getByText('Registration under review')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/speaker-first-screen-390.png' });
    await link.click();
    await expect(page).toHaveURL(/\/speaker\/dashboard/);
  });
});

test.describe.serial('Speaker invite -> accept -> wizard', () => {
  const stamp = Date.now();
  const speakerEmail = `speaker-e2e-${stamp}@example.test`;
  const speakerName = `E2E Speaker ${stamp}`;

  test('an invited speaker signs in and accepts, and lands on the profile wizard', async ({ page }) => {
    const idToken = await adminIdToken();

    const since = mailFileSize();
    const created = await callFunction('createSpeaker', {
      speaker: { firstName: 'E2E', lastName: `Speaker ${stamp}`, email: speakerEmail, status: 'draft' },
    }, idToken);
    expect(created.status, `createSpeaker answered 200 (${JSON.stringify(created.body)})`).toBe(200);
    const speakerId = created.body?.speakerId;
    expect(typeof speakerId).toBe('string');

    const sent = await callFunction('sendSpeakerInvite', { speakerId }, idToken);
    expect(sent.status, `sendSpeakerInvite answered 200 (${JSON.stringify(sent.body)})`).toBe(200);
    expect(sent.body?.status).toBe('invited');

    const token = await waitForInviteToken(since, speakerEmail, 30000);
    expect(token, 'the invitation email was captured, carrying the accept token').toBeTruthy();

    // The link validates and names the invited speaker before anybody signs in.
    await page.goto(`/speaker/accept?token=${token}`);
    await expect(page.getByText(new RegExp(speakerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeVisible();

    // Sign in at the invited address, through the real emailed-code form —
    // the load-bearing property invite-smoke.mjs's own comment names: the
    // invited address is an authorization boundary, and this is where an
    // invite-first speaker's VERIFIED account at that address comes from.
    const otpSince = mailFileSize();
    const emailInput = page.locator('#signin-email');
    await emailInput.waitFor({ state: 'visible' });
    await emailInput.fill(speakerEmail);
    await page.getByRole('button', { name: /email me a code/i }).click();

    const codeInput = page.locator('#signin-code');
    await codeInput.waitFor({ state: 'visible' });
    const code = await waitForOtpCode(otpSince, speakerEmail, 30000);
    expect(code, 'the sign-in code was captured from the mail file').toBeTruthy();
    await codeInput.fill(code);
    await page.getByRole('button', { name: /^sign in$/i }).click();

    // Signing in does not accept anything on its own — the accept click is
    // the consent, deliberately separate (SpeakerAccept.jsx module doc).
    await expect(page.getByText(new RegExp(`signed in as ${speakerEmail}`))).toBeVisible();
    await page.getByRole('button', { name: /accept the invitation/i }).click();

    await expect(page.getByRole('heading', { name: /you are confirmed/i })).toBeVisible();
    const wizardLink = page.getByRole('link', { name: /write your speaker profile/i });
    await expect(wizardLink).toHaveAttribute('href', '/speaker/profile');
    await wizardLink.click();
    await expect(page).toHaveURL(/\/speaker\/profile$/);

    // users.speakerId <-> speakers.uid are linked, and the token is burned
    // (functions/src/speakers/invites.cjs) — the server-side half of the
    // done-when, checked directly against the emulator the way
    // invite-smoke.mjs already does.
    const speakerDoc = (await adminDb().collection('speakers').doc(speakerId).get()).data();
    expect(speakerDoc.status).toBe('accepted');
    expect(speakerDoc.inviteToken).toBeNull();
    expect(speakerDoc.uid).toBeTruthy();
    const userDoc = (await adminDb().collection('users').doc(speakerDoc.uid).get()).data();
    expect(userDoc.speakerId).toBe(speakerId);

    // The profile steps (ADR 0008 §3): each Next saves its step.
    const stepHeading = (name) => page.getByRole('heading', { level: 2, name, exact: true });
    await expect(stepHeading('About you')).toBeVisible();
    await page.getByLabel('Pronouns (optional)').fill('they/them');
    await page.getByRole('button', { name: 'Next: Bio and photo' }).click();
    await expect(stepHeading('Bio and photo')).toBeVisible();
    await page.getByLabel('Biography').fill('Reports on local government.');
    await page.getByRole('button', { name: 'Next: Links' }).click();
    await expect(stepHeading('Links')).toBeVisible();
    await page.getByRole('button', { name: 'Next: Logistics' }).click();
    await expect(stepHeading('Logistics')).toBeVisible();
    await page.getByLabel('Travel (optional)').fill('Train from Newark.');
    await page.getByLabel('Audio and video needs (optional)').fill('A clip-on microphone.');
    await page.getByRole('button', { name: 'Next: Review' }).click();
    await expect(stepHeading('Review')).toBeVisible();
    await expect(page.getByText('Train from Newark.')).toBeVisible();
    const submitSince = mailFileSize();
    await page.getByRole('button', { name: 'Submit profile' }).click();
    await expect(page.getByText('Profile submitted. We emailed you a note that we have it.')).toBeVisible();

    const received = await waitForTaggedMail(submitSince, speakerEmail, 'speaker.profile_received');
    expect(received.text).toContain('/speaker/profile');
    expect(received.text).not.toMatch(/confirmed/i);
    const profiled = (await adminDb().collection('speakers').doc(speakerId).get()).data();
    expect(profiled).toMatchObject({ pronouns: 'they/them', bio: 'Reports on local government.' });
    expect(profiled.profileSubmittedAt).toBeTruthy();
    expect(profiled.travel).toBeUndefined();
    const logistics = (await adminDb().collection('speaker_logistics').doc(speakerId).get()).data();
    expect(logistics).toMatchObject({ travel: 'Train from Newark.', accessNeeds: null, avNeeds: 'A clip-on microphone.' });
  });
});
