import { secondaryButtonClass } from './formControls.jsx';
import { DROPPED_DARK_IMAGE_NOTE } from '../imageReplacement.js';

/**
 * Says that a new main picture took the old picture for dark mode with it,
 * and offers to put the old picture back, which brings both back.
 */
export default function DroppedDarkImageNote({ onRestore }) {
  return (
    <div className="flex flex-wrap items-center gap-sm text-admin-sm" role="status">
      <p>{DROPPED_DARK_IMAGE_NOTE}</p>
      <button type="button" className={secondaryButtonClass} onClick={onRestore}>Put the old picture back</button>
    </div>
  );
}
