// What decides where a page's wait draws its figure: every wrapper from the
// wait up to `root`, with the visible elements above it at each level and
// whether anything precedes it there (a `space-y-*` margin needs that). A
// route's chunk fallback in its frame (components/routeFrames.jsx) has to
// give the same signature as the page's own wait, or the figure jumps at the
// handover (issue 1090).
//
// When a shown page suspends, React keeps its old tree in the DOM under
// `display: none` beside the fallback. That tree draws nothing, but Tailwind
// 3's `space-y-*` selector (`:not([hidden]) ~ :not([hidden])`) still counts
// it, so it decides `first` only under a `space-y-*` parent.
const hidden = (node) => node.closest('[style*="display: none"]') !== null;

/** The wait a reader sees: the first `.loading-state` outside a hidden tree. */
export function activeWait(root) {
  return [...root.querySelectorAll('.loading-state')].find((wait) => !hidden(wait)) ?? null;
}

export function frameSignature(root) {
  const wait = activeWait(root);
  if (!wait) throw new Error('frameSignature: no active wait (.loading-state) in this render');
  const levels = [];
  for (let node = wait; node && node !== root; node = node.parentElement) {
    const spaced = /(^|\s)space-y-/.test(node.parentElement?.className ?? '');
    const above = [];
    let first = true;
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (spaced || !hidden(sibling)) first = false;
      if (sibling.classList.contains('sr-only') || hidden(sibling)) continue;
      above.unshift(`${sibling.tagName.toLowerCase()}.${sibling.className} ${sibling.textContent.trim()}`);
    }
    levels.push({ node: `${node.tagName.toLowerCase()}.${node.className}`, first, above });
  }
  return levels;
}
