// ticketingRequest for code on the first-paint graph: the request is already
// asynchronous, so its module (and the App Check path it pulls in) loads with
// the first call instead of with the initial chunk (#1870).
export function requestTicketing(...args) {
  return import('./ticketingCommerce.js').then(({ ticketingRequest }) => ticketingRequest(...args));
}
