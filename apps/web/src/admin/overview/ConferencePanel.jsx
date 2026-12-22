// How the organizer of a site that runs only small events asks for a
// conference. A conference is always its own site (ADR 0012), so nothing here
// turns this site into one: the Event Runner team sends a link to set it up,
// and the finished site is added here as an event that links to it.
import { Link } from 'react-router';
import { CONSOLE_ORIGIN } from '../consoleOrigin.js';
import { Panel, linkButtonClass, secondaryButtonClass } from '../components/formControls.jsx';

export default function ConferencePanel() {
  return (
    <Panel title="Plan a conference" description="A conference gets a site of its own, with a schedule, speakers and tickets.">
      <div className="flex flex-col items-start gap-sm text-admin-base text-admin-ink">
        <ol className="flex list-decimal flex-col gap-2xs ps-md">
          <li>Open your organization in the Event Runner console and ask the hosting team for a signup link.</li>
          <li>Open the link, choose “A conference” and answer the questions.</li>
          <li>When the new site is ready, add it here as an event that links to it. Mark it as a flagship event to put it at the top of your home page.</li>
        </ol>
        <div className="flex flex-wrap items-center gap-sm">
          <a href={CONSOLE_ORIGIN} className={secondaryButtonClass}>Open the Event Runner console</a>
          <Link to="/admin/events/new/event" className={linkButtonClass}>Add an event</Link>
        </div>
      </div>
    </Panel>
  );
}
