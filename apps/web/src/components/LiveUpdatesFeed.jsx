// The live-updates feed. It draws only after the listener reports rows, so it
// loads then, outside the initial chunk (#1870).
import { useLayoutEffect, useRef } from 'react';
import SectionHead from './editorial/SectionHead.jsx';
import Marginalia from './editorial/Marginalia.jsx';
import Tag from './editorial/Tag.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { observeSize } from '../lib/observeSize.js';
import { validUpdateCategory } from 'shared/update';

/** The audience tag's words; `everyone` draws no tag. */
const AUDIENCE_TAG = { attendees: ['For attendees', 'Para asistentes'], speakers: ['For speakers', 'Para ponentes'] };

/** Firestore Timestamp, Date, or epoch millis — whatever the doc carries. */
function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate();
  if (value instanceof Date) return value;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function formatPostedAt(value, language) {
  const date = toDate(value);
  if (!date) return null;
  return date.toLocaleString(language === 'es' ? 'es-US' : undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

// Pinned entries lead, newest first within each group — the query itself
// orders by postedAt desc, so only the pinned/unpinned partition happens
// client-side.
function pinnedFirst(updates) {
  return [...updates.filter((update) => update.pinned === true), ...updates.filter((update) => update.pinned !== true)];
}

function PinnedTag({ ringed }) {
  const { text } = usePublicLanguage();
  // The pen rings ONE label per page (visual story, Zine, moment 3), so only
  // the first pinned entry carries the mark. It goes around the whole label,
  // never around a word inside a headline, and it is off until a client turns
  // marginalia on.
  return (
    <span className="marginalia-ring">
      <Tag>{text('Pinned', 'Fijada')}</Tag>
      {ringed ? <Marginalia mark="circle" /> : null}
    </span>
  );
}

/** When the update was posted, its category, and its audience when that is not everyone. */
function Facts({ update, timeClass = '' }) {
  const { text, language } = usePublicLanguage();
  const posted = formatPostedAt(update.postedAt, language);
  // A stored value that fails the shared rule draws nothing, the way the
  // Updates page treats its own category.
  const category = validUpdateCategory(update.category) ? update.category.trim() : null;
  const audienceTag = Object.hasOwn(AUDIENCE_TAG, update.audience ?? '') ? AUDIENCE_TAG[update.audience] : null;
  return (
    <>
      {posted ? (
        <time
          dateTime={toDate(update.postedAt)?.toISOString()}
          className={`font-mono text-caption text-text-secondary${timeClass}`}
        >
          {posted}
        </time>
      ) : null}
      {category ? <Tag>{category}</Tag> : null}
      {audienceTag ? <Tag>{text(...audienceTag)}</Tag> : null}
    </>
  );
}

/**
 * The first update alone, always one line of tags and two lines of text high.
 * `onCut` says whether something of it does not fit.
 *
 * @param {{ updates: Array<object>, onCut: (cut: boolean) => void }} props
 */
export function LatestUpdate({ updates, onCut }) {
  const { language } = usePublicLanguage();
  const [update] = pinnedFirst(updates);
  const facts = useRef(null);
  const message = useRef(null);
  useLayoutEffect(() => {
    const nodes = [facts.current, message.current];
    const measure = () => onCut(nodes.some((node) => node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1));
    measure();
    const observer = observeSize(nodes, measure);
    // A font that loads later changes the text and not the size of its box.
    document.fonts?.addEventListener('loadingdone', measure);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener('loadingdone', measure);
    };
    // The tags are longer or shorter in the other language, in the same box.
  }, [update, language, onCut]);
  return (
    <ul className="mt-sm">
      <li className="py-sm">
        <div className="flex h-7 items-center gap-x-sm">
          {update.pinned ? <PinnedTag ringed /> : null}
          {/* A tag with no room goes to a second line, which is cut. */}
          <div ref={facts} className="flex h-7 min-w-0 flex-1 flex-wrap content-start items-center gap-x-sm gap-y-md overflow-hidden">
            <Facts update={update} timeClass=" leading-7" />
          </div>
        </div>
        <p ref={message} className="mt-2xs line-clamp-2 min-h-[2lh] whitespace-pre-wrap wrap-anywhere text-body text-text-secondary">
          {update.message}
        </p>
      </li>
    </ul>
  );
}

/** @param {{ updates: Array<object>, listRef?: import('react').Ref<HTMLUListElement> }} props */
export default function LiveUpdatesFeed({ updates, listRef }) {
  const { text } = usePublicLanguage();
  const ordered = pinnedFirst(updates);

  return (
    <section aria-labelledby="live-updates-title">
      <SectionHead level={2} id="live-updates-title" title={text('Live updates', 'Novedades en vivo')} />
      <ul ref={listRef} tabIndex={listRef ? -1 : undefined} aria-labelledby={listRef ? 'live-updates-title' : undefined} className="mt-sm">
        {ordered.map((update) => (
          <li key={update.id} className="border-t-hairline border-t-rule-hairline py-sm">
            <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs">
              {update.pinned ? <PinnedTag ringed={update.id === ordered[0]?.id} /> : null}
              <Facts update={update} />
            </div>
            <p className="mt-2xs whitespace-pre-wrap text-body text-text-secondary">
              {update.message}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
