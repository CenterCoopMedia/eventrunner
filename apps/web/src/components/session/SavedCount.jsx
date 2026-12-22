// SavedCount — the aggregate bookmark figure beside a session row (issue
// #165).
//
// A LABELLED FIGURE, NOT A BADGE. The number is a fact about the programme
// — how many attendees saved this session — and it says so in words through
// the count device (components/editorial/Count.jsx): the figure in the mono
// face with tabular figures, the label in the data face beside it. It is
// aggregate only by construction: the collection it reads holds a count per
// session and nothing else, so the figure cannot name anybody.
//
// A session nobody has saved draws no figure at all. A row of zeros is
// noise, and the legend on the schedule header already explains the figure
// for the rows that carry one. The one 0 drawn is a row published with a
// count that has since fallen to none: its line stays, so the rows below
// keep their place (useBookmarkCounts hands only that 0 over).
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import Count from '../editorial/Count.jsx';

/**
 * `title` is the figure's meaning as a tooltip, where the page carries no
 * legend for it (the session-card schedule, #2055).
 *
 * @param {{ count?: number, className?: string, title?: string }} props
 */
export default function SavedCount({ count, className = '', title }) {
  const { text } = usePublicLanguage();
  if (!Number.isFinite(count) || count < 0) return null;
  return (
    <p className={`text-caption text-text-secondary ${className}`.trim()} title={title}>
      <Count value={count} label={text('saved', count === 1 ? 'guardado' : 'guardados')} />
      {title ? <span className="sr-only"> — {title}</span> : null}
    </p>
  );
}
