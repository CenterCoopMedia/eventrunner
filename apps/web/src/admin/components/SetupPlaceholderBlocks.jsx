// The blocks behind "Replace the placeholder text" on Set up your event
// (#2007): every published block the check counts (shared/seed
// countsAsSeeded, the counter readEventReadiness uses), so the list and the
// count always agree. A save writes a draft without the flag, and the flag
// leaves the live block when that draft is published, so each block says
// whether it waits for an edit or only for Publish. Each links to its editor
// and names every page and section it is on (BlockPlacement). A block on
// no page still counts, since a section put back later would show its
// starter text; it is listed after the placed ones and links to its row on
// the Pages list, where it can be moved to a section or deleted (#2060). The list opens on
// request, so its late arrival moves nothing.
import { Link } from 'react-router';
import { countsAsSeeded } from 'shared/seedCount';
import { useAdminRecords } from '../useAdminRecords.js';
import { useAdminPages } from '../useAdminPages.js';
import { blockPlacements, contentBlockTitle } from '../contentDoc.js';
import { editorPathFor } from '../pendingChanges.js';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import BlockPlacement from './BlockPlacement.jsx';

export default function SetupPlaceholderBlocks() {
  const blocks = useAdminRecords('cmsContent');
  const pages = useAdminPages();
  const { eventConfig, features } = useEventConfig();
  const failed = Boolean(blocks.error || pages.error);
  const ready = blocks.ready && pages.ready;
  const seeded = ready ? blocks.rows
    .filter((row) => countsAsSeeded(row.live, eventConfig))
    .map((row) => {
      const doc = row.current ?? row.live;
      const block = { id: row.id, section: doc.section, field: doc.field };
      const places = blockPlacements(block, pages.rows, features);
      return {
        id: row.id,
        title: contentBlockTitle(doc),
        places,
        to: editorPathFor('cmsContent', block, pages.rows) ?? '/admin/pages',
        edited: row.state?.id === 'dirty',
      };
    })
    // Placed first; the sort is stable, so each group keeps the rows' order.
    .sort((a, b) => Number(b.places.length > 0) - Number(a.places.length > 0)) : [];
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
                  <BlockPlacement placements={block.places} />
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
