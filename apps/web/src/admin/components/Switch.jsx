import { useId } from 'react';
import { FieldError, fieldHintClass, fieldLabelClass } from './formControls.jsx';
import './switch.css';

/**
 * The admin's one switch: a knob, the label, and the state as a word. An
 * `error` marks it, so a form's error summary lists it.
 */
export default function Switch({ label, checked, onChange, hint, disabled, error, ...props }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className="flex min-w-0 flex-col gap-3xs">
      <div className="flex items-center gap-xs self-start">
        <label htmlFor={id} className="flex min-h-admin-control cursor-pointer items-center gap-xs">
          <input
            {...props}
            id={id}
            type="checkbox"
            role="switch"
            className="admin-switch"
            checked={Boolean(checked)}
            disabled={disabled}
            aria-describedby={[hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined}
            aria-invalid={error ? 'true' : undefined}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span className={fieldLabelClass}>{label}</span>
        </label>
        {/* Outside the label, so the label's text stays the field's name. */}
        <span aria-hidden="true" className="text-admin-sm text-admin-ink-secondary">{checked ? 'On' : 'Off'}</span>
      </div>
      {hint ? <p id={hintId} className={fieldHintClass}>{hint}</p> : null}
      <FieldError id={errorId} message={error} />
    </div>
  );
}
