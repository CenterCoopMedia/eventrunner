// One small event at /events/<address>.
import { useEffect, useState } from 'react';
import AssetImage from '../../components/media/AssetImage.jsx';
import EmptyState from '../../components/EmptyState.jsx';
import LoadingState from '../../components/LoadingState.jsx';
import { PublicLink } from '../../components/PublicLink.jsx';
import PublicRichText from '../../components/PublicRichText.jsx';
import ShareLink from '../../components/ShareLink.jsx';
import { CalendarChoices } from '../../components/session/CalendarMenu.jsx';
import { primaryActionClass, quietActionClass } from '../../components/controlClasses.js';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { readerZone } from '../../lib/eventTime.js';
import { subscribeSmallEvent } from '../../lib/organizerEvents.js';
import { publicUrl } from '../../lib/publicUrl.js';
import { eventDays, eventHours, eventPlace, eventReaderTime } from '../../lib/smallEventText.js';
import { useDocumentTitle } from '../../lib/useDocumentTitle.js';
import { smallEventCalendar } from '../../utils/calendar.js';
import EventSignup from './EventSignup.jsx';

function Person({ person }) {
  const role = [person.role, person.organization].filter(Boolean).join(', ');
  return (
    <li>
      {person.photo ? <AssetImage path={person.photo} decorative className="organizer-people__photo" sizes="5rem" /> : null}
      <div>
        <h3>{person.name}</h3>
        {role ? <p className="organizer-quiet">{role}</p> : null}
        {person.bio ? <p className="whitespace-pre-line">{person.bio}</p> : null}
        {person.links?.length ? (
          <ul className="organizer-links">{person.links.map((link) => <li key={link.url}><a href={link.url} rel="noreferrer">{link.label}</a></li>)}</ul>
        ) : null}
      </div>
    </li>
  );
}

export default function SmallEvent({ id }) {
  const { text } = usePublicLanguage();
  const [event, setEvent] = useState();
  const [failed, setFailed] = useState(false);
  useEffect(() => subscribeSmallEvent(id, (next) => { setEvent(next); setFailed(false); }, () => setFailed(true)), [id]);
  // An event hosted elsewhere has a card in the list and no page here.
  const shown = event && !event.linkUrl ? event : null;
  useDocumentTitle(shown?.title);

  if (event === undefined) {
    return (
      <div className="stage organizer-band">
        {failed ? (
          <EmptyState title={text('This event could not be loaded', 'No se pudo cargar este evento')}
            description={text('Check your connection. The page tries again by itself.', 'Comprueba tu conexión. La página lo intenta de nuevo.')} />
        ) : <LoadingState pageLoad label={text('Loading the event…', 'Cargando el evento…')} />}
      </div>
    );
  }
  if (!shown) {
    return (
      <div className="stage organizer-band">
        <EmptyState title={text('This event is not available', 'Este evento no está disponible')}
          description={text('It may not be published yet, or the link may be out of date.', 'Puede que aún no esté publicado o que el enlace ya no sirva.')}
          action={<PublicLink to="/events" className={primaryActionClass}>{text('See all events', 'Ver todos los eventos')}</PublicLink>} />
      </div>
    );
  }
  return <SmallEventPage id={id} event={shown} />;
}

/** The page of one loaded event. The admin's draft preview draws it too. */
export function SmallEventPage({ id, event }) {
  const { language, text, urlLanguage } = usePublicLanguage();
  const people = event.people ?? [];
  const over = Date.parse(event.endsAt) <= Date.now();
  const place = [eventPlace(event, text), event.format === 'online' ? null : event.venueAddress].filter(Boolean).join('\n');
  const readerTime = eventReaderTime(event, language, readerZone());
  const path = `/events/${encodeURIComponent(id)}`;
  return (
    <article className="stage organizer-band organizer-event">
      <header>
        <h1>{event.title}</h1>
        {event.subtitle ? <p className="organizer-event__lead">{event.subtitle}</p> : null}
        {event.cancelled ? <p className="organizer-event__notice">{text('This event is cancelled.', 'Este evento está cancelado.')}</p>
          : over ? <p className="organizer-event__notice">{text('This event is over.', 'Este evento ya terminó.')}</p> : null}
      </header>
      <dl className="organizer-facts">
        <div>
          <dt>{text('When', 'Cuándo')}</dt>
          <dd><time dateTime={event.startsAt}>{eventDays(event, language)}</time><br />{eventHours(event, language)}
            {readerTime ? <p className="organizer-quiet">{text('Your time: ', 'Tu hora: ')}{readerTime}</p> : null}</dd>
        </div>
        <div>
          <dt>{text('Where', 'Dónde')}</dt>
          <dd className="whitespace-pre-line">{place}</dd>
        </div>
        {event.eventType ? <div><dt>{text('Type', 'Tipo')}</dt><dd>{event.eventType}</dd></div> : null}
      </dl>
      <div className="organizer-event__actions">
        {event.cancelled || over ? null : (
          <CalendarChoices id={id} title={event.title} buttonClass={quietActionClass}
            {...smallEventCalendar(event, { url: publicUrl(path, { language: urlLanguage }), location: place.replaceAll('\n', ', ') })} />
        )}
        <ShareLink path={path} title={event.title}
          shareLabel={text('Share this event', 'Compartir este evento')} copyLabel={text('Copy event link', 'Copiar enlace del evento')} />
      </div>
      {event.image ? <AssetImage path={event.image} alt={event.alt ?? ''} decorative={!event.alt} className="organizer-event__picture" sizes="(min-width: 76rem) 76rem, 92vw" priority /> : null}
      <PublicRichText value={event.description} liftHeadings className="rich-text organizer-section" />
      {event.signup === true && !event.cancelled && !over ? <EventSignup id={id} event={event} /> : null}
      {people.length ? (
        <section className="organizer-section" aria-labelledby="people-title">
          <h2 id="people-title">{text('Who leads it', 'Quién lo dirige')}</h2>
          <ul className="organizer-people">{people.map((person, index) => <Person key={`${person.name}-${index}`} person={person} />)}</ul>
        </section>
      ) : null}
    </article>
  );
}
