import { useId, useState } from 'react';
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

/**
 * The form of ReportProblem.jsx, which loads it after the page and puts the
 * focus in its text field. `onSent` says that the text is no longer needed.
 */
export default function ReportProblemForm({ titleId, onClose, onSent }) {
  const id = useId();
  const [kind, setKind] = useState('bug');
  const [description, setDescription] = useState('');
  const screenshots = useScreenshotFiles(SIGNED_IN_SCREENSHOT_MIB);
  const [submissionKey] = useState(newReportSubmissionKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);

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
      onSent();
    } catch (err) {
      setError({ message: err.message, field: err.field });
    } finally {
      setBusy(false);
    }
  }

  const descriptionError = error?.field === 'description' ? error.message : null;
  return (
    <>
      <div className="directory-heading">
        <h2 id={titleId}>Report a problem</h2>
        <IconControl icon="close" label="Close report" onClick={onClose} disabled={busy} />
      </div>
      {sent ? (
        <p className="message success" role="status">Report sent. The hosting team will follow up by email.</p>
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
            <button type="button" className="button" disabled={busy} onClick={onClose}>Cancel</button>
          </div>
        </form>
      )}
    </>
  );
}
