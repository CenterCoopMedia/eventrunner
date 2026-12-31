import PageHeading from '../../PageHeading.jsx';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { callApi } from '../../api.js';
import LoadingState from '../../LoadingState.jsx';
import IconControl from '../../IconControl.jsx';
import { SETTING_FIELDS, firstSettingError } from '../../reviewText.js';
import AgreementSettings from './AgreementSettings.jsx';
import HostingOnly, { isNotOperator } from './HostingOnly.jsx';
import ViewOnlyLine from '../../ViewOnlyLine.jsx';
import SettingsFields from './SettingsFields.jsx';
import BusyButton from '../../BusyButton.jsx';

const REQUIRED_FIELDS = ['gcpFolder', 'billingAccount', 'region'];
const FIELDS = [...REQUIRED_FIELDS, 'billingProjectLimit', 'postmarkServerLimit'];

/** The settings every build uses, and the agreements. Hosting team only. */
export default function ConsoleSettings() {
  const [values, setValues] = useState(null);
  const [saved, setSaved] = useState(null);
  // The settings this page opened with, so a save made since is not undone (#2414).
  const [revision, setRevision] = useState(0);
  const [viewOnly, setViewOnly] = useState(false);
  const [agreement, setAgreement] = useState(null);
  const [smallEventsAgreement, setSmallEventsAgreement] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [fieldError, setFieldError] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const fieldRefs = useRef({});
  const resultRef = useRef(null);

  useEffect(() => {
    let live = true;
    setLoadError(null);
    callApi('getConsoleSettings', {})
      .then((body) => {
        if (!live) return;
        setValues(body.settings);
        setSaved(body.settings);
        setRevision(body.settingsRevision ?? 0);
        setViewOnly(body.viewOnly === true);
        setAgreement(body.agreement || null);
        setSmallEventsAgreement(body.smallEventsAgreement || null);
      })
      .catch((err) => { if (live) setLoadError(err); });
    return () => { live = false; };
  }, [refreshKey]);

  // Focus the field an error is about once it shows.
  useEffect(() => {
    if (fieldError && !busy) fieldRefs.current[fieldError.field]?.focus();
  }, [fieldError, busy]);

  useEffect(() => {
    if (!resultRef.current || (!notice && !error)) return;
    const box = resultRef.current.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) resultRef.current.scrollIntoView?.({ block: 'nearest' });
  }, [notice, error]);

  if (isNotOperator(loadError)) return <HostingOnly />;
  if (loadError) return <div className="stack"><p className="message error" role="alert">{loadError.message}</p><IconControl icon="refresh" label="Refresh settings" onClick={() => setRefreshKey((value) => value + 1)} /></div>;
  if (!values) return <LoadingState onRetry={() => setRefreshKey((value) => value + 1)}>Loading the settings.</LoadingState>;

  function change(field, value) {
    setValues((current) => ({ ...current, [field]: value }));
    setNotice('');
    setError('');
    setFieldError((current) => current?.field === field ? null : current);
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (busy) return;
    setNotice('');
    setError('');
    const invalid = firstSettingError(values, FIELDS);
    setFieldError(invalid);
    if (invalid) return;
    setBusy(true);
    try {
      const body = await callApi('saveConsoleSettings', { settings: values, expectedRevision: revision });
      setValues(body.settings);
      setSaved(body.settings);
      setRevision(body.settingsRevision);
      setNotice(body.changed === false ? 'No changes to save.' : 'Settings saved. New sites will use them.');
    } catch (err) {
      if (err.field && FIELDS.includes(err.field)) setFieldError({ field: err.field, message: err.message });
      else setError(err.message);
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby="settings-title">
      <PageHeading id="settings-title" tabIndex={-1}>Console settings</PageHeading>
      <p className="folio">Hosting team</p>
      {!agreement || !REQUIRED_FIELDS.every((field) => saved?.[field]) ? (
        <aside className="note" role="note">
          <p className="note-title">Sign-ups are closed</p>
          <p>Save hosting settings and an agreement to open sign-ups.</p>
        </aside>
      ) : null}
      {viewOnly ? (
        <>
          <ViewOnlyLine />
          <h2 id="hosting-settings-title">Hosting settings for new sites</h2>
          <dl className="answers">
            {FIELDS.map((field) => (
              <div className="answer" key={field}><dt>{SETTING_FIELDS[field].label}</dt><dd>{values[field] ?? 'Not set'}</dd></div>
            ))}
          </dl>
        </>
      ) : <><p>Choose the hosting settings for new sites.</p>
      <form noValidate onSubmit={onSubmit} className="stack narrow">
        <SettingsFields fields={FIELDS} values={values} onChange={change} error={fieldError} fieldRefs={fieldRefs} idPrefix="settings" disabled={busy} />
        <BusyButton type="submit" className="button primary" aria-label="Save settings" busy={busy} pending="Saving…">Save</BusyButton>
        {notice ? <p className="message success" role="status" ref={resultRef}>{notice}</p> : null}
        {error ? <p className="message error" role="alert" ref={resultRef}>{error}</p> : null}
      </form></>}
      <AgreementSettings viewOnly={viewOnly} agreement={agreement} onSaved={setAgreement} />
      <AgreementSettings kind="smallEvents" viewOnly={viewOnly} agreement={smallEventsAgreement} onSaved={setSmallEventsAgreement} />
      <p><Link to="/review">Go to the review queue</Link></p>
    </section>
  );
}
