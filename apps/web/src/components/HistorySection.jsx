// HistorySection — the home page's History section (issue #194): the
// operator's own words and pictures for the section, then the past editions
// from the Timeline list, oldest first.
//
// It is drawn through the page's `renderSection`, so the section keeps its
// place in the operator's order and slot, and deleting the section from the
// page removes the list with it. The editions come from ContentContext's
// `timeline`: the committed snapshot on first paint, then the runtime
// listener's set, so an entry published from the admin appears without a
// rebuild.
//
// THE YEAR IS EACH ENTRY'S ONLY NUMBER. a3's Timeline is an ordered list
// that draws no counter; the year sits beside the title in a <time>.
import { useId } from 'react';
import { useContent } from '../contexts/ContentContext.jsx';
import SectionBlocks from './blocks/SectionBlocks.jsx';
import SectionHead from './editorial/SectionHead.jsx';
import { useHomeLook } from './homeLook.js';
import { sectionNaming } from './sectionNaming.jsx';
import { BlockHeadingContext, useAboveTitle } from './blocks/blockHeading.js';
import PublishedTimeline from './timeline/PublishedTimeline.jsx';

/**
 * @param {{
 *   id: string,                       // the heading id the section is labelled by
 *   title: string,                    // the section's own label
 *   lang?: string,                    // the label's language
 *   blocks: object[],                 // the section's visible blocks, in order
 *   layout?: 'reading'|'columns',     // the section's layout (issue #1153)
 *   action?: import('react').ReactNode, // the section's edit link (issue #198)
 *   titleHidden?: boolean,            // heading for screen readers only (issue #1461)
 *   showTimeline?: boolean,
 * }} props
 */
export default function HistorySection({ id, title, lang, blocks, layout = 'reading', action = null, titleHidden = false, showTimeline = true }) {
  const { timeline } = useContent();
  const uid = useId();
  // In a look with a ground of its own, the content moves in and the ground
  // stays (#2055).
  const ground = useHomeLook();
  // Above the page title a banner is plain text, so it is no h2 (#2018).
  const aboveTitle = useAboveTitle();
  if (blocks.length === 0 && (!showTimeline || !timeline?.length)) return null;
  const naming = sectionNaming({ id, title, lang, hidden: titleHidden, blocks, aboveTitle }, uid);
  return (
    <section {...naming.section} className="page-section" data-reveal={ground ? undefined : ''}>
      {naming.name}
      {naming.head ? <SectionHead level={2} id={id} title={title} action={action} /> : null}
      <div className="mt-md" data-reveal={ground ? '' : undefined}>
        {blocks.length > 0 ? <SectionBlocks blocks={blocks} layout={layout} {...naming.blocks} /> : null}
        {showTimeline ? (
          <BlockHeadingContext.Provider value={{ level: naming.headingLevel }}>
            <PublishedTimeline className={blocks.length > 0 ? 'mt-lg' : ''} />
          </BlockHeadingContext.Provider>
        ) : null}
      </div>
      {titleHidden && action ? <div className="mt-sm">{action}</div> : null}
    </section>
  );
}
