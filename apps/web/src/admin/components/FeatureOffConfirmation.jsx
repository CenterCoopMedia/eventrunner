import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useEditHoldCanSave } from '../editHoldContext.js';
import TicketingConfirmation from './TicketingConfirmation.jsx';

/**
 * Asks before a save turns features off (#1815). A switch that is turned off
 * takes its section away from visitors at once, so every place that saves
 * feature switches asks here first and names what goes. Turning a feature on
 * does not ask: it hides nothing, and the switch turns it off again.
 *
 * Inside an edit hold (the Features and Badges pages), the dialog closes when
 * another organizer takes the hold: the hold has hidden this tab's save, so
 * the confirm must not save. Outside a hold the context answers true.
 *
 * @param {{ labels: string[], onConfirm: () => void, onClose: () => void }} props
 *   labels: each switch as the page that turns it off names it
 */
export default function FeatureOffConfirmation({ labels, onConfirm, onClose }) {
  const canSave = useEditHoldCanSave();
  useEffect(() => {
    if (!canSave) onClose();
  }, [canSave, onClose]);
  if (!canSave) return null;
  const one = labels.length === 1;
  // On the body: a switch may sit inside a page's own form, and the dialog has one.
  return createPortal(
    <TicketingConfirmation
      title={one ? `Turn off ${labels[0]}?` : `Turn off ${labels.length} features?`}
      confirmLabel={one ? 'Turn it off' : 'Turn them off'}
      busyLabel="Turning off"
      destructive
      onConfirm={onConfirm}
      onClose={onClose}
    >
      {one ? (
        <p>{labels[0]} turns off for everyone on the event site as soon as you confirm.</p>
      ) : (
        <>
          <p>These turn off for everyone on the event site as soon as you confirm:</p>
          <ul className="list-disc ps-5">
            {labels.map((label) => <li key={label}>{label}</li>)}
          </ul>
        </>
      )}
      <p>Nothing is deleted. Turn {one ? 'it' : 'a feature'} back on to show it again.</p>
    </TicketingConfirmation>,
    document.body,
  );
}
