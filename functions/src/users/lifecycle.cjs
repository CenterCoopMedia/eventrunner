'use strict';

/**
 * Account lifecycle for `users/{uid}` (issue #17).
 *
 *   onUserCreated           auth onCreate — seeds the account document with
 *                           the server-owned defaults: registrationStatus
 *                           'pending' (the only entry state in the §3.4
 *                           table), speakerId null, and the default
 *                           profile visibility. Then it sends the
 *                           `account.welcome` email once (ADR 0001, decision 7).
 *   syncSiteTeamRoles       config/bootstrap onWrite — keeps each account's
 *                           `role` in step with the Owner and Editor lists.
 *   onUserDeleted         auth onDelete — removes the account document, so
 *                           a deleted sign-in does not leave an unreachable
 *                           profile or a public schedule behind.
 *   maintainProfileComplete users onWrite — recomputes the derived
 *                           `profileComplete` flag.
 *
 * `users` is `allow create: if false` for clients (firestore.rules): the
 * account document is created here, on the server, so no client can hand
 * itself a registrationStatus or a speakerId at creation time. The profile
 * setup flow in apps/web *updates* this document; it never creates it.
 *
 * The auth trigger is the one hook both sign-in paths share — Google popup
 * sign-in never reaches a function of ours, so seeding from the OTP
 * handler would leave Google accounts without a document.
 */

const {
  DEFAULT_PROFILE_VISIBILITY,
  isProfileComplete,
} = require('shared/profile');

const { checkDemoWrites, checkAccountsOpen, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { eventPageUrl } = require('../core/config.cjs');
const { listedOnTeam, listedViewers } = require('../core/auth.cjs');
const { REPRESENTATIVES, EDIT_REQUESTS, waitingGrantRefs } = require('../cms/representativeGrants.cjs');

const USERS = 'users';
const USERS_PUBLIC = 'users_public';
const SCHEDULE_SHARES = 'schedule_shares';
const CALENDAR_ADDRESSES = 'calendar_addresses';
const SITE_TEAM = 'site_team';
// Firestore's limit on the values of one `in` filter.
const IN_FILTER_LIMIT = 30;

/**
 * The account role for an address (issue #1850). An Owner, an Editor or a
 * viewer listed on config/bootstrap (end times ignored, as for the welcome
 * email) is 'site_team': they sign in to run the site, so the attendee list and
 * the event stats leave them out. Everyone else is 'attendee'.
 *
 * @param {object|null} bootstrap the config/bootstrap document
 * @param {string|null|undefined} email
 * @returns {'site_team'|'attendee'}
 */
function accountRole(bootstrap, email) {
  return listedOnTeam(bootstrap, email) ? SITE_TEAM : 'attendee';
}

/**
 * The server-owned shape of a brand-new account.
 * Pure — no db, no clock beyond the injected `now`.
 *
 * @param {{ uid: string, email?: string|null, displayName?: string|null }} authUser
 * @param {Date} now
 * @param {object|null} bootstrap the config/bootstrap document, for the role
 * @returns {object} the users/{uid} document
 */
function buildNewUserDoc(authUser, now, bootstrap) {
  const email = typeof authUser?.email === 'string' ? authUser.email.trim().toLowerCase() : null;
  const displayName = typeof authUser?.displayName === 'string' ? authUser.displayName.trim() : '';
  return {
    uid: authUser.uid,
    email,
    // Seeded from the identity provider when it supplied one, so a Google
    // sign-in lands with a usable name; the owner can change it in the
    // profile flow. Never guessed from the email local part.
    displayName,
    pronouns: '',
    bio: '',
    organization: '',
    jobTitle: '',
    photoPath: null,
    socialHandles: {},
    badges: [],
    profileVisibility: DEFAULT_PROFILE_VISIBILITY,
    profileComplete: false,
    // Server-owned from here down: the client rules deny every
    // one of these fields on self-update.
    registrationStatus: 'pending',
    approvalSource: null,
    speakerId: null,
    role: accountRole(bootstrap, email),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Create `users/{uid}` unless it exists. Both account creators call this:
 * the auth trigger below and the organizer's ticket path
 * (ticketing/registration.cjs createUserFromTicket). The role comes from
 * config/bootstrap read in the same transaction, so an access change that
 * commits first is seen here, and one that commits later reaches this
 * account through syncSiteTeamRoles. An existing document always wins: it
 * may already carry an approval. After the site deleted its attendee
 * accounts it creates one only for the team; the check is in the transaction,
 * so a call that began before the deletion cannot bring a person back.
 *
 * @returns {Promise<{ created: boolean, reason?: string }>}
 */
async function createAccount({ db, authUser, now }) {
  const ref = db.collection(USERS).doc(authUser.uid);
  const bootstrapRef = db.collection('config').doc('bootstrap');
  return db.runTransaction(async (tx) => {
    const [account, bootstrap, open] = await Promise.all([tx.get(ref), tx.get(bootstrapRef), checkAccountsOpen({ db, transaction: tx })]);
    if (account.exists) return { created: false };
    const user = buildNewUserDoc(authUser, now, bootstrap.exists ? bootstrap.data() : null);
    if (!open.ok && user.role !== SITE_TEAM) return { created: false, reason: open.code };
    tx.create(ref, user);
    return { created: true };
  });
}

/**
 * Bring every account whose role disagrees with config/bootstrap into line:
 * accounts marked 'site_team' whose address is no longer listed, and
 * accounts of listed addresses not yet marked. Each change re-reads
 * config/bootstrap in its own transaction, so a run that overlaps a later
 * access change cannot write a stale role. Idempotent; the trigger retries.
 *
 * @returns {Promise<{ updated: number }>}
 */
async function syncSiteTeamRoles({ db }) {
  const bootstrapRef = db.collection('config').doc('bootstrap');
  const snap = await bootstrapRef.get();
  const bootstrap = snap.exists ? snap.data() : null;
  const listed = [...new Set([bootstrap?.adminEmails, bootstrap?.staffEmails, listedViewers(bootstrap)]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .filter((email) => typeof email === 'string' && email.trim())
    .map((email) => email.trim().toLowerCase()))];
  const refs = new Map();
  for (const doc of (await db.collection(USERS).where('role', '==', SITE_TEAM).get()).docs) refs.set(doc.id, doc.ref);
  for (let index = 0; index < listed.length; index += IN_FILTER_LIMIT) {
    const chunk = listed.slice(index, index + IN_FILTER_LIMIT);
    for (const doc of (await db.collection(USERS).where('email', 'in', chunk).get()).docs) refs.set(doc.id, doc.ref);
  }
  let updated = 0;
  for (const ref of refs.values()) {
    const changed = await db.runTransaction(async (tx) => {
      const [account, current] = await Promise.all([tx.get(ref), tx.get(bootstrapRef)]);
      if (!account.exists) return false;
      const role = accountRole(current.exists ? current.data() : null, account.data().email);
      if (account.data().role === role) return false;
      tx.update(ref, { role });
      return true;
    });
    if (changed) updated += 1;
  }
  return { updated };
}

/**
 * The welcome email (ADR 0001, decision 7): once per account, through the
 * one send path. The `welcome:{uid}` claim makes a repeat delivery send
 * nothing. Never throws: the account document is already written, and a
 * retry for a lost email would only repeat the trigger. Staff can send a failed
 * one again from the Email log (email/resend.cjs).
 *
 * @returns {Promise<{ sent: boolean, reason: string }>}
 */
async function sendWelcomeEmail({ db, sendEmail, getConfig, uid, email, displayName, now, log }) {
  if (!email) return { sent: false, reason: 'no-email' };
  try {
    const { renderAttendeeTemplate, attendeeBodyLanguage, attendeeUrl, greetingName } = require('../email/attendeeTemplates.cjs');
    const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
    const { loadTemplate } = require('../email/templates.cjs');
    const { transactionalStream } = require('../email/stream.cjs');
    const { loadBootstrap } = require('../core/auth.cjs');
    // Whoever runs the site is not welcomed to it: an Owner or an Editor
    // gets no welcome, as with the ticket prompt (ticketing/registrationPrompt.cjs).
    if (listedOnTeam(await loadBootstrap({ db }), email)) return { sent: false, reason: 'site-team' };
    // No welcome while the coming-soon page shows, before launch or after an
    // admin closes the site again (cms/launch.cjs): the same rule both times.
    // A skipped welcome is not sent later when the site opens.
    const { isComingSoon } = require('../cms/launch.cjs');
    if (await isComingSoon({ db, log })) return { sent: false, reason: 'coming-soon' };
    const config = await getConfig();
    const profileUrl = eventPageUrl(config, '/profile');
    // login_url is the required token; without a site address it is empty.
    if (!profileUrl) return { sent: false, reason: 'no-site-url' };
    // Never on the announcement stream (issue #330).
    const channel = transactionalStream(config);
    if (!channel.ok) return { sent: false, reason: 'transactional-stream' };
    const { template, override } = await loadTemplate({ db, id: 'account.welcome', now: () => now().getTime() });
    // A new account has saved no language yet, so it gets the event default.
    const language = attendeeLanguage(null, config?.event);
    const rendered = renderAttendeeTemplate({
      template, override, config, now, language,
      tokenValues: { first_name: greetingName(displayName, attendeeBodyLanguage({ template, override, language })), profile_url: attendeeUrl(profileUrl, language) },
    });
    if (rendered.usedFallback) log.warn('account.welcome used the shipped wording', { reason: 'invalid-template-override' });
    const result = await sendEmail({
      to: email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      tag: 'account.welcome',
      source: 'account-welcome',
      onceKey: `welcome:${uid}`,
      storeRendered: rendered.storeRendered,
      hasLegalFooterHtml: rendered.hasLegalFooterHtml,
      hasLegalFooterText: rendered.hasLegalFooterText,
      ...(channel.stream ? { messageStream: channel.stream } : {}),
    });
    // The send boundary checks the demo policy again; its refusal is a skip.
    if (result?.error === 'read-only-demo') return { sent: false, reason: 'read-only-demo' };
    if (result?.status !== 'sent') {
      log.error('account.welcome email was not sent', { uid, error: result?.error ?? null });
      return { sent: false, reason: 'send-failed' };
    }
    return { sent: true, reason: result.skipped ? 'already-sent' : 'sent' };
  } catch (err) {
    log.error('account.welcome email failed', { uid, error: String(err?.message || err) });
    return { sent: false, reason: 'error' };
  }
}

/**
 * Core of the auth onCreate trigger.
 *
 * createAccount never overwrites: if a document already exists for the
 * uid (a retried trigger delivery, or an account re-created against a
 * hand-seeded document) the existing record — which may already carry an
 * approval — wins over a fresh `pending` default.
 *
 * Then the welcome email, when `sendEmail` is given. It goes in both cases:
 * the ticket path (createUserFromTicket) can write the document before
 * this trigger runs, and the send-once key stops a second email.
 *
 * @param {{ db: object, auth?: { deleteUser: Function }, now?: () => Date, log?: { error: Function, warn?: Function },
 *           sendEmail?: Function, getConfig?: () => Promise<object> }} deps
 * @returns {(authUser: { uid: string, email?: string|null, displayName?: string|null })
 *   => Promise<{ created: boolean }>}
 */
function createOnUserCreated({ db, auth, now = () => new Date(), log = console, sendEmail = null, getConfig = null }) {
  return async function onUserCreated(authUser) {
    if (!authUser || typeof authUser.uid !== 'string' || authUser.uid.length === 0) {
      log.error('onUserCreated called without a uid');
      return { created: false };
    }
    // Google makes the identity by itself, also after the site deleted its
    // attendee accounts (issue #675). Then it goes again, unless the person
    // is on the site's team. onUserDeleted clears anything it left. A record
    // that exists means this delivery is late: a speaker's account stays.
    if (!(await checkAccountsOpen({ db })).ok) {
      const bootstrap = (await db.collection('config').doc('bootstrap').get()).data() ?? null;
      if (!listedOnTeam(bootstrap, authUser.email)) {
        const user = (await db.collection(USERS).doc(authUser.uid).get()).data();
        if (!user || !require('./records.cjs').refusalFor({ bootstrap, user })) {
          await auth.deleteUser(authUser.uid).catch((err) => { if (err?.code !== 'auth/user-not-found') throw err; });
        }
        return { created: false, reason: 'accounts-deleted' };
      }
    }
    // Auth onCreate runs after the identity exists (including Google sign-in).
    // Suppress our account record and downstream signup work, not the identity.
    const policy = await checkDemoWrites({ db });
    throwIfDemoPolicyUnavailable(policy);
    if (!policy.ok) return { created: false, reason: policy.code };

    const { created, reason } = await createAccount({ db, authUser, now: now() });
    if (reason) return { created, reason };
    if (sendEmail && getConfig) {
      // The normalized address and name the account document stores.
      const { email, displayName } = buildNewUserDoc(authUser, now(), null);
      await sendWelcomeEmail({
        db, sendEmail, getConfig, uid: authUser.uid, email, displayName, now, log,
      });
    }
    return { created };
  };
}

/**
 * Remove a deleted account's organization representative access (issue
 * #334). deleteAttendee clears both stores itself, but an account deleted
 * straight from Firebase Auth reaches only this trigger. The grant goes
 * first, so no new edit can be queued under the account; then every edit
 * this account sent and nobody has reviewed. The query runs in a
 * transaction, so an edit another representative sent in the meantime is
 * read as theirs and kept. Idempotent, so a retried delivery is safe.
 * A grant that waits for one of the account's addresses goes too (issue
 * #1780), or a new account with that address would get the access. One that
 * staff added after `deletedAt` stays: this trigger can run late.
 */
async function removeRepresentativeAccess({ db, uid, emails, deletedAt }) {
  for (const ref of waitingGrantRefs(db, emails)) {
    await db.runTransaction(async (tx) => {
      const waiting = await tx.get(ref);
      const grantedAt = waiting.data()?.grantedAt;
      if (waiting.exists && !(new Date(grantedAt?.toMillis?.() ?? grantedAt) > deletedAt)) tx.delete(ref);
    });
  }
  const grantRef = db.collection(REPRESENTATIVES).doc(uid);
  if ((await grantRef.get()).exists) await grantRef.delete();
  await db.runTransaction(async (tx) => {
    const sent = await tx.get(db.collection(EDIT_REQUESTS).where('submittedByUid', '==', uid));
    for (const request of sent.docs) tx.delete(request.ref);
  });
}

/**
 * Core of the auth onDelete trigger.
 *
 * A deleted Firebase Auth account whose `users/{uid}` document survives is
 * a profile nobody can sign in to, edit, or remove — and its `users_public`
 * projection stays readable in the directory forever. Deleting the account
 * document and both public projections are removed directly. Cleanup does
 * not depend on downstream trigger delivery; retries also remove projections
 * when the account document is already absent.
 * Organization representative access goes in either case (issue #334).
 *
 * @param {{ db: object, log?: { error: Function } }} deps
 * @returns {(authUser: { uid: string, email?: string }, context?: { timestamp?: string }) =>
 *   Promise<{ deleted: boolean }>} `context.timestamp` is when the account was deleted.
 */
function createOnUserDeleted({ db, getBucket, now = () => new Date(), log = console, clearStores = defaultClearStores }) {
  return async function onUserDeleted(authUser, context) {
    const uid = authUser && typeof authUser.uid === 'string' ? authUser.uid : '';
    if (uid.length === 0) {
      log.error('onUserDeleted called without a uid');
      return { deleted: false };
    }
    const userRef = db.collection(USERS).doc(uid);
    const existing = await userRef.get();
    await removeRepresentativeAccess({
      db, uid, emails: [authUser.email, existing.data()?.email], deletedAt: new Date(context?.timestamp ?? now()),
    });
    if (existing.exists) {
      await userRef.delete();
    }
    await db.collection(USERS_PUBLIC).doc(uid).delete();
    await db.collection(SCHEDULE_SHARES).doc(uid).delete();
    await db.collection(CALENDAR_ADDRESSES).doc(uid).delete();
    // The same clearing deleteAttendee does: release the ticket claims, so
    // another account can claim them, and remove answers, notes, bookmarks,
    // photos and change requests. A store that fails throws, so the trigger
    // retries; every sweep is idempotent.
    const { failed } = await clearStores({ db, getBucket, uid, now, log });
    if (failed.length > 0) throw new Error(`onUserDeleted: could not clear ${failed.join(', ')}`);
    return { deleted: existing.exists };
  };
}

function defaultClearStores(deps) {
  // Required here, not at the top: records.cjs loads the admin and CMS
  // modules, which the sign-up trigger does not need.
  return require('./records.cjs').clearAccountStores(deps);
}

/**
 * Core of the derived-field trigger: `users.profileComplete` mirrors
 * isProfileComplete() over the fields the owner does control.
 *
 * Loop-safe by construction — it writes only when the stored flag differs
 * from the computed one, so the write it makes cannot trigger another
 * write.
 *
 * @param {{ db: object, log?: { error: Function } }} deps
 * @returns {(change: { uid: string, after: object|null }) =>
 *   Promise<{ action: 'written'|'unchanged' }>}
 */
function createMaintainProfileComplete({ db, log = console }) {
  return async function maintainProfileComplete({ uid, after }) {
    if (typeof uid !== 'string' || uid.length === 0) {
      log.error('maintainProfileComplete called without a uid');
      return { action: 'unchanged' };
    }
    if (after == null) return { action: 'unchanged' }; // account deleted
    const computed = isProfileComplete(after);
    if (after.profileComplete === computed) return { action: 'unchanged' };
    await db.collection(USERS).doc(uid).update({ profileComplete: computed });
    return { action: 'written' };
  };
}

/** Deployable exports: onUserCreated, onUserDeleted,
 * maintainProfileComplete. */
function buildHandlers() {
  // Auth background triggers have no v2 equivalent (v2 offers only the
  // blocking identity functions, which run inside the sign-in request and
  // fail it on error). Seeding an account document must never be able to
  // block a sign-in, so this stays a v1 background trigger.
  const functionsV1 = require('firebase-functions/v1');
  const { onDocumentWritten } = require('firebase-functions/v2/firestore');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  // failurePolicy: retry on error. Clients cannot create their own account
  // document (firestore.rules), so a single transient failure here would
  // otherwise leave an account that can never be seeded — permanently
  // stuck at "setting up your account". Retries are safe by construction:
  // onUserCreated uses create() and treats ALREADY_EXISTS as success, its
  // welcome email has a send-once key and never throws, and onUserDeleted's
  // deletes are idempotent.
  const { defineSecret, defineString } = require('firebase-functions/params');
  const runtimeOptions = { failurePolicy: true };
  if (process.env.FUNCTIONS_EMULATOR !== 'true') {
    runtimeOptions.serviceAccount = defineString('EVENT_COMPUTE_SERVICE_ACCOUNT');
  }
  // onUserCreated sends the welcome email, so it binds the provider's send
  // secrets.
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const sendSecrets = (SEND_SECRETS_BY_PROVIDER[(process.env.EVENT_EMAIL_PROVIDER || '').trim()] || []).map(defineSecret);

  return {
    onUserCreated: functionsV1
      .runWith({ ...runtimeOptions, secrets: sendSecrets })
      .region(region)
      .auth.user()
      .onCreate(async (authUser) => {
        const { getDb } = require('../core/firestore.cjs');
        const { getEventConfig } = require('../core/config.cjs');
        const db = getDb();
        const getConfig = () => getEventConfig({ db });
        // Built on first use, so a missing email provider fails only the
        // email, never the account document.
        const sendEmail = (message) => {
          const { createEmailCore } = require('../email/send.cjs');
          const { getEmailProvider } = require('../email/providers/index.cjs');
          return createEmailCore({ db, provider: getEmailProvider({ env: process.env }), getConfig }).send(message);
        };
        await createOnUserCreated({ db, auth: require('firebase-admin/auth').getAuth(), sendEmail, getConfig })({
          uid: authUser.uid,
          email: authUser.email,
          displayName: authUser.displayName,
        });
      }),
    onUserDeleted: functionsV1
      .runWith(runtimeOptions)
      .region(region)
      .auth.user()
      .onDelete(async (authUser, context) => {
        const { getDb } = require('../core/firestore.cjs');
        const { getBucket } = require('../core/storage.cjs');
        await createOnUserDeleted({ db: getDb(), getBucket })(authUser, context);
      }),
    maintainProfileComplete: onDocumentWritten(
      { region, document: 'users/{uid}' },
      async (event) => {
        const { getDb } = require('../core/firestore.cjs');
        const after = event.data?.after;
        await createMaintainProfileComplete({ db: getDb() })({
          uid: event.params.uid,
          after: after && after.exists ? after.data() : null,
        });
      },
    ),
    syncSiteTeamRoles: onDocumentWritten(
      { region, retry: true, document: 'config/bootstrap' },
      async () => {
        const { getDb } = require('../core/firestore.cjs');
        await syncSiteTeamRoles({ db: getDb() });
      },
    ),
  };
}

module.exports = {
  SITE_TEAM,
  buildNewUserDoc,
  createAccount,
  syncSiteTeamRoles,
  createOnUserCreated,
  createOnUserDeleted,
  createMaintainProfileComplete,
  get handlers() {
    return buildHandlers();
  },
  internals: { USERS, USERS_PUBLIC },
};
