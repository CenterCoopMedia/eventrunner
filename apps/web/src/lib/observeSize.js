// Size observation for layout code (#1419). Every size observer in the app
// goes through here.
//
// A ResizeObserver callback that changes the size of an observed node in the
// same frame makes the browser report "ResizeObserver loop completed with
// undelivered notifications". The callers measure and then write layout (a
// state, a style, an attribute), so `onResize` runs at the next animation
// frame, after the browser has delivered every notification, and several
// notifications in one frame run it once.
//
// A node inside another document (a page editor preview frame) is never
// observed from this window. The observation is delivered with this
// document's observers, and when a measurement in the same delivery lays the
// frame out again, the frame's node is left undelivered and the browser
// reports the loop error (Chrome and Safari, #1419). The frame's own
// ResizeObserver never runs: the preview sandbox has no scripts. Such a node,
// and every node where ResizeObserver is missing, follows its own window's
// resize event instead.

/**
 * @param {Element|Element[]} targets
 * @param {() => void} onResize
 * @returns {{ observe: (node: Element) => void, disconnect: () => void }}
 */
export function observeSize(targets, onResize) {
  const Observer = globalThis.ResizeObserver;
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      onResize();
    });
  };
  const observer = typeof Observer === 'function' ? new Observer(schedule) : null;
  const views = new Set();
  const observe = (node) => {
    if (!node) return;
    if (observer && node.ownerDocument === globalThis.document) {
      observer.observe(node);
      return;
    }
    const view = node.ownerDocument?.defaultView;
    if (!view || views.has(view)) return;
    views.add(view);
    view.addEventListener('resize', schedule);
  };
  (Array.isArray(targets) ? targets : [targets]).forEach(observe);
  return {
    observe,
    disconnect() {
      observer?.disconnect();
      views.forEach((view) => view.removeEventListener('resize', schedule));
      views.clear();
      cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
