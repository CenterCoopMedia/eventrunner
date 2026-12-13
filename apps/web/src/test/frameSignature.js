// What decides where a page's wait draws its figure: every wrapper from the
// wait up to `root`, with the visible elements above it at each level and
// whether anything precedes it there (a `space-y-*` margin needs that). A
// route's chunk fallback in its frame (components/routeFrames.jsx) has to
// give the same signature as the page's own wait, or the figure jumps at the
// handover (issue 1090).
export function frameSignature(root) {
  const wait = root.querySelector('.loading-state');
  if (!wait) throw new Error('frameSignature: no active wait (.loading-state) in this render');
  const levels = [];
  for (let node = wait; node && node !== root; node = node.parentElement) {
    const above = [];
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.classList.contains('sr-only')) continue;
      above.unshift(`${sibling.tagName.toLowerCase()}.${sibling.className} ${sibling.textContent.trim()}`);
    }
    levels.push({ node: `${node.tagName.toLowerCase()}.${node.className}`, first: !node.previousElementSibling, above });
  }
  return levels;
}
