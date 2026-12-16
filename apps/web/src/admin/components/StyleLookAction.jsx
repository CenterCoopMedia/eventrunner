// "Use this style's look" (#2055): lists what the picked style's look
// changes, puts it in the draft only when asked, and can put it back. The
// draft reaches the site only through Branding's own Publish.
import { useState } from 'react';
import { SITE_STYLE_CHOICES } from '../siteStyleChoices.js';
import { styleLook, undoStyleLook } from '../styleLook.js';
import { primaryButtonClass, secondaryButtonClass } from './formControls.jsx';

const OWN = 'The style’s own';
const NONE = 'None';

function valueWords(field, value) {
  if (field === 'optionPicks') return 'The style’s recommended choices';
  if (field.startsWith('fonts.') || ['radius', 'density', 'motifSet'].includes(field)) return OWN;
  if (field === 'texture' && value === '') return OWN;
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (value === 'none') return NONE;
  return SITE_STYLE_CHOICES[field]?.find((choice) => choice.value === value)?.name ?? String(value);
}

/**
 * @param {{ form: object, setForm: Function, styleLabel: string,
 *   labels: Record<string, string> }} props labels name each setting
 */
export default function StyleLookAction({ form, setForm, styleLabel, labels }) {
  const [open, setOpen] = useState(false);
  const [applied, setApplied] = useState(null);
  // A look applied to another style has nothing to undo here.
  const undo = applied?.preset === form.preset ? applied : null;
  // Worked out from the draft as it is now, so the list always shows what
  // Apply would do, even after another control changes.
  const look = open ? styleLook(form) : null;

  function review() {
    setApplied(null);
    setOpen(true);
  }

  function apply() {
    setApplied({ preset: form.preset, before: form, after: look.next, changes: look.changes });
    setForm(look.next);
    setOpen(false);
  }

  function putBack() {
    setForm((current) => undoStyleLook(current, undo.before, undo.after, undo.changes));
    setApplied(null);
  }

  const changes = look?.changes ?? [];
  return (
    <div className="flex flex-col gap-xs">
      <div>
        <button type="button" className={secondaryButtonClass} aria-expanded={look ? 'true' : 'false'} aria-controls="style-look-changes" onClick={open ? () => setOpen(false) : review}>
          Use this style’s look
        </button>
      </div>
      <div id="style-look-changes" aria-live="polite" className="flex flex-col gap-xs">
        {look && changes.length === 0 ? (
          <p className="text-admin-sm">Your draft already has the {styleLabel} look.</p>
        ) : null}
        {look && changes.length > 0 ? (
          <>
            <p className="text-admin-sm">
              These settings change to the {styleLabel} look. Your colors, logos, pictures and words stay as they are.
            </p>
            <ul className="list-disc pl-md text-admin-sm">
              {changes.map(({ field, value }) => (
                <li key={field}>{labels[field] ?? field}: {valueWords(field, value)}</li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-xs">
              <button type="button" className={primaryButtonClass} onClick={apply}>Put these in the draft</button>
              <button type="button" className={secondaryButtonClass} onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </>
        ) : null}
        {undo ? (
          <div className="flex flex-wrap items-center gap-xs">
            <p className="text-admin-sm">The {styleLabel} look is in your draft. Publish the theme to show it on your site.</p>
            <button type="button" className={secondaryButtonClass} onClick={putBack}>Undo</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
