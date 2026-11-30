// The text and images an organizer adds to the home page's footer section,
// drawn in the site footer on every page (#1192). Links in the same section
// stay with FooterLinkGroups.jsx.
//
// Rich text was sanitized when it was saved (functions/src/cms/richText.cjs)
// and is sanitized again here through PublicRichText. Images go through
// ImageBlock, which drops an unsafe URL. Both follow the section's stored
// order.
import ImageBlock from './blocks/ImageBlock.jsx';
import PublicRichText from './PublicRichText.jsx';

export default function FooterContent({ blocks }) {
  if (blocks.length === 0) return null;
  return (
    <div className="mt-sm flex flex-col gap-sm">
      {blocks.map((block) => block.blockType === 'image' ? (
        <div key={block.id ?? block.field} className="max-w-xs">
          <ImageBlock block={block} />
        </div>
      ) : (
        <PublicRichText
          key={block.id ?? block.field}
          value={block.value}
          lang={block.publicLanguage}
          className="rich-text max-w-prose text-caption text-text-secondary"
        />
      ))}
    </div>
  );
}
