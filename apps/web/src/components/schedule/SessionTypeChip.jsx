// A session's format on the session-card schedule (#2055): a drawn icon and
// the word, on the format's own color slot (lib/sessionTypes.js). The word
// is always printed, so color is never the only signal (§8.1). The icon is
// decorative; the word is what a screen reader hears.
import { sessionTypeIcon, sessionTypeLabel } from '../../lib/sessionTypes.js';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';

// 16 by 16 strokes, drawn in currentColor.
const ICONS = {
  keynote: 'M8 2.5a2 2 0 0 1 2 2V8a2 2 0 0 1-4 0V4.5a2 2 0 0 1 2-2ZM4.5 7.5a3.5 3.5 0 0 0 7 0M8 11v2.5M5.5 13.5h5',
  workshop: 'M10.5 2.5a3 3 0 0 0-2.8 4L3 11.2l1.8 1.8 4.7-4.7a3 3 0 0 0 4-2.8l-1.8 1.8-1.7-.3-.3-1.7Z',
  panel: 'M5 6.5a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5ZM11 6.5a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5ZM2 13c0-2 1.3-3.5 3-3.5S8 11 8 13M8 13c0-2 1.3-3.5 3-3.5s3 1.5 3 3.5',
  lightning: 'M9 1.5 3.5 9H8l-1 5.5L12.5 7H8l1-5.5Z',
  break: 'M3 6h8v3.5A3.5 3.5 0 0 1 7.5 13h-1A3.5 3.5 0 0 1 3 9.5V6ZM11 7h1a1.75 1.75 0 0 1 0 3.5h-1.2M5 2.5v1.5M7.5 2v2',
  social: 'M4 2.5h3.5L7 6.5a1.5 1.5 0 0 1-3 0l-.5-4ZM5.75 8v5M4 13.5h3.5M9.5 2.5H13l-.5 4a1.5 1.5 0 0 1-3 0l-.5-4ZM11.25 8v5M9.5 13.5H13',
  session: 'M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
};

export function SessionTypeIcon({ format, className = 'session-type__icon' }) {
  return (
    <svg className={className} aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[sessionTypeIcon(format)]} />
    </svg>
  );
}

/**
 * `named` says what the chip is to a screen reader ("Format: Workshop"),
 * where it sits before the card's heading (SessionTile).
 *
 * @param {{ format?: unknown, slot?: number, named?: boolean }} props
 */
export default function SessionTypeChip({ format, slot = 1, named = false }) {
  const { text, language } = usePublicLanguage();
  if (typeof format !== 'string' || !format) return null;
  return (
    <span className="session-type" data-type-slot={slot}>
      {named ? <span className="sr-only">{text('Format: ', 'Formato: ')}</span> : null}
      <SessionTypeIcon format={format} />
      {sessionTypeLabel(format, language)}
    </span>
  );
}
