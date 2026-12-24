// Data export (issue #329): the event's records as spreadsheets, and, for
// an operator, the event data package for the handoff after an event.
//
// SPREADSHEETS. Each row asks exportEventData (functions/src/admin/
// dataExport.cjs) for one CSV file and saves it with the attendee export's
// download code. Sessions, speakers, speaker logistics, organizations,
// feedback, and invoices are staff tier.
// Ticket orders and admissions name purchasers and amounts, and no admin page
// shows contact messages, so the server gives those to an operator only, and this page does not draw those rows
// for staff. It says in one sentence who can reach them instead. Attendees
// and session pitches keep their exports on their own pages, which apply the
// page's filter; this page links to them.
//
// THE PACKAGE. downloadEventPackage (functions/src/admin/eventPackage.cjs)
// answers one zip with a manifest and a README. Every part is ticked at the
// start, and staff notes on pitches are off: the operator turns on what the
// handoff needs. The server writes the admin_logs row before it sends a
// byte. A result line stays under the control that caused it.
//
// No control is disabled for a choice: a press with no part chosen states
// why. A running export carries aria-busy and aria-disabled and ignores a
// second press. Its words stay put; the status line under it names the work.
//
// THE DELETION. On a site that deletes its attendee data a year after the
// event (issue #675), the emails to the Owners lead here, so the first panel
// says when, or why it waits. The event's own settings say whether the panel
// is there, and it keeps its height while the date loads, so nothing moves.
//
// Every download control is an icon beside a word. A spreadsheet's control
// reads "Export" and names its spreadsheet to assistive technology.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { conferenceDeletionSince, conferenceEnd } from 'shared/config/dataDeletion';
import { accountsDeletedOn } from 'shared/config/lifecycle';
import { lateWords, useBusyLate } from '../../components/BusyLabel.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { saveTextFile } from '../downloadFile.js';
import { PACKAGE_SECTIONS, downloadEventPackage } from '../eventPackage.js';
import {
  CheckboxField,
  Notice,
  Panel,
  SaveStatus,
  fieldLabelClass,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader from '../components/adminChrome.jsx';
import AdminIcon from '../components/AdminIcon.jsx';

/** The spreadsheets, in page order. `tier` matches the server's DATASETS. */
/** The package parts and the spreadsheets of a site that runs only small events. */
const ORGANIZATION_PARTS = new Set(['content', 'billing']);
const ORGANIZATION_SHEETS = new Set(['contactMessages', 'feedback', 'invoices']);

export const SPREADSHEETS = Object.freeze([
  {
    dataset: 'sessions',
    label: 'Sessions',
    tier: 'staff',
    noun: ['session', 'sessions'],
    description: 'Title, status, visibility, day, times, location, speakers, and description of every session.',
  },
  {
    dataset: 'speakers',
    label: 'Speakers',
    tier: 'staff',
    noun: ['speaker', 'speakers'],
    description: 'Name, email address, organization, status, and published sessions of every speaker.',
  },
  {
    dataset: 'speakerLogistics',
    label: 'Speaker logistics',
    tier: 'staff',
    noun: ['speaker', 'speakers'],
    description: 'Travel, access needs, and audio and video needs each speaker gave. Private: share it only with the people who arrange them.',
  },
  {
    dataset: 'organizations',
    label: 'Organizations and sponsors',
    tier: 'staff',
    noun: ['organization', 'organizations'],
    description: 'Name, status, visibility, sponsorship level, website, and description of every organization.',
  },
  {
    dataset: 'organizationRepresentatives',
    label: 'Organization representatives',
    tier: 'staff',
    noun: ['representative', 'representatives'],
    description: 'Email address and organization of every person who may edit an organization. It says who has not signed in yet.',
  },
  {
    dataset: 'orders',
    label: 'Ticket orders',
    tier: 'operator',
    noun: ['order', 'orders'],
    description: 'Purchaser email address, amounts, payment status, and refunds of every order.',
  },
  {
    dataset: 'admissions',
    label: 'Admissions',
    tier: 'operator',
    noun: ['admission', 'admissions'],
    description: 'Ticket holder, ticket type, status, and check-in of every ticket.',
  },
  {
    dataset: 'contactMessages',
    label: 'Contact messages',
    tier: 'operator',
    noun: ['message', 'messages'],
    description: 'Email address, topic, and text of every message from the contact form.',
  },
  {
    dataset: 'feedback',
    label: 'Feedback',
    tier: 'staff',
    noun: ['message', 'messages'],
    description: 'Email address when given, category, status, and text of all feedback.',
  },
  {
    dataset: 'invoices',
    label: 'Invoices',
    tier: 'staff',
    noun: ['invoice', 'invoices'],
    description: 'Number, status, who it bills, dates, totals, and the payment or void of every invoice.',
  },
]);

function countOf(n, [one, many]) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

function ExportStatus({ busy, pending, result }) {
  const late = useBusyLate(busy);
  if (busy) {
    return <SaveStatus message={late ? `${lateWords(pending)} Keep this page open for the download.` : pending} />;
  }
  if (!result) return null;
  return result.tone === 'ok'
    ? <SaveStatus message={result.message} />
    : <Notice tone={result.tone} message={result.message} />;
}

function SpreadsheetRow({ sheet, busy, result, onExport }) {
  const descriptionId = `export-${sheet.dataset}-description`;
  return (
    <li className="border-admin-rule-hairline border-b-admin-hairline last:border-b-0">
      <div className="grid gap-sm px-md py-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
        <div className="min-w-0">
          <h3 className="text-admin-base font-bold text-admin-ink">{sheet.label}</h3>
          <p id={descriptionId} className="text-admin-sm text-admin-ink-secondary">
            {sheet.description}
          </p>
        </div>
        <div>
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => onExport(sheet)}
            aria-describedby={descriptionId}
            aria-busy={busy ? 'true' : undefined}
            aria-disabled={busy ? 'true' : undefined}
          >
            <AdminIcon name="download" />
            <span>Export<span className="sr-only"> {sheet.label.toLowerCase()}</span></span>
          </button>
        </div>
      </div>
      {busy || result ? (
        <div className="px-md pb-sm">
          <ExportStatus busy={busy} pending={`Preparing the ${sheet.label.toLowerCase()} spreadsheet…`} result={result} />
        </div>
      ) : null}
    </li>
  );
}

/** Whether this conference has a deletion ahead or behind it. It ended, or will end, after the deletion was turned on. */
function hasDeletion(event) {
  const since = conferenceDeletionSince(event);
  return accountsDeletedOn(event) !== null || (since !== null && Date.parse(conferenceEnd(event)?.endsAt) >= since);
}

/** What the deletion did, once it began. */
function DeletedData({ deleted, on, waiting, day }) {
  const { startedAt, finishedAt, counts } = deleted;
  const admissions = counts?.admissions ?? [];
  const orders = counts ? counts.orders.go + counts.orders.wait : 0;
  return (
    <>
      <p>
        <strong>{finishedAt ? `The attendee and order data was deleted on ${day(finishedAt)}.` : `The deletion began on ${day(startedAt)}.`}</strong>{' '}
        {waiting?.orders
          ? `${countOf(waiting.orders, ['order', 'orders'])} still ${waiting.orders === 1 ? 'has its names, because its' : 'have their names, because their'} payment, refund or dispute is open. The names go when that is settled.`
          : finishedAt ? `${countOf(counts.accounts.go, ['account', 'accounts'])} went. ${countOf(orders, ['order', 'orders'])} stayed with their amounts, without names.` : !on ? 'It is turned off now, so the rest of the data stays.' : 'It continues each hour until everything is gone.'}
      </p>
      {admissions.length > 0 ? (
        <details className="mt-xs">
          <summary className="w-fit cursor-pointer font-bold">Admissions before the deletion: {admissions.reduce((sum, { count }) => sum + count, 0)}</summary>
          <ul className="mt-xs">
            {admissions.map(({ type, status, count }) => <li key={`${type}/${status}`}>{type}, {status}: {count}</li>)}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function DeletionPanel({ call, timeZone, began }) {
  const [answer, setAnswer] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      setAnswer(await call('getConferenceDeletion', {}));
    } catch {
      setFailed(true);
    }
  }, [call]);
  useEffect(() => { load(); }, [load]);

  const day = (iso) => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone }).format(new Date(iso));
  const waiting = answer?.waiting;
  return (
    <Panel title="Deletion after the event">
      <div className={`min-h-[5lh] text-admin-base text-admin-ink ${began ? 'sm:min-h-[3.5lh] xl:min-h-[2.5lh]' : 'sm:min-h-[2.25lh]'}`} aria-live="polite" aria-busy={!answer && !failed ? 'true' : undefined}>
        {failed ? (
          <p>The deletion date could not be read. <button type="button" className={linkButtonClass} onClick={load}>Try again</button></p>
        ) : !answer ? <p>Reading the date…</p> : answer.deleted ? <DeletedData deleted={answer.deleted} on={answer.deleteAfter !== null} waiting={waiting} day={day} /> : waiting?.earlierEvent ? (
          <p>
            <strong>Nothing is deleted by itself.</strong> This site held an earlier event too, and the deletion would take the data of both. We decide with you what goes and when.
          </p>
        ) : waiting ? (
          <p>
            <strong>The deletion has waited since {day(waiting.since)}.</strong>{' '}
            {waiting.owners.length === 0 ? 'The site has no Owner it can email.' : `Our email did not reach ${waiting.owners.join(' and ')}.`}{' '}
            Nothing is deleted until every Owner has it. <Link className={linkButtonClass} to="/admin/access">Open Access</Link>
          </p>
        ) : answer.deleteAfter ? (
          <p>
            <strong>On {day(answer.deleteAfter)}</strong>, this site deletes its attendee accounts, tickets, answers, session pitches, feedback, contact messages, speaker logistics, and organization representatives. Download what you need before that day.
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

export default function AdminDataExport() {
  const { user, adminTier } = useAuth();
  const call = useAdminApi();
  const isOperator = adminTier === 'operator';

  const [busyDataset, setBusyDataset] = useState(null);
  const busyRef = useRef(null);
  const [results, setResults] = useState({});

  // A site that runs only small events (ADR 0012) has no records of a conference.
  const { eventConfig, features } = useEventConfig();
  const organization = features.events === true;
  const parts = PACKAGE_SECTIONS.filter((section) => !organization || ORGANIZATION_PARTS.has(section.id));
  const [chosen, setChosen] = useState(() => new Set(parts.map((section) => section.id)));
  const [includeStaffNotes, setIncludeStaffNotes] = useState(false);
  const [packageBusy, setPackageBusy] = useState(false);
  const packageBusyRef = useRef(false);
  const [packageResult, setPackageResult] = useState(null);

  const sheets = SPREADSHEETS.filter((sheet) => (sheet.tier === 'staff' || isOperator) && (!organization || ORGANIZATION_SHEETS.has(sheet.dataset)));

  async function exportSheet(sheet) {
    if (busyRef.current) return;
    busyRef.current = sheet.dataset;
    setBusyDataset(sheet.dataset);
    setResults((current) => ({ ...current, [sheet.dataset]: null }));
    try {
      const result = await call('exportEventData', { dataset: sheet.dataset });
      saveTextFile(result.filename, result.csv);
      setResults((current) => ({
        ...current,
        [sheet.dataset]: {
          tone: 'ok',
          message: `Exported ${countOf(result.rowCount, sheet.noun)} to ${result.filename}.`,
        },
      }));
    } catch (err) {
      setResults((current) => ({ ...current, [sheet.dataset]: { tone: 'error', message: err?.status === 403 ? 'You do not have access to this download. Ask an operator to export it.' : 'The spreadsheet could not be downloaded. Try again.' } }));
    } finally {
      busyRef.current = null;
      setBusyDataset(null);
    }
  }

  function toggleSection(id, on) {
    setChosen((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function downloadPackage() {
    if (packageBusyRef.current) return;
    const sections = parts.map((section) => section.id).filter((id) => chosen.has(id));
    if (sections.length === 0) {
      setPackageResult({ tone: 'caution', message: 'Choose at least one part to include.' });
      return;
    }
    packageBusyRef.current = true;
    setPackageBusy(true);
    setPackageResult(null);
    try {
      const { filename } = await downloadEventPackage({
        getIdToken: () =>
          user && typeof user.getIdToken === 'function'
            ? user.getIdToken()
            : Promise.reject(new Error('not signed in')),
        sections,
        includeStaffNotes,
      });
      setPackageResult({
        tone: 'ok',
        message: `Downloaded ${filename}. This file contains personal data; share it only with people who need it.`,
      });
    } catch (err) {
      setPackageResult({ tone: 'error', message: /too large/i.test(err?.message ?? '') ? 'This event is too large for one download. Choose fewer parts and try again.' : 'The package could not be downloaded. Try again.' });
    } finally {
      packageBusyRef.current = false;
      setPackageBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Data export"
        description={organization ? 'Download spreadsheets or a package of your site’s records.' : 'Download spreadsheets or a package of your event’s records.'}
      />

      {hasDeletion(eventConfig) ? <DeletionPanel call={call} timeZone={eventConfig.timezone} began={accountsDeletedOn(eventConfig) !== null} /> : null}

      <Panel
        flush
        title="Spreadsheets"
        description="Each spreadsheet includes current records and drafts, with their status."
      >
        <ul>
          {sheets.map((sheet) => (
            <SpreadsheetRow
              key={sheet.dataset}
              sheet={sheet}
              busy={busyDataset === sheet.dataset}
              result={results[sheet.dataset]}
              onExport={exportSheet}
            />
          ))}
        </ul>
        <div className="flex flex-col gap-2xs border-admin-rule-hairline border-t-admin-hairline px-md py-sm text-admin-sm text-admin-ink-secondary">
          {organization ? null : (
            <>
              <p>Attendees and session pitches export from their own pages, with the page’s filter applied.</p>
              <div className="flex flex-wrap gap-sm">
                <Link className={linkButtonClass} to="/admin/attendees">Attendees</Link>
                <Link className={linkButtonClass} to="/admin/pitches">Session pitches</Link>
              </div>
            </>
          )}
          {isOperator ? null : (
            <p>{organization ? 'An operator exports contact messages and the data package.' : 'An operator exports ticket orders, admissions, contact messages, and the event data package.'}</p>
          )}
        </div>
      </Panel>

      {isOperator ? (
        <Panel
          title={organization ? 'Data package' : 'Event data package'}
          description="Download published records, including hidden records, in one file. Drafts and uploaded files are not included."
        >
          <div className="flex flex-col gap-md">
            <fieldset aria-label={`Parts to include (${chosen.size} of ${parts.length} chosen)`} className="grid gap-sm md:grid-cols-2">
              <legend className={`${fieldLabelClass} mb-xs tabular-nums`}>
                Parts to include ({chosen.size} of {parts.length} chosen)
              </legend>
              {parts.map((section) => (
                <CheckboxField
                  key={section.id}
                  label={section.label}
                  hint={section.id === 'organizations' ? 'Names, sponsorship levels, websites, and logos.' : section.id === 'materials' ? 'Links to slides and handouts, with their review status.' : section.id === 'content' ? (organization ? 'Settings, pages, events, updates, and images.' : 'Event details, pages, updates, announcements, and images.') : section.hint}
                  checked={chosen.has(section.id)}
                  onChange={(on) => toggleSection(section.id, on)}
                />
              ))}
            </fieldset>
            {organization ? null : <CheckboxField hint="Reviewers’ private notes. Leave this off unless the client asked for them."
              label="Include staff notes on session pitches"
              
              checked={includeStaffNotes}
              onChange={setIncludeStaffNotes}
            />}
            <div className="flex flex-col items-start gap-xs">
              <button
                type="button"
                className={primaryButtonClass}
                onClick={downloadPackage}
                aria-busy={packageBusy ? 'true' : undefined}
                aria-disabled={packageBusy ? 'true' : undefined}
              >
                <AdminIcon name="download" />
                <span>{organization ? 'Download data package' : 'Download event data package'}</span>
              </button>
              <ExportStatus busy={packageBusy} pending={organization ? 'Preparing the data package…' : 'Preparing the event data package…'} result={packageResult} />
            </div>
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
