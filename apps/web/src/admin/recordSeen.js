import { pageEditRevision } from 'shared/pageEditing';

/**
 * The version of a content record this screen shows, sent as `expected` with
 * a delete or a move. The server refuses when the stored record is another
 * version (functions/src/cms/store.cjs requireSeenRecord, #2265).
 *
 * @param {{ live?: object|null, draft?: object|null }|null|undefined} row a revision-pair row
 * @returns {{ edit: string|null, live: number|null }|undefined}
 */
export function recordSeen(row) {
  return row ? { edit: pageEditRevision(row.draft, row.live), live: row.live?.revision ?? null } : undefined;
}
