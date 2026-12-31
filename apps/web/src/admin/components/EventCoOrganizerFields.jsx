import { useId, useRef } from 'react';
import { SMALL_EVENT_LIMITS } from 'shared/smallEvent';
import { TextField, fieldHintClass } from './formControls.jsx';
import { AddItemButton, RemoveItemButton, afterRender } from './listItemControls.jsx';
import { panelSectionTitleClass } from './DraftRecordPanel.jsx';
import ImagePicker from './media/ImagePicker.jsx';

const NEW_CO_ORGANIZER = { name: '', website: '', logo: '' };

const SMALL_EVENT_HINT = 'Other organizations that run this event with you. The event page and the emails to people who sign up name your organization first, so add only the others.';

/**
 * The other organizations that run a small event or a conference: a public
 * credit, with no access, no money and no sign-ups (ADR 0012, decision 9).
 * The site's own organization still sends the emails.
 */
export default function EventCoOrganizerFields({ coOrganizers, onChange, errorFor, hint = SMALL_EVENT_HINT }) {
  const headingId = useId();
  const listRef = useRef(null);
  const addRef = useRef(null);
  const set = (index, patch) => onChange(coOrganizers.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)));
  function add() {
    onChange([...coOrganizers, NEW_CO_ORGANIZER]);
    afterRender(() => listRef.current?.lastElementChild?.querySelector('input')?.focus());
  }
  function remove(index) {
    onChange(coOrganizers.filter((_, i) => i !== index));
    afterRender(() => (listRef.current?.querySelectorAll('[data-remove-co-organizer] button')[Math.min(index, coOrganizers.length - 2)] ?? addRef.current)?.focus());
  }
  return (
    <section aria-labelledby={headingId} className="flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
      <h3 id={headingId} className={panelSectionTitleClass}>Co-organizers</h3>
      <p className={fieldHintClass}>{hint}</p>
      {coOrganizers.length ? (
        <ol ref={listRef} className="flex w-full flex-col gap-lg">
          {coOrganizers.map((entry, index) => {
            const field = (key) => ({ value: entry[key], onChange: (value) => set(index, { [key]: value }), error: errorFor(`coOrganizers[${index}].${key}`) });
            return (
              <li key={index} className="flex flex-col gap-sm">
                <div className="flex items-end gap-xs">
                  <div className="min-w-0 flex-1"><TextField label="Organization name" autoCapitalize="words" {...field('name')} required /></div>
                  <span data-remove-co-organizer=""><RemoveItemButton name={`Remove ${entry.name.trim() || `co-organizer ${index + 1}`}`} onClick={() => remove(index)} /></span>
                </div>
                <TextField label="Website" inputMode="url" {...field('website')} />
                <ImagePicker label="Logo" {...field('logo')} />
              </li>
            );
          })}
        </ol>
      ) : null}
      {coOrganizers.length < SMALL_EVENT_LIMITS.coOrganizers ? <AddItemButton ref={addRef} onClick={add}>Add a co-organizer</AddItemButton> : null}
    </section>
  );
}
