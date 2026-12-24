import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import AdminIcon from './AdminIcon.jsx';
import { REVEAL_FIELD_EVENT } from './EditorDisclosure.jsx';
import './formErrorSummary.css';

/** The error that a field, or the group around it, names in aria-describedby, or null. */
function errorElementOf(control) {
  const group = control.closest('fieldset[aria-describedby]');
  const ids = `${control.getAttribute('aria-describedby') ?? ''} ${group?.getAttribute('aria-describedby') ?? ''}`.split(/\s+/).filter((id) => /-error$/.test(id));
  return ids.map((id) => control.ownerDocument.getElementById(id)).find((element) => element?.textContent.trim()) ?? null;
}

/**
 * Where a link leads: the control itself, or for a group (a set of choices,
 * a list of pictures) its marked control, its chosen one, or its first.
 */
function focusTargetOf(control) {
  if (control.tagName !== 'FIELDSET') return control;
  return control.querySelector('[aria-invalid="true"]')
    ?? control.querySelector('input:checked:not(:disabled)')
    ?? control.querySelector('input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), [contenteditable="true"]')
    ?? control;
}

/** That error's text without its "!" mark. */
function errorTextOf(control) {
  const element = errorElementOf(control);
  if (element) return element.textContent.replace(/^\s*!\s*/, '').trim();
  const label = control.labels?.[0]?.textContent?.trim() || control.getAttribute('aria-label');
  return label ? `Check ${label}.` : 'Check this field.';
}

/**
 * The linked summary at the top of an admin form after a save attempt:
 * "Fix 2 things before saving." and one link per marked field. It reads the
 * fields the form marked (aria-invalid, or a group whose aria-describedby
 * names a shown error) rather than a list of its own, so
 * any field that marks itself is listed, and it follows them as they are
 * fixed. Controls that share one error, such as a date
 * and its time, make one link.
 *
 * `attempt` counts refused saves, and each one moves focus here. A form that
 * moves the focus to its first refused field leaves it out.
 *
 * `onReveal(control)` runs before a link moves the focus. It must show,
 * synchronously, what hides that control: the edit pane on a phone, or a
 * closed section.
 *
 * `action` names what was refused when it is not a save: "previewing".
 *
 * @param {{ formRef: React.RefObject<HTMLElement>, attempt?: number, active: boolean, onReveal?: (control: Element) => void, action?: string }} props
 */
export default function FormErrorSummary({ formRef, attempt, active, onReveal, action = 'saving' }) {
  const items = useMarkedFields(formRef, active, attempt);
  const summaryRef = useRef(null);
  const focusedAttempt = useRef(0);

  useEffect(() => {
    // The page counts again from 1 after a save or a discard.
    if (!attempt) focusedAttempt.current = 0;
    if (!active || !attempt || focusedAttempt.current === attempt || items.length === 0) return;
    focusedAttempt.current = attempt;
    summaryRef.current?.focus();
  }, [active, attempt, items.length]);

  if (!active || items.length === 0) return null;
  return (
    <div ref={summaryRef} tabIndex={-1} role="alert" className="admin-form-errors">
      <AdminIcon name="alert" />
      <div>
        <p className="admin-form-errors__title">
          Fix {items.length === 1 ? '1 thing' : `${items.length} things`} before {action}.
        </p>
        <MarkedFieldLinks items={items} onReveal={onReveal} />
      </div>
    </div>
  );
}

/**
 * The fields a form marked, read from the page and followed as they change:
 * one `{ control, message }` per shown error. `refresh` reads them again
 * when it changes, for example on each refused save.
 */
export function useMarkedFields(formRef, active, refresh) {
  const [items, setItems] = useState([]);
  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form || !active) {
      setItems([]);
      return undefined;
    }
    const read = () => {
      const seen = new Set();
      // A group with an error names it in aria-describedby: the block type
      // choice and a gallery's pictures mark no single control.
      const controls = [...form.querySelectorAll('[aria-invalid="true"], fieldset[aria-describedby]')].filter((control) => {
        const error = errorElementOf(control);
        if (!error) return control.matches('[aria-invalid="true"]');
        return !seen.has(error) && seen.add(error);
      });
      const next = controls.map((control) => ({ control, message: errorTextOf(control) }));
      setItems((previous) => (
        previous.length === next.length
        && previous.every((item, index) => item.control === next[index].control && item.message === next[index].message)
          ? previous
          : next
      ));
    };
    read();
    if (typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(read);
    observer.observe(form, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-invalid', 'aria-describedby'] });
    return () => observer.disconnect();
  }, [formRef, active, refresh]);
  return active ? items : [];
}

/**
 * One link per marked field; each moves the focus to its field. `plain`
 * lines follow as text: what was refused that no field on the page shows.
 */
export function MarkedFieldLinks({ items, plain = [], onReveal }) {
  return (
    <ul className="admin-form-errors__links">
      {items.map(({ control, message }, index) => (
        <li key={`${index}-${message}`}>
          <button
            type="button"
            onClick={() => {
              onReveal?.(control);
              // Closed disclosures around the field open themselves.
              control.dispatchEvent(new CustomEvent(REVEAL_FIELD_EVENT, { bubbles: true }));
              const target = focusTargetOf(control);
              target.scrollIntoView?.({ block: 'center' });
              target.focus();
            }}
          >
            {message}
          </button>
        </li>
      ))}
      {plain.map((message, index) => <li key={`plain-${index}-${message}`}>{message}</li>)}
    </ul>
  );
}
