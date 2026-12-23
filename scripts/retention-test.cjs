#!/usr/bin/env node
'use strict';

/**
 * Drives the live test of the conference deletion (#675) on the test site
 * er-test-org, from the retention-test job in deploy.yml. DELETE this file,
 * its test and that job when the test has passed.
 *
 * It deletes no attendee itself. The deployed hourly job sends the emails and
 * deletes. This script only moves the stored dates, so that the job finds
 * each step due today and not in a year.
 *
 *   node scripts/retention-test.cjs <command>                 says what it would do, changes nothing
 *   node scripts/retention-test.cjs <command> --site <site>   does it
 *
 * LIMITS. It works on one project, by the hash of its id, as Google and the
 * database name it. There is no override. Every Owner must be the site's own
 * test mailbox, because the job emails each one. The log is public, so it gets
 * counts and dates, and no address, person or project id.
 *
 * The test people are three accounts that `test-account` made before `seed`,
 * with the address tags in PEOPLE.
 */

const crypto = require('node:crypto');
const { initFirebase } = require('./lib/firebase-init.cjs');
const { conferenceEnd } = require('../packages/shared/src/config/dataDeletion.cjs');
const { NOTICES, CONFERENCE, ENDED, ownersOf } = require('../functions/src/maintenance/deletionNotices.cjs');
const { internals: { COLLECTIONS } } = require('../functions/src/maintenance/retention.cjs');

const PROJECT_SHA256 = 'd7f49f8f12ffd6926cb9ccc500c1a941ab5adaf403dcc1e457a1e3ffa486778a';
const SITE = 'er-test-org';
const ZONE = 'America/New_York';
const DAY = 86_400_000;
const PEOPLE = Object.freeze({ ada: '+deletion-ada@', bo: '+deletion-bo@', cy: '+deletion-cy@' });
/** What the account needs. The run stops when one is missing. */
const PERMISSIONS = Object.freeze([
  'datastore.entities.create', 'datastore.entities.delete', 'datastore.entities.get', 'datastore.entities.list', 'datastore.entities.update',
  'storage.objects.create', 'storage.objects.list', 'cloudscheduler.jobs.list', 'cloudscheduler.jobs.run',
]);

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const eventRef = (db) => db.collection('config').doc('event');
const bootstrapRef = (db) => db.collection('config').doc('bootstrap');
const recordRef = (db) => db.collection(NOTICES).doc(CONFERENCE);
const { FieldValue } = require('firebase-admin/firestore');

async function google(token, method, url, json) {
  const res = await fetch(url, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(json ? { body: JSON.stringify(json) } : {}),
  });
  // The address holds the project id, so the message has only the host.
  if (!res.ok) throw new Error(`${method} ${new URL(url).host} answered ${res.status}`);
  return res.json();
}

/** The one project, by its exact id, as Google and the database name it. */
async function connect({ env, firebase, expected }) {
  const projectId = env.EVENT_FIREBASE_PROJECT_ID || '';
  if (sha256(projectId) !== expected) throw new Error('refused: this is not the test project');
  const { db, bucket } = firebase ?? initFirebase({ env });
  if (sha256(db.projectId) !== expected) throw new Error('refused: the database is of another project');
  if (env.FIRESTORE_EMULATOR_HOST) return { db, bucket, projectId, token: null };
  const { applicationDefault } = require('firebase-admin/app');
  const token = (await applicationDefault().getAccessToken()).access_token;
  const address = `https://cloudresourcemanager.googleapis.com/v1/projects/${projectId}`;
  if (sha256((await google(token, 'GET', address)).projectId ?? '') !== expected) throw new Error('refused: Google names another project');
  const { permissions = [] } = await google(token, 'POST', `${address}:testIamPermissions`, { permissions: PERMISSIONS });
  const missing = PERMISSIONS.filter((name) => !permissions.includes(name));
  if (missing.length > 0) throw new Error(`stopped: the account lacks ${missing.join(', ')}. Add no role. Tell the coordinator`);
  return { db, bucket, projectId, token };
}

async function counts({ db, bucket, token }) {
  const lines = [];
  for (const name of Object.keys(COLLECTIONS).filter((entry) => !entry.includes('*')).sort()) {
    const { count } = (await db.collection(name).count().get()).data();
    if (count > 0) lines.push(`  ${name}: ${count}`);
  }
  const orders = await db.collection('ticket_orders').get();
  lines.push(`  orders without names: ${orders.docs.filter((doc) => doc.data().namesDeletedAt).length} of ${orders.size}`);
  lines.push(`  test people with a record: ${Object.keys(await people(db)).join(', ') || 'none'}`);
  if (token) lines.push(`  profile photos: ${(await bucket().getFiles({ prefix: 'profile-photos/' }))[0].length}`);
  const { endsAt, firstNoticeAt, secondNoticeAt, deleteAfter, startedAt, deletedAt, waiting, counts: found } = (await recordRef(db).get()).data() ?? {};
  lines.push(`  deletion record: ${JSON.stringify({ endsAt, firstNoticeAt, secondNoticeAt, deleteAfter, startedAt, deletedAt, waiting, found })}`);
  const alerts = await db.collection('system_errors').where('kind', '==', 'data-retention-waiting').get();
  for (const doc of alerts.docs) lines.push(`  alert ${doc.data().step}: ${doc.data().resolved ? 'closed' : 'open'}`);
  return lines.join('\n');
}

/** The test people that have a record now, by their short name. */
async function people(db) {
  const { docs } = await db.collection('users').get();
  return Object.fromEntries(Object.entries(PEOPLE).flatMap(([id, tag]) => {
    const found = docs.find((doc) => String(doc.data().email ?? '').includes(tag));
    return found ? [[id, { uid: found.id, email: found.data().email, name: `Test ${id}` }]] : [];
  }));
}

async function requireTestOwners(db) {
  const owners = ownersOf((await bootstrapRef(db).get()).data());
  if (owners.length === 0) throw new Error('the site has no Owner');
  if (!owners.every((email) => email.split('@')[0].includes(`+${SITE}`))) throw new Error('refused: an Owner of the site is not its test mailbox');
  return owners;
}

/** The same mailbox under a second tag. */
const lateOwnerOf = (owners) => owners.find((email) => !email.includes('-late@')).replace('@', '-late@');

/** Make the event a conference that ended a year ago, on a read-only site, so no other email leaves. */
async function setEvent(db, { since }) {
  const days = [{ date: new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(Date.now() - 367 * DAY)) }];
  const { endsAt } = conferenceEnd({ days, timezone: ZONE });
  await eventRef(db).update({
    days, timezone: ZONE, historicalDemo: true,
    conferenceDeletionSince: since === null ? FieldValue.delete() : new Date(Date.parse(endsAt) + since * DAY).toISOString(),
  });
  return endsAt;
}

/** A record that says: both emails reached every Owner, and the date has come. */
async function setDue(db, endsAt) {
  const told = (await requireTestOwners(db)).map((email) => sha256(email).slice(0, 16));
  const past = new Date(Date.now() - DAY).toISOString();
  await recordRef(db).set({ endsAt, told, firstNoticeAt: past, secondNoticeAt: past, deleteAfter: past });
}

async function requireSecondNotice(db) {
  if (!(await recordRef(db).get()).data()?.secondNoticeAt) throw new Error('the job has not sent the second email yet');
}
const dateHasCome = (db) => recordRef(db).update({ deleteAfter: new Date(Date.now() - DAY).toISOString() });

async function seed({ db, bucket, token }) {
  const found = await people(db);
  const { ada, bo, cy } = found;
  if (!ada || !bo || !cy) throw new Error(`make the test accounts first. Found: ${Object.keys(found).join(', ') || 'none'}`);
  await setEvent(db, { since: null });
  const at = new Date();
  const order = (id, person, extra) => ({
    id, status: 'paid', provider: 'deletion-test', purchaserUid: person.uid, purchaserEmail: person.email, purchaserName: person.name, totalAmount: 5000, currency: 'usd',
    stripePaymentIntentId: `pi_${id}`, ticketIds: [`${id}-0`], refunds: [], disputes: [],
    seats: [{ externalId: `${id}-0`, ticketClass: 'General', name: person.name, email: person.email }], createdAt: at, updatedAt: at, ...extra,
  });
  const ticket = (id, orderId, person) => ({
    externalId: id, orderId, provider: 'deletion-test', ticketClass: 'General', status: 'valid', quantity: 1, email: person.email, firstName: 'Test', lastName: person.name, claimedByUid: person.uid,
  });
  const photo = (person) => `profile-photos/${person.uid}/deletion-test/photo.png`;
  const batch = db.batch();
  for (const person of [ada, bo, cy]) {
    batch.update(db.collection('users').doc(person.uid), { displayName: person.name, photoPath: photo(person), ...(person === cy ? { speakerId: 'deletion-test-speaker' } : {}) });
  }
  const docs = {
    'speakers/deletion-test-speaker': { firstName: 'Test', lastName: 'Speaker', email: cy.email, uid: cy.uid, status: 'confirmed', visible: false },
    [`users/${ada.uid}/bookmarks/deletion-test`]: { at },
    'ticket_orders/deletion-test-settled': order('deletion-test-settled', ada),
    'ticket_orders/deletion-test-disputed': order('deletion-test-disputed', bo, { disputes: [{ id: 'dp_test', status: 'under_review' }] }),
    'tickets/deletion-test-settled-0': ticket('deletion-test-settled-0', 'deletion-test-settled', ada),
    'tickets/deletion-test-disputed-0': ticket('deletion-test-disputed-0', 'deletion-test-disputed', bo),
    'ticket_answers/deletion-test-settled-0': { uid: ada.uid, answers: { organization: 'Test newsroom' } },
    'contact_messages/deletion-test': { name: ada.name, email: ada.email, message: 'Test message', status: 'new', createdAt: at },
    'session_pitches/deletion-test': { email: bo.email, title: 'Test pitch', description: 'Test', status: 'new', createdAt: at },
  };
  for (const [name, data] of Object.entries(docs)) batch.set(db.doc(name), data);
  await batch.commit();
  if (!token) return;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  for (const person of [ada, bo, cy]) await bucket().file(photo(person)).save(png, { resumable: false, contentType: 'image/png' });
}

/** Start the deployed hourly job now. */
async function runJob({ projectId, token }, region) {
  const jobs = `https://cloudscheduler.googleapis.com/v1/projects/${projectId}/locations/${region}/jobs`;
  const { jobs: found = [] } = await google(token, 'GET', `${jobs}?pageSize=100`);
  const [job, ...more] = found.filter(({ name }) => /runScheduledReminders/i.test(name));
  if (!job || more.length > 0) throw new Error('the hourly job was not found');
  await google(token, 'POST', `https://cloudscheduler.googleapis.com/v1/${job.name}:run`, {});
}

/** After the proof: take away the records of the test, and the two orders and the speaker that the deletion keeps. */
async function cleanup({ db }) {
  const { deletedAt } = (await recordRef(db).get()).data() ?? {};
  if (!deletedAt) throw new Error('the deletion has not finished yet');
  for (const name of ['speakers', 'speakers_public', 'ticket_orders', 'tickets', 'ticket_answers', 'contact_messages', 'session_pitches']) {
    for (const ref of await db.collection(name).listDocuments()) if (ref.id.startsWith('deletion-test')) await db.recursiveDelete(ref);
  }
  for (const { uid } of Object.values(await people(db))) {
    await db.recursiveDelete(db.collection('users').doc(uid));
    await db.collection('users_public').doc(uid).delete();
  }
  const late = lateOwnerOf(await requireTestOwners(db));
  // Last and in one write, so a cleanup that failed before it can run again. The site had no event days and none of these settings before the test.
  const batch = db.batch();
  for (const id of [CONFERENCE, ENDED]) batch.delete(db.collection(NOTICES).doc(id));
  batch.update(bootstrapRef(db), { adminEmails: FieldValue.arrayRemove(late) });
  batch.update(eventRef(db), Object.fromEntries(['days', 'conferenceDeletionSince', 'accountsDeletedOn', 'historicalDemo'].map((field) => [field, FieldValue.delete()])));
  await batch.commit();
}

/** Each command: what it does, in one line for the log, and the work. */
const COMMANDS = Object.freeze({
  counts: ['only counts', async () => {}],
  seed: ['makes the site read-only with an event that ended a year ago, and adds two orders, two tickets and three photos to the three test accounts', seed],
  'guard-off': ['makes everything due, with the switch off. The job must delete nothing', async ({ db }) => setDue(db, await setEvent(db, { since: null }))],
  'guard-before': ['makes everything due, for an event that ended before the switch was on. The job must delete nothing', async ({ db }) => setDue(db, await setEvent(db, { since: 1 }))],
  'guard-two': ['makes everything due, with an earlier event on the site. The job must delete nothing and open one alert', async ({ db }) => {
    // The earlier end first, so there is no moment without the guard.
    await db.collection(NOTICES).doc(ENDED).set({ endsAt: new Date(Date.now() - 800 * DAY).toISOString() });
    await setDue(db, await setEvent(db, { since: -30 }));
  }],
  first: ['makes the first email due', async ({ db }) => {
    await recordRef(db).delete();
    await db.collection(NOTICES).doc(ENDED).delete();
    await setEvent(db, { since: -30 });
  }],
  second: ['makes the second email due', async ({ db }) => {
    if (!(await recordRef(db).get()).data()?.firstNoticeAt) throw new Error('the job has not sent the first email yet');
    await recordRef(db).update({ deleteAfter: new Date(Date.now() + 6 * DAY).toISOString() });
  }],
  'late-owner': ['adds a second Owner on the day of the deletion. The job must email that Owner and delete nothing', async ({ db }) => {
    await requireSecondNotice(db);
    await bootstrapRef(db).update({ adminEmails: FieldValue.arrayUnion(lateOwnerOf(await requireTestOwners(db))) });
    await dateHasCome(db);
  }],
  delete: ['makes the deletion due. THE NEXT JOB RUN DELETES ALL ATTENDEE DATA OF THIS SITE', async ({ db }) => {
    await requireSecondNotice(db);
    await dateHasCome(db);
  }],
  settle: ['ends the dispute, so the next job run deletes the names on the last order', ({ db }) => db.doc('ticket_orders/deletion-test-disputed').update({ disputes: [{ id: 'dp_test', status: 'lost' }] })],
  job: ['starts the hourly job now', (site) => runJob(site, process.env.EVENT_FIREBASE_REGION || 'us-central1')],
  cleanup: ['deletes what the test left, after a finished deletion', cleanup],
});

/** The options are for the emulator test. The command line cannot set them. */
async function main(argv = process.argv.slice(2), { env = process.env, log = console.log, firebase = null, expected = PROJECT_SHA256 } = {}) {
  const [command, flag, typed] = argv;
  const real = argv.length === 3 && flag === '--site';
  if (!Object.hasOwn(COMMANDS, command) || !(argv.length === 1 || real)) throw new Error(`choose one of: ${Object.keys(COMMANDS).join(', ')}`);
  if (real && typed !== SITE) throw new Error('stopped: that is not the site name');
  const site = await connect({ env, firebase, expected });
  await requireTestOwners(site.db);
  const [says, work] = COMMANDS[command];
  log(`${command}: ${says}\nbefore:\n${await counts(site)}`);
  if (!real) return log('Nothing was changed.');
  await work(site);
  return log(`after:\n${await counts(site)}`);
}

/** A message for the public log. */
const safe = (err, env = process.env) => String(err?.message || err).replaceAll(env.EVENT_FIREBASE_PROJECT_ID || '\0', '<project>').replace(/[^\s"']+@[^\s"']+/g, '<address>');

if (require.main === module) main().then(() => process.exit(0), (err) => { console.error(safe(err)); process.exit(1); });
module.exports = { COMMANDS, PROJECT_SHA256, SITE, main, safe };
