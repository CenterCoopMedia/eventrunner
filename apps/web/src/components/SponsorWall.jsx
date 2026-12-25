// The tiered logo wall (design brief §5.1) — one wall, drawn the same way
// wherever it appears.
//
// It was written inside the sponsors page and now the home page shows the
// same acknowledgement (M7 issue 10), so the wall moved here whole rather
// than being copied. A second copy would be a second set of tier rules, and
// the tier rules are the whole point of the composition.
//
// THE COMPOSITION, unchanged from where it was written:
//
// The other three directories are lists of people or of posts. This one is
// not a list at all — it is an acknowledgement, and the thing being
// acknowledged is degree. An operator agreed that one supporter is a
// presenting sponsor and another is a partner, and a wall that renders both
// as identical ruled rows states the opposite of what was agreed. So the
// tier is the composition: named groups down the page, and inside each
// group a wall of marks whose SIZE carries the tier's weight.
//
// STANDING COMES FROM THE OPERATOR'S ORDER, NEVER FROM THE TIER'S NAME. The
// tier is free text — "presenting", "Gold", "Medienpartner" — and nothing
// here tries to rank those words. That would be the room-string inference
// all over again: a guess about meaning, dressed as a fact, that the
// operator never made and cannot correct. Instead the groups appear in the
// order their first member appears in the operator's own ordering (the
// `order` field the admin list sorts by), and the group's RANK in that
// sequence sets the mark size. To promote a tier, move it up the list —
// which is the control an operator already has and already understands.
//
// A mark is contained, never cropped: a sponsor's logo is their property
// and `object-fit: cover` would cut it. Transparent marks sit directly on the page ground.
import { useId } from 'react';
import { useLocation } from 'react-router';
import { PublicLink as Link } from './PublicLink.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useContent } from '../contexts/ContentContext.jsx';
import SectionHead from './editorial/SectionHead.jsx';
import { useHomeLook } from './homeLook.js';
import { sectionNaming } from './sectionNaming.jsx';
import { storedImageSize } from '../lib/storedImageSize.js';
import AssetImage from './media/AssetImage.jsx';
import { isSafeHref } from '../lib/sanitizeHtml.js';
import ExternalLink from './ExternalLink.jsx';
import { IS_DEMO } from '../lib/demoMode.js';

/**
 * The mark size for a tier group, by its rank in the operator's ordering.
 *
 * Three steps and then a floor: past the third group the differences stop
 * being legible as differences, and a fourth smaller size would only be a
 * smaller size. Every value is the spacing scale multiplied, so a preset
 * that rescales the room rescales the wall with it.
 *
 * THE STEPS ARE SET FOR THE STAGE (2026-09-10 vocabulary expansion). On the
 * stage the first tier runs about four marks across, the second five, and
 * the third six, so the tier's weight is legible as a count of marks in a
 * row as well as a size. The wall wraps at every narrower width, down to
 * one mark a row on a phone.
 */
const MARK_SIZES = Object.freeze([
  'calc(var(--space-3xl) * 2.5)',
  'calc(var(--space-3xl) * 2)',
  'calc(var(--space-3xl) * 1.5)',
]);

/**
 * The same three widths as `sizes` hints for the display sizes (issue
 * #333). The attribute takes no custom properties, so these read the
 * spacing scale's default (`--space-3xl` is 6rem). A style that retunes the
 * scale moves the box, not the choice of file much: the hint only picks a
 * width from the srcset, and the mark is always drawn to its box.
 */
const MARK_SIZE_HINTS = Object.freeze(['15rem', '12rem', '9rem']);

/** A logo's proportions, which close a lone sponsor's card up round it (siteLook.css). */
function logoShape(path) {
  const size = storedImageSize(path);
  return size ? { '--logo-ratio': size.width / size.height } : undefined;
}

/** A tier's label, or the one heading an untiered group gets. */
function tierLabel(tier, text = (english) => english) {
  return typeof tier === 'string' && tier.trim() ? tier.trim() : text('Supporters', 'Colaboradores');
}

/**
 * The organizations an operator has published, in their own order.
 *
 * One place, because both surfaces have to agree about what "published"
 * means: a wall that hid a different set from the page's own empty state
 * would say "none yet" over a wall of marks.
 *
 * AND ABOUT WHAT "THEIR OWN ORDER" MEANS. The wall reads position as
 * standing — the group order and the mark sizes both come out of it — so
 * the order has to be the operator's, not whatever order the documents
 * happened to arrive in. The committed snapshot is written sorted (the
 * generator's `emitOrganizationsData`), but the runtime cmsOrganizations
 * listener replaces it with Firestore's query order, and the moment it
 * lands a wall reading raw array order would regroup the tiers and resize
 * the marks behind the operator's back. So the sort is here, next to the
 * filter, where both surfaces already come for the published set.
 *
 * The key is the `order` field the admin list sorts by, which is the
 * control the operator actually has. The id breaks ties so that two
 * organizations at the same (or no) order still draw the same way twice.
 *
 * @param {Array<object>} organizations the cmsOrganizations documents
 * @returns {Array<object>}
 */
export function visibleOrganizations(organizations) {
  return (Array.isArray(organizations) ? organizations : [])
    .filter((org) => org?.visible)
    .sort(
      (a, b) =>
        (Number.isFinite(a?.order) ? a.order : 0) - (Number.isFinite(b?.order) ? b.order : 0) ||
        String(a?.id ?? '').localeCompare(String(b?.id ?? '')),
    );
}

/**
 * The visible organizations grouped by tier, groups in the order their
 * first member appears.
 *
 * Keyed on the tier's exact text: "Gold" and "gold" are two labels an
 * operator wrote differently, and folding them together would silently
 * rewrite one of them.
 *
 * @param {Array<object>} organizations already filtered and in order
 * @returns {Array<{ tier: string, members: object[] }>}
 */
export function groupByTier(organizations) {
  const groups = new Map();
  for (const org of organizations) {
    const key = tierLabel(org?.tier);
    const members = groups.get(key) ?? [];
    members.push(org);
    groups.set(key, members);
  }
  return [...groups.entries()].map(([tier, members]) => ({ tier, members }));
}

/**
 * One organization's name, linked where the URL is one we may follow.
 *
 * The link leaves the event's site for the supporter's own, so it opens a
 * tab and says so in the same words every other outbound link on the site
 * uses (components/ExternalLink.jsx). The wall is the one place a reader
 * meets a run of outbound links one after another, which is exactly where
 * a silent change of context is hardest to recover from.
 */
function SponsorName({ org, search }) {
  if (typeof org.bio === 'string' && org.bio.trim()) {
    return <Link to={{ pathname: `/sponsors/${encodeURIComponent(org.id)}`, search }} className="hover:underline">{org.name}</Link>;
  }
  return isSafeHref(org.url) ? (
    <ExternalLink href={org.url} className="hover:underline">
      {org.name}
    </ExternalLink>
  ) : (
    org.name
  );
}

/**
 * @param {{
 *   organizations: object[],           // already filtered to the visible set
 *   arrangement?: 'grid' | 'list',     // the page layout's own arrangement
 *   level?: 2 | 3 | 4,                 // the heading level a tier head takes
 *   idPrefix?: string,                 // namespaces the tier head ids
 *   leadsPage?: boolean,               // the wall opens the page, so its first logo loads at once (#1938)
 *   tierCards?: boolean,               // each tier's logos stand on one card (the Sponsors page in a card look)
 * }} props
 */
export default function SponsorWall({
  organizations,
  arrangement = 'grid',
  level = 2,
  idPrefix = 'tier',
  leadsPage = false,
  tierCards = false,
}) {
  const { search } = useLocation();
  const { text } = usePublicLanguage();
  const cards = useHomeLook();
  const groups = groupByTier(organizations);
  if (groups.length === 0) return null;
  // On /sponsors the first logo is often the page's largest paint (#1938).
  // The home strip sits below the hero, so all of its logos wait.
  const firstLogoId = leadsPage ? groups.flatMap((group) => group.members).find((org) => org.logoPath)?.id : undefined;
  // A name sits under its tier in the outline, never beside it: the tier
  // head is the group and the names are what is in it. So the name's level
  // follows the tier's rather than being fixed, and a wall dropped one
  // level deeper on the home page takes its names down with it.
  const NameTag = `h${Math.min(level + 1, 6)}`;

  return groups.map((group, rank) => (
    <section key={group.tier} className="mt-xl" aria-labelledby={`${idPrefix}-${rank}`} data-reveal={cards ? '' : undefined}>
      {/* The tier as a standing head: a folio on a rule, beside it and
          never stacked above the marks (brief §2.4). */}
      <SectionHead
        variant="folio"
        level={level}
        id={`${idPrefix}-${rank}`}
        // Only the heading is translated: a translated key could merge two groups.
        title={tierLabel(group.members[0].tier, text)}
        folio={
          group.members.length === 1 ? text('1 organization', '1 organización')
            : text(`${group.members.length} organizations`, `${group.members.length} organizaciones`)
        }
      />
      <ul
        className={tierCards ? 'logo-wall site-card mt-md' : 'logo-wall mt-md'}
        style={{
          '--logo-wall-mark-size': MARK_SIZES[Math.min(rank, MARK_SIZES.length - 1)],
        }}
      >
        {group.members.map((org) => (
          <li key={org.id} className={cards ? 'site-card' : undefined} style={cards ? logoShape(org.logoPath) : undefined}>
            {/* Decorative: the organization's name is directly under the
                mark and links to the same place, so alt text here would
                say it twice — and a logo file that has gone missing from
                the bucket must not announce that to a visitor, who cannot
                act on it and was never asked to think about the file. The
                mark box keeps its size either way. A name with no logo keeps
                an empty box only beside logos, so the names line up: not
                where nobody in the tier has a logo, not on a card, which
                has its own edge, and not on a phone too narrow for two of
                the tier's marks side by side (the two larger sizes). */}
            {org.logoPath || (!(IS_DEMO || cards) && group.members.some((member) => member.logoPath)) ? (
              <div className={org.logoPath ? 'logo-wall__mark' : `logo-wall__mark${rank < 2 ? ' max-[416px]:hidden' : ''}`}>
                {org.logoPath ? (
                  <AssetImage path={org.logoPath} alt="" className={IS_DEMO && org.logoPath === 'branding/nclocal-logo.png' ? 'demo-brand-artwork' : ''} decorative sizes={MARK_SIZE_HINTS[Math.min(rank, MARK_SIZE_HINTS.length - 1)]} priority={org.id === firstLogoId} />
                ) : null}
              </div>
            ) : null}
            {/* The name is a caption under the mark, not a headline over a
                card: the wall's own weighting is what says how much of a
                supporter this is, so the name does not have to shout it a
                second time. */}
            <NameTag className="mt-2xs font-heading text-body font-semibold text-text-primary text-pretty">
              <SponsorName org={org} search={search} />
            </NameTag>
            {/* `arrangement` (brief §6.1) decides how much of a supporter
                the wall says: `list` is the reading wall, with each
                organization's description under its mark; `grid` is the
                acknowledgement wall, marks and names only. Both are the
                same wall and the same data — the descriptions are on each
                sponsor's own site, one link away. */}
            {arrangement === 'grid' || !org.description ? null : (
              <p className="mt-2xs text-body text-text-secondary text-pretty">
                {org.description}
              </p>
            )}
            <Link to={{ pathname: `/sponsors/${encodeURIComponent(org.id)}`, search }} className="mt-xs inline-block font-data text-caption text-accent hover:underline">
              {text('Read more', 'Leer más')}<span className="sr-only"> {text('about', 'sobre')} {org.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  ));
}

/**
 * The wall as one section of a page (M7 issue 10): the same wall, reading
 * the same published organizations, under the section's own heading.
 *
 * IT IS A SECTION LIKE ANY OTHER, drawn where the operator put it. It is
 * handed to `SystemPage`'s `renderSection`, not rendered at a fixed point
 * inside a page's core, so dragging the section in the admin moves it on
 * the page and its `slot` decides whether it sits above the core or below.
 * A section that a page draws itself but that ignores the page's own
 * ordering is a control that looks like it works and does not.
 *
 * IT RENDERS NOTHING RATHER THAN AN EMPTY ACKNOWLEDGEMENT. A heading that
 * says "Sponsors" over nothing is a promise the page cannot keep, and an
 * event that has not announced any supporters yet has nothing to say here.
 * The caller gates on `features.sponsors`; this gates on there being
 * organizations at all.
 *
 * `action` is the section's edit link (issue #198), drawn in its head.
 *
 * @param {{ id: string, title: string, lang?: string, titleHidden?: boolean, level?: 2 | 3, lede?: string | null, action?: import('react').ReactNode }} props
 */
export function SponsorStrip({ id, title, lang, titleHidden = false, level = 2, lede = null, action = null }) {
  const { organizationsData } = useContent();
  const uid = useId();
  const ground = useHomeLook();
  const visible = visibleOrganizations(organizationsData);
  if (visible.length === 0) return null;
  const naming = sectionNaming({ id, title, lang, hidden: titleHidden }, uid);

  return (
    <section {...naming.section} className="page-section" data-reveal={ground ? undefined : ''}>
      {naming.name}
      {titleHidden ? null : <SectionHead level={level} id={id} title={title} action={action} />}
      {lede ? (
        <p className="mt-sm text-body text-text-secondary text-pretty">{lede}</p>
      ) : null}
      {/* The acknowledgement wall: marks and names. A reader who wants the
          descriptions has the sponsors page one link away, and the home
          page is not where a directory belongs. Tier heads sit a level
          under this section's own heading, or take its level when the
          title is hidden and no heading stands above them (issue #2018). */}
      <SponsorWall organizations={visible} arrangement="grid" level={titleHidden ? level : 3} idPrefix={`${id}-tier`} />
      {titleHidden && action ? <div className="mt-sm">{action}</div> : null}
    </section>
  );
}
