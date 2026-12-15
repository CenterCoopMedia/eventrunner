// SectionHead — the section boundary of the editorial base (design brief
// §2.1): one strong rule, then the section's heading with a hairline running
// out to the trailing edge and the folio sitting on that rule.
//
// This is the shape that keeps the eyebrow ban (brief §2.4) impossible to
// break by accident. The folio is BESIDE the heading, on the rule, never
// stacked above it — so reach for SectionHead instead of composing a Folio
// and a heading by hand. At narrow viewports the folio wraps BELOW the
// heading, which is also allowed; it can never wrap above it.
//
// Two variants:
//   'title'  the heading is the section title in the heading face at
//            --text-h2. Use it for a content section.
//   'folio'  the heading IS the folio — small caps, on the rule, in the data
//            face. Use it where the section head is a standing head rather
//            than a title: a schedule day head, an archive label.
//
// Heading level is a prop and never a size choice: pick the level the
// document outline needs (§8.1) and let the variant carry the size.
//
// `action` is one control that belongs to the section, such as the admin's
// "Edit section" link (issue #198). It is drawn LAST in the head row, after
// the running rule and the folio, so it is never above the heading.
//
// `hidden` keeps the heading for screen readers only (issue #1461): an
// organizer who names a section for staff can hide that name from visitors,
// and the section still has the name its aria-labelledby points at. With no
// visible heading there is no boundary to draw, so the rule, the folio and
// the action go too. The caller draws the action after the section's
// content, never above it.
import Motif, { useSectionDivider } from './Motif.jsx';
import Rule from './Rule.jsx';

/**
 * @param {{
 *   title: import('react').ReactNode,
 *   folio?: import('react').ReactNode,  // the label beside the rule
 *   level?: 2 | 3 | 4,
 *   id?: string,                        // for aria-labelledby on the section
 *   variant?: 'title' | 'folio',
 *   rule?: 'strong' | 'hairline' | 'none',
 *   className?: string,
 *   tabIndex?: -1,                      // a jump target a section index can focus (issue #14)
 *   action?: import('react').ReactNode, // one control after the heading (issue #198)
 *   lang?: string,
 * }} props
 */
export default function SectionHead({
  title,
  folio = null,
  level = 2,
  id,
  variant = 'title',
  rule = 'strong',
  className = '',
  tabIndex,
  action = null,
  lang,
  hidden = false,
}) {
  const Tag = `h${level >= 2 && level <= 6 ? level : 2}`;
  // A divider opens each section in place of the strong rule when the
  // owner uploaded one or turned on the set's (useSectionDivider).
  const divider = useSectionDivider();
  if (hidden) {
    return (
      <Tag id={id} lang={lang} tabIndex={tabIndex} className="sr-only">
        {title}
      </Tag>
    );
  }
  const isFolioHead = variant === 'folio';
  // One separator per section boundary. When the head opens on a rule or a
  // divider, that is the boundary's separator: the running rule beside the
  // heading keeps its place as a spacer but draws nothing, and index.css
  // drops the top rule of the first row under a `.section-boundary`.
  const separator = rule === 'none' ? null
    : rule === 'strong' && divider ? <Motif slot="divider" src={divider.src} />
    : <Rule weight={rule} />;
  return (
    <div className={[separator ? 'section-boundary' : '', className].filter(Boolean).join(' ') || undefined}>
      {separator}
      {/* The distance between the rule and the head is the section-rule
          contract, and it takes the density step with it, so a client who
          asks for a tighter or a more open page gets one at every section
          boundary (brief §4, §6.1). */}
      <div
        className={[
          'section-head flex flex-wrap gap-x-md gap-y-3xs',
          isFolioHead ? 'items-center' : 'items-baseline',
        ].join(' ')}
      >
        <Tag
          id={id}
          lang={lang}
          tabIndex={tabIndex}
          className={
            isFolioHead
              ? 'folio wrap-anywhere font-medium'
              : 'font-heading text-h2 font-semibold text-text-primary'
          }
        >
          {title}
        </Tag>
        <span aria-hidden="true" className={`${separator ? '' : 'folio__rule '}flex-1 self-center`} />
        {folio ? <p className="section-head__folio folio font-medium">{folio}</p> : null}
        {action}
      </div>
    </div>
  );
}
