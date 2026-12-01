import {
  collection, documentId, getDocs, limit, orderBy, query, startAfter,
} from 'firebase/firestore/lite';
import { moderationDb } from './socialModerationSource.js';

// Custom badge reports for the attendee screen (ADR 0011 section 6). The
// same lazy Lite instance as the feed moderation docket: fresh reads, no
// offline store, and nothing added to the public SDK chunk. Firestore rules
// let only staff and operators read custom_badge_reports, with every
// feature flag on or off.

export const BADGE_REPORT_LIMIT = 50;

const STATUSES = new Set(['open', 'removed', 'kept', 'reversed']);

/**
 * One page of reports, newest first, with the document id as tie-break.
 * The screen gets the target, the label, the time and the disposition,
 * never the reporter's identity.
 *
 * @param {{ createdAt: unknown, id: string }|null} cursor
 */
export async function loadCustomBadgeReports(cursor) {
  const snapshot = await getDocs(query(
    collection(moderationDb, 'custom_badge_reports'), orderBy('createdAt', 'desc'), orderBy(documentId(), 'desc'),
    ...(cursor ? [startAfter(cursor.createdAt, cursor.id)] : []), limit(BADGE_REPORT_LIMIT),
  ));
  return snapshot.docs.map((entry) => {
    const data = entry.data();
    return {
      id: entry.id,
      targetUid: typeof data.targetUid === 'string' ? data.targetUid : '',
      label: typeof data.label === 'string' ? data.label : '',
      labelKey: typeof data.labelKey === 'string' ? data.labelKey : '',
      createdAt: data.createdAt ?? null,
      status: STATUSES.has(data.status) ? data.status : 'open',
      disposedAt: data.disposedAt ?? null,
    };
  });
}
