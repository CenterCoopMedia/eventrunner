// SectionBlocks — renders one page section's ordered block list.
//
// Blocks arrive pre-sorted (ContentProvider.getSectionBlocks). Runs of
// collection-shaped types are batched into the semantic parent element they
// need: stats into a <dl> grid, list items into a <ul>, FAQ items into a
// stack, link groups into titled lists grouped by their `group` field.
// Everything else renders one-by-one through the registry, so an unknown
// type still hits the UnknownBlock fallback.
import './SectionBlocks.css';
import BlockRenderer from './registry.jsx';
import { BlockHeadingContext } from './blockHeading.js';
import StatBlock from './StatBlock.jsx';
import FactBlock from './FactBlock.jsx';
import ListItemBlock from './ListItemBlock.jsx';

const blockKey = (block, index) =>
  block.id ?? `${block.section}__${block.field ?? index}`;

const groupedRun = (run) => <BlockRenderer block={run[0]} run={run} />;

// How each batched run renders. Ids outside this map render individually.
const RUN_RENDERERS = {
  stat: (run) => (
    <dl className="grid gap-lg sm:grid-cols-2 lg:grid-cols-3">
      {run.map((block, i) => (
        <StatBlock key={blockKey(block, i)} block={block} />
      ))}
    </dl>
  ),
  // A run of facts is one definition list (expansion record §3.1): term and
  // description pairs, ruled between pairs, across the section. FactBlock
  // renders one pair, so the <dl> is drawn here.
  fact: (run) => (
    <dl className="definition-list">
      {run.map((block, i) => (
        <FactBlock key={blockKey(block, i)} block={block} />
      ))}
    </dl>
  ),
  list_item: (run) => (
    <ul className="list-disc space-y-xs ps-5">
      {run.map((block, i) => (
        <ListItemBlock key={blockKey(block, i)} block={block} />
      ))}
    </ul>
  ),
  faq_item: (run) => (
    <div className="space-y-sm">
      {run.map((block, i) => (
        <BlockRenderer key={blockKey(block, i)} block={block} />
      ))}
    </div>
  ),
  link_group: groupedRun,
  sponsor_package: groupedRun,
};

// Runs whose rows open on a top rule. A question is a closed box instead,
// so a run of them keeps its edge.
const RULED_RUNS = new Set(['stat', 'fact', 'link_group', 'sponsor_package']);

/**
 * The blocks in order, with consecutive blocks of a run type (stats, facts,
 * list items, questions, link groups, sponsor packages) drawn as one run.
 * With `lead`, a ruled run that opens the section is marked `.section-lead`,
 * so index.css can drop its first row's rules under the section's separator.
 * With `side`, the right column's opening run is marked `.section-lead-side`;
 * SectionBlocks.css drops its rules only while it shares the first row.
 */
function renderBlocks(blocks, lead = false, side = false) {
  const rendered = [];
  let i = 0;
  while (i < blocks.length) {
    const type = blocks[i].blockType;
    if (Object.prototype.hasOwnProperty.call(RUN_RENDERERS, type)) {
      const run = [];
      while (i < blocks.length && blocks[i].blockType === type) {
        run.push(blocks[i]);
        i += 1;
      }
      rendered.push(
        <div key={`run-${type}-${blockKey(run[0], i)}`} className={rendered.length === 0 && RULED_RUNS.has(type) ? (lead && 'section-lead') || (side && 'section-lead-side') || undefined : undefined}>
          {RUN_RENDERERS[type](run)}
        </div>,
      );
    } else {
      rendered.push(
        <BlockRenderer key={blockKey(blocks[i], i)} block={blocks[i]} />,
      );
      i += 1;
    }
  }
  return rendered;
}

/**
 * The blocks' own headings at `level`. With `lead`, the first block's
 * heading is an h2 and the rest are at `level` (blockHeading.js). With
 * neither, the blocks keep their defaults.
 */
function withHeadings(nodes, level, lead) {
  if (!level && !lead) return nodes;
  return nodes.map((node, index) => (
    <BlockHeadingContext.Provider key={node.key} value={index === 0 && lead ? { level: 2 } : { level: level ?? 3 }}>
      {node}
    </BlockHeadingContext.Provider>
  ));
}

/**
 * @param {{ blocks: object[], layout?: 'reading'|'columns', headingLevel?: 2 | 3, leadHeading?: boolean }} props
 *   `layout` is the section's stored choice (lib/pageLayout.js
 *   sectionLayoutOf). `columns` puts the first half of the blocks in the
 *   left column and the rest in the right, once the section is wide enough;
 *   blocks are counted one by one, so four questions split two and two. The
 *   frame is a size container, so a narrow section stacks as a phone does.
 *   `headingLevel` and `leadHeading` come from sectionNaming (issue #2018).
 */
export default function SectionBlocks({ blocks, layout = 'reading', headingLevel, leadHeading = false }) {
  if (!blocks?.length) return null;

  if (layout === 'columns') {
    // The first half of the blocks fills the left column and the rest the
    // right, so reading order is the same in two columns as in one: text
    // then its picture, or a list of places split down the middle. The
    // right column is marked so a page's opening (the long read drop cap)
    // stays on the first block only.
    // A run of link groups stays whole: its links are listed under one
    // heading per group, so the split falls before the run (or after it,
    // when the run opens the section).
    let half = Math.ceil(blocks.length / 2);
    const insideLinks = (at) => at > 0 && at < blocks.length
      && blocks[at].blockType === 'link_group' && blocks[at - 1].blockType === 'link_group';
    if (insideLinks(half)) {
      let start = half;
      while (insideLinks(start)) start -= 1;
      if (start > 0) half = start;
      else while (insideLinks(half)) half += 1;
    }
    return (
      <div className="section-blocks-frame">
        <div className="section-blocks section-blocks--columns">
          <div className="space-y-lg">{withHeadings(renderBlocks(blocks.slice(0, half), true), headingLevel, leadHeading)}</div>
          {half < blocks.length ? (
            <div className="section-blocks__rest space-y-lg">{withHeadings(renderBlocks(blocks.slice(half), false, true), headingLevel)}</div>
          ) : null}
        </div>
      </div>
    );
  }
  // Movement settles each block in turn as it reaches the screen (#2055);
  // the attribute does nothing on a site with movement off.
  return (
    <div className="space-y-lg" data-reveal-group="">
      {withHeadings(renderBlocks(blocks, true), headingLevel, leadHeading)}
    </div>
  );
}
