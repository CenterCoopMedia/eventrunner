// One editor at a time (#1708) against the real Firestore emulator:
// edit_holds/{collection__recordId} as firestore.rules allows it, driven by
// the same writes apps/web/src/admin/editHoldSource.js makes: open, ask,
// keep, give, take over, withdraw and release. People here are made up.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import {
  deleteDoc, deleteField, doc, getDoc, runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-run-of-show';
const HOLD = 'edit_holds/cmsUpdates__u1';
const ROWAN = { uid: 'rowan', email: 'rowan@example.test', name: 'Rowan Field', tab: 'rowan-tab', instance: 'rowan-editor' };
const QUINN = { uid: 'quinn', email: 'quinn@example.test', name: 'Quinn Ash', tab: 'quinn-tab', instance: 'quinn-editor' };
// A staff member whose sign-in carries no display name.
const KIT = { uid: 'kit', email: 'kit@example.test', tab: 'kit-tab', instance: 'kit-editor' };
const OUTSIDER = { uid: 'out', email: 'out@example.test', name: 'Out Sider', tab: 'out-tab', instance: 'out-editor' };

let testEnv;

function client({ uid, email, name }) {
  return testEnv.authenticatedContext(uid, { email, email_verified: true, ...(name ? { name } : {}) }).firestore();
}

// A person as a hold or an ask names them (editHoldSource.js me()).
const self = ({ uid, name, tab, instance }) => ({ uid, tab, instance, ...(name ? { name } : {}) });
const previous = (held) => ({ takenFromUid: held.uid, ...(held.name ? { takenFromName: held.name } : {}) });

// editHoldSource.claimHold
function claim(db, person, { takeOver = false } = {}) {
  const ref = doc(db, HOLD);
  return runTransaction(db, async (tx) => {
    const current = await tx.get(ref);
    const held = current.exists() ? current.data() : null;
    if (held && held.uid === person.uid && held.tab === person.tab && held.instance === person.instance) return 'mine';
    const own = held && held.uid === person.uid;
    if (held && !takeOver && !own) return 'held';
    tx.set(ref, { ...self(person), since: serverTimestamp(), ...(held ? previous(held) : {}) });
    return held ? 'taken' : 'claimed';
  });
}

// editHoldSource.askHold, keepHold, giveHold and withdrawAsk
const ask = (db, person) => updateDoc(doc(db, HOLD), { ask: { ...self(person), at: serverTimestamp() }, answer: deleteField() });
const keep = (db) => updateDoc(doc(db, HOLD), { answer: 'keep' });
const withdraw = (db) => updateDoc(doc(db, HOLD), { ask: deleteField(), answer: deleteField() });
function give(db) {
  const ref = doc(db, HOLD);
  return runTransaction(db, async (tx) => {
    const held = (await tx.get(ref)).data();
    tx.set(ref, { ...self(held.ask), since: serverTimestamp(), ...previous(held), handedOver: true });
  });
}

const read = async (db) => (await getDoc(doc(db, HOLD))).data();

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'config/bootstrap'), {
      adminEmails: [], staffEmails: [ROWAN.email, QUINN.email, KIT.email],
    });
  });
});

describe('edit holds', () => {
  it('lets the first staff member hold, a second ask, and the holder keep or give it', async () => {
    const rowan = client(ROWAN);
    const quinn = client(QUINN);
    expect(await claim(rowan, ROWAN)).toBe('claimed');
    expect(await claim(quinn, QUINN)).toBe('held');
    const opened = await read(quinn);
    expect(opened).toEqual({ uid: 'rowan', name: 'Rowan Field', tab: 'rowan-tab', instance: 'rowan-editor', since: expect.any(Timestamp) });

    await assertSucceeds(ask(quinn, QUINN));
    expect((await read(rowan)).ask).toMatchObject({ uid: 'quinn', name: 'Quinn Ash', tab: 'quinn-tab', instance: 'quinn-editor' });
    // Only the holder answers, and only the asker withdraws.
    await assertFails(keep(quinn));
    await assertSucceeds(keep(rowan));
    expect((await read(quinn)).answer).toBe('keep');
    await assertFails(withdraw(rowan));
    await assertSucceeds(withdraw(quinn));
    expect(await read(rowan)).not.toHaveProperty('ask');

    await ask(quinn, QUINN);
    await assertFails(give(quinn));
    await assertSucceeds(give(rowan));
    expect(await read(quinn)).toEqual({
      uid: 'quinn', name: 'Quinn Ash', tab: 'quinn-tab', instance: 'quinn-editor', since: expect.any(Timestamp),
      takenFromUid: 'rowan', takenFromName: 'Rowan Field', handedOver: true,
    });

    // The old holder's close after giving it cannot end the new hold.
    await assertFails(deleteDoc(doc(rowan, HOLD)));
    await assertSucceeds(deleteDoc(doc(quinn, HOLD)));
  });

  it('lets anyone take it over, recording who and when and from whom', async () => {
    const rowan = client(ROWAN);
    const kit = client(KIT);
    await claim(rowan, ROWAN);
    const before = (await read(rowan)).since;
    expect(await claim(kit, KIT, { takeOver: true })).toBe('taken');
    const taken = await read(rowan);
    expect(taken).toEqual({ uid: 'kit', tab: 'kit-tab', instance: 'kit-editor', since: expect.any(Timestamp), takenFromUid: 'rowan', takenFromName: 'Rowan Field' });
    expect(taken.since.toMillis()).toBeGreaterThanOrEqual(before.toMillis());
    // Kit's sign-in has no name, so a take over from Kit records none.
    expect(await claim(rowan, ROWAN, { takeOver: true })).toBe('taken');
    expect(await read(rowan)).not.toHaveProperty('takenFromName');
  });

  it('lets the same person\'s later editor or page load adopt the hold', async () => {
    const rowan = client(ROWAN);
    await claim(rowan, ROWAN);
    expect(await claim(rowan, { ...ROWAN, instance: 'rowan-editor-2' })).toBe('taken');
    expect((await read(rowan)).instance).toBe('rowan-editor-2');
    // A later page load, after a release that never landed, adopts it too.
    expect(await claim(rowan, { ...ROWAN, tab: 'rowan-tab-2' })).toBe('taken');
    expect(await read(rowan)).toMatchObject({ tab: 'rowan-tab-2', takenFromUid: 'rowan', takenFromName: 'Rowan Field' });
    await assertFails(setDoc(doc(client(QUINN), 'edit_holds/cmsUpdates__u5'), { uid: 'quinn', tab: 'quinn-tab', since: serverTimestamp() }));
  });

  it('refuses anyone who is not signed-in staff of this event', async () => {
    await claim(client(ROWAN), ROWAN);
    const outsider = client(OUTSIDER);
    await assertFails(getDoc(doc(outsider, HOLD)));
    await assertFails(ask(outsider, OUTSIDER));
    await assertFails(setDoc(doc(outsider, 'edit_holds/cmsUpdates__u2'), { ...self(OUTSIDER), since: serverTimestamp() }));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), HOLD)));
    const unverified = testEnv.authenticatedContext('quinn', { email: QUINN.email, email_verified: false }).firestore();
    await assertFails(getDoc(doc(unverified, HOLD)));
  });

  it('refuses a hold or an ask under someone else\'s id or name, a made-up time, or extra fields', async () => {
    const quinn = client(QUINN);
    const ref = doc(quinn, 'edit_holds/cmsUpdates__u3');
    const fresh = { ...self(QUINN), since: serverTimestamp() };
    await assertFails(setDoc(ref, { ...fresh, uid: 'rowan' }));
    await assertFails(setDoc(ref, { ...fresh, name: 'Rowan Field' }));
    await assertFails(setDoc(ref, { ...fresh, since: Timestamp.fromMillis(0) }));
    await assertFails(setDoc(ref, { ...fresh, tab: '' }));
    await assertFails(setDoc(ref, { ...fresh, email: QUINN.email }));
    await assertFails(setDoc(ref, { ...fresh, ...previous(ROWAN) }));
    await assertFails(setDoc(doc(client(KIT), 'edit_holds/cmsUpdates__u4'), { ...self(KIT), name: 'Kit', since: serverTimestamp() }));
    await assertSucceeds(setDoc(ref, fresh));

    await claim(client(ROWAN), ROWAN);
    await assertFails(updateDoc(doc(quinn, HOLD), { ask: { ...self(QUINN), name: 'Rowan Field', at: serverTimestamp() } }));
    await assertFails(updateDoc(doc(quinn, HOLD), { ask: { ...self(QUINN), uid: 'kit', at: serverTimestamp() } }));
    await assertFails(updateDoc(doc(quinn, HOLD), { ask: { ...self(QUINN), at: serverTimestamp() }, tab: 'quinn-tab' }));
    await assertFails(updateDoc(doc(quinn, HOLD), { answer: 'keep' }));
  });

  it('refuses a take over that hides whom it was taken from, and a give to someone who did not ask', async () => {
    const rowan = client(ROWAN);
    const quinn = client(QUINN);
    await claim(rowan, ROWAN);
    await assertFails(setDoc(doc(quinn, HOLD), { ...self(QUINN), since: serverTimestamp() }));
    await assertFails(setDoc(doc(quinn, HOLD), { ...self(QUINN), since: serverTimestamp(), takenFromUid: 'kit', takenFromName: 'Rowan Field' }));
    await assertFails(setDoc(doc(rowan, HOLD), {
      ...self(QUINN), since: serverTimestamp(), ...previous(ROWAN), handedOver: true,
    }));
  });

  it('lets a reader check a hold whose tab answers, and only its holder answer (issue 2582)', async () => {
    const rowan = client(ROWAN);
    const quinn = client(QUINN);
    const ref = (db) => doc(db, HOLD);
    const check = (db) => updateDoc(ref(db), { check: serverTimestamp() });
    const answer = (db) => updateDoc(ref(db), { check: deleteField() });
    const replace = (db, person, extra) => setDoc(ref(db), { ...self(person), answers: true, since: serverTimestamp(), ...previous(ROWAN), ...extra });

    // A tab from before the check does not answer, so it cannot be checked.
    await claim(rowan, ROWAN);
    await assertFails(check(quinn));
    await assertSucceeds(deleteDoc(ref(rowan)));

    await assertFails(setDoc(ref(rowan), { ...self(ROWAN), answers: false, since: serverTimestamp() }));
    await assertFails(setDoc(ref(rowan), { ...self(ROWAN), answers: true, unanswered: true, since: serverTimestamp() }));
    await assertSucceeds(setDoc(ref(rowan), { ...self(ROWAN), answers: true, since: serverTimestamp() }));
    await assertFails(replace(quinn, QUINN, { unanswered: true }));
    await assertFails(updateDoc(ref(quinn), { check: Timestamp.fromMillis(0) }));
    await assertFails(updateDoc(ref(quinn), { check: serverTimestamp(), away: true }));
    await assertFails(check(client(OUTSIDER)));
    await assertSucceeds(check(quinn));
    await assertFails(answer(quinn));
    await assertSucceeds(answer(rowan));
    expect(await read(quinn)).not.toHaveProperty('check');

    await assertSucceeds(check(quinn));
    await assertFails(replace(quinn, QUINN, { unanswered: 'yes' }));
    await assertSucceeds(replace(quinn, QUINN, { unanswered: true }));

    // The silent holder returns, asks and is given the record.
    await assertSucceeds(updateDoc(ref(rowan), { ask: { ...self(ROWAN), answers: true, at: serverTimestamp() } }));
    const handed = { ...self(ROWAN), since: serverTimestamp(), ...previous(QUINN), handedOver: true };
    await assertFails(setDoc(ref(quinn), { ...handed, answers: true, unanswered: true }));
    await assertSucceeds(setDoc(ref(quinn), { ...handed, answers: true }));
    // Nor does a hand over say an asker's tab answers when it did not say so.
    await assertSucceeds(ask(quinn, QUINN));
    await assertFails(setDoc(ref(rowan), { ...self(QUINN), answers: true, since: serverTimestamp(), ...previous(ROWAN), handedOver: true }));
  });
});
