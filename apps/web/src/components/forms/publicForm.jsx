// Form controls for the PUBLIC site (design brief §3.1, §5.1).
//
// The public site and the admin are two tiers, and their controls are now
// two modules. The public forms used to import the admin's primitives, which
// meant a visitor's feedback form was set in whatever face and ground the
// admin identity happened to hold — the tier mismatch PR1 flagged. These
// controls read the tier-2 semantic tokens the rest of the public surface
// reads, so a client's preset restyles them like everything else, and the
// admin identity stays where it belongs.
//
// The shape is the same on both sides, because accessibility is not a tier:
// a real <label> tied by id and sitting above its own input (a control label
// is the one thing the eyebrow ban explicitly does not touch, brief §2.4),
// its hint under the label, the field inside a boundary that clears 3:1, and
// the error under the field as text — never colour alone.
//
// THE FIELD STATES ITS OWN ERROR. `aria-invalid` marks the field, the
// message sits under it, and `aria-describedby` names both the hint and the
// message, so a reader who lands on the field hears the label, the state,
// the hint and the failure as one. On submit the caller runs
// `focusFirstError(form)` and the reader is put on the field that stopped
// them — which is why a submit control here never disables itself for a
// validation state (interface guidelines, Accessibility).
//
// The class strings themselves are not here. Every shared control shape on
// the public site — the input, the filled action, the outlined action, the
// quiet one — has exactly one copy, in components/controlClasses.js. These
// fields read the input shape from there, so a field a builder composes by
// hand and a field built here draw the same control.
import { useId } from 'react';
import { inputClass } from '../controlClasses.js';
import './publicForm.css';

// A rejected submit moves focus to the first field that stopped it, which
// is what lets the submit control stay enabled while a form is invalid. The
// helper is pure DOM work and it is shared with the admin, so it lives in
// lib/ and is offered again here, where a public form author looks for it.
export { focusFirstError, useFocusFirstError } from '../../lib/focusFirstError.js';

// A field is two parts: the label and hint, then the control and its error.
// In a grid of fields, publicForm.css makes those parts rows of the grid, so
// the controls in one row line up whether or not a field has a hint.
const fieldClass = 'public-form-field flex flex-col gap-2xs';

function describedBy(hint, hintId, error, errorId) {
  return [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
}

/**
 * The message under a field. With `reserve` (the longest message the field
 * can show), the field holds that message's height from its first paint, so
 * an error that appears moves nothing below it. Both lines share one grid
 * cell; the reserved one is invisible and hidden from readers.
 *
 * @param {{ id: string, error?: string|null, reserve?: string, mark?: boolean }} props
 */
function FieldError({ id, error, reserve, mark = false }) {
  const shown = error ? (
    <p id={id} className="col-start-1 row-start-1 text-caption text-danger">
      {mark ? <span aria-hidden="true" className="font-semibold">!{' '}</span> : null}
      {error}
    </p>
  ) : null;
  if (!reserve) return shown;
  return (
    <div className="grid">
      <p aria-hidden="true" className="invisible col-start-1 row-start-1 text-caption">
        {mark ? '! ' : null}{reserve}
      </p>
      {shown}
    </div>
  );
}

// A phone starts each word of a name with a capital; prose keeps the
// browser's own capital at the start of a sentence.
const NAMES = ['name', 'given-name', 'family-name', 'organization', 'organization-title'];
export const capitalsFor = (autoComplete) => (NAMES.includes(autoComplete) ? 'words' : undefined);

/**
 * A labelled text-ish input. Each field here takes `reserveError`, the
 * longest error it can show, to hold that space before any error appears.
 */
export function TextField({ label, value, onChange, error, reserveError, hint, type = 'text', ...rest }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className={fieldClass}>
      <div className="flex flex-col gap-2xs">
        <label htmlFor={id} className="font-data text-caption font-semibold text-text-primary">
          {label}
        </label>
        {hint ? (
          <p id={hintId} className="text-caption text-text-secondary">
            {hint}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2xs">
        <input
          id={id}
          type={type}
          autoCapitalize={capitalsFor(rest.autoComplete)}
          className={inputClass}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy(hint, hintId, error, errorId)}
          {...rest}
        />
        <FieldError id={errorId} error={error} reserve={reserveError} mark />
      </div>
    </div>
  );
}

/** A labelled multi-line input. `noteId` names text outside the field that describes it too. */
export function TextAreaField({ label, value, onChange, error, reserveError, hint, noteId, rows = 3, ...rest }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className={fieldClass}>
      <div className="flex flex-col gap-2xs">
        <label htmlFor={id} className="font-data text-caption font-semibold text-text-primary">
          {label}
        </label>
        {hint ? (
          <p id={hintId} className="text-caption text-text-secondary">
            {hint}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2xs">
        <textarea
          id={id}
          rows={rows}
          className={inputClass}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={[describedBy(hint, hintId, error, errorId), noteId].filter(Boolean).join(' ') || undefined}
          {...rest}
        />
        <FieldError id={errorId} error={error} reserve={reserveError} />
      </div>
    </div>
  );
}

/** A labelled <select> over `options: [{ value, label }]`. */
export function SelectField({ label, value, onChange, options, error, reserveError, hint, ...rest }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className={fieldClass}>
      <div className="flex flex-col gap-2xs">
        <label htmlFor={id} className="font-data text-caption font-semibold text-text-primary">
          {label}
        </label>
        {hint ? (
          <p id={hintId} className="text-caption text-text-secondary">
            {hint}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2xs">
        <select
          id={id}
          className={inputClass}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy(hint, hintId, error, errorId)}
          {...rest}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <FieldError id={errorId} error={error} reserve={reserveError} />
      </div>
    </div>
  );
}
