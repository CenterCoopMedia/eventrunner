import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';

const ENTRIES = new URL('./src/admin/whatsNew/', import.meta.url);

/**
 * One short value for the set of What's new entries, from their file names.
 * The admin shell compares it with the value a person last saw, so it knows
 * that something is new without loading the entries. Any added entry changes
 * it, whatever its date.
 */
export function whatsNewId() {
  const names = readdirSync(ENTRIES).filter((name) => name.endsWith('.json')).sort();
  return createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 8);
}
