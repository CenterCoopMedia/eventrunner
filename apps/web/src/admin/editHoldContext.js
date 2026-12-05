import { createContext, useContext } from 'react';

// Whether the surrounding form is read-only because another editor holds the
// record (editHold.jsx). Kept apart from the hold's Firestore code so a form
// control can read it without loading Firebase.
export const EditHoldContext = createContext({ locked: false, canSave: true });

/** For controls a disabled fieldset cannot reach, such as the rich text editor. */
export function useEditHoldLocked() {
  return useContext(EditHoldContext).locked;
}

/** Whether this tab may save the surrounding record, for a save control outside its fields. */
export function useEditHoldCanSave() {
  return useContext(EditHoldContext).canSave;
}
