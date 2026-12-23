import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { eventDays, eventPlace } from '../../lib/smallEventText.js';
import { inkOn } from '../../lib/flagshipColor.js';
import AssetImage from '../media/AssetImage.jsx';
import EventLink from './EventLink.jsx';
import { useEventText } from './useEventText.js';

/** The event the organizer features, across the top in its own color. */
export default function Flagship({ event: saved }) {
  const { language, text } = usePublicLanguage();
  const { value, lang } = useEventText()(saved);
  const event = { ...saved, ...value };
  const style = event.color ? { '--flagship-color': event.color, '--flagship-ink': inkOn(event.color) } : undefined;
  return (
    <section className="organizer-flagship" style={style} aria-labelledby="flagship-title">
      <div className="stage" data-image={event.image ? '' : undefined}>
        <div>
          <h2 id="flagship-title" lang={lang('title')}>{event.title}</h2>
          <p className="organizer-flagship__facts">
            <time dateTime={event.startsAt}>{eventDays(event, language)}</time><br />{eventPlace(event, text)}
            {event.full ? <><br />{text('Full', 'Completo')}</> : null}
          </p>
          {event.subtitle ? <p lang={lang('subtitle')}>{event.subtitle}</p> : null}
          <EventLink event={event} className="organizer-flagship__action">
            {event.path ? text('See the event', 'Ver el evento') : text('Go to the event site', 'Ir al sitio del evento')}
          </EventLink>
        </div>
        {event.image ? <AssetImage path={event.image} alt={event.alt ?? ''} decorative={!event.alt} priority sizes="(min-width: 56rem) 34rem, 92vw" /> : null}
      </div>
    </section>
  );
}
