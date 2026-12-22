// The overview's Content readiness panel (issue #181): per collection, the
// records on the site against the records with unpublished changes.
//
// "On the site" is the live collection's `visible == true` count, which is
// what the public rules serve; "Unpublished changes" is the drafts with
// `status == 'dirty'`, the same predicate the CMS publishes from, so this
// table cannot disagree with the pending-changes count anywhere else. The
// column does not say "saved": in this product that word is an attendee's
// bookmark.
//
// A ruled table (design vocabulary §3.4), every figure printed as the
// endpoint answered it, zero as "0". When nothing at all is on the site the
// panel says so in a sentence as well, so an empty deployment reads as one
// rather than as a table of zeros to add up.
import { Link } from 'react-router';
import { Panel } from '../components/formControls.jsx';
import RuledTable from '../components/RuledTable.jsx';
import { Figure } from './figures.jsx';

/** The rows, in the order an operator meets them on the rail. */
const COLLECTIONS = Object.freeze([
  ['cmsPages', 'Pages', '/admin/pages'],
  ['cmsContent', 'Content blocks', '/admin/pages'],
  ['cmsSchedule', 'Sessions', '/admin/sessions'],
  ['cmsOrganizations', 'Organizations', '/admin/organizations'],
  ['cmsTimeline', 'Timeline', '/admin/timeline'],
  ['cmsUpdates', 'Updates', '/admin/updates'],
  ['cmsEvents', 'Small events', '/admin/events'],
]);

// A conference site has no small events, so the row appears there only with a
// figure to show. An organization site always has the row. It has no pages for
// sessions and organizations, so records from before get no row.
const inUse = (content, organization) => ([id]) => (organization
  ? id !== 'cmsSchedule' && id !== 'cmsOrganizations'
  : id !== 'cmsEvents' || (content?.cmsEvents?.published ?? 0) + (content?.cmsEvents?.drafts ?? 0) > 0);

const COLUMNS = Object.freeze([
  { id: 'collection', label: 'Content' },
  { id: 'published', label: 'On the site', numeric: true },
  { id: 'drafts', label: 'Unpublished changes', numeric: true },
]);

/**
 * The header's Review changes is this panel's action too, so the panel
 * carries no second button. `pending` holds every row at its final size
 * until the figures arrive.
 *
 * @param {{ content: Record<string, { published: number, drafts: number }>|undefined, pending?: boolean, organization?: boolean }} props
 */
export default function ReadinessPanel({ content, pending = false, organization = false }) {
  const rows = COLLECTIONS.filter(inUse(content, organization)).map(([id, label, to]) => ({
    id,
    cells: {
      collection: to ? <Link to={to} className="admin-readiness-link">{label}</Link> : label,
      published: <Figure value={content?.[id]?.published} pending={pending} />,
      drafts: <Figure value={content?.[id]?.drafts} pending={pending} />,
    },
  }));
  const nothingLive = !pending && COLLECTIONS.every(([id]) => (content?.[id]?.published ?? 0) === 0);
  return (
    <Panel title="Content readiness" description="Records on the site and records with unpublished changes, by content type." className="admin-readiness-panel">
      <div className="flex flex-col gap-sm">
        {nothingLive ? (
          <p className="text-admin-base text-admin-ink">Nothing is on the site yet.</p>
        ) : null}
        <RuledTable
          caption="Records on the site and records with unpublished changes, by content type."
          hideCaption
          columns={COLUMNS}
          rows={rows}
          tableClassName="admin-readiness-table"
        />
      </div>
    </Panel>
  );
}
