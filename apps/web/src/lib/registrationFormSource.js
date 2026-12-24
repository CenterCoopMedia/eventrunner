// config/registration_form (ADR 0008 §4): the attendee registration
// questions. `config/*` is publicly readable, so this is a plain listener.
// A missing document reads as null: no questions are asked. Only the server
// can say it is missing: an offline cache that never held it answers
// "missing" too, and that answer would skip every question (#2058).
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase.js';
import { SERVER_CONFIRMATION, skipEmptyCache, subscribeWithRetry } from './retrySubscription.js';

/** `onUnanswered` is told that the server cannot be reached for now. */
export function subscribeRegistrationForm(onNext, onError, onUnanswered) {
  return subscribeWithRetry((fail) => onSnapshot(doc(db, 'config', 'registration_form'), SERVER_CONFIRMATION,
    skipEmptyCache((snapshot) => onNext(snapshot.exists() ? snapshot.data() : null), onUnanswered), fail), onError);
}

export async function readRegistrationQuestions() {
  const snapshot = await getDoc(doc(db, 'config', 'registration_form'));
  return snapshot.exists() ? snapshot.data() : null;
}
