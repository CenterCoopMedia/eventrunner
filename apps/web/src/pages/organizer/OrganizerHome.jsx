// The front page of an organizer site: the event the organizer features, what
// is coming, what has been, and who they are.
import { PublicLink } from '../../components/PublicLink.jsx';
import { secondaryActionClass } from '../../components/controlClasses.js';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { eventDays } from '../../lib/smallEventText.js';
import AssetImage from '../../components/media/AssetImage.jsx';
import EventLink from '../../components/organizer/EventLink.jsx';
import EventRows from '../../components/organizer/EventRows.jsx';
import Flagship from '../../components/organizer/Flagship.jsx';
import { useEventText } from '../../components/organizer/useEventText.js';
import EventEmails from './EventEmails.jsx';

const PAST_ON_HOME = 6;

function PastCard({ event: saved }) {
  const { language } = usePublicLanguage();
  const { value, lang } = useEventText()(saved);
  const event = { ...saved, ...value };
  const days = eventDays(event, language);
  return (
    <li>
      {event.image
        ? <AssetImage path={event.image} decorative className="organizer-cards__picture" sizes="(min-width: 64rem) 25rem, (min-width: 40rem) 46vw, 92vw" />
        : null}
      <h3 lang={lang('title')}><EventLink event={event}>{event.title}</EventLink></h3>
      <p className="organizer-quiet">{event.eventType ? <><span lang={lang('eventType')}>{event.eventType}</span>{days ? ', ' : ''}</> : null}{days}</p>
    </li>
  );
}

function About({ organizer }) {
  const { text } = usePublicLanguage();
  const links = organizer.links ?? [];
  if (!organizer.description && !organizer.contactEmail && links.length === 0) return null;
  return (
    <section className="stage organizer-band organizer-about" aria-labelledby="about-title">
      <h2 id="about-title">{text(`About ${organizer.name}`, `Acerca de ${organizer.name}`)}</h2>
      <div>
        {organizer.description ? <p className="whitespace-pre-line">{organizer.description}</p> : null}
        {organizer.contactEmail || links.length ? (
          <ul>
            {organizer.contactEmail ? <li><a href={`mailto:${organizer.contactEmail}`}>{organizer.contactEmail}</a></li> : null}
            {links.map((link) => <li key={link.url}><a href={link.url} rel="noreferrer">{link.label}</a></li>)}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

export default function OrganizerHome({ organizer, list }) {
  const { text } = usePublicLanguage();
  const { flagship } = list;
  const upcoming = list.upcoming.filter((event) => event.id !== flagship?.id);
  const past = list.past.slice(0, PAST_ON_HOME);
  return (
    <>
      {flagship ? <Flagship event={flagship} /> : null}
      {upcoming.length || !flagship ? (
        <section className="stage organizer-band" aria-labelledby="upcoming-title">
          <h2 id="upcoming-title">{text('Upcoming events', 'Próximos eventos')}</h2>
          {upcoming.length
            ? <EventRows events={upcoming} />
            : <p className="organizer-none">{text('No events are scheduled right now.', 'No hay eventos programados en este momento.')}</p>}
          {list.nextUpcoming ? <PublicLink to="/events" className={`${secondaryActionClass} organizer-more`}>{text('See all upcoming events', 'Ver todos los próximos eventos')}</PublicLink> : null}
        </section>
      ) : null}
      <EventEmails className="stage organizer-band" organizer={organizer} />
      {past.length ? (
        <section className="bg-surface-alt" aria-labelledby="past-title">
          <div className="stage organizer-band">
            <h2 id="past-title">{text('Past events', 'Eventos anteriores')}</h2>
            <ul className="organizer-cards">{past.map((event) => <PastCard key={event.id} event={event} />)}</ul>
            {list.past.length > past.length ? (
              <PublicLink to="/events" className={`${secondaryActionClass} organizer-more`}>{text('See all past events', 'Ver todos los eventos anteriores')}</PublicLink>
            ) : null}
          </div>
        </section>
      ) : null}
      {organizer ? <About organizer={organizer} /> : null}
    </>
  );
}
