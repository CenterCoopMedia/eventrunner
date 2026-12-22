// Every event of the organizer, upcoming and past, a page at a time.
import { useState } from 'react';
import { secondaryActionClass } from '../../components/controlClasses.js';
import EventRows from '../../components/organizer/EventRows.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { useDocumentTitle } from '../../lib/useDocumentTitle.js';

function EventPages({ fetchPage, side, first, moved = [], next, title, id, none, more }) {
  const { text } = usePublicLanguage();
  const [state, setState] = useState({ events: first, next, status: 'ready' });
  // The first page is read again when an event ends. It leads, the pages
  // loaded since follow, and an event that moved to the other list leaves.
  const placed = new Set([...first, ...moved].map(({ id: eventId }) => eventId));
  // When none of the old rows are on it, events are missing between the two.
  // An empty first page is the whole list: nothing is left to keep.
  if (state.events.length && (!first.length || !state.events.some(({ id: eventId }) => placed.has(eventId)))) {
    setState({ events: first, next, status: 'ready' });
  }
  // The other list's first page can be too short to name every event that ended.
  const ended = (event) => side === 'upcoming' && Date.parse(event.endsAt) <= Date.now();
  const events = [...first, ...state.events.filter((event) => !placed.has(event.id) && !ended(event))];
  const load = async () => {
    if (state.status === 'busy' || !state.next) return;
    setState((was) => ({ ...was, status: 'busy' }));
    try {
      const answer = await fetchPage({ [side]: state.next });
      const key = side === 'past' ? 'nextPast' : 'nextUpcoming';
      // A list that started again since the click has another next page.
      setState((was) => (was.next === state.next ? { events: [...was.events, ...answer[side]], next: answer[key], status: 'ready' } : was));
    } catch {
      setState((was) => ({ ...was, status: 'failed' }));
    }
  };
  return (
    <section className="organizer-section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {events.length ? <EventRows events={events} /> : <p className="organizer-none">{none}</p>}
      {/* The button stays after the last page, so the keyboard keeps its place. */}
      {next ? (
        <p className="organizer-more">
          <button type="button" className={secondaryActionClass} onClick={load} aria-busy={state.status === 'busy'} aria-disabled={!state.next}>
            {state.next ? more : text('All events are shown', 'Se muestran todos los eventos')}
          </button>
          <span role="status" className="ms-sm">
            {state.status === 'failed' ? text('The events could not be loaded. Try again.', 'No se pudieron cargar los eventos. Inténtalo de nuevo.') : ''}
          </span>
        </p>
      ) : null}
    </section>
  );
}

export default function OrganizerEvents({ list, fetchPage }) {
  const { text } = usePublicLanguage();
  const title = text('Events', 'Eventos');
  // The title the server gives this address (functions/src/public/og.cjs).
  useDocumentTitle(list.organizer ? text(`${list.organizer.name} events`, `Eventos de ${list.organizer.name}`) : title);
  return (
    <div className="stage organizer-band">
      <h1>{title}</h1>
      <EventPages fetchPage={fetchPage} side="upcoming" id="upcoming-title" first={list.upcoming} moved={list.past} next={list.nextUpcoming}
        title={text('Upcoming events', 'Próximos eventos')} more={text('Show more upcoming events', 'Mostrar más próximos eventos')}
        none={text('No events are scheduled right now.', 'No hay eventos programados en este momento.')} />
      {list.past.length ? (
        <EventPages fetchPage={fetchPage} side="past" id="past-title" first={list.past} next={list.nextPast}
          title={text('Past events', 'Eventos anteriores')} more={text('Show older events', 'Mostrar eventos más antiguos')} />
      ) : null}
    </div>
  );
}
