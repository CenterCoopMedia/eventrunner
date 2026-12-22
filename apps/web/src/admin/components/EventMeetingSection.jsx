// The private meeting link of an event (#683). It is stored apart from the
// event and has no draft: a save takes effect at once, and only the people
// who sign up get it, by email.
import { useEffect, useId, useRef, useState } from 'react';
import { safeUrlHref } from 'shared/urlSafety';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminDoc } from '../adminSource.js';
import { contentError } from '../contentError.js';
import { ActionFeedback } from './ActionFeedback.jsx';
import { panelSectionTitleClass } from './DraftRecordPanel.jsx';
import { Notice, TextAreaField, TextField, fieldHintClass, secondaryButtonClass } from './formControls.jsx';
import { useSignupEmailChoice } from './signupEmailChoice.jsx';

const textOf = (stored) => ({ joinUrl: stored?.joinUrl ?? '', joinNotes: stored?.joinNotes ?? '' });
const same = (a, b) => a.joinUrl === b.joinUrl && a.joinNotes === b.joinNotes;

/** `linkMissing` when people can sign up and no link is stored. `disabled` while the event itself is being saved. `onState` tells the editor when to hold a person who leaves. */
export default function EventMeetingSection({ eventId, linkMissing, disabled, onState }) {
  const { call, dialog } = useSignupEmailChoice(useAdminApi(), { confirmLabel: 'Save meeting details', cancelledMessage: 'The meeting details were not saved.' });
  const headingId = useId();
  const [{ form, saved, revision, ready }, setEditor] = useState({ form: textOf(null), saved: textOf(null), revision: null, ready: false });
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [urlError, setUrlError] = useState(null);
  const savingRef = useRef(false);
  const urlRef = useRef(null);
  const unsaved = !same(form, saved);

  useEffect(() => subscribeAdminDoc(`event_private/${eventId}`, (stored) => {
    setFailed(false);
    // Typed text stays, with the revision it started from: the server refuses
    // it when someone else saved meanwhile.
    setEditor((current) => (current.ready && !same(current.form, current.saved) ? current
      : { form: textOf(stored), saved: textOf(stored), revision: stored?.revision ?? null, ready: true }));
  }, () => setFailed(true)), [eventId]);
  useEffect(() => {
    onState({ unsaved, saving });
    return () => onState({ unsaved: false, saving: false });
  }, [unsaved, saving, onState]);

  const set = (key) => (value) => {
    setResult(null);
    if (key === 'joinUrl') setUrlError(null);
    setEditor((current) => ({ ...current, form: { ...current.form, [key]: value } }));
  };

  async function save(event) {
    event.preventDefault();
    if (savingRef.current || disabled || !ready) return;
    if (form.joinUrl.trim() && !safeUrlHref(form.joinUrl.trim())) {
      setUrlError('Start the link with http:// or https://.');
      urlRef.current?.querySelector('input')?.focus();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setResult(null);
    try {
      const stored = await call('saveEventMeeting', { eventId, ...form, expectedRevision: revision });
      setEditor((current) => ({ ...current, form: same(current.form, form) ? textOf(stored) : current.form, saved: textOf(stored), revision: stored.revision }));
      setResult({ tone: 'ok', message: 'Meeting details saved.' });
    } catch (err) {
      setResult({ tone: 'error', message: err?.code === 'meeting-changed' ? err.message : contentError(err, { fallback: 'The meeting details were not saved. Try again.' }).message });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby={headingId} className="mt-md border-t-admin-hairline border-admin-rule-hairline pt-md">
      <form className="flex flex-col gap-sm" noValidate onSubmit={save}>
        <h3 id={headingId} className={panelSectionTitleClass}>Meeting link</h3>
        <p className={fieldHintClass}>Only people who sign up get these details, by email. They never show on the site. A save here takes effect at once.</p>
        {linkMissing ? <Notice tone="caution" message="No meeting link is stored. People who sign up get an email without one." /> : null}
        <div ref={urlRef}>
          <TextField label="Link" inputMode="url" autoComplete="off" maxLength={2000} value={form.joinUrl} onChange={set('joinUrl')} error={urlError} disabled={!ready} />
        </div>
        <TextAreaField label="How to join" rows={3} maxLength={1000} hint="For example, a passcode or a phone number." value={form.joinNotes} onChange={set('joinNotes')} disabled={!ready} />
        <div className="flex flex-wrap items-center gap-sm">
          <button type="submit" className={secondaryButtonClass} disabled={saving || disabled || !ready} aria-busy={saving || undefined}>
            <BusyLabel busy={saving} pending="Saving meeting details…">Save meeting details</BusyLabel>
          </button>
          <ActionFeedback
            message={result?.message ?? (failed && !ready ? 'The meeting details could not load. Check your connection.' : null)}
            tone={result?.tone ?? 'error'} />
        </div>
      </form>
      {dialog}
    </section>
  );
}
