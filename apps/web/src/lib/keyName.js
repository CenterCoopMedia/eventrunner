// The key a keyboard event names, or '' when it names none. Browser autofill
// fires keydown events whose `key` is undefined (Edge does), so a handler
// that calls a string method on event.key throws. Read it through here; the
// lint rule in eslint.config.mjs refuses a direct method call on event.key.
export function keyName(event) {
  return typeof event?.key === 'string' ? event.key : '';
}
