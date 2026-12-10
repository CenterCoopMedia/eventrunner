// One key per user intent, for the browser (#1790). The server half is
// idempotency.cjs: it stores the first 2xx answer under the key and replays
// it for every repeat.
//
// An intent is one write: the same URL and the same body. Its key is minted
// on the first try and kept in sessionStorage until the server gives an
// answer that ends the intent. A double click, an automatic retry after a
// lost answer, and a reload of the tab all send the same key, so the action
// runs once. A confirmed answer or a refusal drops the key: the next
// identical click is a new intent (a deliberate second send).

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

// Pauses between automatic retries of an answer that did not arrive, or of
// a repeat the server reports as still running.
export const RETRY_DELAYS_MS = Object.freeze([500, 1500, 4000]);

const PREFIX = 'er-intent:';
const memoryKeys = new Map();
const inFlight = new Map();

function sessionStore() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function readKey(storage, id) {
  try {
    const stored = storage?.getItem(PREFIX + id);
    if (stored) return stored;
  } catch {
    // Storage refused (private mode, quota): the page keeps the key.
  }
  return memoryKeys.get(id) ?? null;
}

function writeKey(storage, id, key) {
  memoryKeys.set(id, key);
  try {
    storage?.setItem(PREFIX + id, key);
  } catch {
    // The in-memory copy still covers this page.
  }
}

function dropKey(storage, id) {
  memoryKeys.delete(id);
  try {
    storage?.removeItem(PREFIX + id);
  } catch {
    // Nothing stored.
  }
}

// A storage name for the intent, not a secret: two 53-bit string hashes
// (cyrb53) with different seeds. Synchronous, so the first request leaves
// in the same task as the click.
function cyrb53(text, seed) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function intentId(url, body) {
  const text = `${url}\n${JSON.stringify(body ?? {})}`;
  return `${cyrb53(text, 1)}.${cyrb53(text, 2)}`;
}

// getRandomValues, not randomUUID: some supported browsers lack randomUUID.
function newKey() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Run one write intent. `attempt(key)` sends the request with the key and
 * resolves to `{ result, retry }`: `retry` is true when no answer arrived or
 * the server says the first request is still running. A call for an intent
 * already in flight on this page shares that call's result.
 *
 * @template T
 * @param {{ url: string, body?: object,
 *   attempt: (key: string) => Promise<{ result: T, retry: boolean }>,
 *   storage?: Storage|null, delays?: readonly number[],
 *   sleep?: (ms: number) => Promise<void>, signal?: AbortSignal }} options
 * @returns {Promise<T>}
 */
export async function runIntent({ url, body, attempt, storage = sessionStore(), delays = RETRY_DELAYS_MS, sleep = pause, signal }) {
  const id = intentId(url, body);
  const running = inFlight.get(id);
  if (running) return running;
  const run = (async () => {
    let key = readKey(storage, id);
    if (!key) {
      key = newKey();
      writeKey(storage, id, key);
    }
    let outcome = await attempt(key);
    for (const delay of delays) {
      if (!outcome.retry || signal?.aborted) break;
      await sleep(delay);
      outcome = await attempt(key);
    }
    // An answer ends the intent. Without one the key stays, so the next try
    // of the same write, even after a reload, gets the first answer.
    if (!outcome.retry) dropKey(storage, id);
    return outcome.result;
  })();
  inFlight.set(id, run);
  try {
    return await run;
  } finally {
    inFlight.delete(id);
  }
}
