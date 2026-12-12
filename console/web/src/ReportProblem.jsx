import { useEffect, useId, useRef, useState } from 'react';
import { callApi } from './api.js';
import { recentMessages } from 'shared/recentMessages';
import IconControl from './IconControl.jsx';
import ScreenshotField, { useScreenshotFiles } from '@screenshot-ui/ScreenshotField.jsx';
import { encodeScreenshots, newReportSubmissionKey, SIGNED_IN_SCREENSHOT_MIB } from '@screenshot-ui/browser.mjs';
import BusyButton from './BusyButton.jsx';

const KINDS = [
  { value: 'bug', label: 'Something is broken' },
  { value: 'suggestion', label: 'An idea or a change' },
  { value: 'question', label: 'A question' },
];

/** "Report a problem": a short form that goes straight to the hosting team. */
export default function ReportProblem() {
  const dialog = useRef(null);
  const field = useRef(null);
  const trigger = useRef(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('bug');
  const [description, setDescription] = useState('');
  const screenshots = useScreenshotFiles(SIGNED_IN_SCREENSHOT_MIB);
  const [submissionKey, setSubmissionKey] = useState(newReportSubmissionKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      if (typeof node.showModal === 'function') node.showModal();
      else node.setAttribute('open', '');
      field.current?.focus();
    } else if (!open && node.open) {
      if (typeof node.close === 'function') node.close();
      else node.removeAttribute('open');
      trigger.current?.focus();
    }
  }, [open]);

  function start() {
    setKind('bug');
    setDescription('');
    screenshots.reset();
    setSubmissionKey(newReportSubmissionKey());
    setError(null);
    setSent(false);
    setOpen(true);
  }

  async function send(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await callApi('reportProblem', {
        category: kind,
        description,
        url: `${window.location.origin}${window.location.pathname}`,
        version: import.meta.env.VITE_BUILD_ID || '',
        consoleLogs: recentMessages(),
        submissionKey,
        ...(screenshots.files.length ? await encodeScreenshots(screenshots.files) : {}),
      });
      setSent(true);
    } catch (err) {
      setError({ message: err.message, field: err.field });
    } finally {
      setBusy(false);
    }
  }

  const descriptionError = error?.field === 'description' ? error.message : null;
  return (
    <>
      <button type="button" className="button quiet" ref={trigger} onClick={start}>Report a problem</button>
      <dialog ref={dialog} className="report-dialog" aria-labelledby={`${id}-title`} onClose={() => setOpen(false)}>
        <div className="directory-heading">
          <h2 id={`${id}-title`}>Report a problem</h2>
          <IconControl icon="close" label="Close report" onClick={() => setOpen(false)} disabled={busy} />
        </div>
        {sent ? (
          <>
            <p className="message success" role="status">Report sent. The hosting team will follow up by email.</p>
          </>
        ) : (
          <form onSubmit={send} onPaste={busy ? undefined : screenshots.onPaste} noValidate>
            <p className="muted">Tell us what happened and what you expected. This report includes the page address and recent error messages.</p>
            <fieldset className="choices" disabled={busy}>
              <legend>What is it?</legend>
              {KINDS.map((option) => (
                <label key={option.value} className="choice">
                  <input type="radio" name={`${id}-kind`} value={option.value} checked={kind === option.value} onChange={() => setKind(option.value)} />
                  <span>{option.label}</span>
                </label>
              ))}
            </fieldset>
            <div className="field">
              <label htmlFor={`${id}-description`}>What happened?</label>
              <textarea
                id={`${id}-description`}
                ref={field}
                value={description}
                maxLength={4000}
                disabled={busy}
                aria-invalid={descriptionError ? 'true' : undefined}
                aria-describedby={descriptionError ? `${id}-description-error` : undefined}
                onChange={(event) => setDescription(event.target.value)}
              />
              {descriptionError ? <p id={`${id}-description-error`} className="field-error" role="alert">{descriptionError}</p> : null}
            </div>
            <ScreenshotField selection={screenshots} disabled={busy} className="report-screenshots" buttonClass="button quiet" />
            {error && !descriptionError ? <p className="message error" role="alert">{error.message}</p> : null}
            <div className="report-actions">
              <BusyButton type="submit" className="button primary" busy={busy} pending="Sending…">Send</BusyButton>
              <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
