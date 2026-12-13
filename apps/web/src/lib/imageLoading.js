// How a public image loads (issue #1938). Every image waits (lazy) except
// the one a page names as its first visible picture, which is usually the
// page's largest paint: that one loads at once and ahead of other requests.
// The Firebase SDK gate (lib/firebaseLoader.js) also waits for it, so the
// SDK does not share its bandwidth.
//
// A grid or list names only its first image. The rest of its first row loads
// lazily, which a browser still does at once for an image in view.

/**
 * @param {boolean} priority the page's first visible image
 * @returns {{ loading?: 'lazy', fetchpriority?: 'high' }} attributes for the <img>
 */
export function imageLoading(priority) {
  return priority ? { fetchpriority: 'high' } : { loading: 'lazy' };
}
