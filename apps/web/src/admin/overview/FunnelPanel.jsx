// The overview's Registration funnel (issue #181): the path from signing up
// to approved, from the funnel getEventStats sums on the server.
//
// Four stages, and they nest: every account and every unclaimed ticket whose
// holder has no account (#1776), then the accounts, then the accounts that are
// ticketed or approved, then the approved ones. "Ticketed or approved" is
// the middle stage rather than "ticketed", because an admin can approve a
// pending account directly, and an approved account that never held a
// ticket would otherwise drop out of the middle and reappear at the end.
//
// Each stage is a stated fraction of the first beside a native
// <progress> that the fraction labels (design vocabulary §3.2, Progress):
// never a ring, never a bar without its words. Revoked accounts count as
// accounts and in no later stage, and the panel says so. With no accounts
// at all it says that instead and draws no bar.
import { useId } from 'react';
import { Panel } from '../components/formControls.jsx';
import { Figure, plural } from './figures.jsx';

const STAGE_WORDS = Object.freeze({
  people: 'Accounts, and tickets for people with no account',
  accounts: 'Accounts',
  'ticketed-or-approved': 'Ticketed or approved',
  approved: 'Approved',
});

function Stage({ stage, total, pending }) {
  const lineId = useId();
  return (
    <li className="flex flex-col gap-2xs">
      <p id={lineId} className="text-admin-base text-admin-ink">
        <span className="font-semibold">{STAGE_WORDS[stage.id] ?? 'Registration progress'}:</span>{' '}
        <Figure value={stage.count} pending={pending} /> of <Figure value={total} pending={pending} />
      </p>
      {/* A still track while pending: an empty <progress> is indeterminate,
          and browsers animate that. */}
      {pending ? <span aria-hidden="true" className="admin-overview-track" /> : (
        <progress
          aria-labelledby={lineId}
          value={Math.min(stage.count, total)}
          max={total}
          className="admin-overview-progress"
        />
      )}
    </li>
  );
}

/** The three stages, drawn at size before the figures arrive. */
const PENDING_STAGES = Object.keys(STAGE_WORDS).map((id) => ({ id, count: 0 }));

/**
 * @param {{ funnel: Array<{ id: string, count: number }>|undefined, revoked: number|undefined, pending?: boolean }} props
 */
export default function FunnelPanel({ funnel, revoked = 0, pending = false }) {
  const stages = pending ? PENDING_STAGES : Array.isArray(funnel) ? funnel : [];
  const total = stages[0]?.count ?? 0;
  return (
    <Panel
      title="Registration funnel"
      description="How many attendees have signed up, got tickets, and been approved."
    >
      {total === 0 && !pending ? (
        <p className="text-admin-base text-admin-ink">No one has signed up yet.</p>
      ) : (
        <div className="flex flex-col gap-sm">
          <ol className="flex flex-col gap-sm">
            {stages.map((stage) => (
              <Stage key={stage.id} stage={stage} total={total} pending={pending} />
            ))}
          </ol>
          {revoked > 0 ? (
            <p className="text-admin-sm text-admin-ink-secondary">
              <Figure value={revoked} /> revoked.{' '}
              {plural(revoked, 'It counts as an account but not in the later stages.', 'They count as accounts but not in the later stages.')}
            </p>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
