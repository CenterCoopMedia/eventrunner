// The always-loaded part of public-site movement (#2055): watch for the
// data-movement attribute and load lib/siteMotion.js only when it appears,
// so a site with movement off pays for this file alone.

/**
 * Follow the movement setting for the page an element belongs to: start
 * the motion when its scope carries data-movement, stop it when that goes,
 * restart when it changes. The shell calls this once; the Branding preview
 * changes the attribute on its frame as the organizer picks.
 *
 * @param {Element|null} element an element inside the page
 * @returns {() => void}
 */
export function watchSiteMotion(element) {
  const doc = element?.ownerDocument;
  const view = doc?.defaultView;
  if (!doc || typeof view?.MutationObserver !== 'function') return () => {};
  let current = { scope: null, movement: null, stop: () => {} };
  let stopped = false;
  const sync = () => {
    const scope = element.closest('[data-movement]');
    const movement = scope?.dataset.movement ?? null;
    if (scope === current.scope && movement === current.movement) return;
    current.stop();
    const next = { scope, movement, stop: () => {} };
    current = next;
    if (!scope) return;
    // The motion code loads only for a site that turned movement on.
    import('./siteMotion.js').then(({ startSiteMotion }) => {
      if (stopped || current !== next) return;
      next.stop = startSiteMotion(scope);
    }, () => {});
  };
  const attributes = new view.MutationObserver(sync);
  attributes.observe(doc.documentElement, { attributes: true, subtree: true, attributeFilter: ['data-movement'] });
  sync();
  return () => {
    stopped = true;
    attributes.disconnect();
    current.stop();
  };
}
