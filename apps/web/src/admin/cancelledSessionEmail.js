// The draft email a published cancellation offers (#2274). The organizer
// reads it, picks the audience and sends it on the Announcements page.
// Nothing here sends, and nothing is stored until they do.
import { contentLanguages, resolveContentVariant } from 'shared/contentLanguages';
import { sessionRoom } from 'shared/venue';
import { formatSessionTimeRange } from '../lib/sessionTime.js';
import { resolveDayLabel } from './sessionDoc.js';

/** The router state key the Announcements page reads the draft from. */
export const EMAIL_DRAFT_STATE = 'announcementDraft';

/**
 * @param {{ id: string, live: object }} row the published session
 * @param {object} eventConfig config/event
 * @param {string} url the session's own page, as a full web address
 */
export function cancelledSessionEmail(row, eventConfig, url) {
  const session = row.live;
  const days = eventConfig.days ?? [];
  const index = days.findIndex((day) => day.id === session.dayId);
  const day = index >= 0 ? resolveDayLabel(days[index], index, eventConfig.timezone) : null;
  const when = (language) => {
    const range = formatSessionTimeRange(eventConfig, session, language);
    const time = range ? [range.startLabel, range.endLabel].filter(Boolean).join('–') : null;
    return [day, time && [time, range.zone].filter(Boolean).join(' '), sessionRoom(eventConfig, session)].filter(Boolean).join(', ');
  };
  const facts = when('en');
  const draft = {
    subject: `Cancelled: ${session.title}`,
    message: `“${session.title}”${facts ? ` (${facts})` : ''} is cancelled and will not take place.\n\nThe session stays on the schedule, marked as cancelled.`,
    linkUrl: url,
    linkLabel: 'See the session page',
  };
  if (!contentLanguages(eventConfig).available.includes('es')) return draft;
  const { value } = resolveContentVariant(session, 'session', 'es', eventConfig);
  const datos = when('es');
  return {
    ...draft,
    spanishSubject: `Cancelada: ${value.title}`,
    spanishMessage: `«${value.title}»${datos ? ` (${datos})` : ''} está cancelada y no se realizará.\n\nLa sesión sigue en el programa, marcada como cancelada.`,
    spanishLinkLabel: 'Ver la página de la sesión',
  };
}
