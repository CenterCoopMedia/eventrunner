import { ActionResult } from '../ActionFeedback.jsx';
import BusyButton from '../BusyButton.jsx';
import { ROLE_LABELS, formatDate } from '../text.js';
import { useRowRemoval } from './useRowRemoval.jsx';

/**
 * The open invites. An Owner can send a new link or withdraw one. Stays
 * mounted with no invites, so the result of the last one withdrawn has a place.
 */
export default function TeamInvites({ invites, canEdit, onChange, outcome, pending, disabled, onRefresh, refreshing }) {
  const removal = useRowRemoval(outcome);
  const feedback = { onRefresh, refreshing, refreshLabel: 'Refresh team' };
  const rows = removal.withResult(invites.map((invite, index) => {
    const busy = pending === invite.id;
    const result = outcome?.key === invite.id ? outcome : null;
    return (
      <li key={invite.id} className="card console-feedback-row">
        <span className="card-title">{invite.email}</span>
        <span className="tag">{ROLE_LABELS[invite.role]}</span>
        <span className="muted">Link expires {formatDate(invite.expiresAt)}</span>
        {canEdit ? (
          <div className="row-actions">
            <button type="button" className="button" disabled={disabled}
              onClick={() => onChange('inviteMember', { email: invite.email, role: invite.role, replaces: invite.id },
                `We sent a new link to ${invite.email}. The earlier link no longer works.`)}>
              Send a new link
            </button>
            {removal.confirming === invite.id ? (
              <span className="confirm" role="group" aria-label={`Withdraw the invite to ${invite.email}`}>
                <span>Withdraw the invite to {invite.email}? Site access that came with the invite ends too.</span>
                <BusyButton className="button danger" busy={busy} disabled={disabled && !busy} pending="Withdrawing…"
                  onClick={() => removal.remove(invite.id, index, () => onChange('withdrawInvite', { inviteId: invite.id },
                    `The invite to ${invite.email} was withdrawn. Its link no longer works.`))}>
                  Withdraw
                </BusyButton>
                <button type="button" className="button" disabled={Boolean(pending)} autoFocus onClick={() => removal.cancel(invite.id)}>Cancel</button>
              </span>
            ) : (
              <button type="button" className="button" disabled={disabled} ref={removal.buttonRef(invite.id)}
                aria-label={`Withdraw the invite to ${invite.email}`} onClick={() => removal.ask(invite.id)}>
                Withdraw
              </button>
            )}
          </div>
        ) : null}
        <ActionResult result={result} focusRef={result ? removal.resultRef : undefined} {...feedback} />
      </li>
    );
  }), feedback);

  if (rows.length === 0) return null;
  return (
    <>
      <h2 id="invites-title">Pending invites</h2>
      <ul className="cards" aria-labelledby="invites-title">{rows}</ul>
    </>
  );
}
