// Firestore seam of the one-editor hold (editHold.jsx); tests mock this module.
// Each write is one firestore.rules case on edit_holds: open, take over,
// ask, keep, give, withdraw, check, answer a check and release.
import { onIdTokenChanged } from 'firebase/auth';
import { deleteField, doc, getDoc, onSnapshot, runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase.js';
import { functionsOrigin } from '../lib/firebaseSettings.js';

const randomId = () => (typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : Math.random().toString(36).slice(2));

// One id per page load, so the same person in two tabs holds from the tab
// that opened the record last, and one per open editor (`instance`), so a closing editor's late
// release cannot end the hold the next editor in this tab took.
const TAB = randomId();

/** An id for one open editor. */
export function newInstance() {
  return randomId();
}

// The editors open in this tab. A claim from an editor that has closed does
// nothing, and a hold this tab left is adopted only from an editor that closed.
const liveInstances = new Set();

/** Mark an editor open; the returned function marks it closed. */
export function openInstance(instance) {
  liveInstances.add(instance);
  return () => liveInstances.delete(instance);
}

const holdRef = (key) => doc(db, 'edit_holds', key.replace('/', '__'));

/** The signed-in person: { uid }, or null signed out. */
export function holdOwner() {
  const uid = auth.currentUser?.uid;
  return uid ? { uid } : null;
}

/** Whether a hold or an ask is this open editor's. */
export function isMine(entry, instance) {
  const uid = auth.currentUser?.uid;
  return Boolean(entry && uid && entry.uid === uid && entry.tab === TAB && entry.instance === instance);
}

/**
 * Whether claimHold writes this editor over `held` without a take-over: the
 * same person's hold from another tab or an earlier load of this one, whose
 * release may not have landed before the page went, or one a closed editor
 * in this tab left. One an open editor in this tab holds is not.
 */
export function claimAdopts(held) {
  const uid = auth.currentUser?.uid;
  return Boolean(held && uid && held.uid === uid && (held.tab !== TAB || !liveInstances.has(held.instance)));
}

// The holds a claim from this tab found and wrote over: editor to `since`.
// The same editor can take the record again, with a later `since`.
const claimedOver = new Map();
const sameMoment = (a, b) => a === b || a?.isEqual?.(b) === true;

/**
 * Whether `held` is from before the claim of the editor open now: the hold
 * of an editor this tab has closed, whose claim no longer writes (#1996), or
 * one a claim here wrote over. A change to that hold as its page went, such
 * as the `away` mark, can be delivered after the claim is confirmed.
 */
export function predatesClaim(held) {
  const uid = auth.currentUser?.uid;
  if (!held || !uid || held.uid !== uid) return false;
  return (claimedOver.has(held.instance) && sameMoment(claimedOver.get(held.instance), held.since))
    || (held.tab === TAB && !liveInstances.has(held.instance));
}

// The person's own display name from their sign-in token, which the rules
// compare; no name is stored when the token has none. `answers` says this
// tab answers a check (#2582); a tab from before that change does not, and
// its silence means nothing.
async function me(instance) {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in.');
  const { claims } = await user.getIdTokenResult();
  return { uid: user.uid, tab: TAB, instance, answers: true, ...(typeof claims.name === 'string' ? { name: claims.name } : {}) };
}

const previous = (held) => ({
  takenFromUid: held.uid,
  ...(typeof held.name === 'string' ? { takenFromName: held.name } : {}),
});

// Every write below is a transaction on the one hold document. The writes
// that put this editor on the hold (claim, take over, ask, keep, give) first
// check that the editor is still open and write nothing once it has closed;
// leaveHold, run on close, removes whatever this editor still has there.
// A transaction fails rather than waits when Firestore cannot be reached.
function write(key, instance, change) {
  const ref = holdRef(key);
  return runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    if (!liveInstances.has(instance)) return false;
    return change(tx, ref, current.exists() ? current.data() : null);
  });
}

/**
 * Hold the record when no one does, or take it over from whoever does.
 * Resolves true when this editor holds it afterwards. Someone else's hold
 * whose tab answers is checked instead: this writes `check`, which that tab
 * removes (answerCheck), and resolves 'checking'. `unanswered` names the
 * editor whose check is still there: its hold is over and this one replaces it.
 */
export async function claimHold(key, instance, { takeOver = false, unanswered = null } = {}) {
  const person = await me(instance);
  let found;
  let checks = !unanswered;
  const claim = () => write(key, instance, (tx, ref, held) => {
    found = held;
    if (held && isMine(held, instance)) return true;
    const silent = Boolean(held && unanswered && held.instance === unanswered && held.check);
    if (held && !takeOver && !silent && !claimAdopts(held)) {
      // This person's own hold here is an editor open in this tab.
      if (!checks || held.answers !== true || held.uid === person.uid) return false;
      tx.update(ref, { check: serverTimestamp() });
      return 'checking';
    }
    if (held) claimedOver.set(held.instance, held.since);
    tx.set(ref, { ...person, since: serverTimestamp(), ...(held ? previous(held) : {}), ...(silent ? { unanswered: true } : {}) });
    return true;
  });
  // When the found hold ends before this write lands, the rules check the
  // write as a new hold and refuse the names of the holder before it. So a
  // refusal is final only when the record still has the hold it was for.
  for (let refusedFor = null; ;) {
    try {
      return await claim();
    } catch (error) {
      if (error?.code !== 'permission-denied' || !found || found.instance === refusedFor) throw error;
      refusedFor = found.instance;
      // Reading goes on without a check that the rules refuse.
      checks = false;
    }
  }
}

/** The holder's tab is here: remove the check another editor wrote. */
export function answerCheck(key) {
  return updateDoc(holdRef(key), { check: deleteField() });
}

/** Ask the holder for the record. */
export async function askHold(key, instance) {
  const person = await me(instance);
  return write(key, instance, (tx, ref, held) => {
    if (!held || isMine(held, instance)) return false;
    tx.update(ref, { ask: { ...person, at: serverTimestamp() }, answer: deleteField() });
    return true;
  });
}

/** The holder keeps the record; the asker is told. */
export function keepHold(key, instance) {
  return write(key, instance, (tx, ref, held) => {
    if (!held?.ask || !isMine(held, instance)) return false;
    tx.update(ref, { answer: 'keep' });
    return true;
  });
}

/** The holder gives the record to `to`, the ask the holder was shown, if it still stands. */
export function giveHold(key, instance, to) {
  return write(key, instance, (tx, ref, held) => {
    const { ask } = held ?? {};
    if (!ask || !isMine(held, instance) || ask.uid !== to?.uid || ask.tab !== to?.tab || ask.instance !== to?.instance) return false;
    const { uid, tab, name, answers } = ask;
    tx.set(ref, {
      uid, tab, instance: ask.instance, ...(typeof name === 'string' ? { name } : {}), ...(answers === true ? { answers } : {}),
      since: serverTimestamp(), ...previous(held), handedOver: true,
    });
    return true;
  });
}

/**
 * Take this editor off the hold: end its hold, or withdraw its ask. The
 * rules let any tab of the same person do either, so the transaction checks
 * the hold or ask still names this editor.
 */
export function leaveHold(key, instance) {
  const ref = holdRef(key);
  return runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    const held = current.exists() ? current.data() : null;
    if (isMine(held, instance)) tx.delete(ref);
    else if (isMine(held?.ask, instance)) tx.update(ref, { ask: deleteField(), answer: deleteField() });
  });
}

// A page that is going has no time to ask for a token, so the last one the
// sign-in issued is kept for sendHoldExit.
let exitToken = null;
onIdTokenChanged(auth, (user) => {
  exitToken = null;
  user?.getIdToken().then((token) => { if (auth.currentUser === user) exitToken = token; }, () => {});
});

/**
 * Send one hold change that must land even if the page is going (#1949):
 * `release` ends this editor's hold or withdraws its ask, `away` and `back`
 * mark the holder's tab hidden and shown. The keepalive request outlives the
 * page; the server changes the hold only while it names this editor.
 */
export function sendHoldExit(key, instance, action) {
  if (!exitToken || !auth.currentUser) return;
  fetch(`${functionsOrigin()}/releaseEditHold`, {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${exitToken}` },
    body: JSON.stringify({ key, tab: TAB, instance, action }),
  }).catch(() => {});
}

// One read per person per page load.
const accountNames = new Map();

/**
 * What staff already see for an account in the admin's people records: its
 * display name, or else its email address. For a hold or ask stored without
 * a name, because the person's sign-in has none. Resolves null when the
 * account has no record.
 */
export function accountName(uid) {
  if (!accountNames.has(uid)) {
    const read = getDoc(doc(db, 'users', uid)).then((snapshot) => {
      const { displayName, email } = snapshot.exists() ? snapshot.data() : {};
      return (typeof displayName === 'string' && displayName.trim())
        || (typeof email === 'string' && email) || null;
    });
    // A failed read is tried again the next time someone needs the name.
    read.catch(() => accountNames.delete(uid));
    accountNames.set(uid, read);
  }
  return accountNames.get(uid);
}

/** Listen to one record's hold: `onNext(hold|null)`. */
export function subscribeHold(key, onNext, onError) {
  return onSnapshot(holdRef(key), (snapshot) => {
    onNext(snapshot.exists() ? snapshot.data() : null);
  }, onError);
}
