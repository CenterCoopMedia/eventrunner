// The organizer's profile, config/organizer (#685): who runs the events. It
// has no draft: a save shows on the site at once.
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ORGANIZER_LIMITS, validateOrganizer } from 'shared/organizer';
import { SMALL_EVENT_LIMITS } from 'shared/smallEvent';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminDoc } from '../adminSource.js';
import { contentError, isFieldRefusal } from '../contentError.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { errorMap } from '../smallEventDoc.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { EditorActionFeedback } from '../components/ActionFeedback.jsx';
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import LinkRows from '../components/LinkRows.jsx';
import SidePanel from '../components/SidePanel.jsx';
import { UnsavedChangesDialog, UnsavedEditBadge } from '../components/UnsavedChanges.jsx';
import { AdminLoadingState } from '../components/adminChrome.jsx';
import { Notice, ServerErrorSummary, TextAreaField, TextField, primaryButtonClass } from '../components/formControls.jsx';
import ImagePicker from '../components/media/ImagePicker.jsx';

const LABELS = {
  name: 'Name', logo: 'Logo', summary: 'Summary', description: 'About', website: 'Website', links: 'Links', contactEmail: 'Contact email',
};
const TEXT = ['name', 'logo', 'summary', 'description', 'website', 'contactEmail'];

const toForm = (stored) => ({
  ...Object.fromEntries(TEXT.map((key) => [key, stored?.[key] ?? ''])),
  links: (stored?.links ?? []).map(({ label, url }) => ({ label: label ?? '', url: url ?? '' })),
});
const toDoc = (form) => ({ ...form, ...Object.fromEntries(TEXT.map((key) => [key, form[key] === '' ? null : form[key]])) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default function AdminOrganizerProfile() {
  const call = useAdminApi();
  const { showToast } = useToast();
  const formId = useId();
  // undefined until the profile is read; null when none is stored.
  const [stored, setStored] = useState(undefined);
  const [failed, setFailed] = useState(false);
  const [{ form, saved }, setEditor] = useState({ form: null, saved: null });
  const [attempted, setAttempted] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('');
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const edit = useEditConflict();
  const { adopt } = edit;
  const { action, set: setAction, begin, capture, unconfirmed, offline } = useAdminSaveState(null);
  const saving = action !== null;

  useEffect(() => subscribeAdminDoc('config/organizer', (doc) => { setStored(doc); setFailed(false); }, () => setFailed(true)), []);
  const opened = useRef(false);
  useEffect(() => {
    if (stored === undefined || opened.current) return;
    opened.current = true;
    // No profile yet is an answer too: a first save must not replace one that
    // somebody else saved meanwhile.
    adopt(stored ?? {});
    setEditor({ form: toForm(stored), saved: toForm(stored) });
  }, [stored, adopt]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  useFocusFirstError(formRef, focusRequest);

  const unsaved = form !== null && !same(form, saved);
  const leaveGuard = useUnsavedNavigation(unsaved, { blocked: action !== null });
  const close = () => leaveGuard.leave('/admin/events', { state: { keepScroll: true } });
  const localErrors = form ? errorMap(validateOrganizer(toDoc(form)).errors) : new Map();
  const errorFor = (key) => (attempted ? localErrors.get(key) : undefined) ?? error?.fieldErrors?.find((item) => item.field === key)?.message;
  const set = (key) => (value) => setEditor((current) => ({ ...current, form: { ...current.form, [key]: value } }));
  const field = (key) => ({ label: LABELS[key], value: form[key], onChange: set(key), error: errorFor(key) });

  async function save() {
    if (saving) return;
    if (localErrors.size > 0) {
      // The page's own list replaces the server's list of fields.
      if (isFieldRefusal(error)) setError(null);
      setAttempted(true);
      setFocusRequest((count) => count + 1);
      return;
    }
    // A refusal from here on is the server's, and ServerErrorSummary alone
    // announces it, so the save is announced once.
    setAttempted(false);
    if (!begin('save')) return;
    setError(null);
    setStatus('');
    // The server stores the normalized profile, so that is what this form opened next.
    const { organizer } = validateOrganizer(toDoc(form));
    try {
      const expected = edit.expectedWhole(organizer, stored);
      await call('updateOrganizer', { organizer, ...(expected ? { expected } : {}) }, { alreadyDone: 'unconfirmed' });
      adopt(organizer);
      edit.clear();
      setEditor((current) => ({ form: same(current.form, form) ? toForm(organizer) : current.form, saved: toForm(organizer) }));
      setStatus('Published. The site shows it within a minute.');
      showToast('Organizer profile published.', { announce: false });
    } catch (err) {
      edit.noteLost(err, organizer);
      if (edit.capture(err) || capture(err)) return;
      setError(contentError(err, { labels: LABELS }));
    } finally {
      setAction(null);
    }
  }

  return (
    <SidePanel
      title="Organizer profile"
      busy={action !== null}
      onClose={close}
      holdKey="config/organizer"
      status={unsaved ? <UnsavedEditBadge /> : null}
      footer={(
        <>
          {status || error ? <EditorActionFeedback unsaved={unsaved} status={status} error={error} /> : null}
          <button type="submit" form={formId} className={`${primaryButtonClass} ms-auto self-end`} disabled={saving || !form} aria-busy={action !== null || undefined}>
            <BusyLabel busy={action !== null} pending="Publishing profile…">Save and publish</BusyLabel>
          </button>
        </>
      )}
    >
      {form ? (
        <form id={formId} ref={formRef} className="flex flex-col gap-md" noValidate onSubmit={(event) => { event.preventDefault(); save(); }}>
          <AdminPendingSave busy={action !== null} to="." unconfirmed={unconfirmed} offline={offline} />
          <ServerErrorSummary error={error} errorRef={errorRef} formRef={attempted ? undefined : formRef} />
          <FormErrorSummary formRef={formRef} active={attempted} />
          <EditConflictNotice conflict={edit.conflict} latest={stored} labels={LABELS} busy={saving}
            onSaveMine={() => { edit.overrule(stored); save(); }}
            onDiscardMine={() => { adopt(stored); setEditor({ form: toForm(stored), saved: toForm(stored) }); }} />
          <TextField {...field('name')} autoCapitalize="words" required />
          <ImagePicker {...field('logo')} hint="Shown beside the name on every page of the site." />
          <TextField {...field('summary')} hint={`One sentence under the name, up to ${ORGANIZER_LIMITS.summary} characters.`} />
          <TextAreaField {...field('description')} rows={6} hint="Shown at the end of the home page." />
          <TextField {...field('website')} inputMode="url" />
          <TextField {...field('contactEmail')} type="email" autoComplete="off" hint="Visitors see this address." />
          <LinkRows of="the profile" at="links" links={form.links} onChange={set('links')} errorFor={errorFor} limit={SMALL_EVENT_LIMITS.links} />
        </form>
      ) : failed ? <Notice tone="caution" message="The profile could not load. Check your connection and try again." />
        : <AdminLoadingState recover label="Loading profile…" />}
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} />,
        document.body,
      ) : null}
    </SidePanel>
  );
}
