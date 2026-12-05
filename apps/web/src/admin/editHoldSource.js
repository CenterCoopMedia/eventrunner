// Firestore seam of the one-editor hold (editHold.jsx); tests mock this module.
// Each write is one firestore.rules case on edit_holds: open, take over,
// ask, keep, give, withdraw and release.
import { deleteField, doc, onSnapshot, runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase.js';

const randomId = () => (typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : Math.random().toString(36).slice(2));

// One id per page load, so the same person in two tabs holds from one tab
// only, and one per open editor (`instance`), so a closing editor's late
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

// The person's own display name from their sign-in token, which the rules
// compare; no name is stored when the token has none.
async function me(instance) {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in.');
  const { claims } = await user.getIdTokenResult();
  return { uid: user.uid, tab: TAB, instance, ...(typeof claims.name === 'string' ? { name: claims.name } : {}) };
}

const previous = (held) => ({
  takenFromUid: held.uid,
  ...(typeof held.name === 'string' ? { takenFromName: held.name } : {}),
});

/**
 * Hold the record when no one does, or take it over from whoever does.
 * Resolves true when this tab holds it afterwards.
 */
export async function claimHold(key, instance, { takeOver = false } = {}) {
  const person = await me(instance);
  const ref = holdRef(key);
  return runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    const held = current.exists() ? current.data() : null;
    if (!liveInstances.has(instance)) return false;
    if (held && isMine(held, instance)) return true;
    // A hold a closed editor in this tab left is adopted by writing this
    // editor's instance over it; one an open editor here holds is not.
    const left = held && held.uid === person.uid && held.tab === person.tab && !liveInstances.has(held.instance);
    if (held && !takeOver && !left) return false;
    tx.set(ref, { ...person, since: serverTimestamp(), ...(held ? previous(held) : {}) });
    return true;
  });
}

/** Ask the holder for the record. */
export async function askHold(key, instance) {
  const person = await me(instance);
  await updateDoc(holdRef(key), { ask: { ...person, at: serverTimestamp() }, answer: deleteField() });
}

/** The holder keeps the record; the asker is told. */
export function keepHold(key) {
  return updateDoc(holdRef(key), { answer: 'keep' });
}

/** The holder gives the record to `to`, the ask the holder was shown, if it still stands. */
export async function giveHold(key, instance, to) {
  const ref = holdRef(key);
  await runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    const held = current.exists() ? current.data() : null;
    const { ask } = held ?? {};
    if (!ask || !isMine(held, instance) || ask.uid !== to?.uid || ask.tab !== to?.tab || ask.instance !== to?.instance) return;
    const { uid, tab, name } = ask;
    tx.set(ref, {
      uid, tab, instance: ask.instance, ...(typeof name === 'string' ? { name } : {}),
      since: serverTimestamp(), ...previous(held), handedOver: true,
    });
  });
}

/**
 * An asker leaving withdraws the ask, if it is still this editor's. A
 * transaction, so sign-out waiting on it ends when Firestore is unreachable.
 */
export function withdrawAsk(key, instance) {
  const ref = holdRef(key);
  return runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    if (current.exists() && isMine(current.data().ask, instance)) {
      tx.update(ref, { ask: deleteField(), answer: deleteField() });
    }
  });
}

/**
 * End this editor's hold. The rules let any tab of the same person delete,
 * so the transaction checks it is still this editor's.
 */
export function releaseHold(key, instance) {
  const ref = holdRef(key);
  return runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    if (current.exists() && isMine(current.data(), instance)) tx.delete(ref);
  });
}

/** Listen to one record's hold: `onNext(hold|null)`. */
export function subscribeHold(key, onNext, onError) {
  return onSnapshot(holdRef(key), (snapshot) => {
    onNext(snapshot.exists() ? snapshot.data() : null);
  }, onError);
}
