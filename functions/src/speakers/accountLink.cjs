'use strict';

/**
 * The one speaker link rule (#1778): an accepted or approved speaker record
 * with no account joins the account whose VERIFIED email is the record's
 * email. It runs at verified sign-in (ticketing/registration.cjs), when an
 * account record is created (ticketing/registrationPrompt.cjs) and when a
 * speaker record is written (projection.cjs), so an invite link is not the
 * only way to a speaker dashboard.
 *
 * A link grants attendee access and speaker self-service, so it refuses:
 *   • a draft or invited record. Staff approval links a draft; an invited
 *     speaker accepts first, which is their consent to the program.
 *   • a revoked account. Only staff may let that person back in.
 *   • an address on more than one current speaker record. Staff decide
 *     which record is the person's; the Speakers list says so.
 *   • a record or an account that already has the other half of a link.
 * A refusal is a value, not an exception. The pair itself is written by
 * lifecycle.cjs `applySpeakerLinkInTx`, in the transaction that read all of
 * the above.
 */

const { normalizeEmail } = require('shared/email');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { verifiedAccountForEmail } = require('../core/auth.cjs');
const { applySpeakerLinkInTx } = require('./lifecycle.cjs');

const SPEAKERS = 'speakers';
const USERS = 'users';

const LINKABLE_SPEAKER_STATUSES = Object.freeze(['accepted', 'approved']);

const hasAccount = (speaker) => typeof speaker?.uid === 'string' && speaker.uid !== '';

/**
 * Link the one speaker record at `email` to `uid`. The caller proves that
 * the address is verified for this account.
 *
 * @param {{ db: object, uid: string, email: string, now?: () => Date }} deps
 * @returns {Promise<{ speakerId: string|null, reason?: string }>} the record
 *   this account holds after the call, or why there is none
 */
async function linkSpeakerForAccount({ db, uid, email, now = () => new Date() }) {
  const address = normalizeEmail(email);
  if (!uid || !address) return { speakerId: null, reason: 'no-email' };
  return db.runTransaction(async (tx) => {
    // Speaker emails are stored in lower case (shared/speaker).
    const matches = await tx.get(db.collection(SPEAKERS).where('email', '==', address));
    const current = matches.docs.filter((doc) => doc.data()?.status !== 'removed');
    if (current.length === 0) return { speakerId: null, reason: 'no-speaker' };
    if (current.length > 1) return { speakerId: null, reason: 'ambiguous' };
    const speakerId = current[0].id;
    const speaker = current[0].data();
    if (speaker.uid === uid) return { speakerId };
    if (hasAccount(speaker)) return { speakerId: null, reason: 'linked-to-other' };
    if (!LINKABLE_SPEAKER_STATUSES.includes(speaker.status)) return { speakerId: null, reason: 'not-approved' };

    const policy = await checkDemoWrites({ db, transaction: tx });
    throwIfDemoPolicyUnavailable(policy);
    if (!policy.ok) return { speakerId: null, reason: policy.code };

    const userSnap = await tx.get(db.collection(USERS).doc(uid));
    if (!userSnap.exists) return { speakerId: null, reason: 'account-missing' };
    const user = userSnap.data() || {};
    if (user.registrationStatus === 'revoked') return { speakerId: null, reason: 'revoked' };
    if (user.speakerId && user.speakerId !== speakerId) return { speakerId: null, reason: 'link-occupied' };

    const at = now();
    const patch = await applySpeakerLinkInTx({ tx, db, speakerId, speaker, uid, at });
    tx.set(db.collection(SPEAKERS).doc(speakerId), { ...patch, updatedAt: at, updatedBy: address }, { merge: true });
    return { speakerId };
  });
}

/**
 * The link rule for a record written without a signed-in holder: find the
 * enabled account with this verified address, if there is one. With no
 * account nothing links; the person's first sign-in does it.
 *
 * @param {{ db: object, auth: object, email: string, now?: () => Date }} deps
 */
async function linkSpeakerForEmail({ db, auth, email, now = () => new Date() }) {
  const account = await verifiedAccountForEmail({ auth, email });
  if (!account) return { speakerId: null, reason: 'no-account' };
  return linkSpeakerForAccount({ db, uid: account.uid, email: account.email, now });
}

/**
 * The link rule at sign-in. The auth trigger seeds users/{uid} a moment
 * after a first sign-in; when a speaker record waits for that document, it
 * is created here through the trigger's own call, which then is a no-op.
 *
 * @param {{ db: object, decoded: object, now?: () => Date }} deps
 *   `decoded` is a verified ID token whose email is verified
 */
async function linkSpeakerAtSignIn({ db, decoded, now = () => new Date() }) {
  const link = () => linkSpeakerForAccount({ db, uid: decoded.uid, email: decoded.email, now });
  const result = await link();
  if (result.reason !== 'account-missing') return result;
  await createSignedInAccount({ db, decoded, now });
  return link();
}

/**
 * Seed users/{uid} for a signed-in account, unless it exists. A read-only
 * demo creates none, as in the auth trigger.
 */
async function createSignedInAccount({ db, decoded, now = () => new Date() }) {
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { created: false, reason: policy.code };
  // Lazy: users/lifecycle.cjs loads the CMS modules.
  const { createAccount } = require('../users/lifecycle.cjs');
  return createAccount({
    db, authUser: { uid: decoded.uid, email: decoded.email, displayName: decoded.name ?? null }, now: now(),
  });
}

/**
 * The addresses a speaker write may have made linkable: the record's own,
 * when it became linkable or moved to another address, and one it no longer
 * holds, because the record left at that address may now be the only one.
 * Any other write returns nothing, so an ordinary edit looks up no account.
 */
function addressesToLink(before, after) {
  const linkable = (speaker) => (LINKABLE_SPEAKER_STATUSES.includes(speaker?.status) && !hasAccount(speaker)
    ? normalizeEmail(speaker.email) : '');
  const held = (speaker) => (speaker && speaker.status !== 'removed' ? normalizeEmail(speaker.email) : '');
  const addresses = [];
  if (linkable(after) && linkable(after) !== linkable(before)) addresses.push(linkable(after));
  if (held(before) && held(before) !== held(after)) addresses.push(held(before));
  return addresses;
}

module.exports = {
  linkSpeakerForAccount,
  linkSpeakerForEmail,
  linkSpeakerAtSignIn,
  createSignedInAccount,
  addressesToLink,
};
