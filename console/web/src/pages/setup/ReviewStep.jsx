import { Link } from 'react-router';
import { SIGNUPS_CLOSED, SITE_CHOICES, SITE_DOMAIN, TICKET_CHOICES, isSmallEventsSite, setupPath, stepById, stepOfField } from '../../setup/steps.js';
import { senderPreview } from './EmailStep.jsx';
import { eventDayText } from '../../reviewText.js';
import IconControl from '../../IconControl.jsx';
import { fieldId, problemTarget } from '../../setup/Field.jsx';

function Row({ label, children, optional = false }) {
  const hasValue = typeof children === 'string' ? children.trim() : children;
  return (
    <div className="summary-row">
      <dt>{label}</dt>
      <dd>{hasValue ? children : <span className="muted">{optional ? 'Not provided' : 'Not answered'}</span>}</dd>
    </div>
  );
}

/** "America/New_York" as "New York, America", the way the time zone list shows it. */
const zoneText = (zone) => zone.replaceAll('_', ' ').split('/').reverse().join(', ');

function Summary({ answers, connections, ownersNeeded, orgId, appId }) {
  const { site, organization, event, organizer, webAddress, tickets, email } = answers;
  const smallEvents = isSmallEventsSite(answers);
  const choice = TICKET_CHOICES.find((c) => c.value === tickets.choice);
  const account = choice?.connect ? connections[choice.value] : null;
  const edit = (id, title) => (
    <IconControl icon="edit" label={`Edit ${title.toLowerCase()}`} to={`${setupPath(orgId, appId, stepById(id))}?from=review`} />
  );
  return (
    <>
      <section aria-labelledby="sum-site" className="summary">
        <div className="summary-heading"><h2 id="sum-site">What you will run</h2>{edit('site', 'What you will run')}</div>
        <dl><Row label="This site is for">{SITE_CHOICES.find((c) => c.value === site.kind)?.label}</Row></dl>
      </section>
      <section aria-labelledby="sum-org" className="summary">
        <div className="summary-heading"><h2 id="sum-org">Your organization</h2>{edit('organization', 'Your organization')}</div>
        <dl>
          <Row label="Name">{organization.name}</Row>
          <Row label="Website" optional>{organization.website}</Row>
          <Row label="Mailing address">{organization.address.trim() ? <span className="pre">{organization.address}</span> : null}</Row>
        </dl>
      </section>
      {smallEvents ? <section aria-labelledby="sum-organizer" className="summary">
        <div className="summary-heading"><h2 id="sum-organizer">Your home page</h2>{edit('organizer', 'Your home page')}</div>
        <dl>
          <Row label="What your organization does">{organizer.summary}</Row>
          <Row label="More about your organization" optional>{organizer.description.trim() ? <span className="pre">{organizer.description}</span> : null}</Row>
          <Row label="Public contact email" optional>{organizer.contactEmail}</Row>
          <Row label="Time zone">{zoneText(organizer.timezone)}</Row>
        </dl>
      </section> : <section aria-labelledby="sum-event" className="summary">
        <div className="summary-heading"><h2 id="sum-event">Your event</h2>{edit('event', 'Your event')}</div>
        <dl>
          <Row label="Event name">{event.name}</Row>
          <Row label="Short name">{event.shortName}</Row>
          <Row label="Description" optional>{event.tagline}</Row>
          <Row label="Time zone">{zoneText(event.timezone)}</Row>
          <Row label="Dates">
            {event.days.length > 0 ? <ul className="plain">{event.days.map((d, i) => <li key={i}>{eventDayText(d)}</li>)}</ul> : null}
          </Row>
          <Row label="Venue" optional>{[event.venue.name, event.venue.address].filter((part) => part.trim()).join(', ')}</Row>
        </dl>
      </section>}
      <section aria-labelledby="sum-web" className="summary">
        <div className="summary-heading"><h2 id="sum-web">Your web address</h2>{edit('webAddress', 'Your web address')}</div>
        <dl><Row label="Address">{webAddress.name ? `${webAddress.name}.${SITE_DOMAIN}` : ''}</Row></dl>
      </section>
      <section aria-labelledby="sum-team" className="summary">
        <div className="summary-heading"><h2 id="sum-team">Your team</h2>{edit('team', 'Your team')}</div>
        <p>{ownersNeeded === 0 ? 'Your team has at least two owners.' : 'A second owner can help manage your team. You can invite one at any time.'}</p>
      </section>
      {smallEvents ? null : <section aria-labelledby="sum-tickets" className="summary">
        <div className="summary-heading"><h2 id="sum-tickets">Tickets</h2>{edit('tickets', 'Tickets')}</div>
        <dl>
          <Row label="Ticket sales">{choice?.label}</Row>
          {account ? <Row label="Account">{account.connected ? account.displayName || 'Connected' : 'Not connected yet'}</Row> : null}
          {choice?.value === 'eventbrite' ? <Row label="Eventbrite event">{account.event?.name}</Row> : null}
        </dl>
      </section>}
      <section aria-labelledby="sum-email" className="summary">
        <div className="summary-heading"><h2 id="sum-email">Email</h2>{edit('email', 'Email')}</div>
        <dl>
          <Row label="From">{email.senderName ? senderPreview(email.senderName, webAddress.name) : null}</Row>
          <Row label="Replies go to">{email.replyTo}</Row>
        </dl>
      </section>
    </>
  );
}

/**
 * Each link identifies its field on the destination step. When the field is
 * already on the page, focus it without adding a history entry.
 */
export function Problems({ fields, orgId, appId, fromReview = false, here = null }) {
  const items = Object.entries(fields)
    .filter(([path]) => path !== 'team')
    .map(([path, message]) => ({ path, message, step: stepOfField(path) }))
    .filter((item) => item.step);
  if (items.length === 0) return null;
  return (
    <section className="message error problems" aria-labelledby="problems-title">
      <h2 id="problems-title">Answers that need attention</h2>
      <ul>
        {items.map((item) => (
          <li key={item.path}>
            {item.step.id === here ? null : `${item.step.title}: `}
            <Link
              to={`${setupPath(orgId, appId, item.step)}?check=1${fromReview ? '&from=review' : ''}#${fieldId(item.path)}`}
              onClick={item.step.id === here ? (event) => {
                if (event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
                const target = problemTarget(item.path);
                if (!target) return;
                event.preventDefault();
                target.focus();
              } : undefined}
            >
              {item.message}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The steps whose last change the server did not save. Each one holds the request. */
function NotSaved({ steps, orgId, appId }) {
  if (steps.length === 0) return null;
  return (
    <div className="message error" id="review-not-saved" tabIndex={-1}>
      {steps.map((step) => (
        <p key={step.id}>
          <Link to={`${setupPath(orgId, appId, step)}?check=1&from=review`}>{step.title}</Link> is not saved. Fix it before you continue.
        </p>
      ))}
    </div>
  );
}

/** Read the answers. Next opens the agreement once they pass and the site is taking sign-ups. */
export default function ReviewStep({ app, answers, errors, ownersNeeded, refusedSteps = [], orgId, appId }) {
  const ready = Object.keys(errors).length === 0;
  const notSaved = refusedSteps.map(stepById).filter(Boolean);
  return (
    <div className="stack">
      <p className="lead">Check your {isSmallEventsSite(answers) ? 'answers' : 'event details'}, then continue to the hosting agreement.</p>
      <NotSaved steps={notSaved} orgId={orgId} appId={appId} />
      <Problems fields={errors} orgId={orgId} appId={appId} fromReview />
      <Summary answers={answers} connections={app.connections} ownersNeeded={ownersNeeded} orgId={orgId} appId={appId} />
      {!app.signups?.open ? <p className="message error">{SIGNUPS_CLOSED}</p> : null}
      {app.signups?.open && !ready && notSaved.length === 0 ? <p className="muted">Finish the answers above first. Then you can continue.</p> : null}
    </div>
  );
}
