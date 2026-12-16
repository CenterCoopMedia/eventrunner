import { Children, cloneElement, isValidElement } from 'react';

// Headline words that drop in one after another (#2055). Each word is its
// own span with its place in the line, and components/siteMotion.css moves
// them only when the site's movement is on and the reader allows motion;
// otherwise the spans are plain inline text. The stagger stops growing
// after STAGGER_WORDS, so the last word of a long headline is not held
// back. `accent` sets the last word in the handwritten accent face where
// the site chose one.
const STAGGER_WORDS = 6;

function words(text, accent) {
  const parts = text.split(/(\s+)/).filter(Boolean);
  const count = parts.filter((part) => !/^\s+$/.test(part)).length;
  let index = 0;
  return parts.map((part, at) => {
    if (/^\s+$/.test(part)) return part;
    const i = index;
    index += 1;
    const last = accent && count > 1 && i === count - 1;
    return (
      <span key={at} className={last ? 'word-reveal__word headline-accent' : 'word-reveal__word'} style={{ '--word-index': Math.min(i, STAGGER_WORDS) }}>
        {part}
      </span>
    );
  });
}

/**
 * The same headline, split into words. A string splits; an element whose
 * only child is a string (the hero's language span) splits inside itself;
 * anything else is returned as it came.
 *
 * @param {import('react').ReactNode} node
 * @param {{ accent?: boolean }} [options]
 */
export function revealWords(node, { accent = false } = {}) {
  if (typeof node === 'string') return words(node, accent);
  if (isValidElement(node) && typeof node.props.children === 'string' && Children.count(node.props.children) === 1) {
    return cloneElement(node, undefined, words(node.props.children, accent));
  }
  return node;
}
