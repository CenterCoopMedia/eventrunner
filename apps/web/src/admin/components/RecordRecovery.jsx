import { useEffect, useState } from 'react';
import { useAdminApi } from '../adminApi.js';
import { listWords } from '../listWords.js';

export function restoreLimitFor(collection) {
  if (collection === 'cmsSchedule') return 'Restoring the session does not restore its materials.';
  if (collection === 'cmsOrganizations') return 'Restoring the organization does not restore representative access or an edit that was waiting for review.';
  if (collection === 'cmsContent') return 'A content block can be restored only while its section is on a page.';
  if (collection === 'cmsEvents') return 'The meeting link is deleted with the event, and restoring the event does not restore it.';
  return '';
}

/** What staff do next after a deleted record is back, or ''. */
export function afterRestoreFor(collection) {
  return collection === 'cmsEvents' ? ' If people join online, add the meeting link again.' : '';
}

/** What the save left out of a restored session because it is gone (cmsCreateContent and cmsUpdateContent `leftOut`), or ''. */
export function leftOutWords(leftOut) {
  const { speakers = 0, place, location, track, parent } = leftOut ?? {};
  const gone = [
    speakers > 0 ? `${speakers} ${speakers === 1 ? 'speaker who was' : 'speakers who were'} deleted` : null,
    place ? 'a room that was removed' : null,
    track ? 'a track that was removed' : null,
    parent ? 'the session it was part of, which was deleted' : null,
  ].filter(Boolean);
  if (gone.length === 0) return '';
  return ` Restored without ${listWords(gone)}.${location ? ` The session’s location text still says “${location}”.` : ''}`;
}

// Mounted only inside an open delete confirmation. A draft with no live
// document can still have versions from an earlier delete and restore.
export default function RecordRecovery({ collection, docId }) {
  const call = useAdminApi();
  const path = `${collection}/${docId}`;
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!docId) return undefined;
    let active = true;
    call('cmsGetVersionHistory', { docPath: path, limit: 1 }).then(
      (answer) => { if (active) setResult({ path, published: Array.isArray(answer?.entries) ? answer.entries.length > 0 : null }); },
      () => { if (active) setResult({ path, published: null }); },
    );
    return () => { active = false; };
  }, [call, docId, path]);
  const published = result?.path === path ? result.published : null;
  let recovery = 'If this record has a published version, it can be restored as a draft from Version history. Without one, it cannot be restored.';
  if (published === false) recovery = 'This record has no published version and cannot be restored after deletion.';
  else if (published === true) recovery = 'Published versions can be restored as a draft from Version history.';
  return <span aria-live="polite" aria-atomic="true">{recovery} Unpublished edits are lost. {restoreLimitFor(collection)}</span>;
}
