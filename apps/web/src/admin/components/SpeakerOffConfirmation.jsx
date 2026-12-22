import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useEditHoldCanSave } from '../editHoldContext.js';
import TicketingConfirmation from './TicketingConfirmation.jsx';

/**
 * Asks before a save takes a published speaker off the site (#1815). It
 * closes when another organizer takes the edit hold, as
 * FeatureOffConfirmation does.
 */
export default function SpeakerOffConfirmation({ name, onConfirm, onClose }) {
  const canSave = useEditHoldCanSave();
  useEffect(() => {
    if (!canSave) onClose();
  }, [canSave, onClose]);
  if (!canSave) return null;
  return createPortal(
    <TicketingConfirmation
      title={`Take ${name} off the site?`}
      confirmLabel="Take off the site"
      busyLabel="Saving the speaker…"
      destructive
      onConfirm={onConfirm}
      onClose={onClose}
    >
      <p>Visitors stop seeing {name} on the speakers page, on their own page and on their sessions as soon as you confirm.</p>
      <p>Nothing is deleted. You can publish the speaker again from this screen.</p>
    </TicketingConfirmation>,
    document.body,
  );
}
