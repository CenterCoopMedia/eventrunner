import { createContext, useContext } from 'react';

// Whether the surrounding form is read-only because another editor holds the
// record (editHold.jsx). Kept apart from the hold's Firestore code so a form
// control can read it without loading Firebase.
export const EditHoldContext = createContext(false);
// Whether this tab may save; apart, so a form control reading `locked` does
// not render again when only this changes.
export const EditHoldSaveContext = createContext(true);

/** For controls a disabled fieldset cannot reach, such as the rich text editor. */
export function useEditHoldLocked() {
  return useContext(EditHoldContext);
}

/**
 * A collapsed part of a held form is shown open to someone who does not
 * hold the record, whose disabled fields could not open it.
 */
export function useShownWhenHeld(open) {
  return useContext(EditHoldContext) || open;
}

/** useShownWhenHeld for a part in the component that renders the hold itself. */
export function ShownWhenHeld({ open, children }) {
  return children(useShownWhenHeld(open));
}

/** Whether this tab may save the surrounding record, for a save control outside its fields. */
export function useEditHoldCanSave() {
  return useContext(EditHoldSaveContext);
}
