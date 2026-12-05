import { userMessage } from '../userMessage.js';

/** Email and announcement screens show the shared words, never the server's own text. */
export function communicationsError(error, fallback) {
  return userMessage(error, { serverText: false, fallback });
}
