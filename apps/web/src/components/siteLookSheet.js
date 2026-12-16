import siteLookHref from './siteLook.css?url';

// The look at rest (#2055) is a stylesheet of its own, so a site that keeps
// today's look downloads none of it. A build whose snapshot turns a look
// option on links it in the first HTML (vite.config.js, snapshot-look-css),
// so it paints with the page. A site that turns one on later, before its
// next build, and Branding's preview link it here.
export const SITE_LOOK_HREF = siteLookHref;

/** Adds the look stylesheet to `doc` once. */
export function linkSiteLook(doc = document) {
  if (doc.querySelector('link[data-site-look]')) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = siteLookHref;
  link.dataset.siteLook = '';
  doc.head.append(link);
}
