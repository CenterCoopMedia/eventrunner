import { useId } from 'react';
import { fieldHintClass, fieldLabelClass } from './formControls.jsx';
import './switch.css';

/** The admin's one switch: a knob, the label, and the state as a word. */
export default function Switch({ label, checked, onChange, hint, disabled, ...props }) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="flex min-w-0 flex-col gap-3xs">
      <div className="flex min-h-admin-control items-center gap-xs">
        <input
          {...props}
          id={id}
          type="checkbox"
          role="switch"
          className="admin-switch"
          checked={Boolean(checked)}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <label htmlFor={id} className={`${fieldLabelClass} cursor-pointer`}>{label}</label>
        <span aria-hidden="true" className="text-admin-sm text-admin-ink-secondary">{checked ? 'On' : 'Off'}</span>
      </div>
      {hint ? <p id={hintId} className={fieldHintClass}>{hint}</p> : null}
    </div>
  );
}
