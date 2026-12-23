import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import AdminIcon from './AdminIcon.jsx';
import './formErrorSummary.css';

/** The error that a field, or the group around it, names in aria-describedby, or null. */
function errorElementOf(control) {
  const group = control.closest('fieldset[aria-describedby]');
  const ids = `${control.getAttribute('aria-describedby') ?? ''} ${group?.getAttribute('aria-describedby') ?? ''}`.split(/\s+/).filter((id) => /-error$/.test(id));
  return ids.map((id) => control.ownerDocument.getElementById(id)).find((element) => element?.textContent.trim()) ?? null;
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
 * fields the form marked (aria-invalid) rather than a list of its own, so
 * any field that marks itself is listed, and it follows them as they are
 * fixed. Controls that share one error, such as a date
 * and its time, make one link.
 *
 * `attempt` counts refused saves, and each one moves focus here. A form that
 * moves the focus to its first refused field leaves it out.
 *
 * @param {{ formRef: React.RefObject<HTMLFormElement>, attempt?: number, active: boolean }} props
 */
export default function FormErrorSummary({ formRef, attempt, active }) {
  const [items, setItems] = useState([]);
  const summaryRef = useRef(null);
  const focusedAttempt = useRef(0);

  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form || !active) {
      setItems([]);
      return undefined;
    }
    const read = () => {
      const seen = new Set();
      const controls = [...form.querySelectorAll('[aria-invalid="true"]')].filter((control) => {
        const error = errorElementOf(control);
        if (!error) return true;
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
  }, [formRef, active, attempt]);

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
          Fix {items.length === 1 ? '1 thing' : `${items.length} things`} before saving.
        </p>
        <ul>
          {items.map(({ control, message }, index) => (
            <li key={`${index}-${message}`}>
              <button
                type="button"
                onClick={() => {
                  control.scrollIntoView?.({ block: 'center' });
                  control.focus();
                }}
              >
                {message}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
