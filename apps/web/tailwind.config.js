// Tailwind maps utilities onto the design tokens (ADR 0001, decision 10; design brief
// §3.6 and §3.7):
//   design/tokens/*.json → scripts/lib/tokens.cjs
//                        → generated theme.css custom properties
//                        → <style id="event-theme-runtime"> runtime override
//                        → data-mode on <html> picks the mode block
//                        → these utilities.
//
// No hex here, ever (ADR 0001, decision 10). The rgb(var(--…-rgb) / <alpha-value>) form
// is what keeps opacity modifiers like bg-brand-primary/10 working.
//
// Everything below EXTENDS the Tailwind defaults rather than replacing them.
// This branch restyles the public pages, the block renderers, the editorial
// devices, the toast, and the shared media widgets (#247) onto the tier 2
// role utilities, and moves the admin onto its own admin-* identity. The
// media widgets still size themselves with the default Tailwind scale
// (h-20, px-4, text-xs, and the like) rather than the named spacing and
// text steps — a separate move, tracked apart from the colour one.
const fontStep = (step) => [
  `var(--text-${step})`,
  { lineHeight: `var(--text-${step}-leading)`, letterSpacing: `var(--text-${step}-tracking)` },
];

export const ADMIN_CONTENT = './src/admin/**/*.{js,jsx}';
export const ADMIN_SPECIMEN_CONTENT = './src/pages/specimen/{AdminSpecimen,AdminExamples}.jsx';
export const SPECIMEN_CONTENT = './src/pages/specimen/**/*.{js,jsx}';
export const WEB_CONTENT = ['./index.html', './src/**/*.{js,jsx}', '!./src/**/*.test.{js,jsx}'];

export default {
  // A TAP IS NOT A HOVER. `hoverOnlyWhenSupported` puts every `hover:`
  // utility inside `@media (hover: hover)`, so a touch screen — which
  // reports a tap as a hover and then keeps the state until the reader taps
  // something else — never paints one. Without it a tapped control on a
  // phone stays lit, which reads as a selected control that is not selected
  // (expansion record §2.1; interface guidelines, Accessibility). The raw
  // `:hover` rules in index.css carry the same query by hand.
  future: {
    hoverOnlyWhenSupported: true,
  },
  // TESTS ARE NOT CONTENT, AND ONE OF THEM DEPENDS ON THAT.
  //
  // Tailwind tree-shakes anything in `@layer components` whose class name it
  // cannot find in the files it scans, and `src/**/*.{js,jsx}` scanned the
  // test files too. src/components/editorial/purge.test.js exists to catch
  // exactly that tree-shaking — and it works by listing every device class
  // as a literal string. Scanning it made every class on that list survive
  // BECAUSE the test named it, so the test could not fail for anything it
  // checked. A class no component used still shipped, and a class a
  // component stopped using went on shipping.
  //
  // Excluding the tests makes the build reflect the app alone, which is
  // what the test was written to measure.
  content: [...WEB_CONTENT, `!${ADMIN_CONTENT}`, `!${SPECIMEN_CONTENT}`],
  // Words in comments and code (`if (!tab)` reads as an important `.tab`),
  // not classes: the public site has no markup using these, so the scan
  // would otherwise ship their utilities.
  blocklist: ['shrink', 'contents', 'transition', 'transform', 'blur',
    '!tab', '!timeline', '!container', '!hidden', '!block'],
  // No public markup uses these families, and the motion contract test
  // forbids shadows outside the admin's floating layer. Off, their unused defaults
  // leave the universal rule of every page's first stylesheet.
  // `.tabular-nums` is a plain rule in index.css instead.
  corePlugins: { backdropFilter: false, filter: false, fontVariantNumeric: false, borderSpacing: false, contain: false, scrollSnapType: false, gradientColorStops: false, content: false,
    boxShadow: false, boxShadowColor: false, ringWidth: false, ringColor: false,
    ringOpacity: false, ringOffsetWidth: false, ringOffsetColor: false },
  theme: {
    extend: {
      colors: {
        'brand-primary': 'rgb(var(--brand-primary-rgb) / <alpha-value>)',
        'brand-primary-dark': 'rgb(var(--brand-primary-dark-rgb) / <alpha-value>)',
        'brand-primary-light': 'rgb(var(--brand-primary-light-rgb) / <alpha-value>)',
        'brand-accent': 'rgb(var(--brand-accent-rgb) / <alpha-value>)',
        'brand-surface': 'rgb(var(--brand-surface-rgb) / <alpha-value>)',
        'brand-surface-alt': 'rgb(var(--brand-surface-alt-rgb) / <alpha-value>)',
        'brand-ink': 'rgb(var(--brand-ink-rgb) / <alpha-value>)',
        'brand-ink-muted': 'rgb(var(--brand-ink-muted-rgb) / <alpha-value>)',
        // Semantic tokens (ADR 0001, decision 10) — role names, never appearance names.
        success: 'rgb(var(--semantic-success-rgb) / <alpha-value>)',
        warning: 'rgb(var(--semantic-warning-rgb) / <alpha-value>)',
        danger: 'rgb(var(--semantic-danger-rgb) / <alpha-value>)',
        highlight: 'rgb(var(--semantic-highlight-rgb) / <alpha-value>)',
        keynote: 'rgb(var(--semantic-keynote-rgb) / <alpha-value>)',
        // Tier 2 role names (brief §3.1). Every public surface reads these
        // now (#247). The brand-* names above stay defined — every one of
        // these is a direct alias of a brand-* custom property in every
        // site style and mode — but nothing in the app reads them as a
        // Tailwind utility class any more.
        surface: 'rgb(var(--color-surface-rgb) / <alpha-value>)',
        'surface-alt': 'rgb(var(--color-surface-alt-rgb) / <alpha-value>)',
        'text-primary': 'rgb(var(--color-text-primary-rgb) / <alpha-value>)',
        'text-secondary': 'rgb(var(--color-text-secondary-rgb) / <alpha-value>)',
        accent: 'rgb(var(--color-accent-rgb) / <alpha-value>)',
        'accent-strong': 'rgb(var(--color-accent-strong-rgb) / <alpha-value>)',
        'accent-soft': 'rgb(var(--color-accent-soft-rgb) / <alpha-value>)',
        'accent-secondary': 'rgb(var(--color-accent-secondary-rgb) / <alpha-value>)',
        // The secondary color button and its measured label (issue #1668).
        // A stylesheet without them draws the primary action.
        'button-secondary': 'rgb(var(--color-button-secondary-rgb, var(--color-accent-rgb)) / <alpha-value>)',
        'on-button-secondary': 'rgb(var(--color-on-button-secondary-rgb, var(--color-surface-rgb)) / <alpha-value>)',
        'button-secondary-edge': 'rgb(var(--color-button-secondary-edge-rgb, var(--color-accent-rgb)) / <alpha-value>)',
        'ink-motif': 'rgb(var(--color-ink-motif-rgb) / <alpha-value>)',
        // Rule colors (brief §3.7). Rules are structure, so they get their
        // own tokens instead of borrowing an ink step.
        'rule-hairline': 'rgb(var(--rule-hairline-rgb) / <alpha-value>)',
        'rule-strong': 'rgb(var(--rule-strong-rgb) / <alpha-value>)',
        'rule-nameplate': 'rgb(var(--rule-nameplate-rgb) / <alpha-value>)',
        // A form control's boundary (input, select, textarea) needs 3:1
        // against its ground (WCAG 1.4.11) — the hairline share falls well
        // short of that, so control borders get their own token.
        control: 'rgb(var(--color-border-control-rgb) / <alpha-value>)',
        // The admin identity (admin story part 6). A separate family on
        // purpose: the admin obeys data-mode and ignores data-theme, so an
        // admin utility must never resolve to a client's brand token.
        'admin-ground': 'rgb(var(--admin-ground-rgb) / <alpha-value>)',
        'admin-ground-raised': 'rgb(var(--admin-ground-raised-rgb) / <alpha-value>)',
        'admin-ground-soft': 'rgb(var(--admin-ground-soft-rgb) / <alpha-value>)',
        'admin-ground-proof': 'rgb(var(--admin-ground-proof-rgb) / <alpha-value>)',
        'admin-ground-input': 'rgb(var(--admin-ground-input-rgb) / <alpha-value>)',
        'admin-ground-alarm': 'rgb(var(--admin-ground-alarm-rgb) / <alpha-value>)',
        'admin-ground-ok': 'rgb(var(--admin-ground-ok-rgb) / <alpha-value>)',
        'admin-ground-info': 'rgb(var(--admin-ground-info-rgb) / <alpha-value>)',
        'admin-ink': 'rgb(var(--admin-ink-rgb) / <alpha-value>)',
        'admin-ink-secondary': 'rgb(var(--admin-ink-secondary-rgb) / <alpha-value>)',
        'admin-ink-data': 'rgb(var(--admin-ink-data-rgb) / <alpha-value>)',
        'admin-ink-inverse': 'rgb(var(--admin-ink-inverse-rgb) / <alpha-value>)',
        'admin-ink-disabled': 'rgb(var(--admin-ink-disabled-rgb) / <alpha-value>)',
        'admin-ink-link': 'rgb(var(--admin-ink-link-rgb) / <alpha-value>)',
        'admin-rule-hairline': 'rgb(var(--admin-rule-hairline-rgb) / <alpha-value>)',
        'admin-rule-strong': 'rgb(var(--admin-rule-strong-rgb) / <alpha-value>)',
        'admin-rule-control': 'rgb(var(--admin-rule-control-rgb) / <alpha-value>)',
        'admin-rule-header': 'rgb(var(--admin-rule-header-rgb) / <alpha-value>)',
        'admin-rule-alarm': 'rgb(var(--admin-rule-alarm-rgb) / <alpha-value>)',
        'admin-state-live': 'rgb(var(--admin-state-live-rgb) / <alpha-value>)',
        'admin-state-draft': 'rgb(var(--admin-state-draft-rgb) / <alpha-value>)',
        'admin-state-error': 'rgb(var(--admin-state-error-rgb) / <alpha-value>)',
        'admin-state-caution': 'rgb(var(--admin-state-caution-rgb) / <alpha-value>)',
        'admin-state-ok': 'rgb(var(--admin-state-ok-rgb) / <alpha-value>)',
        'admin-state-info': 'rgb(var(--admin-state-info-rgb) / <alpha-value>)',
        // The admin's action family (desk amendment, part e). Authored as
        // navy; at runtime shared/theme deriveAdminScheme rewrites it from
        // the brand colour or a house scheme, worked to its contrast bars,
        // so a primary control is the same control on every deployment
        // even where its colour differs.
        'admin-action': 'rgb(var(--admin-action-rgb) / <alpha-value>)',
        'admin-action-hover': 'rgb(var(--admin-action-hover-rgb) / <alpha-value>)',
        'admin-action-pressed': 'rgb(var(--admin-action-pressed-rgb) / <alpha-value>)',
        'admin-action-soft': 'rgb(var(--admin-action-soft-rgb) / <alpha-value>)',
        'admin-action-soft-hover': 'rgb(var(--admin-action-soft-hover-rgb) / <alpha-value>)',
        'admin-focus-ring': 'rgb(var(--admin-focus-ring-rgb) / <alpha-value>)',
        'admin-focus-ring-rail': 'rgb(var(--admin-focus-ring-rail-rgb) / <alpha-value>)',
        // The rail: the navigation's dark ground and the inks that read on it.
        'admin-rail-ground': 'rgb(var(--admin-rail-ground-rgb) / <alpha-value>)',
        'admin-rail-ground-raised': 'rgb(var(--admin-rail-ground-raised-rgb) / <alpha-value>)',
        'admin-rail-ground-hover': 'rgb(var(--admin-rail-ground-hover-rgb) / <alpha-value>)',
        'admin-rail-current': 'rgb(var(--admin-rail-current-rgb) / <alpha-value>)',
        'admin-rail-ink': 'rgb(var(--admin-rail-ink-rgb) / <alpha-value>)',
        'admin-rail-ink-muted': 'rgb(var(--admin-rail-ink-muted-rgb) / <alpha-value>)',
        'admin-rail-rule': 'rgb(var(--admin-rail-rule-rgb) / <alpha-value>)',
        // The rail's own current-item marker, which is the tool's ink and
        // not the client's (desk amendment, part h).
        'admin-nav-active-marker': 'rgb(var(--admin-nav-active-marker-rgb) / <alpha-value>)',
      },
      fontFamily: {
        heading: 'var(--font-heading)',
        body: 'var(--font-body)',
        data: 'var(--font-data)',
        mono: 'var(--font-mono)',
        // The admin runs two faces where a preset runs four (admin story
        // part 6g): the UI face carries everything a person reads as
        // language, the data face everything the machine owns. Neither is
        // writable from config/theme.
        'admin-ui': 'var(--admin-font-ui)',
        'admin-data': 'var(--admin-font-data)',
        // There is no `accent` face. The retired --font-accent alias is
        // gone (brief §3.2, §7). Zine's handwritten callout runs on the
        // --callout-font component token, which the callout component reads
        // directly rather than through a utility.
      },
      // The fluid editorial scale (brief §3.7). Eight steps, each carrying
      // its own line height and tracking: text-nameplate, text-h1, text-h2,
      // text-h3, text-lead, text-body, text-caption, text-folio.
      fontSize: {
        folio: fontStep('folio'),
        caption: fontStep('caption'),
        body: fontStep('body'),
        lead: fontStep('lead'),
        h3: fontStep('h3'),
        h2: fontStep('h2'),
        h1: fontStep('h1'),
        nameplate: fontStep('nameplate'),
        // The admin's own six-step scale (desk amendment, part j): fixed,
        // never writable from config/theme, and separate from the editorial
        // scale above because a tool is read at arm's length all day and a
        // paper is not.
        'admin-xs': ['var(--admin-text-xs)', { lineHeight: 'var(--admin-leading-copy)' }],
        'admin-sm': ['var(--admin-text-sm)', { lineHeight: 'var(--admin-leading-copy)' }],
        'admin-base': ['var(--admin-text-base)', { lineHeight: 'var(--admin-leading-copy)' }],
        'admin-lg': ['var(--admin-text-lg)', { lineHeight: '1.3' }],
        'admin-xl': ['var(--admin-text-xl)', { lineHeight: 'var(--admin-leading-tight)' }],
        'admin-title': [
          'var(--admin-text-title)',
          { lineHeight: 'var(--admin-leading-tight)', letterSpacing: 'var(--admin-tracking-title)' },
        ],
      },
      letterSpacing: {
        'admin-folio': 'var(--admin-tracking-folio)',
      },
      minHeight: {
        // A control's height: 36px with a mouse, 44px on touch.
        'admin-control': 'var(--admin-control-height)',
      },
      boxShadow: {
        // The one admin shadow, for a layer that floats over the work.
        'admin-float': 'var(--admin-shadow-float)',
      },
      width: {
        'admin-rail': 'var(--admin-rail-width)',
      },
      maxWidth: {
        // The stage (design/tokens/components.json, the page contract).
        // Running text fills it, so the app sets no `max-w-prose`; the
        // stage layout test refuses one (issue #1469).
        stage: 'var(--stage-max)',
      },
      // The named weights (--weight-regular … --weight-bold) are NOT mapped
      // here on purpose: font-medium, font-semibold, and font-bold already
      // exist in Tailwind at exactly those values, and remapping them would
      // put every existing component's weight behind a custom property for
      // no gain. Read the tokens directly from CSS where a contract needs one.
      // The spacing scale (brief §3.7). Named steps sit beside Tailwind's
      // numeric ones, so p-md and gap-lg work without breaking p-4.
      spacing: {
        '3xs': 'var(--space-3xs)',
        '2xs': 'var(--space-2xs)',
        xs: 'var(--space-xs)',
        sm: 'var(--space-sm)',
        md: 'var(--space-md)',
        lg: 'var(--space-lg)',
        xl: 'var(--space-xl)',
        '2xl': 'var(--space-2xl)',
        '3xl': 'var(--space-3xl)',
      },
      borderWidth: {
        hairline: 'var(--rule-hairline-width)',
        strong: 'var(--rule-strong-width)',
        nameplate: 'var(--rule-nameplate-width)',
        // Each admin rule ships as a colour plus a width pair (brief §3.7).
        'admin-hairline': 'var(--admin-rule-hairline-width)',
        'admin-strong': 'var(--admin-rule-strong-width)',
        'admin-header': 'var(--admin-rule-header-width)',
        'admin-alarm': 'var(--admin-rule-alarm-width)',
        'admin-marker': 'var(--admin-nav-active-marker-width)',
      },
      borderRadius: {
        // config/theme.radius ('sharp' | 'soft' | 'round') sets --radius-base.
        brand: 'var(--radius-base)',
        'brand-lg': 'var(--radius-large)',
        // A Button block set to Rounded (issue #1450): soft corners on a
        // rectangle, never a pill, whatever the theme radius is.
        'action-round': '0.75rem',
        // Three admin radii and no pill (desk amendment, part i): a control,
        // a panel, and the small one a badge takes.
        admin: 'var(--admin-radius)',
        'admin-panel': 'var(--admin-radius-panel)',
        'admin-small': 'var(--admin-radius-small)',
      },
      transitionDuration: {
        fast: 'var(--motion-fast)',
        base: 'var(--motion-base)',
        slow: 'var(--motion-slow)',
        signature: 'var(--motion-signature)',
      },
      transitionTimingFunction: {
        motion: 'var(--motion-ease)',
      },
    },
  },
  plugins: [({ addUtilities, theme }) => {
    addUtilities({
      // A 44px minimum touch target and a break for words wider than their container.
      '.touch-target': { minHeight: theme('spacing.11'), minWidth: theme('spacing.11') },
      '.wrap-anywhere': { overflowWrap: 'anywhere' },
      '.font-data, .font-mono': { fontVariantNumeric: 'tabular-nums' },
    });
  }],
};
