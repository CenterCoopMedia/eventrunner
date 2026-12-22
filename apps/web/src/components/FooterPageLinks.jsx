import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { buildNavItems } from '../lib/siteNavigation.js';
import { PublicLink } from './PublicLink.jsx';

/**
 * The page links the footer's site-pages list draws: the event's chosen
 * footer pages, or the top navigation's pages when it chose none.
 *
 * @param {{ pages: object[]|null|undefined, defaultItems: object[],
 *           footerPageGroup?: { pageIds?: string[] }|null, features: object|null }} args
 * @returns {object[]} nav items with `to` and `label`
 */
export function footerPageItems({ pages, defaultItems, footerPageGroup, features }) {
  const pageIds = footerPageGroup?.pageIds;
  let items = defaultItems;
  if (Array.isArray(pageIds)) {
    const orderById = new Map(pageIds.map((id, index) => [id, index]));
    const selectedPages = (pages ?? [])
      .filter((page) => orderById.has(page?.id))
      .map((page) => ({ ...page, order: orderById.get(page.id) }));
    items = buildNavItems(selectedPages, features);
  }
  return items.filter((item) => !item.custom);
}

/** @param {{ items: object[], linkClass: string }} props items from footerPageItems */
export default function FooterPageLinks({ items, linkClass }) {
  const { eventConfig } = useEventConfig();
  const { text } = usePublicLanguage();
  const heading = eventConfig?.footerPageGroup?.heading;
  if (items.length === 0) return null;
  const label = (typeof heading === 'string' && heading.trim()) || text('Site pages', 'Páginas del sitio');

  return (
    <nav aria-label={label} className="mt-sm">
      <p className="break-words font-semibold text-text-primary">{label}</p>
      <ul className="footer-links">
        {items.map((item) => (
          <li key={item.key ?? item.to}>
            {item.external
              ? <a href={item.to} rel="noreferrer" className={linkClass} lang={item.language}>{item.label}</a>
              : <PublicLink to={item.to} className={linkClass} lang={item.language}>{item.label}</PublicLink>}
          </li>
        ))}
      </ul>
    </nav>
  );
}
