import { Link, useLocation } from 'react-router';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';

// The hero's scroll cue (#2055): a link to what follows the hero. It
// scrolls only when the reader follows it. Like SectionIndexNav it goes
// through the router to this page's own address plus the fragment, so the
// demo's HashRouter does not read the fragment as a route, and ScrollReset
// scrolls there and moves focus.
export default function ScrollCue({ target, label = null }) {
  const { search } = useLocation();
  const { text } = usePublicLanguage();
  return (
    <Link to={{ search, hash: `#${target}` }} className="scroll-cue no-print mt-lg inline-flex items-center gap-2xs text-caption text-text-secondary">
      <span>{label ?? text('Read on', 'Sigue leyendo')}</span>
      <span className="scroll-cue__mark inline-block" aria-hidden="true">↓</span>
    </Link>
  );
}
