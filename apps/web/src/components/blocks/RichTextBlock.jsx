// richtext: formatted body copy (BLOCK_TYPES.richtext).
//
// The value is CMS-authored HTML; it reaches the DOM only through
// sanitizeHtml's allowlist (no script/style/iframe/event handlers — see
// src/lib/sanitizeHtml.js). Typography for the subset lives in the
// .rich-text component class (index.css).
//
// In a section whose block headings are h2 (a hidden title), the authored
// headings move up a level with the same look, so the outline skips none
// (#2039, sanitizeHtml liftHeadings).
import PublicRichText from '../PublicRichText.jsx';
import { useBlockHeading } from './blockHeading.js';

export default function RichTextBlock({ block }) {
  const { level } = useBlockHeading();
  return <PublicRichText value={block?.value} lang={block?.publicLanguage} liftHeadings={level === 2} className="rich-text" />;
}
