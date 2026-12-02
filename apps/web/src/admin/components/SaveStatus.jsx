import { linkButtonClass } from './formControls.jsx';
import './saveStatus.css';

const time = (date) => date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/**
 * The one save status of a page that saves as the person types: "Saving the
 * draft…", "Draft saved 2:14 PM" or "Not saved. Retry". It keeps a minimum width so
 * the words changing never move the controls beside it.
 *
 * @param {{ state: 'saving'|'saved'|'error', savedAt?: Date|null, onRetry?: () => void }} props
 */
export default function SaveStatus({ state, savedAt = null, onRetry }) {
  let words = savedAt ? `Draft saved ${time(savedAt)}` : 'Draft saved';
  if (state === 'saving') words = 'Saving the draft…';
  else if (state === 'error') words = 'Not saved.';
  return (
    <span className="admin-save-status" data-state={state}>
      <span aria-hidden="true" className="admin-save-status__dot" />
      <span role="status">{words}</span>
      {state === 'error' && onRetry ? <button type="button" className={linkButtonClass} onClick={onRetry}>Retry</button> : null}
    </span>
  );
}
