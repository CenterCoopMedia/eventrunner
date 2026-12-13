// Real emulator-backed communication workspace and review evidence.
/* global document */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, adminDb, mailFileSize, signIn } from './helpers.mjs';

const RUN = Date.now().toString(36);
const READER_ID = `communications-reader-${RUN}`;
const MESSAGE_ID = `communications-message-${RUN}`;
const SUBJECT = 'Your event guide';
const MESSAGE = 'Here is what you need to know for the event:\n\nDoors open at nine. Bring your badge and allow time to check in.\n\nThe full schedule has session times, rooms and speaker details.';

test('communications keeps drafts and review state across channels and fits desktop and mobile', async ({ page }) => {
  test.setTimeout(120_000);
  const db = adminDb();
  await db.collection('users').doc(READER_ID).set({
    email: `communications-reader-${RUN}@example.test`,
    displayName: 'Event guide reader',
    registrationStatus: 'approved',
    approvalSource: 'admin',
    speakerId: null,
    role: 'attendee',
  });
  await db.collection('announcement_messages').doc(MESSAGE_ID).set({
    name: 'Event guide', subject: SUBJECT, message: MESSAGE,
    linkUrl: 'https://example.org/schedule', linkLabel: 'Read the schedule',
    createdAt: new Date(), updatedAt: new Date(),
  });

  const evidenceDir = path.resolve('test-results/admin-visual-evidence');
  await fs.mkdir(evidenceDir, { recursive: true });
  let tourDismissed = false;

  async function capture(name, viewport) {
    const focusReview = name === 'communications-preview' && viewport.width < 1280;
    // The tour is a lazy chunk and can appear after the initial page check.
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (!tourDismissed) {
      await page.getByRole('button', { name: 'Take the tour', exact: true }).click();
      await endTour.click();
      tourDismissed = true;
    }
    await expect(endTour).not.toBeVisible();
    await page.setViewportSize(viewport);
    if (name === 'communications-preview') {
      const frameElement = page.locator('iframe[title="Email preview"]');
      await frameElement.scrollIntoViewIfNeeded();
      await expect(frameElement).toBeInViewport();
      const frame = page.frameLocator('iframe[title="Email preview"]');
      await expect(frame.getByText('Doors open at nine. Bring your badge and allow time to check in.')).toBeVisible();
      const frameGeometry = await frame.locator('html').evaluate(async (element) => {
        await element.ownerDocument.fonts.ready;
        const body = element.ownerDocument.body;
        return { viewport: element.clientWidth, width: Math.max(element.scrollWidth, body.scrollWidth) };
      });
      expect(frameGeometry.width, `email document fits its frame at ${viewport.width}`).toBeLessThanOrEqual(frameGeometry.viewport + 1);
    }
    await page.locator('html').evaluate((element, resetScroll) => {
      if (resetScroll) element.ownerDocument.defaultView.scrollTo(0, 0);
      return element.ownerDocument.fonts.ready;
    }, !focusReview);
    const geometry = await page.evaluate(() => {
      const root = document.documentElement;
      const writer = document.querySelector('.admin-email-workspace__writer').getBoundingClientRect();
      const review = document.querySelector('.admin-email-workspace__review').getBoundingClientRect();
      const controls = [...document.querySelectorAll('#admin-content input, #admin-content select, #admin-content textarea, #admin-content button')]
        .filter((control) => control.getClientRects().length > 0);
      return {
        viewportWidth: root.getBoundingClientRect().width,
        pageWidth: root.scrollWidth,
        writer: { top: writer.top, right: writer.right, bottom: writer.bottom, width: writer.width },
        review: { top: review.top, left: review.left, width: review.width },
        controlsFit: controls.every((control) => {
          const box = control.getBoundingClientRect();
          return box.left >= -1 && box.right <= root.getBoundingClientRect().width + 1;
        }),
      };
    });
    expect(geometry.pageWidth, `page fits at ${viewport.width}`).toBeLessThanOrEqual(geometry.viewportWidth + 1);
    expect(geometry.controlsFit, `controls fit at ${viewport.width}`).toBe(true);
    if (viewport.width >= 1280) {
      expect(Math.abs(geometry.writer.top - geometry.review.top)).toBeLessThanOrEqual(1);
      expect(geometry.review.left).toBeGreaterThan(geometry.writer.right);
      expect(geometry.writer.width / geometry.review.width).toBeCloseTo(11 / 9, 1);
    } else {
      expect(geometry.review.top).toBeGreaterThan(geometry.writer.bottom);
    }
    const screenshot = { path: path.join(evidenceDir, `${name}-${viewport.width}.png`), animations: 'disabled' };
    if (focusReview) {
      // Keep the sandboxed frame in view for the mobile review evidence.
      await page.locator('.admin-email-workspace__review').screenshot(screenshot);
    } else {
      await page.screenshot({ ...screenshot, fullPage: true });
    }
  }

  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/announcements');
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    const beforeDraft = mailFileSize();
    const banners = page.getByRole('tab', { name: 'Site banners' });
    const email = page.getByRole('tab', { name: 'Email', exact: true });
    await expect(banners).toHaveAttribute('aria-selected', 'true');
    await page.getByLabel('Message', { exact: true }).fill('Use the east entrance.');
    await banners.focus();
    await page.keyboard.press('End');
    await expect(email).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Write your email' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Review your email' })).toBeVisible();
    await page.getByLabel('Audience', { exact: true }).selectOption({ label: 'Approved attendees' });
    await page.getByLabel('Subject', { exact: true }).fill(SUBJECT);
    await page.getByLabel('Email message', { exact: true }).fill(MESSAGE);
    await page.getByLabel('Button link (optional)', { exact: true }).fill('https://example.org/schedule');
    await page.getByLabel('Button label (optional)', { exact: true }).fill('Read the schedule');
    await expect(page.getByRole('heading', { name: 'Saved messages' })).toBeVisible();
    await expect(page.getByText('Event guide', { exact: true })).toBeVisible();

    await banners.click();
    await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Use the east entrance.');
    await email.click();
    await expect(page.getByLabel('Subject', { exact: true })).toHaveValue(SUBJECT);
    await expect(page.getByLabel('Email message', { exact: true })).toHaveValue(MESSAGE);
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 720 }]) {
      await capture('communications-compose', viewport);
    }

    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toBeFocused();
    const recipients = page.getByText(/^\d+ recipients?: Approved attendees$/);
    await expect(recipients).toBeVisible();
    const recipientText = await recipients.textContent();
    await expect(page.frameLocator('iframe[title="Email preview"]').getByText('Doors open at nine. Bring your badge and allow time to check in.')).toBeVisible();
    await banners.click();
    await email.click();
    await expect(recipients).toHaveText(recipientText);
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      await capture('communications-preview', viewport);
    }

    // Editing invalidates the server preview and removes every send action.
    await page.getByLabel('Subject', { exact: true }).fill(`${SUBJECT}: updated`);
    await expect(page.getByRole('heading', { name: 'Review your email' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Preview', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Send to \d+/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Send test' })).toHaveCount(0);
    expect(mailFileSize()).toBe(beforeDraft);
    await expect(page.getByRole('link', { name: 'Open email log', exact: true })).toHaveAttribute('href', '/admin/email-log');
  } finally {
    await db.collection('users').doc(READER_ID).delete();
    await db.collection('announcement_messages').doc(MESSAGE_ID).delete();
  }
});
