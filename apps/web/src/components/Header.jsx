// Header — the site identity and the navigation, in one of four treatments.
// The theme names the default and a page may override it; `standard` is the
// base. The identity is never a heading: each page owns its own <h1>.
//
// The four treatments and their rules: docs/interface-guidelines.md, Headers.
//
// ONE BAR FOR EVERY TREATMENT. The treatments differ only in how the
// identity is drawn. Each one puts the identity, the navigation and the
// header actions in the same `.site-header-bar` grid (index.css): one row
// from 1024px, the navigation on a second row below that and on a site with
// two languages (the choice of language ends that row), and one hairline
// under the whole header. The ticket button sat in its own band between two
// rules before, which read as three stacked strips (Dec. 3, 2026).
import { useLayoutEffect, useRef } from 'react';
import { PublicLink as Link } from './PublicLink.jsx';
import { DEFAULT_HEADER, THEME_HEADERS } from 'shared/themeAppearance';
import Nameplate from './editorial/Nameplate.jsx';
import Motif, { useMotifArt } from './editorial/Motif.jsx';

/**
 * The dates and place line, in the body face under the identity. Renders
 * nothing at all rather than an empty line.
 */
function Dateline({ dates, place, className = '' }) {
  if (!dates && !place) return null;
  return (
    <p className={['font-body text-caption text-text-secondary', className].filter(Boolean).join(' ')}>
      {[dates, place].filter(Boolean).join(' · ')}
    </p>
  );
}

// Beside the phone header's controls a line holds about ten letters. A name
// of more letters than this needs over four such lines, so it takes a row.
const LONG_NAME = 40;

/** Whether the bar's top navigation has broken onto a second line. */
function navWraps(bar) {
  const links = [...(bar.querySelector(':scope > .site-header-nav > ul:first-child')?.children ?? [])]
    .filter((item) => item.getBoundingClientRect().height > 0);
  if (links.length < 2) return false;
  const top = links[0].getBoundingClientRect().top;
  return links.some((item) => item.getBoundingClientRect().top - top > 2);
}

// THE NAME YIELDS TO THE NAVIGATION. From 1024px the bar is one row: the
// identity, the navigation and the actions share it, and a name too long
// for its share pushed the navigation onto a second line, which made the
// bar taller. Where that happens the name steps down to the lead size, and
// if the navigation still wraps, takes a narrow column at that size (index.css,
// .site-header-title[data-fit]). A name that fits is not touched, and nor is
// one whose size is not what wraps the navigation. In the compact bar the
// date line sits beside the name, so where the name's steps are not enough
// the date line takes two lines (#2073), alone first and then with the
// name's steps. This runs
// in a layout effect before the first paint, then on a window resize, on a
// change to the bar's content (the account control settling, a language
// switch), and once the web fonts have loaded and changed the name's width.
// It writes only an attribute, which the mutation observer does not watch.
function useNameFit(barRef, name) {
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof globalThis.matchMedia !== 'function') return undefined;
    const wide = globalThis.matchMedia('(min-width: 1024px)');
    const fit = () => {
      const titles = [...bar.querySelectorAll('.site-header-title')];
      const datelines = [...bar.querySelectorAll('.nameplate__meta')];
      const mark = (nodes, step) => {
        for (const node of nodes) {
          if (step) node.dataset.fit = step;
          else delete node.dataset.fit;
        }
      };
      // With a language choice the navigation has a row of its own.
      const shared = wide.matches && !bar.querySelector(':scope > .site-header-languages');
      for (const dateStep of shared && datelines.length ? [null, 'two'] : [null]) {
        mark(datelines, dateStep);
        for (const step of shared ? [null, 'step', 'two'] : [null]) {
          mark(titles, step);
          if (!navWraps(bar)) return;
        }
      }
      // Something else holds the navigation back (too many links): smaller
      // text would not help, so the name and the date line keep their size.
      mark(titles, null);
      mark(datelines, null);
    };
    fit();
    const changes = typeof MutationObserver === 'function' ? new MutationObserver(fit) : null;
    changes?.observe(bar, { childList: true, subtree: true, characterData: true });
    globalThis.addEventListener?.('resize', fit);
    const fonts = globalThis.document?.fonts;
    fonts?.addEventListener?.('loadingdone', fit);
    let live = true;
    fonts?.ready?.then(() => { if (live) fit(); });
    return () => {
      live = false;
      changes?.disconnect();
      globalThis.removeEventListener?.('resize', fit);
      fonts?.removeEventListener?.('loadingdone', fit);
    };
  }, [barRef, name]);
}

/**
 * @param {{
 *   variant?: 'standard' | 'masthead' | 'compact' | 'minimal',
 *   name: string,
 *   dates?: string | null,
 *   place?: string | null,       // the venue's city and region, or its name
 *   mark?: import('react').ReactNode,
 *   identity?: 'icon' | 'name' | 'logo' | 'both', // what `mark` is: an icon (the name yields to it on phones), an icon beside a name that always shows, the logo instead of the name, or the logo with it
 *   markKind?: 'icon' | 'logo',  // the event icon (one size, centred on the name) or an uploaded logo
 *   to?: string,                 // where the identity links
 *   motifMark?: boolean,         // the motif set's nameplate mark beside the name (theme.nameplateMark)
 *   mobileControl?: import('react').ReactNode, // small-screen navigation disclosure
 *   phoneLayout?: string | null, // the phone header drawn (#2055), null for the classic one
 *   actions?: import('react').ReactNode, // the account control and the ticket button
 *   languages?: import('react').ReactNode, // from 640px, the language choice at the end of the navigation's row (#2055)
 *   children?: import('react').ReactNode,  // the navigation
 * }} props
 */
export default function Header({
  variant = DEFAULT_HEADER,
  name,
  dates = null,
  place = null,
  mark = null,
  identity = 'icon',
  markKind = 'logo',
  to = '/',
  motifMark = false,
  children = null,
  mobileControl = null,
  phoneLayout = null,
  actions = null,
  languages = null,
}) {
  const markArt = useMotifArt('nameplate-mark');
  const barRef = useRef(null);
  useNameFit(barRef, name);
  // A theme document is unvalidated runtime data (fail-soft
  // overlay), so an unrecognized value renders the base header.
  const treatment = THEME_HEADERS.includes(variant) ? variant : DEFAULT_HEADER;

  // The repeated title is one line, or more for a long name. Beside an icon
  // on phones, it remains available to screen readers without taking space. A logo shown
  // instead of the name keeps the name as the link's accessible name; a
  // logo shown with the name keeps it visible at every width (#1167).
  const logoOnly = Boolean(mark) && identity === 'logo';
  const logoAndName = Boolean(mark) && identity === 'both';
  // A chosen "Name only" keeps the name in view beside an icon.
  const nameShown = logoAndName || identity === 'name';
  const titleClass = logoOnly
    ? ' sr-only'
    : mark && !nameShown ? ' site-header-title--with-mark' : '';
  // One weight in every treatment, the masthead's, so the name does not
  // change weight when a reader goes from Home to an inner page. A name that
  // does not fit its line takes another one: it is never cut.
  const title = (
    <span className={`site-header-title block min-w-0 max-w-full break-words sm:text-balance font-bold${titleClass}`}>
      {name}
    </span>
  );
  // The motif mark rides with the name and never stands in for it, so it
  // stays out when only the logo shows or the name is blank, and leaves
  // with the name where an icon takes the name's place on phones.
  const motifNode = motifMark && !logoOnly && name
    ? <Motif slot="nameplate-mark" className={`site-header-motif-mark${titleClass ? ' site-header-motif-mark--with-mark' : ''}`} src={markArt} />
    : null;
  // With the mark on, it and the name travel as one unit, so a stacked
  // logo-and-name header on a phone keeps the mark beside the name.
  const named = motifNode
    ? <span className="site-header-named inline-flex min-w-0 max-w-full items-center gap-xs">{motifNode}{title}</span>
    : title;
  // The icon is centred on the title, however many lines it takes.
  // An uploaded logo keeps the start alignment it always had, so a launched
  // site with a logo draws its header as before.
  const centred = markKind === 'icon';
  const wordmark = (
    <span className={`site-header-wordmark inline-flex max-w-full ${centred ? 'items-center' : 'items-start'} gap-xs${logoAndName ? ' site-header-wordmark--both' : ''}`}>
      {mark}
      {named}
    </span>
  );
  const identityLink = (body) => (
    <Link to={to} className="hover:underline">
      {body}
    </Link>
  );

  let identityNode;
  if (treatment === 'masthead') {
    identityNode = <p className="site-masthead__identity font-heading">{identityLink(wordmark)}</p>;
  } else if (treatment === 'minimal') {
    // Where a deployment has no mark the name stands in for it, and either
    // way a screen reader hears the name.
    identityNode = (
      <p className="site-header-identity font-heading text-body text-text-primary">
        {identityLink(
          mark && !nameShown ? (
            <>
              {mark}
              <span className="sr-only">{name}</span>
            </>
          ) : (
            wordmark
          ),
        )}
      </p>
    );
  } else if (treatment === 'compact') {
    // The nameplate device at running-header size. Beside an icon, the
    // motif mark travels with the name; with no icon it takes the mark slot.
    identityNode = (
      <Nameplate
        variant="compact"
        name={logoAndName ? wordmark : mark ? named : title}
        dates={dates}
        edition={place}
        to={to}
        mark={logoAndName ? null : (mark || motifNode)}
        oneLine={markKind !== 'logo'}
      />
    );
  } else {
    // standard — the base: the name, the dates and place under it, the
    // navigation. No device, nothing decorative.
    //
    // Beside the event icon, the name and the date line stack to its right
    // and the icon is centred on the two lines, so the date starts at the
    // name's edge rather than under the icon, and the bar is no taller than
    // the icon. The icon repeats the name's link, so it is left out of the
    // tab order and the accessibility tree. That needs a name that shows:
    // where the icon stands in for the name on phones (where the date line
    // is hidden too), the icon and the name stay in one link there. The
    // copy that does not apply is display: none, which takes it out of the
    // accessibility tree and the tab order, so there is never a second link.
    const stacked = (className = '') => (
      <div className={`site-header-identity-block flex min-w-0 items-center gap-xs${className}`}>
        <Link to={to} tabIndex={-1} aria-hidden="true" className="shrink-0">{mark}</Link>
        <div className="min-w-0">
          <p className="site-header-identity font-heading text-h3 text-text-primary">{identityLink(named)}</p>
          <Dateline dates={dates} place={place} className="site-header-dateline" />
        </div>
      </div>
    );
    const inRow = (className = '') => (
      <div className={`site-header-identity-block${className}`}>
        <p className="site-header-identity font-heading text-h3 text-text-primary">{identityLink(wordmark)}</p>
        <Dateline dates={dates} place={place} className="site-header-dateline" />
      </div>
    );
    const besideIcon = centred && mark && !logoAndName && (dates || place);
    if (!besideIcon) identityNode = inRow();
    else if (nameShown) identityNode = stacked();
    else identityNode = <div className="min-w-0">{stacked(' max-sm:hidden')}{inRow(' sm:hidden')}</div>;
  }

  return (
    <div className={`site-header-treatment site-header--${treatment} border-b-hairline border-b-rule-hairline`} data-phone-header={phoneLayout ?? undefined} data-long-name={phoneLayout && String(name ?? '').length > LONG_NAME ? '' : undefined}>
      <div ref={barRef} className="site-header-bar">
        {identityNode}
        {mobileControl}
        {children}
        {actions}
        {languages ? <div className="site-header-languages no-print">{languages}</div> : null}
      </div>
    </div>
  );
}
