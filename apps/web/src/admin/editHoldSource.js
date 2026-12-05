// Firestore seam of the one-editor hold (editHold.jsx); tests mock this module.
// Each write is one firestore.rules case on edit_holds: open, take over,
// ask, keep, give, withdraw and release.
import { deleteField, doc, onSnapshot, runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase.js';

// One id per page load, so the same person in two tabs holds from one tab only.
const TAB = typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : Math.random().toString(36).slice(2);

const holdRef = (key) => doc(db, 'edit_holds', key.replace('/', '__'));

/** This tab, as a hold or an ask names it: { uid, tab }, or null signed out. */
export function holdOwner() {
  const uid = auth.currentUser?.uid;
  return uid ? { uid, tab: TAB } : null;
}

export function isMine(entry, owner = holdOwner()) {
  return Boolean(entry && owner && entry.uid === owner.uid && entry.tab === owner.tab);
}

// The person's own display name from their sign-in token, which the rules
// compare; no name is stored when the token has none.
async function me() {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in.');
  const { claims } = await user.getIdTokenResult();
  return { uid: user.uid, tab: TAB, ...(typeof claims.name === 'string' ? { name: claims.name } : {}) };
}

const previous = (held) => ({
  takenFromUid: held.uid,
  ...(typeof held.name === 'string' ? { takenFromName: held.name } : {}),
});

/**
 * Hold the record when no one does, or take it over from whoever does.
 * Resolves true when this tab holds it afterwards.
 */
export async function claimHold(key, { takeOver = false } = {}) {
  const person = await me();
  const ref = holdRef(key);
  return runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    const held = current.exists() ? current.data() : null;
    if (held && isMine(held, person)) return true;
    if (held && !takeOver) return false;
    tx.set(ref, { ...person, since: serverTimestamp(), ...(held ? previous(held) : {}) });
    return true;
  });
}

/** Ask the holder for the record. */
export async function askHold(key) {
  const person = await me();
  await updateDoc(holdRef(key), { ask: { ...person, at: serverTimestamp() }, answer: deleteField() });
}

/** The holder keeps the record; the asker is told. */
export function keepHold(key) {
  return updateDoc(holdRef(key), { answer: 'keep' });
}

/** The holder gives the record to `to`, the ask the holder was shown, if it still stands. */
export async function giveHold(key, to) {
  const ref = holdRef(key);
  await runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    const held = current.exists() ? current.data() : null;
    if (!held?.ask || !isMine(held) || held.ask.uid !== to?.uid || held.ask.tab !== to?.tab) return;
    const { uid, tab, name } = held.ask;
    tx.set(ref, {
      uid, tab, ...(typeof name === 'string' ? { name } : {}),
      since: serverTimestamp(), ...previous(held), handedOver: true,
    });
  });
}

/** An asker leaving withdraws the ask. */
export function withdrawAsk(key) {
  return updateDoc(holdRef(key), { ask: deleteField(), answer: deleteField() });
}

/**
 * End this tab's hold. The rules let any tab of the same person delete, so
 * the transaction checks it is still this tab's.
 */
export function releaseHold(key) {
  const ref = holdRef(key);
  return runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    if (current.exists() && isMine(current.data())) tx.delete(ref);
  });
}

/** Listen to one record's hold: `onNext(hold|null)`. */
export function subscribeHold(key, onNext, onError) {
  return onSnapshot(holdRef(key), (snapshot) => {
    onNext(snapshot.exists() ? snapshot.data() : null);
  }, onError);
}
