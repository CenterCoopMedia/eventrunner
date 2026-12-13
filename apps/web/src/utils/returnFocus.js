// Puts focus back on the control that opened a menu or disclosure.
//
// A screen reader can read inside an open list while keyboard focus stays on
// the control (VoiceOver's cursor moves without moving focus). Then focus()
// on that control changes nothing and fires no focus event, so the reader
// stays on the closed list (#1928). Blurring first makes the return a real
// focus change that the reader follows.
export function returnFocus(control) {
  if (!control) return;
  if (control.ownerDocument.activeElement === control) control.blur();
  control.focus();
}
