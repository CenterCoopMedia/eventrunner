// The class strings for the shared controls: one source for each shape.
//
// Every one of these was copied into page after page, and the copies had
// already drifted — the filled action hovered on eight call sites and stayed
// inert on fourteen. A class string that describes a shape the whole site
// uses belongs in one place, so the site cannot drift apart again.
//
// These are strings, not components, because a control is an <a>, a
// <button>, or a <Link> depending on what it does, and the element is the
// caller's decision. Compose with a template literal where a call site needs
// one more utility; both halves stay literal in the source, so Tailwind's
// scanner still sees every class.
//
// Colors read the tier 2 role names and spacing reads the named steps
// (design brief §3.1, §3.7). Shapes are rectangles on the theme radius,
// never pills (§2.4).
//
// THE STATE GRAMMAR (expansion record §2.1). Every control below carries the
// same eight states, so a reader learns them once:
//
//   Rest       the style's own ink and ground.
//   Hover      the control's own ink mixed into its own ground, at
//              --state-hover-share, behind `@media (hover: hover)`. A control
//              set as TEXT takes no tint — its hover is ink and underline.
//   Focus      the 3px accent ring, drawn by the one :focus-visible rule in
//              index.css. A control never draws its own and never removes it.
//   Press      scale 0.98 at --motion-fast, only when motion is welcome and
//              the action is available. The firmer tint also works without
//              motion. Compact colour changes use the same short duration.
//   Selected   the bold weight, plus a second signal: the selected tint on
//              `aria-pressed`, the filled ground on `aria-checked`, the
//              strong rule on `aria-selected`. Never colour alone.
//   Disabled   `disabled` where the control must not act; `aria-disabled`
//              where it must stay focusable to explain itself, and then its
//              handler refuses every activation path. The disabled ink on
//              the alternate ground, the pointer unchanged. Never removed.
//   Busy       `aria-busy="true"` with descriptive progress text. The action
//              keeps its colour hierarchy, accepts no further activation,
//              and stays focusable where `aria-disabled` is appropriate.
//   Error      the field states it, not the button: see components/forms.
//
// Availability and motion live in CSS so a busy action is never mistaken
// for an unavailable one, and a disabled press cannot scale the control.
import { BUTTON_TEXT_COLORS_FOR, TICKET_BUTTON_STYLE_COLORS } from 'shared/buttonStyle';
import './publicControls.css';

/**
 * Selected: the weight, so the state is never colour alone. `aria-pressed`
 * also takes the tint (it has no ground of its own); `aria-checked` and
 * `aria-selected` take the segmented control's filled ground and the tab's
 * strong rule instead.
 */
const selectedClass = 'aria-pressed:font-bold aria-checked:font-bold aria-selected:font-bold';

/** Every state a BOXED control shares. Compose it into each shape below. */
export const controlStateClass =
  `public-action control-tint ${selectedClass}`;

/**
 * The same states for a control set as TEXT — a control in a schedule row,
 * say, where the row's own rhythm is the design and a boxed control would be
 * a second grid competing with the programme.
 *
 * It takes no tint and no ground: a tint behind running text is a box, and
 * the point of the text register is that nothing on the row is boxed. Its
 * hover is the ink and the underline the shape already carries.
 */
export const textControlStateClass =
  `public-text-control ${selectedClass}`;

// A form control's boundary is --color-border-control, not --rule-hairline
// (design brief §8.1 polish, WCAG 1.4.11): a rule is tuned for low-contrast
// section dividers, and a control's boundary needs 3:1 against its ground.
export const inputClass =
  'public-field touch-target w-full rounded-brand border-hairline border-control bg-surface px-sm py-xs ' +
  'font-body text-body text-text-primary placeholder:text-text-secondary ' +
  'aria-[invalid=true]:border-danger';

/** The filled primary action. Sized by its own content. */
export const primaryActionClass =
  `${controlStateClass} touch-target inline-flex items-center justify-center gap-xs rounded-brand ` +
  'border-hairline border-transparent bg-accent px-md py-xs font-data text-caption font-semibold text-surface';

// An organizer's Button block style (issue #1450, shared/buttonStyle). Each
// map holds whole literal class strings so Tailwind's scanner sees them.
// A light ground takes the control boundary, so the button still reads as a
// control on a page of the same color (WCAG 1.4.11).
const CTA_SIZE_CLASSES = {
  standard: 'px-md py-xs text-caption',
  small: 'px-sm py-2xs text-caption',
  large: 'px-lg py-sm text-body',
};
const CTA_CORNER_CLASSES = { theme: 'rounded-brand', square: 'rounded-none', rounded: 'rounded-action-round' };
const CTA_COLOR_CLASSES = {
  accent: 'bg-accent border-transparent',
  'accent-strong': 'bg-accent-strong border-transparent',
  ink: 'bg-text-primary border-transparent',
  surface: 'bg-surface border-control',
  'surface-alt': 'bg-surface-alt border-control',
  'accent-secondary': 'bg-button-secondary border-button-secondary-edge',
};
const CTA_TEXT_CLASSES = {
  surface: 'text-surface',
  'surface-alt': 'text-surface-alt',
  ink: 'text-text-primary',
  'ink-muted': 'text-text-secondary',
  accent: 'text-accent',
  'accent-strong': 'text-accent-strong',
  // The label the theme stylesheet measured on the secondary color, per
  // mode and on paper (shared/buttonStyle SECONDARY_LABEL).
  'on-accent-secondary': 'text-on-button-secondary',
};

/**
 * The class string for a Button block. The default style is the filled
 * primary action itself, so an unstyled block renders exactly as before.
 *
 * @param {{ size: string, corners: string, color: string, textColor: string }} style
 *   a resolved style (shared/buttonStyle resolveButtonStyle)
 */
export function ctaActionClass(style) {
  if (style.size === 'standard' && style.corners === 'theme' && style.color === 'accent' && style.textColor === 'surface') {
    return primaryActionClass;
  }
  return `${controlStateClass} touch-target inline-flex items-center justify-center gap-xs border-hairline ` +
    `font-data font-semibold ${CTA_SIZE_CLASSES[style.size]} ${CTA_CORNER_CLASSES[style.corners]} ` +
    `${CTA_COLOR_CLASSES[style.color]} ${CTA_TEXT_CLASSES[style.textColor]}`;
}

/** The outlined action that sits beside a primary one. */
export const secondaryActionClass =
  `${controlStateClass} touch-target inline-flex items-center justify-center gap-xs rounded-brand ` +
  'border-hairline border-control bg-surface px-md py-xs font-data text-caption ' +
  'font-semibold text-text-primary';

const TICKET_TEXT_FIT = 'min-w-0 text-center [overflow-wrap:anywhere]';

/**
 * The ticket button's class string (issue #1619). With no size or corners
 * chosen, and a style the spot drew before, it is that spot's class from
 * before the choices existed, so a site that never opens the panel draws
 * the same button: the native button its primary or outline action, an
 * external link the quiet header action or the primary action elsewhere.
 * A chosen style uses a Button block's color and its text, which the theme
 * publish gate holds at 4.5:1, or the measured label on the secondary color
 * (shared/buttonStyle).
 *
 * @param {{ style?: string|null, size?: string|null, corners?: string|null, textColor?: string|null }} choices
 *   resolved choices (shared/buttonStyle resolveTicketButtonStyle)
 * @param {{ native?: boolean, header?: boolean }} [spot]
 */
export function ticketButtonClass({ style = null, size = null, corners = null, textColor = null } = {}, { native = true, header = false } = {}) {
  const quiet = !native && header && !style;
  if (!size && !corners) {
    if (native && (!style || style === 'primary' || style === 'outline')) {
      return `${style === 'outline' ? secondaryActionClass : primaryActionClass} ${TICKET_TEXT_FIT}`;
    }
    if (!style) return quiet ? quietActionClass : primaryActionClass;
  }
  const color = TICKET_BUTTON_STYLE_COLORS[style] ?? 'accent';
  const colorClass = quiet
    ? 'border-control font-medium text-text-primary'
    : `${CTA_COLOR_CLASSES[color]} ${CTA_TEXT_CLASSES[textColor ?? BUTTON_TEXT_COLORS_FOR[color][0]]} font-semibold`;
  // The header button matches the height of the other header controls, so
  // a large button keeps the standard size there (Dec. 3, 2026).
  const sizeClass = header && size === 'large' ? CTA_SIZE_CLASSES.standard
    : size ? CTA_SIZE_CLASSES[size] : quiet ? 'px-md py-2xs text-caption' : CTA_SIZE_CLASSES.standard;
  return `${controlStateClass} touch-target inline-flex items-center justify-center gap-xs border-hairline ` +
    `font-data ${sizeClass} ${CTA_CORNER_CLASSES[corners ?? 'theme']} ${colorClass} ${TICKET_TEXT_FIT}`;
}

/** The home lead and coming-soon button row, placed by the ticket button choice. */
export const TICKET_ROW_ALIGN_CLASSES = { start: 'justify-start', center: 'justify-center', end: 'justify-end' };

/**
 * A page-level action in the editorial register: a ruled rectangle with no
 * fill, for a control that offers something rather than completing a task.
 */
export const quietActionClass =
  `${controlStateClass} touch-target inline-flex items-center justify-center gap-xs rounded-brand border-hairline ` +
  'border-control px-md py-2xs font-data text-caption font-medium text-text-primary';

/** The same two actions across a form's full width, for a submit row. */
export const primaryButtonClass = `${primaryActionClass} w-full`;
/**
 * A page-wide failure alert. It is fixed over the page, so it appears without
 * moving the page under it (#1580). It sits at the bottom, where toasts sit,
 * so it never covers the header's menu, and it is left out of print. It can
 * cover Back to top or a footer action on a narrow screen. That is accepted
 * (coordinator ruling, #1580): it shows only on a failure path, its own
 * reload is the recovery, and an in-flow alert moves the whole page.
 */
export const pageAlertClass = 'no-print fixed inset-x-0 bottom-md z-50 mx-auto flex w-fit max-w-full flex-wrap items-center gap-xs rounded-brand border-hairline border-rule-hairline bg-surface px-md py-xs text-text-primary';
export const secondaryButtonClass = `${secondaryActionClass} w-full`;
