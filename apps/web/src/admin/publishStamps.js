// What a publish sends so it acts only on what the admin reviewed (#1790).
import { toMillis } from './publishRunWords.js';

/**
 * The stamps cmsPublish compares: each draft's `updatedAt` in milliseconds,
 * as this screen's live snapshot shows it, or null when it has none. The
 * server publishes a draft only while its stamp still matches.
 *
 * @param {string} collection
 * @param {string[]} ids
 * @param {Array<{ id: string, draft?: object|null }>} rows revision-pair rows
 * @returns {Record<string, Record<string, number|null>>}
 */
export function reviewedAt(collection, ids, rows) {
  const drafts = new Map(rows.map((row) => [row.id, row.draft]));
  return { [collection]: Object.fromEntries(ids.map((id) => [id, toMillis(drafts.get(id)?.updatedAt)])) };
}

/**
 * The same stamps from the Unpublished changes groups, whose rows carry
 * `savedAt` (pendingChanges.js groupPending).
 *
 * @param {Array<{ choice: { id: string }, rows: Array<{ id: string, savedAt: number|null }> }>} groups
 * @returns {Record<string, Record<string, number|null>>}
 */
export function reviewedAtOfGroups(groups) {
  return Object.fromEntries(groups.filter((group) => group.rows.length > 0).map((group) => [
    group.choice.id,
    Object.fromEntries(group.rows.map((row) => [row.id, row.savedAt ?? null])),
  ]));
}

/**
 * The menu positions the Pages list shows, live and draft, the way
 * cmsPublish reads them: every document, with null for no position.
 *
 * @param {Array<{ id: string, live?: object|null, draft?: object|null }>} rows
 * @returns {{ live: Record<string, number|null>, drafts: Record<string, number|null> }}
 */
export function reviewedOrder(rows) {
  const positions = (side) => Object.fromEntries(rows.filter((row) => row[side])
    .map((row) => [row.id, row[side].order ?? null]));
  return { live: positions('live'), drafts: positions('draft') };
}

/**
 * The stamp of a draft this screen just saved: the save answer's `savedAt`.
 * A Save and publish sends it, so a save by someone else in between stops
 * the publish.
 *
 * @param {string} collection
 * @param {string} id
 * @param {{ savedAt?: number }|null|undefined} saved the save's answer
 * @returns {Record<string, Record<string, number|null>>}
 */
export function savedStamp(collection, id, saved) {
  return { [collection]: { [id]: Number.isFinite(saved?.savedAt) ? saved.savedAt : null } };
}
