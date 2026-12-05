// The organizations' own order (issue #448), in its own panel: the list
// behind it can be searched, filtered and sorted, so a move there would not
// say what it moves past. Here every organization shows, hidden and draft ones
// too. The sponsors page groups this order by tier. Save draft stores the order; publishing is a
// separate action.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { orderSaveMessage, ordersToWrite, saveOrderWrites, useDraftOrder } from '../reorder.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { ActionFeedback } from './ActionFeedback.jsx';
import AdminPendingSave from './AdminPendingSave.jsx';
import SidePanel from './SidePanel.jsx';
import { OrderAnnouncement, OrderDraftButtons, ReorderControls, bindReorderDrop } from './ReorderControls.jsx';
import { UnsavedChangesDialog } from './UnsavedChanges.jsx';

/**
 * @param {{ rows: object[], nameOf: (row: object) => string,
 *           saveOne: (change: { row: object, order: number, expected?: object }) => Promise<unknown>,
 *           onClose: () => void }} props
 */
export default function OrganizationOrderPanel({ rows, nameOf, saveOne, onClose }) {
  const draft = useDraftOrder(rows);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [spoken, setSpoken] = useState('');
  const [closing, setClosing] = useState(false);
  const leaveGuard = useUnsavedNavigation(draft.dirty, { blocked: saving });

  function move(from, to) {
    const label = nameOf(draft.rows[from]);
    const moved = draft.move(from, to);
    if (moved) {
      setSpoken(`${label} moved to position ${to + 1} of ${draft.rows.length}`);
      setResult(null);
    }
    return moved;
  }

  async function save() {
    setSaving(true);
    setResult(null);
    setResult(orderSaveMessage(await saveOrderWrites(ordersToWrite(draft.rows), saveOne, nameOf, draft.opened)));
    setSaving(false);
  }

  return (
    <SidePanel
      title="Change order"
      busy={saving}
      onClose={() => { if (draft.dirty) setClosing(true); else onClose(); }}
      footer={(
        <>
          {result
            ? <ActionFeedback message={result.message} tone={result.tone} />
            : <span className="text-admin-sm text-admin-ink-secondary">{draft.dirty ? 'The new order is not saved yet.' : 'Drag a row, or use its arrows.'}</span>}
          <span className="ms-auto flex gap-xs">
            <OrderDraftButtons dirty={draft.dirty} saving={saving} onSave={save}
              onCancel={() => { draft.cancel(); setSpoken(''); setResult(null); }} />
          </span>
        </>
      )}
    >
      <AdminPendingSave busy={saving} />
      <OrderAnnouncement message={spoken} />
      <p className="mb-sm text-admin-sm text-admin-ink-secondary">
        The sponsors page groups organizations by tier. Inside a tier they follow this order. The tiers follow their first organization on the site, and the first tiers show the largest logos. Hidden and unpublished organizations do not count.
      </p>
      <ol aria-label="Organizations in order">
        {draft.rows.map((row, index) => {
          const tier = row.current?.tier;
          return (
            <li key={row.id} {...bindReorderDrop('organization:', index, move)}
              className="flex items-center gap-sm border-b-admin-hairline border-admin-rule-hairline py-2xs last:border-b-0">
              <span className="w-[2.5ch] shrink-0 text-end tabular-nums text-admin-ink-secondary">{index + 1}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <b className="wrap-anywhere">{nameOf(row)}</b>
                {typeof tier === 'string' && tier.trim() ? <span className="wrap-anywhere text-admin-sm text-admin-ink-secondary">{tier}</span> : null}
              </span>
              <ReorderControls label={nameOf(row)} index={index} count={draft.rows.length}
                dragToken={`organization:${index}`} onMove={move} disabled={saving} />
            </li>
          );
        })}
      </ol>
      {closing || leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog
          onStay={() => { setClosing(false); leaveGuard.stay(); }}
          // The address left for can be this same list, so the panel closes itself too.
          onDiscard={() => { if (!closing) leaveGuard.discard(); onClose(); }}
          canDiscard={closing || leaveGuard.canDiscard}
        />,
        document.body,
      ) : null}
    </SidePanel>
  );
}
