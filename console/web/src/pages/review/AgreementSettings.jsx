import { useEffect, useState } from 'react';
import ActionFeedback from '../../ActionFeedback.jsx';
import { callApi } from '../../api.js';
import { TextField } from '../../setup/Field.jsx';
import { formatDateTime } from '../../reviewText.js';
import BusyButton from '../../BusyButton.jsx';

const TITLE_MAX = 200;
const BODY_MAX = 200000;

// Both forms are on one page, so each has its own ids, field names and labels.
const FORMS = {
  conference: {
    id: 'agreement-settings-title', heading: 'Agreement for conferences', title: 'Title', body: 'Text', save: 'Save agreement', path: 'agreement',
    none: 'No agreement is saved. ',
  },
  smallEvents: {
    id: 'small-events-agreement-title', heading: 'Agreement for small events', title: 'Small events title', body: 'Small events text', save: 'Save small events agreement', path: 'smallEventsAgreement',
    none: 'No agreement is saved, so clients who chose small events cannot accept or start their site. ',
  },
};

/** The agreement clients accept for one kind of site. Each changed text saves as a new version, and a saved version never changes. */
export default function AgreementSettings({ kind = 'conference', agreement, viewOnly = false, onSaved }) {
  const form = FORMS[kind];
  const [title, setTitle] = useState(agreement?.title || '');
  const [body, setBody] = useState(agreement?.body || '');
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const first = Object.keys(errors)[0];
    if (first && !busy) document.getElementsByName(first)[0]?.focus();
  }, [errors, busy]);

  async function onSubmit(event) {
    event.preventDefault();
    if (busy) return;
    setNotice('');
    setError('');
    setErrors({});
    setBusy(true);
    try {
      // The version this page shows, so an older page cannot put its text back (#2414).
      const result = await callApi('saveAgreement', { agreement: { title, body }, kind, expectedAgreementVersion: agreement?.version ?? 0 });
      setTitle(result.agreement.title);
      setBody(result.agreement.body);
      onSaved(result.agreement);
      setNotice(result.created
        ? `Version ${result.agreement.version} saved. New clients will see this text.`
        : `No changes to save. Version ${result.agreement.version} is current.`);
    } catch (err) {
      if (err.field) {
        setErrors({ [err.field.replace(/^agreement/, form.path)]: err.message });
      } else setError(err.message);
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby={form.id} className="section">
      <h2 id={form.id}>{form.heading}</h2>
      <p>
        {agreement ? `The current text is version ${agreement.version}, saved ${formatDateTime(agreement.savedAt)}. ` : form.none}
        Changes apply to new clients. Existing clients keep the agreement they accepted.
      </p>
      {viewOnly ? (agreement ? (
        <>
          <h3>{agreement.title}</h3>
          <p className="pre break">{agreement.body}</p>
        </>
      ) : null) : <form noValidate onSubmit={onSubmit} className="stack">
        <fieldset className="console-feedback-fields stack" disabled={busy}>
        <TextField path={`${form.path}Title`} label={form.title} value={title} onChange={(value) => { setTitle(value); setNotice(''); }} error={errors[`${form.path}Title`]} maxLength={TITLE_MAX} />
        <TextField
          path={`${form.path}Body`}
          label={form.body}
          value={body}
          onChange={(value) => { setBody(value); setNotice(''); }}
          error={errors[`${form.path}Body`]}
          multiline
          maxLength={BODY_MAX}
          className="agreement-text-field"
        />
        </fieldset>
        <div><BusyButton type="submit" className="button primary" aria-label={form.save} busy={busy} pending="Saving…">Save</BusyButton></div>
        {notice ? <ActionFeedback revealKey={notice}>{notice}</ActionFeedback> : null}
        {error ? <ActionFeedback kind="error" revealKey={error}>{error}</ActionFeedback> : null}
      </form>}
    </section>
  );
}
