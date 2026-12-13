import { useRef, useSyncExternalStore } from 'react';
import { hiddenAsksNow, subscribeHiddenAsks } from '../lib/editHoldRegistry.js';
import AdminIcon from './components/AdminIcon.jsx';
import { useFloatingBar } from './components/SaveBar.jsx';
import './editHold.css';

/**
 * Asks for a record this tab holds in a part of the page the person is not
 * looking at (#1910), such as the home page image on another Branding tab.
 * The hold bar (editHold.jsx) hands its ask here while it is hidden; the
 * admin shell shows it in the hold bar's place, with the same answers.
 */
export default function EditHoldAsks() {
  const asks = useSyncExternalStore(subscribeHiddenAsks, hiddenAsksNow, hiddenAsksNow);
  const barRef = useRef(null);
  const ask = asks[0];
  useFloatingBar(barRef, Boolean(ask), '--admin-hold-ask-height');
  if (!ask) return null;
  const them = ask.who === 'You' ? 'your other tab' : ask.who;
  const what = ask.label ?? 'a record you have open';
  return (
    <div ref={barRef} role="region" aria-label="Edit request" className="admin-hold-bar admin-hold-bar--float admin-hold-bar--ask admin-save-bar font-admin-ui">
      <div className="admin-hold-bar__message" role="alert">
        <AdminIcon name="lock" className="admin-hold-bar__icon" />
        <p className="admin-hold-bar__text">
          <b>{ask.who === 'You' ? 'Your other tab' : ask.who} wants to edit {what}.</b>{' '}
          <span>It is open in a part of this page you are not viewing. Give it to them, or keep editing and they will be told.</span>
        </p>
      </div>
      <div className="admin-hold-bar__actions">
        <button type="button" className="admin-save-bar__button admin-save-bar__button--save" onClick={ask.give} disabled={ask.busy}>Give it to {them}</button>
        <button type="button" className="admin-save-bar__button" onClick={ask.keep} disabled={ask.busy}>Keep editing</button>
      </div>
    </div>
  );
}
