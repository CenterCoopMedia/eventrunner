// What's new (issue #2218): what Event Runner can do, for the organizer who
// was never told. Each entry says whether its feature is on for this site,
// from the live feature settings, and leads to the one place to act on it.
//
// The view is in the address (?show=off), so Back from a switch returns to
// the same list.
import { useEffect } from 'react';
import { ticketing } from '@generated/eventConfig.js';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { ORGANIZATION_KEYS, ORGANIZATION_ONLY_KEYS } from '../organizationFeatures.js';
import { DOCKET, tierReaches } from '../AdminLayout.jsx';
import { AdminEmptyState, AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import ListFilters from '../components/ListFilters.jsx';
import WhatsNewHeader from '../components/WhatsNewHeader.jsx';
import { linkButtonClass } from '../components/formControls.jsx';
import { WHATS_NEW } from '../whatsNewEntries.js';
import { markWhatsNewSeen } from '../whatsNewSeen.js';
import './adminWhatsNew.css';

const SECTIONS = new Map(DOCKET.flatMap((group) => group.items).map((item) => [item.to, item]));
// The rail's "Event" is clear under its Settings head, and not on its own.
const pageName = (section, organization) => (organization && section.organizationLabel) || (section.to === 'settings' ? 'Event settings' : section.label);
const sectionOf = (entry) => SECTIONS.get(entry.to.split('/')[0]);

// A site that runs small events has no page or switch for the rest (ADR 0012).
const forOrganization = (entry) => !entry.conference
  && (entry.feature ? ORGANIZATION_KEYS.has(entry.feature) : !sectionOf(entry).conference);

const dateWords = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

// "Off on this site" is a list of things to act on. It leaves out a feature
// that the Event Runner team must set up, and one for Stripe tickets on a site
// that is known to sell them another way.
const canActOn = ({ needs }) => needs !== 'team'
  && !(needs === 'stripe' && ticketing?.provider && ticketing.provider !== 'stripe');

function EntryAction({ entry, on, isOperator, organization }) {
  if (entry.feature) {
    if (isOperator) {
      return (
        <Link to={`/admin/features#feature-${entry.feature}`} className={linkButtonClass}>
          Open the switch<span className="sr-only"> for {entry.title}</span>
        </Link>
      );
    }
    return on === false ? <p>Ask an operator to turn this on.</p> : null;
  }
  const section = sectionOf(entry);
  if (!tierReaches(isOperator ? 'operator' : 'staff', section.tier)) {
    return <p>Ask an operator to set this up.</p>;
  }
  return (
    <Link to={`/admin/${entry.to}`} className={linkButtonClass}>
      Open {pageName(section, organization)}<span className="sr-only"> for {entry.title}</span>
    </Link>
  );
}

export default function AdminWhatsNew() {
  const { user, isOperator } = useAuth();
  const { features, sources } = useEventConfig();
  const [params, setParams] = useSearchParams();
  const uid = user?.uid;
  const organization = features.events === true;
  const news = WHATS_NEW.filter(organization ? forOrganization : (entry) => !ORGANIZATION_ONLY_KEYS.has(entry.feature));
  useEffect(() => markWhatsNewSeen(uid), [uid]);

  // On or Off is said only from the site's live settings, never from the
  // copy built into the page.
  const live = sources.features === 'live';
  const stateOf = (entry) => (entry.feature && live ? features[entry.feature] === true : null);
  const filters = [{ id: 'off', label: 'Off on this site', match: (entry) => stateOf(entry) === false && canActOn(entry) }];
  const show = params.get('show') === 'off' ? 'off' : 'all';
  const entries = show === 'off' ? news.filter(filters[0].match) : news;

  return (
    <div className="flex flex-col gap-md">
      <WhatsNewHeader />
      <div>
        <ListFilters
          label="Show"
          filters={filters}
          value={show}
          onChange={(id) => setParams(id === 'off' ? { show: 'off' } : {}, { replace: true, preventScrollReset: true })}
          items={news}
        />
      </div>
      {show === 'off' && !live ? <AdminLoadingState recover label="Loading this site’s features…" /> : null}
      {show === 'off' && live && entries.length === 0 ? (
        <AdminEmptyState title="Nothing to turn on" description="Every feature that you can turn on for this site is on." />
      ) : null}
      {entries.length > 0 ? (
        <ul className="admin-whats-new">
          {entries.map((entry) => {
            const on = stateOf(entry);
            return (
              <li key={entry.id} data-entry={entry.id}>
                <div className="admin-whats-new__text">
                  <h2>{entry.title}</h2>
                  <p>{entry.summary}</p>
                  {entry.setup ? <p><strong>Setup:</strong> {entry.setup}</p> : null}
                  <time dateTime={entry.date}>{dateWords.format(new Date(entry.date))}</time>
                </div>
                <div className="admin-whats-new__act">
                  {entry.feature ? (
                    <StatusBadge tone={on ? 'ok' : 'neutral'} className="admin-whats-new__state">
                      {on === null ? '…' : on ? 'On' : 'Off'}
                    </StatusBadge>
                  ) : null}
                  <EntryAction entry={entry} on={on} isOperator={isOperator} organization={organization} />
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
