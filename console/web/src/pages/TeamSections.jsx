import TeamInviteForm from './TeamInviteForm.jsx';
import TeamInvites from './TeamInvites.jsx';
import TeamMembers from './TeamMembers.jsx';
import { ViewOnlyLine } from './review/HostingOnly.jsx';

/** A recommendation, not a condition: a second Owner keeps one lost inbox from locking the team out. */
function SecondOwner({ ownersNeeded, canInvite }) {
  const covered = ownersNeeded === 0;
  return (
    <aside className="note" role="note" aria-labelledby="second-owner-title">
      <p id="second-owner-title" className="note-title">{covered ? 'Your team has at least two owners.' : canInvite ? 'Add a second owner' : 'Ask an owner to add a second owner'}</p>
      <p>{covered ? 'Owners can manage the team.' : 'Invite another owner so the team can still sign in if someone loses access to their email.'}</p>
    </aside>
  );
}

/**
 * Everything on the Team page under its heading: the second Owner note, the
 * members, the open invites and the invite form. `team` is useTeam().
 */
export default function TeamSections({ team, myUid }) {
  const { data, outcome, pending, stale, refreshing, change, refresh } = team;
  const isOwner = data.myRole === 'owner';
  return (
    <>
      <SecondOwner ownersNeeded={data.ownersNeeded} canInvite={isOwner} />

      {!isOwner && data.myRole ? <p className="muted">Only an Owner can invite people or change roles.</p> : null}
      {!data.myRole && data.operator ? (
        <p className="muted">You are on the hosting team. You can see this team, but you cannot change it.</p>
      ) : null}

      {data.viewOnly ? <ViewOnlyLine /> : null}

      <h2 id="members-title">Members</h2>
      <TeamMembers members={data.members} myUid={myUid} canEdit={isOwner} onChange={change}
        outcome={outcome?.key !== 'invite' ? outcome : null} pending={pending} disabled={Boolean(pending) || stale}
        onRefresh={refresh} refreshing={refreshing} />

      <TeamInvites invites={data.invites} canEdit={isOwner} onChange={change} outcome={outcome} pending={pending}
        disabled={Boolean(pending) || stale} onRefresh={refresh} refreshing={refreshing} />

      {isOwner ? <TeamInviteForm onInvite={change} outcome={outcome?.key === 'invite' ? outcome : null}
        disabled={Boolean(pending) || stale} onRefresh={refresh} refreshing={refreshing} /> : null}
    </>
  );
}
