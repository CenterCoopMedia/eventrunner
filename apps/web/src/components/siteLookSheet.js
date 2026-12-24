import siteLookHref from './siteLook.css?url';
import listingsHref from './siteLookListings.css?url';
import playbillHref from './siteLookPlaybill.css?url';
import mosaicHref from './siteLookMosaic.css?url';

// The look at rest (#2055) is a stylesheet of its own, so a site that keeps
// today's look downloads none of it. A build whose snapshot turns a look
// option on links it in the first HTML (vite.config.js, snapshot-look-css),
// so it paints with the page. A site that turns one on later, before its
// next build, and Branding's preview link it here.
//
// A style with rules of its own has them in a second sheet, linked only where
// that style is (#550). siteLookTags.js finds each by this same name.
const HREFS = { '': siteLookHref, listings: listingsHref, playbill: playbillHref, mosaic: mosaicHref };

/** Adds the look stylesheet, and the style's own where it has one, once each. */
export function linkSiteLook(preset = '', doc = document) {
  for (const sheet of new Set(['', preset])) {
    if (!(sheet in HREFS) || doc.querySelector(`link[data-site-look="${sheet}"]`)) continue;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = HREFS[sheet];
    link.dataset.siteLook = sheet;
    doc.head.append(link);
  }
}
