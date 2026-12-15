// The blocks behind "Replace the placeholder text" on Set up your event
// (#2007). The check counts PUBLISHED content blocks that still carry the
// seed's flag and its [Replace] text (webMcpDiagnostics readEventReadiness).
// A seeded block filled from the event settings is left out: it is meant to
// stay the seed's. A save writes a draft
// without the flag, and the flag leaves the live block when that draft is
// published, so each block says whether it waits for an edit or only for
// Publish. Each links to its editor and names every page and section it is
// on (blockPlacements). The list opens on request, so its late arrival
// moves nothing.
import { Link } from 'react-router';
import { isStarterContent } from 'shared/seed';
import { useAdminRecords } from '../useAdminRecords.js';
import { useAdminPages } from '../useAdminPages.js';
import { blockPlacements, contentBlockTitle } from '../contentDoc.js';
import { editorPathFor } from '../pendingChanges.js';

function placeWords(places) {
  if (places.length === 0) return 'On no page';
  return places.map((place) => `${place.page} › ${place.section}`).join('; ');
}

export default function SetupPlaceholderBlocks() {
  const blocks = useAdminRecords('cmsContent');
  const pages = useAdminPages();
  const failed = Boolean(blocks.error || pages.error);
  const ready = blocks.ready && pages.ready;
  const seeded = ready ? blocks.rows
    .filter((row) => row.live?.seeded === true && isStarterContent(row.live))
    .map((row) => {
      const doc = row.current ?? row.live;
      const block = { id: row.id, section: doc.section, field: doc.field };
      return {
        id: row.id,
        title: contentBlockTitle(doc),
        places: placeWords(blockPlacements(block, pages.rows)),
        to: editorPathFor('cmsContent', block, pages.rows) ?? '/admin/pages',
        edited: row.state?.id === 'dirty',
      };
    }) : [];
  // The list arrives after the step, so it opens on request: the one line
  // that names it holds its place while the blocks load (layout shift 0).
  let summary = 'Finding the blocks…';
  if (failed) summary = 'The blocks could not be listed.';
  else if (ready) summary = seeded.length === 1 ? 'Show the 1 block' : `Show the ${seeded.length} blocks`;
  return (
    <div className="grid gap-2xs">
      <p className="text-admin-sm text-admin-ink-secondary">
        This check reads the published text. Saving a block keeps a draft, and the block clears when you publish it.
      </p>
      <details className="text-admin-sm">
        <summary aria-live="polite" className="cursor-pointer font-semibold text-admin-ink">{summary}</summary>
        {ready && seeded.length === 0 ? (
          <p className="text-admin-ink-secondary">No published block has placeholder text now. Check again to update this step.</p>
        ) : null}
        {seeded.length > 0 ? (
          <ul aria-label="Blocks with placeholder text" className="divide-y divide-admin-rule-hairline">
            {seeded.map((block) => (
              <li key={block.id} className="flex flex-wrap items-baseline justify-between gap-x-sm gap-y-3xs py-xs">
                <span className="flex min-w-0 flex-col">
                  <Link to={block.to} className="font-semibold text-admin-ink underline wrap-anywhere">{block.title}</Link>
                  <span className="text-admin-ink-secondary wrap-anywhere">{block.places}</span>
                </span>
                <span className="text-admin-ink-secondary">
                  {block.edited ? 'Edited. Publish it to clear this.' : 'Not edited yet.'}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </details>
    </div>
  );
}
