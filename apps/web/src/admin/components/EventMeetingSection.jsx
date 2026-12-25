// The private meeting link of an event (#683). It is stored apart from the
// event and has no draft: a save takes effect at once, and only the people
// who sign up get it, by email. A new event has it from the start (#685), or
// people put the link in the public description. It is then stored by the
// event's first save.
import { useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { safeUrlHref } from 'shared/urlSafety';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminDoc } from '../adminSource.js';
import { contentError, isFieldRefusal } from '../contentError.js';
import { ActionFeedback } from './ActionFeedback.jsx';
import { panelSectionTitleClass } from './DraftRecordPanel.jsx';
import { Notice, ServerErrorSummary, TextAreaField, TextField, fieldHintClass, secondaryButtonClass } from './formControls.jsx';
import { useSignupEmailChoice } from './signupEmailChoice.jsx';

const textOf = (stored) => ({ joinUrl: stored?.joinUrl ?? '', joinNotes: stored?.joinNotes ?? '' });
const FIELD_NAMES = { joinUrl: 'Link', joinNotes: 'How to join' };
const same = (a, b) => a.joinUrl === b.joinUrl && a.joinNotes === b.joinNotes;

/** `eventId` is null until the event is saved. `linkMissing` when people can sign up and no link is stored; `signupOff` when nobody can sign up. `actionsRef` gives the editor `check`, `save` and `take`. `disabled` while the event itself is being saved. `onState` tells the editor when to hold a person who leaves. */
export default function EventMeetingSection({ actionsRef, eventId, linkMissing, signupOff, disabled, onState }) {
  const { call, dialog } = useSignupEmailChoice(useAdminApi(), { confirmLabel: 'Save meeting details', cancelledMessage: 'The meeting details were not saved.' });
  const headingId = useId();
  const [{ form, saved, revision, ready }, setEditor] = useState({ form: textOf(null), saved: textOf(null), revision: null, ready: !eventId });
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [urlError, setUrlError] = useState(null);
  // A refused save that names the link or the notes: ServerErrorSummary says it.
  const [refused, setRefused] = useState(null);
  const formRef = useRef(null);
  const refusedRef = useRef(null);
  const savingRef = useRef(false);
  const urlRef = useRef(null);
  const unsaved = !same(form, saved);
  const hasLink = Boolean(form.joinUrl.trim());

  useEffect(() => (eventId ? subscribeAdminDoc(`event_private/${eventId}`, (stored) => {
    setFailed(false);
    // Typed text stays, with the revision it started from: the server refuses
    // it when someone else saved meanwhile.
    setEditor((current) => (current.ready && !same(current.form, current.saved) ? current
      : { form: textOf(stored), saved: textOf(stored), revision: stored?.revision ?? null, ready: true }));
  }, () => setFailed(true)) : undefined), [eventId]);
  useEffect(() => { if (refused) refusedRef.current?.focus(); }, [refused]);
  useEffect(() => {
    onState({ unsaved, saving, hasLink, ready });
    return () => onState({ unsaved: false, saving: false, hasLink: false, ready: false });
  }, [unsaved, saving, hasLink, ready, onState]);

  const set = (key) => (value) => {
    setResult(null);
    if (key === 'joinUrl') setUrlError(null);
    setRefused(null);
    setEditor((current) => ({ ...current, form: { ...current.form, [key]: value } }));
  };

  const refusedField = (key) => refused?.fieldErrors.find((item) => item.field === key)?.message;
  const focusLink = () => urlRef.current?.querySelector('input')?.focus();

  /** False, with the focus on the link, when the link cannot be used. */
  function check() {
    if (!form.joinUrl.trim() || safeUrlHref(form.joinUrl.trim())) return true;
    setUrlError('Start the link with http:// or https://.');
    focusLink();
    return false;
  }

  /**
   * @param {string} id
   * @param {Function} [publishCall] the call of a publish that follows. The email then waits for that publish.
   * @returns {Promise<false | { emailSignups?: boolean }>} false when something typed here is not stored, or the
   *   choice about the email that also holds for the publish. "No" to new notes says nothing about a new date.
   */
  async function store(id, publishCall) {
    if (!unsaved) return {};
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    setResult(null);
    setRefused(null);
    try {
      const stored = await (publishCall ?? call)('saveEventMeeting', {
        eventId: id, ...form, expectedRevision: revision, ...(publishCall ? { publishFollows: true } : {}),
      });
      setEditor((current) => ({ ...current, form: same(current.form, form) ? textOf(stored) : current.form, saved: textOf(stored), revision: stored.revision }));
      setResult({ tone: 'ok', message: 'Meeting details saved.' });
      return { emailSignups: stored.emailSignups || form.joinUrl !== saved.joinUrl ? stored.emailSignups : undefined };
    } catch (err) {
      const shown = contentError(err, { named: FIELD_NAMES, fallback: 'The meeting details were not saved. Try again.' });
      if (isFieldRefusal(shown)) setRefused(shown);
      else setResult({ tone: 'error', message: err?.code === 'meeting-changed' ? err.message : shown.message });
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  useImperativeHandle(actionsRef, () => ({
    check, save: store,
    take(link) {
      set('joinUrl')(link);
      focusLink();
    },
  }));

  function submit(event) {
    event.preventDefault();
    if (!eventId || savingRef.current || disabled || !ready || !check()) return;
    if (unsaved) store(eventId);
    else setResult({ tone: 'ok', message: 'Meeting details saved.' });
  }

  return (
    <section aria-labelledby={headingId} className="mt-md border-t-admin-hairline border-admin-rule-hairline pt-md">
      <form ref={formRef} className="flex flex-col gap-sm" noValidate onSubmit={submit}>
        <h3 id={headingId} className={panelSectionTitleClass}>Meeting link</h3>
        <p className={fieldHintClass}>Only people who sign up get these details, by email. They never show on the site. {eventId ? 'A save here takes effect at once.' : 'They are saved with the event.'}</p>
        {linkMissing ? <Notice tone="caution" message="No meeting link is stored. People who sign up get an email without one." /> : null}
        {signupOff && hasLink ? <Notice tone="caution" message="Nobody gets this link, because sign-up is off. Turn on “People can sign up on the event’s page” above." /> : null}
        <ServerErrorSummary error={refused} errorRef={refusedRef} title="The meeting details were not saved" formRef={formRef} />
        <div ref={urlRef}>
          <TextField label="Link" inputMode="url" autoComplete="off" maxLength={2000} value={form.joinUrl} onChange={set('joinUrl')} error={urlError ?? refusedField('joinUrl')} disabled={!ready} />
        </div>
        <TextAreaField label="How to join" rows={3} maxLength={1000} hint="For example, a passcode or a phone number." value={form.joinNotes} onChange={set('joinNotes')} error={refusedField('joinNotes')} disabled={!ready} />
        <div className="flex flex-wrap items-center gap-sm">
          {eventId ? (
            <button type="submit" className={secondaryButtonClass} disabled={saving || disabled || !ready} aria-busy={saving || undefined}>
              <BusyLabel busy={saving} pending="Saving meeting details…">Save meeting details</BusyLabel>
            </button>
          ) : null}
          <ActionFeedback
            message={result?.message ?? (failed && !ready ? 'The meeting details could not load. Check your connection.' : null)}
            tone={result?.tone ?? 'error'} />
        </div>
      </form>
      {dialog}
    </section>
  );
}
