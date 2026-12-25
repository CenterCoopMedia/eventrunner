import { ActionResult } from '../ActionFeedback.jsx';
import { ROLE_LABELS, formatDate, withArticle } from '../text.js';
import IconControl from '../IconControl.jsx';
import BusyButton from '../BusyButton.jsx';
import { useRowRemoval } from './useRowRemoval.jsx';

/** Keep each result in its row, and keep a removed row's result in its place. */
export default function TeamMembers({ members, myUid, canEdit, onChange, outcome, pending, disabled, onRefresh, refreshing }) {
  const removal = useRowRemoval(outcome);
  const feedback = { onRefresh, refreshing, refreshLabel: 'Refresh team' };
  const onlyOwner = members.filter((member) => member.role === 'owner').length === 1;
  const rows = members.map((member, index) => {
    const you = member.uid === myUid;
    const canChange = canEdit && !(onlyOwner && member.role === 'owner');
    const selectId = `role-${member.uid}`;
    const result = outcome?.key === member.uid ? outcome : null;
    return (
      <li key={member.uid} className="card console-feedback-row">
        <span className="card-title">{member.email}{you ? ' (you)' : ''}</span>
        <span className="muted">Joined {formatDate(member.joinedAt)}</span>
        {canChange ? (
          <div className="row-actions">
            <label htmlFor={selectId} className="visually-hidden">Role for {member.email}</label>
            <select id={selectId} value={member.role} disabled={disabled} onChange={(e) => {
              removal.forget();
              onChange('changeMemberRole', { uid: member.uid, role: e.target.value, expectedVersion: member.confirmationVersion }, `${member.email} is now ${withArticle(e.target.value)}.`);
            }}>
              <option value="owner">Owner</option>
              <option value="editor">Editor</option>
            </select>
            {removal.confirming === member.uid ? (
              <span className="confirm" role="group" aria-label={`Remove ${member.email}`}>
                <span>Remove {member.email} from the team?</span>
                <BusyButton className="button danger" busy={pending === member.uid} disabled={disabled && pending !== member.uid} pending="Removing…"
                  onClick={() => removal.remove(member.uid, index, () => onChange('removeMember',
                    { uid: member.uid, expectedVersion: member.confirmationVersion }, `${member.email} was removed from the team.`))}>
                  Remove
                </BusyButton>
                <button type="button" className="button" disabled={Boolean(pending)} autoFocus onClick={() => removal.cancel(member.uid)}>Cancel</button>
              </span>
            ) : (
              <IconControl icon="remove" disabled={disabled}
                ref={removal.buttonRef(member.uid)}
                label={`Remove ${member.email}`} onClick={() => removal.ask(member.uid)} />
            )}
            {pending === member.uid && removal.confirming !== member.uid ? <span role="status">Saving role…</span> : null}
          </div>
        ) : <>
          <span className="tag">{ROLE_LABELS[member.role]}</span>
          {canEdit && onlyOwner && member.role === 'owner' ? <span className="hint">Add another owner to change this role or remove this member.</span> : null}
        </>}
        <ActionResult result={result} focusRef={result ? removal.resultRef : undefined} {...feedback} />
      </li>
    );
  });

  return <ul className="cards" aria-labelledby="members-title">{removal.withResult(rows, feedback)}</ul>;
}
