// The overview's event figures: four totals, each with its breakdown and the
// link to the records behind it. Server aggregates only (getEventStats).
//
// Before the first answer arrives (`stats` is null) every part draws at its
// final size with a still bar where each number goes, so nothing under the
// figures moves when they land.
import { useId } from 'react';
import { Link } from 'react-router';
import { Figure, plural } from './figures.jsx';

function FigureItem({ title, action, to, children }) {
  const titleId = useId();
  return (
    <article className="admin-register-item" aria-labelledby={titleId}>
      <h3 id={titleId}>{title}</h3>
      <div className="admin-register-item__body">{children}</div>
      <Link className="admin-register-action" to={to}>{action}<span aria-hidden="true">→</span></Link>
    </article>
  );
}

function Total({ value, one, many, after = '', pending }) {
  return (
    <p className="admin-figure-total">
      <Figure value={value} pending={pending} /> <span>{plural(pending ? 0 : value ?? 0, one, many)}{after}</span>
    </p>
  );
}

function Breakdown({ values, labels, pending }) {
  return (
    <ul className="admin-register-breakdown">
      {labels.map(([key, word]) => (
        <li key={key}><Figure value={values?.[key]} pending={pending} /> <span>{word}</span></li>
      ))}
    </ul>
  );
}

/**
 * `requests`: a new account here is a request to attend (shared/registration).
 * Server aggregates only. Each column keeps a total, its meaning, and its next action.
 */
export default function EventFigures({ stats, requests = false }) {
  const pending = !stats;
  const registrations = stats?.registrations ?? {};
  const tickets = stats?.tickets ?? {};
  const speakers = stats?.speakers ?? {};
  const sessions = stats?.content?.cmsSchedule ?? {};
  const accounts = registrations.total ?? 0;
  return (
    <section className="admin-overview-register" aria-labelledby="event-figures-title" aria-busy={pending || undefined}>
      <h2 id="event-figures-title">Event figures</h2>
      <div className="admin-register-grid">
        <FigureItem title="Attendees" to="/admin/attendees" action="Manage attendees">
          <Total value={accounts} one="account" many="accounts" pending={pending} />
          <Breakdown
            values={requests ? { ...registrations.byStatus, pending: registrations.waiting } : registrations.byStatus}
            pending={pending}
            labels={[
              ['pending', requests ? 'waiting for approval' : 'no ticket'], ['ticketed', 'ticketed'], ['approved', 'approved'],
              ['revoked', requests ? 'declined or revoked' : 'revoked'],
            ]}
          />
          <dl className="admin-figure-note flex flex-wrap gap-x-xs">
            <dt>Ticket not yet claimed</dt>
            {/* A row of its own, so the figures land without a new line. */}
            <dd className="basis-full">
              <Figure value={registrations.pendingClaim} pending={pending} /> {plural(registrations.pendingClaim, 'account', 'accounts')},{' '}
              <Figure value={registrations.pendingPaidClaim} pending={pending} /> with a paid ticket
            </dd>
          </dl>
          <p className="admin-figure-note">
            <Figure value={registrations.profileComplete} pending={pending} /> of <Figure value={accounts} pending={pending} /> {plural(pending ? 0 : accounts, 'profile', 'profiles')} complete.
          </p>
        </FigureItem>
        <FigureItem title="Tickets" to="/admin/ticketing" action="Open ticketing">
          <Total value={tickets.total} one="ticket" many="tickets" pending={pending} />
          <Breakdown values={tickets.byStatus} pending={pending} labels={[
            ['valid', 'valid'], ['refunded', 'refunded'], ['cancelled', 'canceled'], ['pending_info', 'waiting for details'],
          ]} />
          <p className="admin-figure-note">
            <Figure value={tickets.unclaimed} pending={pending} /> not yet claimed, <Figure value={tickets.unclaimedNoAccount} pending={pending} /> of them for people with no account.
          </p>
        </FigureItem>
        <FigureItem title="Speakers" to="/admin/speakers" action="Manage speakers">
          <Total value={speakers.total} one="speaker" many="speakers" pending={pending} />
          <Breakdown values={speakers.byStatus} pending={pending} labels={[
            ['draft', 'draft'], ['invited', 'invited'], ['accepted', 'accepted'], ['approved', 'approved'], ['removed', 'removed'],
          ]} />
        </FigureItem>
        <FigureItem title="Program" to="/admin/sessions" action="Manage sessions">
          <Total value={sessions.published} one="session" many="sessions" after=" on the site" pending={pending} />
          <p className="admin-figure-note"><Figure value={sessions.drafts} pending={pending} /> with unpublished changes.</p>
          <p className="admin-figure-note">Review the running order and session details.</p>
        </FigureItem>
      </div>
    </section>
  );
}
