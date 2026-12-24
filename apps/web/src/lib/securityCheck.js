/** The server's code for a request with no App Check attestation (withAppCheckGate in functions/src/auth/otp.cjs). */
export const SECURITY_CHECK = 'security-check';

/** What to do about it: [English, Spanish]. The English is the server's own sentence. */
export const SECURITY_CHECK_WORDS = Object.freeze([
  'A blocker or the network stopped a security check. Allow the check for this site, or try another browser.',
  'Un bloqueador o la red impidió una comprobación de seguridad. Permite la comprobación en este sitio o prueba con otro navegador.',
]);
