import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import RecordList from '../../admin/components/RecordList.jsx';
import SaveBar from '../../admin/components/SaveBar.jsx';
import SaveStatus from '../../admin/components/SaveStatus.jsx';
import SidePanel from '../../admin/components/SidePanel.jsx';
import Switch from '../../admin/components/Switch.jsx';
import { AdminErrorState, AdminLoadingState } from '../../admin/components/adminChrome.jsx';
import { DestructiveConfirm, TextField, primaryButtonClass, secondaryButtonClass } from '../../admin/components/formControls.jsx';
import { AddItemButton, RemoveItemButton, afterRender } from '../../admin/components/listItemControls.jsx';
import { DeletionUndoProvider, useToast } from '../../admin/deletionUndo.jsx';
import { focusFirstError } from '../../lib/focusFirstError.js';
import { EXAMPLE_TIME } from './adminExampleData.js';
import { Example } from './AdminExamples.jsx';

const PEOPLE = [
  { id: 'p1', name: 'Example Speaker One', role: 'Editor, Example Gazette', session: 'Opening session', needs: '', status: '' },
  { id: 'p2', name: 'Example Speaker Two', role: 'Reporter, Example Daily', session: 'Reporting workshop', needs: 'No headshot', status: '' },
  { id: 'p3', name: 'Example Speaker Three', role: 'Founder, Example Radio', session: 'Reporting workshop', needs: 'No bio, no headshot', status: 'Invited, no reply' },
  { id: 'p4', name: 'Example Speaker Four', role: 'Independent journalist', session: 'Opening session', needs: '', status: 'Hidden from site' },
];

function FormKitExample() {
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [sales, setSales] = useState(true);
  const [days, setDays] = useState([{ id: 1, label: 'Day one' }, { id: 2, label: 'Day two' }]);
  const nextDay = useRef(3);
  const addRef = useRef(null);
  const removeRefs = useRef(new Map());
  // As in EventDaysEditor: focus goes to the remove control now at that
  // place, else the one before it, else Add day.
  const removeDay = (index) => {
    const next = days.filter((_, i) => i !== index);
    setDays(next);
    afterRender(() => {
      const id = (next[index] ?? next[index - 1])?.id;
      ((id ? removeRefs.current.get(id) : null) ?? addRef.current)?.focus();
    });
  };
  const [saved, setSaved] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const formRef = useRef(null);
  const save = (event) => {
    event.preventDefault();
    // The error is on the page before the focus moves, so it is read with the field.
    flushSync(() => setAttempted(!name));
    if (name) setSaved(true);
    else focusFirstError(formRef.current);
  };
  return (
    <Example id="form-kit" title="Form kit" files={['admin/components/formControls.jsx', 'admin/components/Switch.jsx', 'admin/components/listItemControls.jsx']}>
      <form ref={formRef} noValidate onSubmit={save} className="flex flex-col gap-md">
        <TextField label="Event name" name="exampleEventName" value={name} onChange={(value) => { setName(value); setSaved(false); }}
          error={attempted && !name ? 'Enter the event name.' : undefined} />
        <TextField label="Short name" optional width="md" value={shortName} onChange={setShortName} hint="Used where space is tight, like phone menus." />
        <Switch label="Ticket sales" checked={sales} onChange={setSales} hint="Attendees can buy tickets." />
        <ul className="flex flex-col gap-xs">
          {days.map((day, index) => (
            <li key={day.id} className="flex items-center gap-sm">
              <span className="text-admin-base">{day.label}</span>
              <RemoveItemButton ref={(node) => { if (node) removeRefs.current.set(day.id, node); else removeRefs.current.delete(day.id); }}
                name={`Remove ${day.label.toLowerCase()}`} onClick={() => removeDay(index)} />
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-sm">
          <AddItemButton ref={addRef} onClick={() => { const id = nextDay.current++; setDays((list) => [...list, { id, label: `Day ${id}` }]); }}>Add day</AddItemButton>
          <button type="submit" className={primaryButtonClass}>Save changes</button>
          {saved ? <p role="status" className="text-admin-sm">Example saved. Nothing was stored.</p> : null}
        </div>
      </form>
    </Example>
  );
}

function RecordListExample() {
  const [open, setOpen] = useState(null);
  const [askedEmpty, setAskedEmpty] = useState(false);
  const opener = useRef(null);
  const person = PEOPLE.find((item) => item.id === open);
  return (
    <Example id="record-list" title="Record list and side panel" files={['admin/components/RecordList.jsx', 'admin/components/SidePanel.jsx']}>
      <RecordList
        name="Speakers"
        noun={{ one: 'speaker', other: 'speakers' }}
        items={PEOPLE}
        getKey={(item) => item.id}
        itemName={(item) => item.name}
        columns={[
          { id: 'name', header: 'Name', sort: (a, b) => a.name.localeCompare(b.name), cell: (item) => <span><b className="block text-admin-base">{item.name}</b><span className="text-admin-ink-secondary">{item.role}</span></span> },
          { id: 'session', header: 'Sessions', cell: (item) => item.session },
          { id: 'needs', header: 'Still needed', cell: (item) => <span className="font-semibold text-admin-state-caution">{item.needs}</span> },
          { id: 'status', header: 'Status', cell: (item) => item.status },
        ]}
        search={{ placeholder: 'Search by name, organization or session', text: (item) => `${item.name} ${item.role} ${item.session}` }}
        filters={[
          { id: 'needs', label: 'Needs something', match: (item) => Boolean(item.needs) },
          { id: 'hidden', label: 'Hidden', match: (item) => item.status === 'Hidden from site' },
        ]}
        onOpen={(item) => { opener.current = document.activeElement; setOpen(item.id); }}
        openKey={open}
        rowActions={(item) => (item.status === 'Invited, no reply' ? (
          <>
            <button type="button" className={secondaryButtonClass} aria-label={`Resend invite to ${item.name}`}>Resend invite</button>
            <span className="inline-block text-start align-top [&>section]:w-72 [&>section]:max-w-full">
              <DestructiveConfirm
                trigger="Cancel invite"
                title={`Cancel the invite to ${item.name}`}
                confirmLabel="Cancel this invite"
                consequence="An example. Nothing is sent or stored."
                onConfirm={() => {}}
              />
            </span>
          </>
        ) : (
          <button type="button" className={secondaryButtonClass} aria-label={`Remind ${item.name}`}>Remind</button>
        ))}
        bulkActions={(selected, clear) => (
          <button type="button" onClick={() => { setAskedEmpty(!selected.length); if (selected.length) clear(); }}>Send reminders</button>
        )}
        card={(item) => <span><b className="block">{item.name}</b><span className="text-admin-sm text-admin-ink-secondary">{item.role}</span> <span className="text-admin-sm font-semibold text-admin-state-caution">{item.needs}</span></span>}
        empty={<p>No speakers yet.</p>}
      />
      {/* Holds its line from the first frame, so the reason never moves the list. */}
      <p role="status" className="min-h-[1lh] text-admin-sm text-admin-ink-secondary">{askedEmpty ? 'Select a speaker first, then send reminders.' : ''}</p>
      {person ? (
        <SidePanel title={person.name} status={person.status || 'Live on the site'} onClose={() => setOpen(null)} returnFocusRef={opener}
          footer={<><span className="text-admin-sm text-admin-ink-secondary">An example. Nothing is stored.</span><button type="button" className={primaryButtonClass} onClick={() => setOpen(null)}>Done</button></>}>
          <div className="flex flex-col gap-md">
            <p className="text-admin-base">{person.role}</p>
            <p className="text-admin-sm text-admin-ink-secondary">{person.session}.{person.needs ? ` Still needed: ${person.needs.toLowerCase()}.` : ''}</p>
          </div>
        </SidePanel>
      ) : null}
    </Example>
  );
}

/** The toast has no live role; the result is stated in place and the toast repeats it. */
function ToastButton() {
  const showToast = useToast();
  const [result, setResult] = useState('');
  return (
    <>
      <button type="button" className={secondaryButtonClass} onClick={() => {
        setResult('Example speaker hidden.');
        showToast('Example speaker hidden.', { label: 'Undo', run: () => setResult('Example speaker shown again.') });
      }}>Show a toast</button>
      {/* Holds its line from the first frame, so the result never moves the page. */}
      <p role="status" className="min-h-[1lh] basis-full text-admin-sm text-admin-ink-secondary">{result}</p>
    </>
  );
}

function FeedbackExample() {
  const [changes, setChanges] = useState(0);
  return (
    <Example id="feedback" title="Save status, save bar, toasts and failures" files={['admin/components/SaveStatus.jsx', 'admin/components/SaveBar.jsx', 'admin/deletionUndo.jsx', 'admin/components/adminChrome.jsx']}>
      <div className="flex flex-wrap gap-md">
        <SaveStatus state="saving" />
        <SaveStatus state="saved" savedAt={new Date(EXAMPLE_TIME)} />
        <SaveStatus state="error" onRetry={() => {}} />
      </div>
      <div className="flex flex-wrap gap-sm">
        <button type="button" className={secondaryButtonClass} onClick={() => setChanges((count) => count + 1)}>Make a change</button>
        <DeletionUndoProvider><ToastButton /></DeletionUndoProvider>
      </div>
      <SaveBar count={changes} where="in the example" onDiscard={() => setChanges(0)} onSave={() => setChanges(0)} />
      <AdminErrorState title="We could not load the speakers" description="Check your connection and try again." onRetry={() => {}} exit={{ to: '/specimen/admin', label: 'Go to the overview' }} />
      <AdminLoadingState label="Loading speakers" rows={3} />
    </Example>
  );
}

export default function AdminKitExamples() {
  return <><FormKitExample /><RecordListExample /><FeedbackExample /></>;
}
