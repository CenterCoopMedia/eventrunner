// The organizer's choice about the email for a change to a small event (#683).
// The server refuses a publish or new joining details that change what the
// people signed up were told, until the call says whether to email them.
import { useCallback, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckboxField, primaryButtonClass, secondaryButtonClass } from './formControls.jsx';
import useModalDialog, { wrapModalTab } from './useModalDialog.js';

function words(signups) {
  const total = signups.reduce((sum, { count }) => sum + count, 0);
  const people = total === 1 ? 'the person' : `the ${total.toLocaleString('en-US')} people`;
  return signups.length === 1 ? `Email ${people} who signed up about this change` : `Email ${people} who signed up for these events about the changes`;
}

function SignupEmailDialog({ signups, confirmLabel, onAnswer }) {
  // New joining notes can be a corrected spelling, so staff choose that email themselves.
  const notesOnly = signups.some((event) => event.notesOnly);
  const [email, setEmail] = useState(!notesOnly);
  const dialogRef = useRef(null);
  const headingRef = useRef(null);
  const headingId = useId();
  useModalDialog(dialogRef, { initialFocusRef: headingRef });
  return (
    <dialog ref={dialogRef} role="alertdialog" aria-labelledby={headingId} tabIndex={-1} onKeyDown={wrapModalTab}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onAnswer(null); }}
      className="admin-modal max-w-[48ch] rounded-admin-panel border-admin-strong border-admin-rule-strong bg-admin-ground-raised p-md font-admin-ui text-admin-base text-admin-ink">
      <div className="grid gap-md">
        <h2 ref={headingRef} id={headingId} tabIndex={-1} className="font-admin-ui text-admin-lg font-bold text-admin-ink">People have signed up</h2>
        <CheckboxField label={words(signups)} hint={notesOnly
          ? 'Only “How to join” changed. Tick this if people need the new text, such as a new passcode.'
          : 'Clear this to make the change without an email.'} checked={email} onChange={setEmail} />
        <div className="flex flex-wrap gap-xs">
          <button type="button" className={primaryButtonClass} onClick={() => onAnswer(email)}>{confirmLabel}</button>
          <button type="button" className={secondaryButtonClass} onClick={() => onAnswer(null)}>Go back</button>
        </div>
      </div>
    </dialog>
  );
}

/**
 * `call` that asks when the server wants the choice, then sends the same
 * request with the answer and gives it back as `emailSignups`. Going back
 * throws `cancelledMessage`, and nothing has changed.
 *
 * @param {Function} call from useAdminApi
 * @param {{ confirmLabel?: string, cancelledMessage?: string }} [words]
 */
export function useSignupEmailChoice(call, { confirmLabel = 'Publish', cancelledMessage = 'Nothing was published.' } = {}) {
  const [question, setQuestion] = useState(null);
  const asking = useCallback(async (name, body, ...options) => {
    try {
      return await call(name, body, ...options);
    } catch (error) {
      if (error?.code !== 'signup-email-choice') throw error;
      const emailSignups = await new Promise((answer) => { setQuestion({ signups: error.signups, answer }); });
      setQuestion(null);
      if (emailSignups === null) throw Object.assign(new Error(cancelledMessage), { contentPublishResult: true });
      return { ...await call(name, { ...body, emailSignups }, ...options), emailSignups };
    }
  }, [call, cancelledMessage]);
  const dialog = question ? createPortal(
    <SignupEmailDialog signups={question.signups} confirmLabel={confirmLabel} onAnswer={question.answer} />, document.body,
  ) : null;
  return { call: asking, dialog };
}
