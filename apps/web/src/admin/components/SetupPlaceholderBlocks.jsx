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
//
// A new site has over 20 of these, and most events need only some. Visitors
// see none of them (shared/seed isStarterContent), so one button leaves out
// every one nobody has edited: hidden, still on its page, and shown again
// from its editor. A page with nothing left to show is hidden with them, so
// no menu leads to an empty page. A legal clause is never optional, so it
// stays.
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { pageEditRevision } from 'shared/pageEditing';
import { isStarterContent } from 'shared/seed';
import { countsAsSeeded } from 'shared/seedCount';
import { VENUE_MAP_PAGE_ID } from 'shared/venue';
import { readsSettings } from 'shared/settingsContent';
import { useAdminApi } from '../adminApi.js';
import { contentError } from '../contentError.js';
import { summarizePublish } from '../publishResult.js';
import { reviewedAt, savedStamp } from '../publishStamps.js';
import { useAdminContent } from '../useAdminContent.js';
import { useAdminPages } from '../useAdminPages.js';
import { blockPlacements, contentBlockTitle, toEditableContent } from '../contentDoc.js';
import { toPagePayload } from '../pageDoc.js';
import { editorPathFor } from '../pendingChanges.js';
import { isDrawable } from '../../contexts/ContentContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { CONTACT_PATH } from '../../lib/contactRoute.js';
import BlockPlacement from './BlockPlacement.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { Notice, secondaryButtonClass } from './formControls.jsx';

const COLLECTION = 'cmsContent';
/** Saves at one time, so 20 blocks take seconds and the server is not flooded. */
const SAVES_AT_ONCE = 4;

/** Pages that draw the venue map or the contact form without a block. */
const SHOWS_SETTINGS = new Set([VENUE_MAP_PAGE_ID, CONTACT_PATH.slice(1)]);

/** Whether a draft only hides its live document: what an earlier press saves, and no edit of anybody's. */
const onlyHides = (draft, live, wordsOf) => draft?.visible === false
  && JSON.stringify(wordsOf({ ...draft, visible: true })) === JSON.stringify(wordsOf({ ...live, visible: true }));

/**
 * The live pages of the client's own that show nothing once `left` is hidden.
 * A page with a draft of its own stays, unless an earlier press left that draft.
 */
function pagesLeftEmpty(pages, blocks, left) {
  return pages.filter(({ id, live, draft, state }) => {
    if (live?.visible !== true || live.systemPage !== false || SHOWS_SETTINGS.has(id)) return false;
    if (state?.id !== 'live' && !onlyHides(draft, live, toPagePayload)) return false;
    const sections = new Set((live.sections ?? []).map((section) => section.id));
    const own = blocks.filter((row) => sections.has(row.live?.section) || sections.has(row.current?.section));
    // An edit that waits to be published keeps the page, also a half-finished
    // one that still says [Replace].
    return own.some((row) => left.has(row.id)) && own.every((row) => left.has(row.id) || (!isDrawable(row.live)
      && (row.draft?.status !== 'dirty' || onlyHides(row.draft, row.live, toEditableContent))));
  });
}

/** @param {{ onChanged: (message: string) => void }} props called when blocks left the list, so the step checks again; the page keeps the message, because a finished step drops this list */
export default function SetupPlaceholderBlocks({ onChanged }) {
  const call = useAdminApi();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // Pages this button hid, kept until the result names them.
  const hiddenRef = useRef([]);
  const [notice, setNotice] = useState(null);
  const blocks = useAdminContent();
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
        ...block,
        title: contentBlockTitle(doc),
        places,
        to: editorPathFor('cmsContent', block, pages.rows) ?? '/admin/pages',
        edited: row.state?.id === 'dirty',
        // An earlier press can leave a draft that only hides the block. A
        // block that reads the settings stays: it fills itself later.
        optional: (row.state?.id === 'live' || onlyHides(row.draft, row.live, toEditableContent)) && isStarterContent(row.live)
          && !readsSettings(row.live),
      };
    })
    // Placed first; the sort is stable, so each group keeps the rows' order.
    .sort((a, b) => Number(b.places.length > 0) - Number(a.places.length > 0)) : [];
  const optional = seeded.filter((block) => block.optional);

  const hiddenPagesNote = () => (hiddenRef.current.length > 0
    ? ` These pages have nothing left to show, so they are hidden: ${hiddenRef.current.join(', ')}.` : '');

  const leaveOut = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const ids = optional.map((block) => block.id);
      // The pages first: a stop after them leaves the blocks to press for again.
      const empty = pagesLeftEmpty(pages.rows, blocks.rows, new Set(ids));
      const pageStamps = {};
      for (const { id, live, draft } of empty) {
        if (draft?.visible === false) {
          Object.assign(pageStamps, reviewedAt('cmsPages', [id], pages.rows).cmsPages);
          continue;
        }
        const saved = await call('cmsSavePage', { page: toPagePayload({ ...live, id, visible: false }), expectedRevision: pageEditRevision(draft, live) });
        Object.assign(pageStamps, savedStamp('cmsPages', id, saved).cmsPages);
      }
      if (empty.length > 0) {
        const pageIds = empty.map((page) => page.id);
        const hidden = summarizePublish(await call('cmsPublish', { collection: 'cmsPages', docIds: pageIds, starterOnly: true, reviewedAt: { cmsPages: pageStamps } }), 'cmsPages', pageIds);
        hiddenRef.current.push(...empty.filter((page) => hidden.published.includes(page.id)).map((page) => page.live.label));
        if (!hidden.ok) throw Object.assign(new Error(hidden.message), { contentPublishResult: true });
      }
      const shown = reviewedAt(COLLECTION, ids, blocks.rows)[COLLECTION];
      const stamps = {};
      const waiting = [...optional];
      const saves = await Promise.allSettled(Array.from({ length: SAVES_AT_ONCE }, async () => {
        for (let block = waiting.shift(); block; block = waiting.shift()) {
          const { id, section, field } = block;
          const saved = await call('cmsUpdateContent', { collection: COLLECTION, section, field, fields: {}, visible: false, starterOnly: true, reviewedAt: shown[id] })
            // One refusal stops the rest, so no save runs on into the next press.
            .catch((err) => { waiting.length = 0; throw err; });
          Object.assign(stamps, savedStamp(COLLECTION, id, saved)[COLLECTION]);
        }
      }));
      const refused = saves.find((save) => save.status === 'rejected');
      if (refused) throw refused.reason;
      const response = await call('cmsPublish', { collection: COLLECTION, docIds: ids, reviewedAt: { [COLLECTION]: stamps } });
      const verdict = summarizePublish(response, COLLECTION, ids, 'blocks');
      if (!verdict.ok) throw Object.assign(new Error(verdict.message), { contentPublishResult: true });
      onChanged(`${optional.length === 1 ? '1 block is' : `${optional.length} blocks are`} left out.${hiddenPagesNote()} To use one later, make it visible in Pages.`);
      hiddenRef.current = [];
    } catch (err) {
      setNotice({ tone: 'error', message: `${contentError(err, { fallback: 'Not every block was left out. Try again.' }).message}${hiddenPagesNote()}` });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // The list arrives after the step, so it opens on request: the one line
  // that names it holds its place while the blocks load (layout shift 0).
  let summary = 'Finding the blocks…';
  if (failed) summary = 'The blocks could not be listed.';
  else if (ready) summary = seeded.length === 1 ? 'Show the 1 block' : `Show the ${seeded.length} blocks`;
  return (
    <div className="grid gap-2xs">
      <p className="text-admin-sm text-admin-ink-secondary">
        Visitors do not see a block that starts with [Replace]. Write and publish the ones you want, then leave out the rest.
      </p>
      <details className="text-admin-sm">
        <summary aria-live="polite" className="cursor-pointer font-semibold text-admin-ink">{summary}</summary>
        {ready && seeded.length === 0 ? (
          <p className="text-admin-ink-secondary">No published block has placeholder text now. Check again to update this step.</p>
        ) : null}
        {optional.length > 0 ? (
          <button type="button" className={`${secondaryButtonClass} my-xs`} onClick={leaveOut} aria-busy={busy || undefined} aria-disabled={busy || undefined}>
            <BusyLabel busy={busy} pending="Leaving out the blocks…">{optional.length === 1 ? 'Leave out the 1 block nobody edited' : `Leave out the ${optional.length} blocks nobody edited`}</BusyLabel>
          </button>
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
      {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}
    </div>
  );
}
