import HelpTooltip from './HelpTooltip.jsx';
// "Report a problem" for the admin panel. The report goes to the Event Runner
// console, which checks the signed-in account against this site's project and
// passes it to the hosting team. The console adds nothing it is not sent.
import { useId, useRef, useState } from 'react';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { auth } from '../../firebase.js';
import { recentMessages } from 'shared/recentMessages';
import ModalShell from './media/ModalShell.jsx';
import { Notice, TextAreaField, fieldLabelClass, primaryButtonClass, secondaryButtonClass } from './formControls.jsx';
import { useScreenshotFiles } from '@screenshot-ui/ScreenshotField.jsx';
import { encodeScreenshots, newReportSubmissionKey, SIGNED_IN_SCREENSHOT_MIB } from '@screenshot-ui/browser.mjs';
import AdminScreenshotField from './AdminScreenshotField.jsx';
import { CONSOLE_ORIGIN } from '../consoleOrigin.js';

const KINDS = [
  { value: 'bug', label: 'Something is broken' },
  { value: 'suggestion', label: 'An idea or a change' },
  { value: 'question', label: 'A question' },
];

/** The client's name from its eventrunner.org address, or '' on another host. */
function siteName(hostname) {
  const match = /^([a-z0-9-]{1,63})\.eventrunner\.org$/.exec(hostname);
  return match ? match[1] : '';
}

async function sendReport(body) {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in to send a report.');
  const token = await user.getIdToken();
  let response;
  try {
    response = await fetch(`${CONSOLE_ORIGIN}/api/reportProblem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('We could not reach the server. Check your connection and try again.');
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(typeof payload?.error?.message === 'string' ? payload.error.message : 'The report could not be confirmed. Keep this page open and try again.');
    error.field = payload?.error?.field;
    throw error;
  }
  return payload;
}

export default function ReportProblemDialog({ onClose, returnFocusRef }) {
  const id = useId();
  const [kind, setKind] = useState('bug');
  const [description, setDescription] = useState('');
  const screenshots = useScreenshotFiles(SIGNED_IN_SCREENSHOT_MIB);
  const [submissionKey] = useState(newReportSubmissionKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const formRef = useRef(null);
  const [sent, setSent] = useState(false);

  async function send(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await sendReport({
        category: kind,
        description,
        url: window.location.href,
        surface: 'admin',
        site: siteName(window.location.hostname),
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
  // A refused description takes the focus, so the reason is read with the field (issue #2020).
  useFocusFirstError(formRef, descriptionError ? error : null);
  return (
    <ModalShell
      title="Report a problem"
      description={sent ? null : 'Tell us what happened and what you expected. We include this page’s address and recent error messages so we can find the problem.'}
      onClose={onClose}
      busy={busy}
      returnFocusRef={returnFocusRef}
    >
      {sent ? (
        <div className="flex flex-col gap-sm">
          <Notice tone="ok" message="Thanks. The hosting team has your report and will follow up by email." />
          <div><button type="button" className={primaryButtonClass} onClick={onClose}>Close</button></div>
        </div>
      ) : (
        <form ref={formRef} onSubmit={send} onPaste={busy ? undefined : screenshots.onPaste} noValidate className="flex flex-col gap-sm">
          <fieldset aria-label={["What is it? "].join('').trim()} disabled={busy} className="flex flex-col gap-2xs">
            <legend className={fieldLabelClass}>What is it? <HelpTooltip label="What is it?">Choose the kind of problem you want to report.</HelpTooltip></legend>
            {KINDS.map((option) => (
              <label key={option.value} className="flex min-h-admin-control items-center gap-xs text-admin-base text-admin-ink">
                <input data-help-skip="Named problem-type option; the group tooltip explains the choice." type="radio" name={`${id}-kind`} value={option.value} checked={kind === option.value} onChange={() => setKind(option.value)} />
                <span>{option.label}</span>
              </label>
            ))}
          </fieldset>
          <TextAreaField help="Describe the problem and what you were trying to do so the team can investigate."
            label="What happened?"
            value={description}
            onChange={setDescription}
            error={descriptionError}
            rows={5}
            maxLength={4000}
            disabled={busy}
          />
          <AdminScreenshotField selection={screenshots} disabled={busy}
            data-help-skip="The field explains how to choose, paste, and drop images." />
          {error ? <Notice tone="error" message={error.message} /> : null}
          <div className="flex flex-wrap gap-xs">
            <button type="submit" className={primaryButtonClass} disabled={busy}>{busy ? 'Sending report…' : 'Send report'}</button>
            <button type="button" className={secondaryButtonClass} disabled={busy} onClick={onClose}>Cancel</button>
          </div>
        </form>
      )}
    </ModalShell>
  );
}
