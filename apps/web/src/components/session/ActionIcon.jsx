// Drawn icons for the icon-only session controls on the session-card
// schedule (#2055). 16 by 16 strokes in currentColor, decorative: every
// control that shows one also carries its words for assistive technology
// (sr-only) and as its tooltip, so the icon is never the only name.
import { textControlStateClass } from '../controlClasses.js';

const PATHS = {
  bookmark: 'M4.5 2.5h7v11L8 10.75 4.5 13.5v-11Z',
  calendar: 'M2.5 4h11v9.5h-11V4ZM2.5 7h11M5.5 2.5v3M10.5 2.5v3',
  details: 'M3 8h9.5M9 4.5 12.5 8 9 11.5',
  mine: 'M6 4.5h7.5M6 8h7.5M6 11.5h7.5M2.75 4.5h.5M2.75 8h.5M2.75 11.5h.5',
  download: 'M8 2.5v7.5M4.75 7 8 10.25 11.25 7M3 13.5h10',
  print: 'M4.5 6V2.5h7V6M4.5 11.5h-2V6h11v5.5h-2M4.5 9.5h7v4h-7v-4Z',
  pdf: 'M4 1.75h5.5L12.5 4.75v9.5H4V1.75ZM9.5 1.75v3h3M6 9.5h4.5M6 11.75h3',
  clock: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 0 0 0-11.5ZM8 4.75V8l2.25 1.5',
  pin: 'M8 14s4.5-4 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 10 8 14 8 14ZM8 8.25a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5Z',
  track: 'M3 4.5h10M3 8h10M3 11.5h6',
};

/**
 * @param {{ name: keyof typeof PATHS, filled?: boolean, className?: string }} props
 */
export default function ActionIcon({ name, filled = false, className = 'action-icon' }) {
  return (
    <svg
      className={className}
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

// The shape of an icon-only control: a 44px target, no box. Its hover and
// press answer as the text controls do (sessionActionClass.js).
export const iconActionClass = `${textControlStateClass} icon-action touch-target inline-grid place-items-center text-text-secondary hover:text-text-primary`;
