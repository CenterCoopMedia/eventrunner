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
// and every node where ResizeObserver is missing, is measured again when its
// window resizes and when its document loads a stylesheet, image or font,
// which lays the document out again without resizing the window.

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
  // Each document's window is kept from the moment it is observed. A frame
  // that loads its srcdoc after the first render replaces the document in
  // the same window, and the old document's defaultView is then null. A
  // listener removed through it would stay on the window and keep measuring
  // the detached page as zero high.
  const documents = new Map();
  const observe = (node) => {
    if (!node) return;
    const doc = node.ownerDocument;
    if (observer && doc === globalThis.document) {
      observer.observe(node);
      return;
    }
    const view = doc?.defaultView;
    if (!view || documents.has(doc)) return;
    documents.set(doc, view);
    view.addEventListener('resize', schedule);
    doc.addEventListener('load', schedule, true);
    doc.fonts?.addEventListener('loadingdone', schedule);
  };
  (Array.isArray(targets) ? targets : [targets]).forEach(observe);
  return {
    observe,
    disconnect() {
      observer?.disconnect();
      documents.forEach((view, doc) => {
        view.removeEventListener('resize', schedule);
        doc.removeEventListener('load', schedule, true);
        doc.fonts?.removeEventListener('loadingdone', schedule);
      });
      documents.clear();
      cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
