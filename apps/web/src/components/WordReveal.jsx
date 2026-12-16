import { Children, cloneElement, isValidElement } from 'react';
import { accentOwnLine, accentWordRange } from 'shared/themeAppearance';

// Headline words that drop in one after another (#2055). Each word is its
// own span with its place in the line, and the movement stylesheet moves
// them only when the site's movement is on and the reader allows motion;
// otherwise the spans are plain inline text. `accent` sets words in the
// handwritten accent face where the site chose one: the organizer's
// `accentWords` where the headline holds them, otherwise the last word.
// The marked words share one phrase span, so a phrase that fits on a line
// moves to the next line whole rather than splitting. The text a screen
// reader hears is the same either way. With `ownLine` the phrase is a
// block of its own inside the one heading; the spaces around it stay as
// text, so the heading still reads as one sentence. The stagger stops
// growing after STAGGER_WORDS, so the last word of a long headline is not
// held back.
const STAGGER_WORDS = 6;

function words(text, accent, accentWords, ownLine) {
  const parts = text.split(/(\s+)/).filter(Boolean);
  const headlineWords = parts.filter((part) => !/^\s+$/.test(part));
  const range = accent ? accentWordRange(headlineWords, accentWords) : null;
  const line = Boolean(range) && accentOwnLine(headlineWords, accentWords, ownLine);
  // The phrase leads a line when it starts the headline or has its own.
  const className = `headline-accent${line ? ' headline-accent--line' : ''}${range && (line || range[0] === 0) ? ' headline-accent--lead' : ''}`;
  const out = [];
  let phrase = null;
  let index = 0;
  parts.forEach((part, at) => {
    if (/^\s+$/.test(part)) {
      (phrase && index <= range[1] ? phrase : out).push(part);
      return;
    }
    const i = index;
    index += 1;
    const span = (
      <span key={at} className="word-reveal__word" style={{ '--word-index': Math.min(i, STAGGER_WORDS) }}>
        {part}
      </span>
    );
    if (range && i === range[0]) phrase = [];
    if (phrase && i <= range[1]) {
      phrase.push(span);
      if (i === range[1]) {
        out.push(<span key={`accent-${at}`} className={className}>{phrase}</span>);
      }
      return;
    }
    out.push(span);
  });
  return out;
}

/**
 * The same headline, split into words. A string splits; an element whose
 * only child is a string (the hero's language span) splits inside itself;
 * anything else is returned as it came.
 *
 * @param {import('react').ReactNode} node
 * @param {{ accent?: boolean, accentWords?: string, ownLine?: boolean }} [options]
 */
export function revealWords(node, { accent = false, accentWords = '', ownLine } = {}) {
  if (typeof node === 'string') return words(node, accent, accentWords, ownLine);
  if (isValidElement(node) && typeof node.props.children === 'string' && Children.count(node.props.children) === 1) {
    return cloneElement(node, undefined, words(node.props.children, accent, accentWords, ownLine));
  }
  return node;
}
