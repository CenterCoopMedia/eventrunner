import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { eventDays, eventPlace, eventStartTime } from '../../lib/smallEventText.js';
import EventLink from './EventLink.jsx';

/** Events as rows, led by the date. */
export default function EventRows({ events }) {
  const { language, text } = usePublicLanguage();
  return (
    <ul className="organizer-rows">
      {events.map((event) => {
        const time = eventStartTime(event, language);
        return (
          <li key={event.id} data-event={event.id}>
            <p className="organizer-rows__when">
              <time dateTime={event.startsAt}>{eventDays(event, language)}{time ? <><br />{time}</> : null}</time>
            </p>
            <div>
              <h3><EventLink event={event}>{event.title}</EventLink></h3>
              {event.subtitle ? <p>{event.subtitle}</p> : null}
            </div>
            <p className="organizer-quiet">
              {event.eventType ? <>{event.eventType}<br /></> : null}
              {eventPlace(event, text)}
              {event.full ? <><br /><strong className="text-text-primary">{text('Full', 'Completo')}</strong></> : null}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
