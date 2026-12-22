// What an organizer changes for email only (#2343): the header picture, the
// colors, the fonts and the logo. A blank field follows the published site.
import { useId } from 'react';
import { FONT_SET_IDS, fontSetFaces } from '../../lib/themeRuntime.js';
import { Notice, SelectField, TextField, fieldHintClass, secondaryButtonClass } from './formControls.jsx';
import ImagePicker from './media/ImagePicker.jsx';

const SITE = 'Same as your site';
const FONTS = [
  { value: '', label: SITE },
  ...FONT_SET_IDS.map((id) => ({ value: id, label: fontSetFaces(id).family })).sort((a, b) => a.label.localeCompare(b.label)),
];

function ColorField({ label, hint, value, shown, onChange, error }) {
  return (
    <div className="flex items-end gap-xs">
      <input type="color" aria-label={`${label} picker`} value={/^#[0-9a-f]{6}$/i.test(value) ? value : shown ?? ''}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-admin-control w-12 rounded-admin-small border-admin-hairline border-admin-rule-control bg-admin-ground-input p-3xs" />
      <div className="min-w-0 flex-1">
        <TextField label={label} hint={hint} value={value} placeholder={SITE} onChange={(text) => onChange(text.trim())} error={error} />
      </div>
    </div>
  );
}

/**
 * @param {{ email: object, look?: object, errors: Record<string, string>, disabled: boolean,
 *   onChange: (fields: object) => void, onReset: () => void, changed: boolean }} props
 *   `email` is the whole choice; `onChange` gets only the fields that changed,
 *   with '' for a field that follows the site again
 */
export default function EmailLookFields({ email, look, errors, disabled, onChange, onReset, changed }) {
  const headingId = useId();
  const field = (key) => ({ value: email[key] ?? '', onChange: (value) => onChange({ [key]: value }), error: errors[key] });
  const shown = look?.[email.design];
  return (
    <fieldset disabled={disabled} aria-labelledby={headingId} className="m-0 flex min-w-0 flex-col gap-md border-0 p-0">
      <div>
        <h3 id={headingId} className="text-admin-base font-semibold text-admin-ink">Adjust for email only</h3>
        <p className={fieldHintClass}>Your site does not change. A field that you leave blank follows your site.</p>
      </div>
      {/* A picture stays here in every design, so what is wrong with it can be seen and changed. */}
      {email.design === 'picture' || email.headerImage ? (
        <>
          <ImagePicker
            {...field('headerImage')}
            label="Header picture"
            hint={email.design === 'picture'
              ? 'Leave it blank to use the picture at the top of your home page. An email about an event with its own picture shows that one.'
              : 'Only the design with a picture header shows it.'}
            onSelectionChange={(path, alt) => onChange({ headerImage: path, alt })}
          />
          {email.headerImage ? (
            <TextField {...field('alt')} label="Picture description" hint="People read this when their mail app does not show pictures." />
          ) : null}
        </>
      ) : null}
      <div className="grid min-w-0 gap-md sm:grid-cols-2">
        <ColorField {...field('brandColor')} label="Main color" shown={look?.brand} />
        <ColorField {...field('buttonColor')} label="Button color" shown={shown?.button.ground} />
        <SelectField {...field('headingFont')} label="Title font" options={FONTS} />
        <SelectField {...field('bodyFont')} label="Text font" options={FONTS} />
      </div>
      <p className={fieldHintClass}>
        A color that is too light for its text gets darker in the email. Many mail apps cannot load a font and show a similar one.
      </p>
      <ImagePicker
        {...field('logo')}
        label="Logo"
        hint="Leave it blank to use the logo of your site."
        onSelectionChange={(path) => onChange({ logo: path })}
      />
      <div>
        <button type="button" className={secondaryButtonClass} onClick={onReset} disabled={!changed}>Use the look of your site</button>
      </div>
      {errors.other ? <Notice tone="error" message={errors.other} /> : null}
    </fieldset>
  );
}
