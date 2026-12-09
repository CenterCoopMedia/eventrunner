// HTTP seam for the self-service ticket claim (ADR 0001, decision 6; issue #33).
//
// One endpoint: ticketingVerifyOrder { orderNumber } + Bearer ID token →
// { ok, claimed, registrationStatus }. Reached the same way the speaker
// invite pair is (see lib/speakerInvites.js): POST
// <functionsOrigin>/<name> with the App Check attestation attached when the
// deployment configured one.
//
// ticketingVerifyOrder answers the SAME 404 for every failure — unknown
// order, another event's order, a ticket belonging to a different address,
// a ticket another account holds (functions/src/ticketing/registration.cjs) — on
// purpose, so a network log cannot be read as an oracle for any of those
// facts. This module preserves that: `code` is always 'not-found' for a
// 404, and the page renders one generic "no ticket matches" state rather
// than branching on which of those it might have been.
import { functionsOrigin } from './firebaseSettings.js';
import { appCheckHeaders } from './firebaseLoader.js';
import { postAuthedOrThrow } from './authedWrite.js';

/** Error shape ticketingVerifyOrder failures normalize to. */
export class TicketClaimError extends Error {
  constructor({ code, message, status }) {
    super(message);
    this.name = 'TicketClaimError';
    this.code = code;
    this.status = status;
  }
}

/**
 * @param {{ orderNumber: string, idToken: string, language?: 'en'|'es' }} args
 * @returns {Promise<{ ok: true, claimed: number, registrationStatus: string|null }>}
 */
export async function verifyTicketOrder({ orderNumber, idToken, language }) {
  const attestation = await appCheckHeaders();
  const payload = await postAuthedOrThrow(`${functionsOrigin()}/ticketingVerifyOrder`, {
    token: idToken,
    headers: attestation,
    body: { orderNumber, lang: language },
    toError: (fields) => new TicketClaimError(fields),
    refusal: 'The ticket claim could not be confirmed. Try again.',
    unconfirmed: 'The server did not confirm the claim. It may have gone through. Open My tickets to check before you try again.',
  });
  return payload ?? { ok: true, claimed: 0, registrationStatus: null };
}
