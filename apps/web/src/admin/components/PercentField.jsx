import { useId } from 'react';
import { fieldHintClass, fieldLabelClass } from './formControls.jsx';

/** A 0 to 100 slider with its value stated beside the label. */
export default function PercentField({ label, hint, value, onChange, valueText }) {
  const id = useId();
  return (
    <div className="admin-field flex min-w-0 flex-col gap-3xs">
      <label htmlFor={id} className={fieldLabelClass}>
        {label} <span className="font-normal text-admin-ink-secondary">{valueText ?? `${value}%`}</span>
      </label>
      {hint ? <p id={`${id}-hint`} className={fieldHintClass}>{hint}</p> : null}
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-describedby={hint ? `${id}-hint` : undefined}
        aria-valuetext={valueText ?? `${value}%`}
        className="w-full accent-admin-action"
      />
    </div>
  );
}
