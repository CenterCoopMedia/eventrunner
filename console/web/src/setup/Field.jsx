import { useEffect, useRef } from 'react';

// Form fields for the guided setup. Each field has a visible label, an
// optional hint, and its error under it, tied to the control with
// aria-describedby and aria-invalid, so a screen reader reads both.

/** A DOM id from a field path, for example 'event.days.0.date' -> 'f-event-days-0-date'. */
export function fieldId(path) {
  return `f-${path.replace(/[^a-zA-Z0-9]+/g, '-')}`;
}

/** The field, an enabled radio in its group, or its error message. */
export function problemTarget(path) {
  const id = fieldId(path);
  let node = document.getElementById(id);
  if (node?.matches(':disabled')) node = node.name && document.querySelector(`.step-body [name="${node.name}"]:not(:disabled)`);
  node ||= document.getElementById(`${id}-error`);
  if (node?.id === `${id}-error`) node.tabIndex = -1;
  return node;
}

/** Focus once per visit, after the step and any pending field are ready. */
export function StepErrorFocus({ path, formId, visit }) {
  const focusedVisit = useRef(null);
  useEffect(() => {
    if (!path || focusedVisit.current === visit) return;
    let active = true;
    const form = document.getElementById(formId);
    const observer = new MutationObserver(focusProblem);
    function stopWaiting() {
      observer.disconnect();
      document.removeEventListener('focusin', stopWaiting);
    }
    function focusProblem() {
      const target = problemTarget(path);
      if (!target) return false;
      stopWaiting();
      target.focus();
      return true;
    }
    // Let Layout's heading effect finish before handling setup focus.
    queueMicrotask(() => {
      if (!active) return;
      focusedVisit.current = visit;
      if (focusProblem()) return;
      if (form.querySelector(`[data-loading-field="${fieldId(path)}"]`)) {
        observer.observe(form, { childList: true, subtree: true });
        document.addEventListener('focusin', stopWaiting);
      } else {
        document.getElementById('step-title')?.focus();
      }
    });
    return () => {
      active = false;
      stopWaiting();
    };
  }, [path, formId, visit]);
  return null;
}

function describedBy(id, hint, error) {
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

/**
 * The Next key of a touch keyboard goes to the next field, and sends the form
 * from the last one. Android does this itself; an iPhone sends a plain Enter,
 * which would send the form from any field. A desktop Enter still sends it.
 */
function nextKey(event) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || !window.matchMedia('(pointer: coarse)').matches) return;
  const fields = [...event.target.form?.elements ?? []].filter((el) => el.matches('input, select, textarea') && !el.matches(':disabled'));
  const next = fields[fields.indexOf(event.target) + 1];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/**
 * A field leaves the visitor's keyboard alone unless its caller says so:
 * Android reads autocomplete="off" as "no suggestions", and some keyboards
 * then drop autocorrect and voice typing too.
 *
 * @param {{ path: string, label: string, value: string, onChange: (value: string) => void,
 *   error?: string, hint?: string, type?: string, multiline?: boolean,
 *   autoComplete?: string, inputMode?: string, maxLength?: number, enterKeyHint?: string,
 *   autoCapitalize?: string, spellCheck?: boolean, children?: any }} props
 */
export function TextField({
  path, label, value, onChange, error, hint, type = 'text', multiline = false,
  autoComplete, inputMode, maxLength = 1000, className = '',
  enterKeyHint, autoCapitalize, spellCheck,
}) {
  const id = fieldId(path);
  const common = {
    id,
    name: path,
    value: value ?? '',
    onChange: (e) => onChange(e.target.value),
    autoComplete,
    maxLength,
    enterKeyHint,
    autoCapitalize,
    spellCheck,
    'aria-invalid': error ? 'true' : undefined,
    'aria-describedby': describedBy(id, hint, error),
  };
  return (
    <div className={`field ${className}`.trim()}>
      <label htmlFor={id}>{label}</label>
      {multiline ? <textarea rows={3} {...common} /> : <input type={type} inputMode={inputMode} onKeyDown={enterKeyHint === 'next' ? nextKey : undefined} {...common} />}
      {hint ? <p id={`${id}-hint`} className="hint">{hint}</p> : null}
      {error ? <p id={`${id}-error`} className="field-error">{error}</p> : null}
    </div>
  );
}

/** A select with the same label, hint and error pattern. */
export function SelectField({ path, label, value, onChange, error, hint, options }) {
  const id = fieldId(path);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        name={path}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy(id, hint, error)}
      >
        <option value="">Choose one</option>
        {options.map((option) => {
          const value = typeof option === 'string' ? option : option.value;
          const label = typeof option === 'string' ? option.replaceAll('_', ' ') : option.label;
          return <option key={value} value={value}>{label}</option>;
        })}
      </select>
      {hint ? <p id={`${id}-hint`} className="hint">{hint}</p> : null}
      {error ? <p id={`${id}-error`} className="field-error">{error}</p> : null}
    </div>
  );
}

/** An error that belongs to a group of fields, for example "Add at least one day". */
export function GroupError({ path, error }) {
  if (!error) return null;
  return <p id={`${fieldId(path)}-error`} className="field-error" tabIndex={-1}>{error}</p>;
}
