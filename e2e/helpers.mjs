// Shared helpers for the e2e suite (issue #38).
//
// The suite runs entirely against Firebase emulators under
// `firebase emulators:exec` (see package.json `test:e2e`), which exports
// FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST /
// FIREBASE_STORAGE_EMULATOR_HOST into this process automatically. Nothing
// here ever touches a real project or a real inbox: the console email
// provider (functions/src/email/providers/console.cjs) appends one JSON line
// per sent message to E2E_MAIL_FILE, and reading that file is the
// credential-free "inbox" every OTP/invite journey reads.
//
// This deliberately does NOT scrape the emulator's stdout the way
// scripts/dev/{login,invite}-smoke.mjs do. Under `emulators:exec`
// firebase-tools re-prints each captured line with a "> " prefix that it
// ANSI-colorizes whenever it believes the terminal supports color — which it
// does on GitHub Actions but not through a local pipe. That injects
// "\x1b[90m>\x1b[39m " into the middle of the provider's pretty-printed,
// multi-line JSON blob, so JSON.parse throws on every message and the scan
// finds nothing. The suite passed locally and failed in CI for exactly that
// reason. scripts/dev/run-e2e.sh still tees the emulator output to
// E2E_EMULATOR_LOG, but only as a post-mortem debugging aid — no test reads it.
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { pageEditRevision } from 'shared/pageEditing';
import emulatorRun from '../scripts/dev/emulators.cjs';

export const PROJECT_ID = process.env.EVENT_FIREBASE_PROJECT_ID || 'demo-run-of-show';
export const REGION = process.env.EVENT_FIREBASE_REGION || 'us-central1';
const { runAppUrl, runPorts } = emulatorRun;
// Emulator ports for this run (scripts/dev/emulators.cjs).
export const PORTS = runPorts();
export const FUNCTIONS_ORIGIN = `http://127.0.0.1:${PORTS.functions}/${PROJECT_ID}/${REGION}`;
export const AUTH_EMULATOR_HOST = `127.0.0.1:${PORTS.auth}`;
export const APP_BASE_URL = runAppUrl();
export const MAIL_FILE = process.env.E2E_MAIL_FILE || null;

/** One shared Admin SDK app for the whole worker (Playwright forks one Node process per worker). */
export function adminApp() {
  return getApps().find((app) => app.name === '[DEFAULT]') || initializeApp({ projectId: PROJECT_ID });
}

export function adminDb() {
  return getFirestore(adminApp());
}

export function adminAuth() {
  return getAuth(adminApp());
}

/** POST one HTTP function, returning `{ status, body }`. Mirrors scripts/dev/invite-smoke.mjs. */
// The stamps an admin screen sends with a Publish all (#1790): each dirty
// draft's updatedAt in milliseconds, as the database holds it now.
const PUBLISHABLE_COLLECTIONS = ['cmsContent', 'cmsSchedule', 'cmsOrganizations', 'cmsTimeline', 'cmsUpdates', 'cmsPages', 'cmsEvents'];
export async function dirtyDraftStamps() {
  const stamps = {};
  for (const collection of PUBLISHABLE_COLLECTIONS) {
    const snap = await adminDb().collection(`${collection}_drafts`).where('status', '==', 'dirty').get();
    if (!snap.empty) {
      stamps[collection] = Object.fromEntries(snap.docs.map((doc) => [doc.id, doc.get('updatedAt')?.toMillis?.() ?? null]));
    }
  }
  return stamps;
}

// The public records of a site: what a visitor sees counted or drawn. A draft
// and a speaker's public copy belong to the record they come from.
export const SEEDED_RECORDS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp', 'seeded-records.json');
const recordCollection = (collection) => collection.replace(/_(?:drafts|public)$/, '');
export const isPublicRecord = (collection) => ['speakers', ...PUBLISHABLE_COLLECTIONS].includes(recordCollection(collection));
export const recordKey = (docPath) => {
  const [collection, id] = docPath.split('/');
  return `${recordCollection(collection)}/${id}`;
};
export async function publicRecordKeys() {
  const collections = (await adminDb().listCollections()).filter(({ id }) => isPublicRecord(id));
  const lists = await Promise.all(collections.map((collection) => collection.listDocuments()));
  return [...new Set(lists.flat().map((ref) => recordKey(ref.path)))];
}

/** The `expected` a screen that shows this record sends with a delete (#2265), as the database holds it now. */
export async function shownRecord(collection, docId) {
  const [draft, live] = (await adminDb().getAll(
    adminDb().doc(`${collection}_drafts/${docId}`), adminDb().doc(`${collection}/${docId}`),
  )).map((snap) => (snap.exists ? snap.data() : null));
  return { edit: pageEditRevision(draft, live), live: live?.revision ?? null };
}

/**
 * Puts the published content blocks back to the ones the app's build carries,
 * for a spec that measures how the first paint gives way to the live content.
 * Specs in one shard share a site, so an earlier file can have published other
 * text, and the page then moves for a reason the spec does not test.
 *
 * @returns {Promise<() => Promise<void>>} puts back the blocks that were there
 */
export async function setBuiltContent() {
  const { siteContent } = await import(pathToFileURL(path.resolve(process.env.E2E_GENERATED_DIR, 'siteContent.js')).href);
  const blocks = adminDb().collection('cmsContent');
  const replaceAll = async (wanted) => {
    const batch = adminDb().batch();
    for (const { ref } of (await blocks.get()).docs) if (!wanted.has(ref.id)) batch.delete(ref);
    for (const [id, data] of wanted) batch.set(blocks.doc(id), data);
    await batch.commit();
  };
  const saved = new Map((await blocks.get()).docs.map((doc) => [doc.id, doc.data()]));
  await replaceAll(new Map(Object.entries(siteContent)));
  return () => replaceAll(saved);
}

export async function callFunction(name, body, idToken = null) {
  const response = await fetch(`${FUNCTIONS_ORIGIN}/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  return { status: response.status, body: payload };
}

/** An ID token for `uid`, via the Auth emulator's custom-token exchange. */
export async function idTokenFor(uid) {
  const customToken = await adminAuth().createCustomToken(uid);
  const response = await fetch(
    `http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    },
  );
  const payload = await response.json();
  if (!payload.idToken) throw new Error(`could not mint an ID token for ${uid}: ${JSON.stringify(payload)}`);
  return payload.idToken;
}

/** Create (or reuse) an emulator account with a verified address. */
export async function ensureUser(email) {
  try {
    return (await adminAuth().getUserByEmail(email)).uid;
  } catch {
    return (await adminAuth().createUser({ email, emailVerified: true })).uid;
  }
}

/** ID token for the seeded e2e admin (config/bootstrap.adminEmails; see global-setup.mjs). */
export async function adminIdToken() {
  const uid = await ensureUser(ADMIN_EMAIL);
  return idTokenFor(uid);
}

export const ADMIN_EMAIL = 'e2e-admin@example.test';

/**
 * Every message the console email provider has appended to E2E_MAIL_FILE
 * since byte offset `since` — that file IS the recipient's inbox for this
 * run (functions/src/email/providers/console.cjs); an OTP code and an invite
 * token exist nowhere else server-side (one is a scrypt hash, the other a
 * SHA-256 digest), so reading the mail is the only way to obtain either.
 *
 * One JSON object per line, so a record is self-delimiting: unlike the old
 * stdout scrape there is no prefix to strip, no ANSI to trip over, and a
 * trailing partial line (a write still in flight) is simply skipped and
 * re-read whole on the next poll.
 *
 * @param {number} since byte offset to start reading from — sliced as
 *   BYTES then decoded, since mail bodies contain multibyte characters (the
 *   em dash in the OTP copy) that a string-offset slice could split.
 * @returns {object[]} parsed messages, oldest first
 */
function readMailSince(since) {
  if (!MAIL_FILE) throw new Error('E2E_MAIL_FILE is not set — see scripts/dev/run-e2e.sh');
  const buffer = fs.existsSync(MAIL_FILE) ? fs.readFileSync(MAIL_FILE) : Buffer.alloc(0);
  const text = buffer.subarray(since).toString('utf8');
  const mails = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      mails.push(JSON.parse(line));
    } catch {
      // A trailing line still being written; the next poll re-reads it whole.
    }
  }
  return mails;
}

/**
 * Fail loudly, immediately, when the captured-mail file itself is the
 * problem — rather than letting a mail scan poll a file that will never
 * receive content for its whole timeout and surface as an opaque "the OTP
 * code was captured" assertion failure. run-e2e.sh truncates E2E_MAIL_FILE
 * into existence before Playwright starts, so by the time any spec runs the
 * file is always there (empty at worst). Still missing after this grace
 * window means exactly one thing: something invoked `firebase
 * emulators:exec` / `playwright test` OUTSIDE scripts/dev/run-e2e.sh, so
 * E2E_MAIL_FILE was never created or never reached the functions emulator.
 *
 * @param {number} graceMs how long to tolerate the file not existing yet
 */
async function assertMailFileIsWired(graceMs = 5000) {
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(MAIL_FILE)) return;
    await sleep(250);
  }
  throw new Error(
    `E2E_MAIL_FILE (${MAIL_FILE}) does not exist. A mail scan cannot ever find anything in a ` +
    'file that was never written — the e2e suite must run through scripts/dev/run-e2e.sh ' +
    '(npm run test:e2e / the ci.yml e2e job), which creates this file and exports its path to ' +
    '`firebase emulators:exec` so the console email provider appends every sent message to it. ' +
    'Invoking `playwright test` directly, or wrapping `firebase emulators:exec` some other way, ' +
    'never creates it.',
  );
}

/**
 * Poll the captured-mail file until `extract` finds something in mail sent
 * to `email` since byte offset `since`, or time out.
 *
 * @param {number} since @param {string} email
 * @param {(mail: object) => string|null} extract
 * @param {number} timeoutMs
 */
async function waitForMail(since, email, extract, timeoutMs = 30000) {
  await assertMailFileIsWired();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const mails = readMailSince(since).filter((m) => m.to === email);
    for (let i = mails.length - 1; i >= 0; i -= 1) {
      const found = extract(mails[i]);
      if (found) return found;
    }
    await sleep(300);
  }
  // Loud by construction: name what DID arrive, so the next reader can tell
  // "no mail at all was sent" (a real app/wiring failure) apart from "mail
  // arrived but not for this recipient, or without the field we wanted"
  // (a test-data or template problem) without re-running anything.
  const seen = readMailSince(since);
  const summary = seen.length
    ? seen.map((m) => `${m.to} <${m.tag || 'no tag'}>`).join(', ')
    : '(none)';
  throw new Error(
    `timed out after ${timeoutMs}ms waiting for mail to ${email} in ${MAIL_FILE}. `
    + `Messages appended since offset ${since}: ${summary}. `
    + 'If that list is empty the functions emulator sent no mail at all — check that '
    + 'E2E_MAIL_FILE reached it (scripts/dev/run-e2e.sh exports it) and that the console '
    + 'email provider is selected. e2e/.tmp/emulator.log has the full emulator output.',
  );
}

/** The newest mail with this template tag sent to `email` since `since`. */
export function waitForTaggedMail(since, email, tag, timeoutMs) {
  return waitForMail(since, email, (mail) => (mail.tag === tag ? mail : null), timeoutMs);
}

/** Every captured mail with this template tag sent to `email` since `since`. */
export function taggedMailSince(since, email, tag) {
  return readMailSince(since).filter((mail) => mail.to === email && mail.tag === tag);
}

/** Current size of the captured-mail file, to bound a later mail wait. */
export function mailFileSize() {
  if (!MAIL_FILE) return 0;
  return fs.existsSync(MAIL_FILE) ? fs.statSync(MAIL_FILE).size : 0;
}

/** The six-digit sign-in code most recently emailed to `email`. */
export function waitForOtpCode(since, email, timeoutMs) {
  return waitForMail(since, email, (mail) => {
    if (mail.tag !== 'auth.otp' || typeof mail.text !== 'string') return null;
    // Account creation can send ticket mail after the OTP. Read the code
    // from the OTP's required plain-text body; HTML also has color values.
    const match = mail.text.match(/\b(\d{6})\b/);
    return match ? match[1] : null;
  }, timeoutMs);
}

/** The speaker-invite accept URL's token most recently emailed to `email`. */
export function waitForInviteToken(since, email, timeoutMs) {
  return waitForMail(since, email, (mail) => {
    const match = `${mail.text || ''} ${mail.html || ''}`.match(/\/speaker\/accept\?token=([0-9a-f]{64})/);
    return match ? match[1] : null;
  }, timeoutMs);
}

/** Empty the emulator's sign-in rate-limit buckets (auth_rate_limits). */
export async function clearSignInRateLimits() {
  const snap = await adminDb().collection('auth_rate_limits').get();
  await Promise.all(snap.docs.map((doc) => doc.ref.delete()));
}

/**
 * Sign `email` in through the real sign-in page: request a code, read it from
 * the captured mail, and submit it. Sending the code writes a `sent_emails`
 * row, which the email log spec reads back. A new user can go straight to
 * /profile, so this waits only for the page to leave /signin rather than
 * racing that redirect for a brief intermediate home route.
 */
export async function signIn(page, email) {
  // The server allows five sign-in codes per address per 15 minutes
  // (functions/src/auth/challenges.cjs). The whole suite signs the seeded
  // operator in more often than that, so the last spec to do so was
  // refused a code. Each sign-in here starts from an empty window, as a
  // person signing in once would; no spec tests the limit itself.
  await clearSignInRateLimits();
  const since = mailFileSize();
  await page.goto('/signin', { waitUntil: 'domcontentloaded' });
  await page.locator('#signin-email').fill(email);
  await page.getByRole('button', { name: /email me a code/i }).click();
  await expect(page.locator('#signin-code')).toBeVisible();
  await page.locator('#signin-code').fill(await waitForOtpCode(since, email, 30_000));
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await page.waitForURL((url) => url.pathname !== '/signin', { waitUntil: 'domcontentloaded' });
}

// An attendee's record opens in a side panel from its row on the Attendees
// list. The row's first button is the opener; its other buttons are row
// actions.
export async function openAttendeeRecord(page, name) {
  await page.getByLabel('Search attendees', { exact: true }).fill(name);
  await page.getByRole('table', { name: 'Attendees' }).getByRole('row').filter({ hasText: name })
    .getByRole('button').first().click();
}

/**
 * Opens an admin page and ends the first-visit tour there. A record that
 * opens in a side panel covers the tour, so a test ends it on a page with
 * no panel first. The tour renders with the admin shell, so the check
 * waits for the page title before it looks.
 */
export async function endTourAt(page, path) {
  await page.goto(path);
  await expect(page.locator('#admin-content h1').first()).toBeVisible();
  const tour = page.getByRole('button', { name: 'End tour', exact: true });
  if (await tour.isVisible()) await tour.click();
}

// The admin rail folds its groups (issue #477): only the group that holds
// the current page opens by itself. A spec that reaches a link in another
// group opens every group head first, the way a reader would.
export async function openAdminGroups(page) {
  const closed = page.locator('.admin-docket-group-toggle[aria-expanded="false"]:visible');
  while (await closed.count()) {
    await closed.first().click();
  }
}

/** The words of a heading that stand on more than one line. */
export const brokenWords = (heading) => heading.evaluate((node) => {
  const text = node.firstChild;
  return [...text.data.matchAll(/[^\s-]+/g)].filter(({ 0: word, index }) => {
    const range = globalThis.document.createRange();
    range.setStart(text, index);
    range.setEnd(text, index + word.length);
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1;
  }).map(([word]) => word);
});
