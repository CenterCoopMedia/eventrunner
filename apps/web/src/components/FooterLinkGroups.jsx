// The home page's `footer` section, drawn in the site footer on every page.
//
// The seed describes the section as "Grouped links, text and images
// rendered in the page footer" (scripts/lib/seed.cjs), and an operator edits it under the home
// page in Content. The footer never drew it; the home body did, under a
// "Footer links" heading (launch rehearsal, v1280-home.png). Now the home
// body leaves it out (Home.jsx) and this draws it here.
//
// The section belongs to the home page document, so it is drawn only while
// that document states it: a deleted section draws nothing, even though its
// blocks stay in cmsContent. Blocks follow the same reader rules as
// LinkGroupBlock: an unsafe href is dropped, an in-site path renders through
// the router's <Link> (the demo runs under HashRouter), and a link to a
// section that is off or to a page that is not public is not drawn
// (lib/linkTargets.js).
//
// Each group's name labels its own list. It is a label, not a heading, so
// the footer adds nothing to the page's heading outline.
import { useId } from 'react';
import { PublicLink as Link } from './PublicLink.jsx';
import { internalRoutePath } from 'shared/languageUrls';
import { isSafeHref } from '../lib/sanitizeHtml.js';
import { withoutSwitchedOffLinks } from '../lib/linkTargets.js';
import { contactLinkUrl, mailtoAddress } from '../lib/contactRoute.js';

/** The id of the home page section this component draws. */
export const FOOTER_SECTION_ID = 'footer';

/**
 * One key per footer destination: an in-site path without its trailing
 * slash, a mailto: address in lower case, or any other URL whole.
 *
 * @param {string} url
 */
export function footerHrefKey(url) {
  const address = mailtoAddress(url);
  if (address) return `mailto:${address}`;
  const value = String(url ?? '').trim();
  // Only an in-site path drops its trailing slash: the router serves /faq and
  // /faq/ as one page, while an outside site may not.
  if (!internalRoutePath(value)) return value;
  const cut = value.search(/[?#]/);
  const pathname = cut === -1 ? value : value.slice(0, cut);
  return (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname) + (cut === -1 ? '' : value.slice(cut));
}

/**
 * The drawable links of the footer section, grouped by `group` in reading
 * order. Empty when the home page states no footer section.
 *
 * A mailto: link to the contact form's inbox leads to the form instead
 * (lib/contactRoute.js), since a mailto: link does nothing without a mail app.
 * The footer draws each destination once (#2099): a link whose href is in
 * `taken` (the site-pages list), or repeats an earlier link, is left out.
 *
 * @param {{ homePage: object|null, blocks: object[], features: object|null, pages?: object[],
 *           contact?: { inbox: string|null, route: string|null }, taken?: Set<string> }} args
 *   `taken` holds footerHrefKey values; this adds the keys it draws.
 * @returns {Array<[string, object[]]>}
 */
export function footerLinkGroups({
  homePage, blocks, features, pages, contact = { inbox: null, route: null }, taken = new Set(),
}) {
  const stated = (homePage?.sections ?? []).some((section) => section?.id === FOOTER_SECTION_ID);
  if (!stated) return [];
  const groups = new Map();
  for (const block of withoutSwitchedOffLinks(blocks, features, pages)) {
    if (block?.blockType !== 'link_group') continue;
    if (typeof block.label !== 'string' || !block.label.trim()) continue;
    if (!block.url || !isSafeHref(block.url)) continue;
    const name = typeof block.group === 'string' ? block.group.trim() : '';
    const url = contactLinkUrl(block.url, contact);
    const key = footerHrefKey(url);
    if (taken.has(key)) continue;
    taken.add(key);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(url === block.url ? block : { ...block, url });
  }
  return [...groups.entries()];
}

function FooterGroup({ name, links, linkClass }) {
  const labelId = useId();
  return (
    <div>
      {name ? (
        <p id={labelId} className="font-semibold text-text-primary">
          {links.find((block) => block.groupLabel)?.groupLabel ?? name}
        </p>
      ) : null}
      <ul {...(name ? { 'aria-labelledby': labelId } : null)}>
        {links.map((block) => (
          <li key={block.id ?? `${block.section}__${block.field}`} lang={block.publicLanguage}>
            {internalRoutePath(block.url) ? (
              <Link to={block.url} className={linkClass}>
                {block.label}
              </Link>
            ) : (
              <a href={block.url} rel="noreferrer" className={linkClass}>
                {block.label}
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * @param {{
 *   label: string,                  the section's own label, naming the landmark
 *   groups: Array<[string, object[]]>,
 *   linkClass: string,              the footer's one link treatment
 * }} props
 */
export default function FooterLinkGroups({ label, groups, linkClass }) {
  if (groups.length === 0) return null;
  return (
    <nav aria-label={label} className="mt-sm">
      {/* No more columns than groups, so a link has the room that is there. */}
      <div className={`grid gap-sm sm:grid-cols-2 lg:gap-md ${groups.length > 3 ? 'lg:grid-cols-4' : groups.length > 2 ? 'lg:grid-cols-3' : ''}`}>
        {groups.map(([name, links]) => (
          <FooterGroup key={name || 'ungrouped'} name={name} links={links} linkClass={linkClass} />
        ))}
      </div>
    </nav>
  );
}
