/**
 * The length of the longest part of a title that a browser keeps on one line.
 * A hyphen or a dash is a place to break. CSS sizes the title for it
 * (index.css, .title-fits-words).
 *
 * @param {unknown} title
 * @returns {number} at least 1
 */
export function longestWord(title) {
  const words = String(title ?? '').split(/\s+|(?<=[-\u2010\u2013\u2014])/u);
  return Math.max(1, ...words.map((word) => [...word].length));
}
