// A field with a length limit cuts a long paste without a word. Say so at the
// field, in the browser's own message, for every field on the page.
const MESSAGES = {
  en: (max) => `This field holds ${max} characters. The end of your text did not fit.`,
  es: (max) => `Este campo admite ${max} caracteres. El final de tu texto no cupo.`,
};

/** True when `text` put at the selection of `field` runs past its limit; null when the selection is unknown. */
function cuts(field, text) {
  if (!(field.maxLength >= 0)) return false;
  // An email field tells no script what is selected.
  if (field.selectionStart === null) return null;
  const replaced = field.selectionEnd - field.selectionStart;
  return field.value.length - replaced + text.replaceAll('\r\n', '\n').length > field.maxLength;
}

export function startPasteLimitMessages() {
  globalThis.document.addEventListener('beforeinput', (event) => {
    const field = event.target;
    // A phone keyboard's clipboard button arrives as one long insertText.
    if (!['insertFromPaste', 'insertFromDrop', 'insertText'].includes(event.inputType) || !(event.data?.length > 1)) return;
    const cut = cuts(field, event.data);
    if (cut === false) return;
    const text = event.data.trim();
    const say = MESSAGES[globalThis.document.documentElement.lang] ?? MESSAGES.en;
    // After the browser has put in the part that fits.
    setTimeout(() => {
      // With an unknown selection, a full field without the whole text was cut.
      if (cut === null && (field.value.length < field.maxLength || field.value.includes(text))) return;
      field.setCustomValidity(say(field.maxLength));
      field.reportValidity();
      const clear = () => {
        field.setCustomValidity('');
        for (const type of ['input', 'keydown', 'blur']) field.removeEventListener(type, clear);
      };
      for (const type of ['input', 'keydown', 'blur']) field.addEventListener(type, clear);
    }, 0);
  });
}
