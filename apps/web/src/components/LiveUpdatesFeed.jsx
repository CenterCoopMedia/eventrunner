// The live-updates feed. It draws only after the listener reports rows, so it
// loads then, outside the initial chunk (#1870).
import SectionHead from './editorial/SectionHead.jsx';
import Marginalia from './editorial/Marginalia.jsx';
import Tag from './editorial/Tag.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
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

/** @param {{ updates: Array<object> }} props */
export default function LiveUpdatesFeed({ updates }) {
  const { text, language } = usePublicLanguage();
  // Pinned entries lead, newest first within each group — the query itself
  // orders by postedAt desc, so only the pinned/unpinned partition happens
  // client-side.
  const pinned = updates.filter((update) => update.pinned === true);
  const rest = updates.filter((update) => update.pinned !== true);
  const ordered = [...pinned, ...rest];

  return (
    <section aria-labelledby="live-updates-title">
      <SectionHead level={2} id="live-updates-title" title={text('Live updates', 'Novedades en vivo')} />
      <ul className="mt-sm">
        {ordered.map((update) => {
          const posted = formatPostedAt(update.postedAt, language);
          // A stored value that fails the shared rule draws nothing, the
          // way the Updates page treats its own category.
          const category = validUpdateCategory(update.category) ? update.category.trim() : null;
          const audienceTag = Object.hasOwn(AUDIENCE_TAG, update.audience ?? '') ? AUDIENCE_TAG[update.audience] : null;
          return (
            <li key={update.id} className="border-t-hairline border-t-rule-hairline py-sm">
              <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs">
                {update.pinned ? (
                  // The pen rings ONE label per page (visual story, Zine,
                  // moment 3), so only the first pinned entry carries the
                  // mark. It goes around the whole label, never around a
                  // word inside a headline, and it is off until a client
                  // turns marginalia on.
                  <span className="marginalia-ring">
                    <Tag>{text('Pinned', 'Fijada')}</Tag>
                    {update.id === ordered[0]?.id ? <Marginalia mark="circle" /> : null}
                  </span>
                ) : null}
                {posted ? (
                  <time
                    dateTime={toDate(update.postedAt)?.toISOString()}
                    className="font-mono text-caption text-text-secondary"
                  >
                    {posted}
                  </time>
                ) : null}
                {category ? <Tag>{category}</Tag> : null}
                {audienceTag ? <Tag>{text(...audienceTag)}</Tag> : null}
              </div>
              <p className="mt-2xs whitespace-pre-wrap text-body text-text-secondary">
                {update.message}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
