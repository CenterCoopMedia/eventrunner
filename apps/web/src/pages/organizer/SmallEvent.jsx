// One small event at /events/<address>.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { organizedByLine, organizerName } from 'shared/organizer';
import AssetImage from '../../components/media/AssetImage.jsx';
import EmptyState from '../../components/EmptyState.jsx';
import LoadingState from '../../components/LoadingState.jsx';
import { PublicLink } from '../../components/PublicLink.jsx';
import PublicRichText from '../../components/PublicRichText.jsx';
import ShareLink from '../../components/ShareLink.jsx';
import { CalendarChoices } from '../../components/session/CalendarMenu.jsx';
import { primaryActionClass, quietActionClass } from '../../components/controlClasses.js';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { readerZone } from '../../lib/eventTime.js';
import { subscribeSmallEvent, subscribeSmallEventDraft } from '../../lib/organizerEvents.js';
import { publicUrl } from '../../lib/publicUrl.js';
import { eventDays, eventHours, eventPlace, eventReaderTime, isWideCrop } from '../../lib/smallEventText.js';
import { useDocumentTitle } from '../../lib/useDocumentTitle.js';
import { useEventText } from '../../components/organizer/useEventText.js';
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

/** One organization that runs the event. The logo's box has its size before the file arrives. */
function Host({ name, website, logo }) {
  const body = (
    <>
      {logo ? <AssetImage path={logo} decorative className="organizer-hosts__logo" sizes="10rem" /> : null}
      <span className="organizer-hosts__name">{name}</span>
    </>
  );
  return <li>{website ? <a href={website} rel="noreferrer">{body}</a> : <div>{body}</div>}</li>;
}

export default function SmallEvent({ id, organizer }) {
  const { text } = usePublicLanguage();
  const [answer, setAnswer] = useState(null);
  const [failed, setFailed] = useState(false);
  // The editor's "Preview draft" opens this page with ?preview=1. Who asks is
  // known a moment later, so the page waits and does not say "not available" first.
  // `adminStatus` is 'denied' until the sign-in itself has been read.
  const { loading, adminStatus } = useAuth();
  const asked = useSearchParams()[0].get('preview') === '1';
  const preview = !asked ? 'denied' : loading ? 'unknown' : adminStatus;
  useEffect(() => {
    if (preview === 'unknown') return undefined;
    const subscribe = preview === 'admin' ? subscribeSmallEventDraft : subscribeSmallEvent;
    return subscribe(id, (event) => { setAnswer({ event, preview }); setFailed(false); }, () => setFailed(true));
  }, [id, preview]);
  // An answer counts only for the reader it was asked for: a draft never gets working controls.
  const event = answer?.preview === preview ? answer.event : undefined;
  // An event hosted elsewhere has a card in the list and no page here.
  const shown = event && !event.linkUrl ? event : null;
  const eventText = useEventText();
  useDocumentTitle(shown ? eventText(shown).value.title : undefined);

  if (event === undefined) {
    return (
      <div className="stage organizer-band">
        {failed ? (
          <EmptyState page title={text('This event could not be loaded', 'No se pudo cargar este evento')}
            description={text('Check your connection. The page tries again by itself.', 'Comprueba tu conexión. La página lo intenta de nuevo.')} />
        ) : <LoadingState pageLoad label={text('Loading the event…', 'Cargando el evento…')} />}
      </div>
    );
  }
  if (!shown) {
    return (
      <div className="stage organizer-band">
        <EmptyState page title={text('This event is not available', 'Este evento no está disponible')}
          description={text('It may not be published yet, or the link may be out of date.', 'Puede que aún no esté publicado o que el enlace ya no sirva.')}
          action={<PublicLink to="/events" className={primaryActionClass}>{text('See all events', 'Ver todos los eventos')}</PublicLink>} />
      </div>
    );
  }
  return <SmallEventPage id={id} event={shown} organizer={organizer} preview={preview === 'admin'} />;
}

/**
 * The page of one loaded event. A `preview` is a saved draft: it can lack a
 * date or a place, and its form and links must not act on an event that
 * visitors cannot see.
 */
export function SmallEventPage({ id, event: saved, organizer = null, preview = false }) {
  const { language, text, urlLanguage } = usePublicLanguage();
  const { eventConfig } = useEventConfig();
  // The words in the reader's language: the calendar file and the share card use them too.
  const { value: words, lang } = useEventText()(saved);
  const event = { ...saved, ...words };
  const people = event.people ?? [];
  const coOrganizers = event.coOrganizers ?? [];
  const config = { organizer, event: eventConfig };
  const over = Date.parse(event.endsAt) <= Date.now();
  const place = [eventPlace(event, text), event.format === 'online' ? null : event.venueAddress].filter(Boolean).join('\n');
  const dated = Boolean(event.startsAt && event.endsAt && event.timezone);
  const readerTime = dated && eventReaderTime(event, language, readerZone());
  const path = `/events/${encodeURIComponent(id)}`;
  const signup = event.signup === true && !event.cancelled && !over ? <EventSignup id={id} event={event} /> : null;
  return (
    <article className="stage organizer-band organizer-event">
      {preview ? <p className="organizer-event__preview">{text('This is a preview of the saved draft. Only your team can open it. Sign-up, calendar and share do not work here.', 'Esta es una vista previa del borrador guardado. Solo tu equipo puede abrirla. La inscripción, el calendario y el enlace para compartir no funcionan aquí.')}</p> : null}
      <header>
        <h1 lang={lang('title')}>{event.title}</h1>
        {event.subtitle ? <p className="organizer-event__lead" lang={lang('subtitle')}>{event.subtitle}</p> : null}
        {event.cancelled ? <p className="organizer-event__notice">{text('This event is cancelled.', 'Este evento está cancelado.')}</p>
          : over ? <p className="organizer-event__notice">{text('This event is over.', 'Este evento ya terminó.')}</p> : null}
      </header>
      <dl className="organizer-facts">
        <div>
          <dt>{text('When', 'Cuándo')}</dt>
          <dd>{dated ? <><time dateTime={event.startsAt}>{eventDays(event, language)}</time><br />{eventHours(event, language)}</> : text('No date yet', 'Aún sin fecha')}
            {readerTime ? <p className="organizer-quiet">{text('Your time: ', 'Tu hora: ')}{readerTime}</p> : null}</dd>
        </div>
        <div>
          <dt>{text('Where', 'Dónde')}</dt>
          <dd className="whitespace-pre-line">{place || text('No place yet', 'Aún sin lugar')}</dd>
        </div>
        {event.eventType ? <div><dt>{text('Type', 'Tipo')}</dt><dd lang={lang('eventType')}>{event.eventType}</dd></div> : null}
      </dl>
      <div className="organizer-event__actions" inert={preview ? '' : undefined}>
        {event.cancelled || over || !dated ? null : (
          <CalendarChoices id={id} title={event.title} buttonClass={quietActionClass}
            {...smallEventCalendar(event, { url: publicUrl(path, { language: urlLanguage }), location: place.replaceAll('\n', ', '), organizedBy: organizedByLine(config, event, language) })} />
        )}
        <ShareLink path={path} title={event.title}
          shareLabel={text('Share this event', 'Compartir este evento')} copyLabel={text('Copy event link', 'Copiar enlace del evento')} />
      </div>
      {event.image ? (
        <AssetImage path={event.image} alt={event.alt ?? ''} decorative={!event.alt} priority
          {...(isWideCrop(event.image)
            ? { className: 'organizer-event__picture organizer-event__picture--whole', sizes: '(min-width: 57rem) 52rem, 92vw' }
            : { className: 'organizer-event__picture', sizes: '(min-width: 76rem) 76rem, 92vw' })} />
      ) : null}
      <PublicRichText value={event.description} liftHeadings className="rich-text organizer-section" lang={lang('description')} />
      {preview && signup ? <div inert="">{signup}</div> : signup}
      {coOrganizers.length ? (
        <section className="organizer-section" aria-labelledby="hosts-title">
          <h2 id="hosts-title">{text('Organized by', 'Organizado por')}</h2>
          <ul className="organizer-hosts">
            {[{ ...organizer, name: organizerName(config) }, ...coOrganizers].filter(({ name }) => name)
              .map((host, index) => <Host key={`${host.name}-${index}`} name={host.name} website={host.website} logo={host.logo} />)}
          </ul>
        </section>
      ) : null}
      {people.length ? (
        <section className="organizer-section" aria-labelledby="people-title">
          <h2 id="people-title">{text('Who leads it', 'Quién lo dirige')}</h2>
          <ul className="organizer-people">{people.map((person, index) => <Person key={`${person.name}-${index}`} person={person} />)}</ul>
        </section>
      ) : null}
    </article>
  );
}
