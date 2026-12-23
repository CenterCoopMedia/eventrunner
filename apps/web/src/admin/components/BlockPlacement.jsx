// Where a content block is, in words: the publish queue and the setup step's
// placeholder list both use this, so the marks of `blockPlacements`
// (contentDoc.js) read the same in both (#2060).

/** Up to this many places are listed in the row; more fold into a list. */
const PLACES_SHOWN = 3;

function placeWords({ page, section, liveOnly, draftOnly, hidden, siteWide }) {
  const where = siteWide ? `Every page › ${section}` : `${page} › ${section}`;
  if (liveOnly) return `${where} (live; the page draft takes it off)`;
  if (draftOnly) return `${where} (in the page draft; not live yet)`;
  if (hidden) return `${where} (not shown to visitors)`;
  return where;
}

/** A content block's page and section, every place it is reused, or that it is on no page (issue #2022). */
export function placementWords(placements) {
  if (placements.length === 0) return 'Not on any page';
  if (placements.length > PLACES_SHOWN) return `On ${placements.length} pages`;
  return placements.map(placeWords).join('; ');
}

export default function BlockPlacement({ placements }) {
  const words = placementWords(placements);
  const className = 'block text-admin-sm text-admin-ink-secondary wrap-anywhere';
  if (placements.length <= PLACES_SHOWN) return <span className={className}>{words}</span>;
  return (
    <details className={className}>
      <summary>{words}</summary>
      <ul className="mt-3xs list-disc ps-md">
        {placements.map((place) => <li key={place.pageId}>{placeWords(place)}</li>)}
      </ul>
    </details>
  );
}
