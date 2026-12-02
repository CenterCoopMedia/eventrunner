// Form fields for the guided setup. Each field has a visible label, an
// optional hint, and its error under it, tied to the control with
// aria-describedby and aria-invalid, so a screen reader reads both.

/** A DOM id from a field path, for example 'event.days.0.date' -> 'f-event-days-0-date'. */
export function fieldId(path) {
  return `f-${path.replace(/[^a-zA-Z0-9]+/g, '-')}`;
}

/**
 * The control an error summary link moves to: the field for that path (an
 * enabled one of its radio group when the first is disabled), else its group
 * error line, else its own error line when no control shows (for example an
 * empty Eventbrite event list), else the step's first problem, else the step
 * heading, so the press always moves the focus.
 */
export function problemTarget(path) {
  const id = fieldId(path);
  let node = document.getElementById(id);
  if (node?.disabled) node = node.name && document.querySelector(`.step-body [name="${node.name}"]:not(:disabled)`);
  node ||= document.querySelector(`.step-body [data-group-error="${path}"]`) || document.getElementById(`${id}-error`);
  if (node?.id === `${id}-error`) node.tabIndex = -1;
  return node || document.querySelector('.step-body [aria-invalid="true"]:not(:disabled), .step-body [data-group-error]')
    || document.getElementById('step-title');
}

function describedBy(id, hint, error) {
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

/**
 * @param {{ path: string, label: string, value: string, onChange: (value: string) => void,
 *   error?: string, hint?: string, type?: string, multiline?: boolean,
 *   autoComplete?: string, inputMode?: string, maxLength?: number, enterKeyHint?: string,
 *   autoCapitalize?: string, spellCheck?: boolean, children?: any }} props
 */
export function TextField({
  path, label, value, onChange, error, hint, type = 'text', multiline = false,
  autoComplete = 'off', inputMode, maxLength = 1000, className = '',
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
      {multiline ? <textarea rows={3} {...common} /> : <input type={type} inputMode={inputMode} {...common} />}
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
  return <p id={`${fieldId(path)}-error`} className="field-error" data-group-error={path} tabIndex={-1}>{error}</p>;
}
