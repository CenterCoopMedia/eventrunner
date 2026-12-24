// The event in large figures: days, sessions and speakers (#2055). Only for a
// home look that asks for them, and only once the schedule is public. A figure
// under two says nothing, so it is left out.
import { useEffect } from 'react';
import { sessionCancelled } from 'shared/sessionCancelled';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { readSavedPublicBuild } from '../lib/savedPublicBuild.js';
import { isSessionType } from '../lib/sessionTypes.js';
import { loadSpeakerSnapshot } from '../lib/speakerSnapshot.js';

// The session editor stores no type, so there a short title such as "Lunch" or
// "Coffee break" is what tells a break. A longer title is a talk's.
const BREAK_ES = /\b(almuerzo|desayuno|cena|comida|receso|descanso|pausa|registro)\b/i;
function isSession({ type, title }) {
  if (type && type !== 'session') return isSessionType(type);
  const name = String(title ?? '').trim();
  return name.split(/\s+/).length > 3 || (isSessionType(name) && !BREAK_ES.test(name));
}

// `row` is the class of a row of their own, for a home page with nothing else
// to put beside them, and `action` its section's control after that row.
export default function HomeFigures({ days, row, action = null }) {
  const { features } = useEventConfig();
  const { getPublicPage, isPending, scheduleData, speakers } = usePublicContent();
  const { text } = usePublicLanguage();
  // A saved copy can be open with no signal, so its speakers come from the
  // build. Any other visit waits for the live ones and downloads no list.
  useEffect(() => {
    if (readSavedPublicBuild()) loadSpeakerSnapshot().catch(() => {});
  }, []);
  if (!getPublicPage('schedule', features)) return null;
  const visible = scheduleData.filter((session) => session.visible);
  if (visible.length === 0) return null;
  // The speakers are not in the page's build, so their place is held until
  // they arrive and the other figures do not move.
  const speakersPublic = Boolean(getPublicPage('speakers', features));
  const speakersPending = speakersPublic && speakers.length === 0 && isPending('speakers_public');
  // Breaks, meals and check-in are on the schedule but are no sessions.
  // A block counts as the talks inside it, not as one more, so a block whose
  // talks are all cancelled counts as none.
  const blocks = new Set(visible.map((session) => session.parentId));
  const sessions = visible.filter((session) => isSession(session) && !sessionCancelled(session) && !blocks.has(session.id)).length;
  // The speakers alone make no row: they arrive after the page is drawn, and
  // a row that came or went with them would move everything below it.
  if (days < 2 && sessions < 2) return null;
  const figures = [
    [text('Days', 'Días'), days],
    [text('Sessions', 'Sesiones'), sessions],
    [text('Speakers', 'Ponentes'), speakersPublic ? speakers.length : 0, speakersPending],
  ].filter(([, count, pending]) => count >= 2 || pending);
  // `data-reads` names what is counted here, for the notice on a saved copy.
  const list = (
    <dl className="home-figures" data-reveal="" data-reads={speakersPublic ? 'cmsSchedule speakers_public' : 'cmsSchedule'}>
      {figures.map(([label, count, pending]) => (
        <div key={label} className={pending ? 'invisible' : undefined}>
          <dt className="text-body text-text-secondary">{label}</dt>
          <dd className="home-figure">{count}</dd>
        </div>
      ))}
    </dl>
  );
  return row ? <><div className={row}>{list}</div>{action}</> : list;
}
