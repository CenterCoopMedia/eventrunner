// Only the version list and the rules test of its query use this. It has its
// own file so the admin's first download leaves it out.

/** Newest saved version for each record absent from both live and drafts. */
export function removedVersionRecords(collection, versions, currentRows) {
  const current = new Set(currentRows.filter((row) => row.current).map((row) => row.id));
  const latest = new Map();
  const prefix = `${collection}/`;
  for (const entry of versions) {
    if (typeof entry.docPath !== 'string' || !entry.docPath.startsWith(prefix)) continue;
    const id = entry.docPath.slice(prefix.length);
    if (!id || id.includes('/') || current.has(id)) continue;
    if (!latest.has(id) || entry.revision > latest.get(id).revision) latest.set(id, { ...entry, id });
  }
  return [...latest.values()];
}
